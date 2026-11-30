#!/usr/bin/env bash
# Pad2PS Dock Beta Zorin — tema de ícones e pastas Reversal.
#
# Monta em ~/.local/share/icons as 12 versões de cor do Reversal
# (https://github.com/yeyushengfan258/Reversal-icon-theme, GPL-3.0):
#
#   Reversal          pastas amarelas (o padrão do projeto)
#   Reversal-black    Reversal-blue     Reversal-brown   Reversal-cyan
#   Reversal-green    Reversal-grey     Reversal-lightblue
#   Reversal-orange   Reversal-pink     Reversal-purple  Reversal-red
#
# Nada é aplicado: quem escolhe a versão é a página "Pad2PS" das preferências
# (chave pad2ps-icons-enabled/pad2ps-icons-variant). Nada é escrito fora de
# $XDG_DATA_HOME e do cache do usuário.
#
# O repositório traz só os vetores (57 MB). O tema base é montado uma vez e as
# outras 11 versões são symlinks para ele, com a pasta places copiada de verdade
# e recoloreada (só places muda entre as versões; ~2 MB por tema).
#
# Uso:
#   bash scripts/install-reversal.sh                 # as 12 versões
#   bash scripts/install-reversal.sh --variant blue  # só o azul
#   bash scripts/install-reversal.sh --variant blue,green,all
#   bash scripts/install-reversal.sh --source /caminho/Reversal-icon-theme
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
CACHE_HOME="${XDG_CACHE_HOME:-$HOME/.cache}"
ICON_DIR="$DATA_HOME/icons"
CACHE_DIR="$CACHE_HOME/pad2ps/reversal"
URL="https://codeload.github.com/yeyushengfan258/Reversal-icon-theme/tar.gz/refs/heads/master"

ALL_VARIANTS=(default black blue brown cyan green grey lightblue orange pink purple red)
VARIANTS=()
SOURCE=""

usage() {
    cat <<EOF
Uso: $(basename "$0") [--variant LISTA] [--dest DIR] [--source DIR]

  --variant LISTA  versões de pasta a montar: default, black, blue, brown,
                   cyan, green, grey, lightblue, orange, pink, purple, red ou
                   all (padrão: all)
  --dest DIR       onde instalar (padrão: $ICON_DIR)
  --source DIR     usa um clone do repositório em vez de baixar o tar.gz

Sem --source o repositório é baixado uma vez para
$CACHE_DIR e reaproveitado nas próximas execuções.
EOF
}

step() { printf '\n→ %s\n' "$*"; }
warn() { printf '   aviso: %s\n' "$*" >&2; }

while [[ $# -gt 0 ]]; do
    case "$1" in
        --variant)
            IFS=',' read -r -a asked <<< "${2:-}"
            for name in "${asked[@]}"; do
                name="$(printf '%s' "$name" | tr '[:upper:]' '[:lower:]')"
                if [[ "$name" == "all" ]]; then
                    VARIANTS=("${ALL_VARIANTS[@]}")
                elif [[ " ${ALL_VARIANTS[*]} " == *" $name "* ]]; then
                    VARIANTS+=("$name")
                else
                    echo "Versão desconhecida: $name" >&2
                    usage >&2
                    exit 2
                fi
            done
            shift 2
            ;;
        --dest) ICON_DIR="${2:?}" ; shift 2 ;;
        --source) SOURCE="${2:?}" ; shift 2 ;;
        -h|--help) usage; exit 0 ;;
        *) echo "Opção desconhecida: $1" >&2; usage >&2; exit 2 ;;
    esac
done

[[ ${#VARIANTS[@]} -gt 0 ]] || VARIANTS=("${ALL_VARIANTS[@]}")

for tool in tar python3; do
    command -v "$tool" >/dev/null 2>&1 || {
        echo "$tool não encontrado." >&2
        exit 1
    }
done

fetch_source() {
    if [[ -n "$SOURCE" ]]; then
        [[ -f "$SOURCE/src/index.theme" ]] || {
            echo "--source inválido: $SOURCE/src/index.theme não existe." >&2
            exit 1
        }
        printf '%s' "$SOURCE"
        return
    fi

    if [[ -f "$CACHE_DIR/src/index.theme" ]]; then
        printf '%s' "$CACHE_DIR"
        return
    fi

    printf '\n→ Baixando o Reversal para %s\n' "$CACHE_DIR" >&2
    mkdir -p "$CACHE_DIR"
    local tmp
    tmp="$(mktemp -d)"
    trap 'rm -rf "$tmp"' RETURN

    if command -v curl >/dev/null 2>&1; then
        curl -fsSL "$URL" -o "$tmp/reversal.tar.gz"
    elif command -v wget >/dev/null 2>&1; then
        wget -qO "$tmp/reversal.tar.gz" "$URL"
    else
        echo "Precisa de curl ou wget para baixar o Reversal." >&2
        exit 1
    fi

    tar -xzf "$tmp/reversal.tar.gz" -C "$tmp"
    local extracted
    extracted="$(find "$tmp" -maxdepth 1 -type d -name 'Reversal-icon-theme-*' | head -1)"
    [[ -n "$extracted" ]] || {
        echo "O pacote baixado não tem a pasta Reversal-icon-theme-*." >&2
        exit 1
    }

    rm -rf "${CACHE_DIR:?}"
    mv "$extracted" "$CACHE_DIR"
    printf '%s' "$CACHE_DIR"
}

# Tema base: tudo que o Reversal desenha, com as pastas amarelas do projeto.
build_base() {
    local base="$ICON_DIR/Reversal"

    step "Montando o tema base em $base"
    rm -rf "$base"
    mkdir -p "$base/status"

    cp "$SOURCE/src/index.theme" "$base/"
    cp -r "$SOURCE/src/actions" "$SOURCE/src/animations" "$SOURCE/src/apps" \
        "$SOURCE/src/categories" "$SOURCE/src/devices" "$SOURCE/src/emotes" \
        "$SOURCE/src/emblems" "$SOURCE/src/mimes" "$SOURCE/src/places" \
        "$SOURCE/src/preferences" "$base/"
    cp -r "$SOURCE/src/status/16" "$SOURCE/src/status/22" \
        "$SOURCE/src/status/24" "$SOURCE/src/status/32" \
        "$SOURCE/src/status/symbolic" "$base/status/"

    # A ISO do Zorin não usa as duas variantes de lixeira que o Reversal deixa
    # duplicadas (o tema claro troca os símbolos por sed no install original).
    rm -f "$base/places/scalable/user-trash-dark.svg" \
          "$base/places/scalable/user-trash-full-dark.svg"

    cp -r "$SOURCE/links/actions" "$SOURCE/links/apps" \
        "$SOURCE/links/categories" "$SOURCE/links/devices" \
        "$SOURCE/links/emotes" "$SOURCE/links/emblems" \
        "$SOURCE/links/mimes" "$SOURCE/links/places" \
        "$SOURCE/links/status" "$SOURCE/links/preferences" "$base/"

    # preferences/22 é o mesmo conteúdo de preferences/32 no projeto original.
    [[ -e "$base/preferences/22" ]] || ln -s 32 "$base/preferences/22"

    (
        cd "$base"
        for dir in actions animations apps categories devices emotes emblems \
                   mimes places preferences status; do
            ln -sfn "$dir" "$dir@2x"
        done
    )

    if command -v gtk-update-icon-cache >/dev/null 2>&1; then
        gtk-update-icon-cache -f -t "$base" >/dev/null 2>&1 ||
            warn "gtk-update-icon-cache falhou no tema base"
    fi
}

# Versão de cor: o resto do tema é reaproveitado por symlink, mas a pasta
# places é uma cópia real — cada versão tem as suas pastas na cor certa.
#
# A cópia real é obrigatória porque o repositório do Reversal só traz 25 pastas
# em colors/color-X (folder.svg, folder-documents.svg, folder-images.svg…).
# Antes, tudo o que não estava nessa lista (folder-git, folder-development,
# folder-library, a lixeira e os aliases default-folder-*) ficava apontando para
# o amarelo do tema base: o Nautilus mostrava pastas rosas e amarelas juntas.
build_variant() {
    local variant="$1"
    local dir="$ICON_DIR/Reversal-$variant"

    echo "   Reversal-$variant"
    rm -rf "$dir"
    mkdir -p "$dir/places"

    sed "s/^Name=Reversal$/Name=Reversal ($variant)/" \
        "$ICON_DIR/Reversal/index.theme" > "$dir/index.theme"

    for sub in actions animations apps categories devices emotes emblems \
               mimes preferences status; do
        ln -s "../Reversal/$sub" "$dir/$sub"
        ln -s "../Reversal/$sub" "$dir/$sub@2x"
    done

    # cp -a preserva os aliases (default-folder-*.svg -> folder-*.svg), que
    # continuam apontando para dentro da própria versão.
    cp -a "$ICON_DIR/Reversal/places/." "$dir/places/"

    ln -s "places" "$dir/places@2x"

    if [[ -d "$SOURCE/colors/color-$variant" ]]; then
        local file
        # As 25 artes oficiais da cor entram por cima das amarelas.
        for file in "$SOURCE/colors/color-$variant"/*.svg; do
            rm -f "$dir/places/scalable/$(basename "$file")"
            cp "$file" "$dir/places/scalable/"
        done

        # As demais artes de pasta só existem no amarelo: recolore todas com a
        # paleta da versão, em todos os tamanhos.
        python3 "$ROOT/scripts/recolor-reversal-places.py" \
            --color-dir "$SOURCE/colors/color-$variant" \
            "$dir/places/scalable" "$dir/places/16" "$dir/places/22" \
            "$dir/places/24" "$dir/places/symbolic"
    else
        warn "sem colors/color-$variant — Reversal-$variant fica igual ao padrão"
    fi

    if command -v gtk-update-icon-cache >/dev/null 2>&1; then
        gtk-update-icon-cache -f -t "$dir" >/dev/null 2>&1 ||
            warn "gtk-update-icon-cache falhou em Reversal-$variant"
    fi
}

SOURCE="$(fetch_source)"
mkdir -p "$ICON_DIR"

build_base

step "Montando as versões de cor em $ICON_DIR"
for variant in "${VARIANTS[@]}"; do
    [[ "$variant" == "default" ]] && continue
    build_variant "$variant"
done

step "Pronto"
echo "   $(find "$ICON_DIR" -maxdepth 1 -type d -name 'Reversal*' | wc -l) temas Reversal em $ICON_DIR"
echo "   escolha a versão em: gnome-extensions prefs zorin-taskbar@zorinos.com → Pad2PS"
