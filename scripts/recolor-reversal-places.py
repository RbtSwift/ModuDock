#!/usr/bin/env python3
"""Recolore as pastas do Reversal para a cor de uma versão.

O repositório do Reversal só traz 25 pastas prontas em `colors/color-X`
(folder.svg, folder-documents.svg, folder-images.svg…). As outras ~55 artes de
`src/places` (folder-git, folder-development, folder-library, a lixeira, todos
os aliases) só existem no amarelo do tema base — e era isso que deixava as
pastas com duas cores na tela.

Este script pega a paleta oficial da versão (as duas cores de preenchimento de
`colors/color-X/folder.svg`) e aplica nas três cores de pasta do tema base
(principal, sombra e sombra funda) em todos os SVGs de `places` — scalable,
16, 22, 24 e symbolic.

Uso:
    python3 scripts/recolor-reversal-places.py \\
        --color-dir /caminho/colors/color-pink \\
        SCALABLE_DIR [OUTRA_DIR ...]
"""

import argparse
import colorsys
import pathlib
import re
import sys
from collections import Counter

# Paleta das pastas no tema base (amarelo do Reversal).
BASE_PALETTE = ("ffc841", "f5aa1e", "f08705")

# Cores que não fazem parte da pasta (papel, contorno, glifos).
NEUTRAL = {
    "ffffff", "fafafa", "f2f2f2", "f6f6f6", "eeeeee", "dedede", "f5f5f5",
    "000000", "1e1e1e", "141414", "333333", "363636", "505050", "646464",
    "b0afad", "fff", "f9f9f9",
}

HEX_RE = re.compile(r"#([0-9a-fA-F]{6})(?![0-9a-fA-F])")


def to_rgb(value):
    return tuple(int(value[i:i + 2], 16) / 255 for i in (0, 2, 4))


def to_hex(rgb):
    return "".join(f"{round(max(0.0, min(1.0, c)) * 255):02x}" for c in rgb)


def lightness(value):
    return colorsys.rgb_to_hls(*to_rgb(value))[1]


def scale_lightness(value, factor):
    hue, light, sat = colorsys.rgb_to_hls(*to_rgb(value))
    return to_hex(colorsys.hls_to_rgb(hue, max(0.0, min(1.0, light * factor)), sat))


def variant_palette(color_dir):
    """Lê colors/color-X/folder.svg e devolve (principal, sombra, sombra funda)."""
    folder = color_dir / "folder.svg"
    if not folder.is_file():
        raise SystemExit(f"{folder} não existe — paleta da versão desconhecida")

    counts = Counter(
        h.lower() for h in HEX_RE.findall(folder.read_text(encoding="utf-8"))
    )
    fills = [h for h, _ in counts.most_common() if h not in NEUTRAL]
    if len(fills) < 2:
        raise SystemExit(f"{folder} não tem as duas cores de preenchimento")

    main, mid = fills[0], fills[1]
    # A terceira cor do base é a mesma sombra, mais escura: mantém a proporção.
    factor = lightness(BASE_PALETTE[2]) / lightness(BASE_PALETTE[1])
    return main, mid, scale_lightness(mid, factor)


def recolor(text, mapping):
    changed = 0

    def replace(match):
        nonlocal changed
        original = match.group(1)
        new = mapping.get(original.lower())
        if new is None:
            return match.group(0)
        changed += 1
        # Mantém o estilo de caixa do arquivo original.
        return "#" + (new.upper() if original.isupper() else new)

    return HEX_RE.sub(replace, text), changed


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--color-dir", required=True, type=pathlib.Path,
                        help="pasta colors/color-X do repositório do Reversal")
    parser.add_argument("directories", nargs="+", type=pathlib.Path,
                        help="pastas places a recolorear (in place)")
    parser.add_argument("--quiet", action="store_true")
    args = parser.parse_args()

    main_color, mid_color, deep_color = variant_palette(args.color_dir)
    mapping = dict(zip(BASE_PALETTE, (main_color, mid_color, deep_color)))

    files = recolored = 0
    for directory in args.directories:
        if not directory.is_dir():
            continue
        for path in sorted(directory.iterdir()):
            # Aliases são symlinks para outra arte da própria pasta: não mexe.
            if not path.is_file() or path.is_symlink() or path.suffix != ".svg":
                continue
            files += 1
            text = path.read_text(encoding="utf-8")
            new_text, changed = recolor(text, mapping)
            if changed:
                path.write_text(new_text, encoding="utf-8")
                recolored += 1

    if not args.quiet:
        print(f"      paleta {main_color}/{mid_color}/{deep_color}: "
              f"{recolored} de {files} SVGs recoloreados")


if __name__ == "__main__":
    sys.exit(main())
