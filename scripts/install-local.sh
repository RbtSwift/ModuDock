#!/usr/bin/env bash
# Pad2PS Dock Beta Zorin — instala o desktop do Zorin OS 18.1 nesta sessão.
#
# Tudo o que este script instala saiu da ISO oficial
# (Zorin-OS-18.1-Core-64-bit.iso) e está copiado em zorin/ neste repositório:
# as 16 extensões do GNOME Shell, o app Aparência (zorin-appearance 5.3) com os
# quatro layouts pré-criados, os 17 schemas, os 16 temas, os 16 temas de ícones,
# as fontes Inter e JetBrains Mono, os wallpapers e o tema de sons. Não existe
# código próprio de barra, menu ou aparência neste canal.
#
# Nada é escrito fora do prefixo do usuário (~/.local) e nada é aplicado sem
# backup: as chaves de gsettings e as listas de extensões são salvas antes em
# ~/.config/pad2ps-zorin/ e restauradas pelo uninstall-local.sh.
#
# Uso:
#   scripts/install-local.sh            # instala tudo e aplica o padrão do Zorin
#   scripts/install-local.sh --lite     # sem ícones na área de trabalho nem tiling
#   scripts/install-local.sh --no-settings  # só os arquivos, sem mexer em gsettings
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
BIN_HOME="${XDG_BIN_HOME:-$HOME/.local/bin}"
CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}"

EXT_DIR="$DATA_HOME/gnome-shell/extensions"
SCHEMA_DIR="$DATA_HOME/glib-2.0/schemas"
THEME_DIR="$DATA_HOME/themes"
ICON_DIR="$DATA_HOME/icons"
FONT_DIR="$DATA_HOME/fonts"
BG_DIR="$DATA_HOME/backgrounds"
SOUND_DIR="$DATA_HOME/sounds"
APP_DIR="$DATA_HOME/zorin-appearance"
LOCALE_DIR="$DATA_HOME/locale"
DESKTOP_DIR="$DATA_HOME/applications"

MODE="default"
APPLY_SETTINGS=1

usage() {
    cat <<EOF
Uso: $(basename "$0") [--lite|--full] [--no-settings]

  --lite          não instala/habilita zorin-desktop-icons e zorin-tiling-shell
  --full          instala e habilita a lista completa do Zorin (padrão)
  --no-settings   copia os arquivos mas não altera nenhuma chave de gsettings

Instala em \$XDG_DATA_HOME (padrão ~/.local/share) e \$XDG_BIN_HOME
(padrão ~/.local/bin). Depois de instalar, saia e entre na sessão para o
GNOME Shell carregar as extensões.
EOF
}

for arg in "$@"; do
    case "$arg" in
        --lite) MODE="lite" ;;
        --full) MODE="full" ;;
        --no-settings) APPLY_SETTINGS=0 ;;
        -h|--help) usage; exit 0 ;;
        *) echo "Opção desconhecida: $arg" >&2; usage >&2; exit 2 ;;
    esac
done

step() { printf '\n→ %s\n' "$*"; }
warn() { printf '   aviso: %s\n' "$*" >&2; }

for tool in glib-compile-schemas python3; do
    command -v "$tool" >/dev/null 2>&1 || {
        echo "$tool não encontrado. Instale glib2 e python3." >&2
        exit 1
    }
done
command -v gsettings >/dev/null 2>&1 || warn "gsettings não encontrado: os padrões do Zorin não serão aplicados."

SHELL_MAJOR=""
if command -v gnome-shell >/dev/null 2>&1; then
    SHELL_MAJOR="$(gnome-shell --version 2>/dev/null | grep -oE '[0-9]+' | head -1 || true)"
fi
SHELL_MAJOR="${SHELL_MAJOR:-0}"

# ---------------------------------------------------------------- schemas
# As extensões do Zorin declaram os schemas em /usr/share/glib-2.0/schemas, não
# dentro do diretório da extensão. Por isso eles vão para o diretório do usuário
# antes das extensões: o Gio.Settings.new() da taskbar e do menu precisa achar
# o schema no source padrão.
step "Instalando schemas em $SCHEMA_DIR"
mkdir -p "$SCHEMA_DIR"
cp -f "$ROOT"/zorin/schemas/*.gschema.xml "$SCHEMA_DIR/"
glib-compile-schemas --strict "$SCHEMA_DIR"
echo "   $(ls "$SCHEMA_DIR"/*.gschema.xml | wc -l) schemas compilados"

# ------------------------------------------------------------- extensões
step "Instalando extensões em $EXT_DIR"
mkdir -p "$EXT_DIR"
SKIPPED_EXTENSIONS=()
if [[ "$MODE" == "lite" ]]; then
    SKIPPED_EXTENSIONS=(zorin-desktop-icons@zorinos.com zorin-tiling-shell@zorinos.com)
fi

is_skipped() {
    local uuid="$1" skip
    for skip in ${SKIPPED_EXTENSIONS[@]+"${SKIPPED_EXTENSIONS[@]}"}; do
        [[ "$uuid" == "$skip" ]] && return 0
    done
    return 1
}

for src in "$ROOT"/zorin/extensions/*/; do
    uuid="$(basename "$src")"
    if is_skipped "$uuid"; then
        echo "   pulada (--lite): $uuid"
        continue
    fi
    rm -rf "${EXT_DIR:?}/$uuid"
    mkdir -p "$EXT_DIR/$uuid"
    cp -a "$src/." "$EXT_DIR/$uuid/"
    if [[ -d "$EXT_DIR/$uuid/schemas" ]]; then
        glib-compile-schemas --strict "$EXT_DIR/$uuid/schemas" >/dev/null 2>&1 ||
            warn "schema interno de $uuid não compilou"
    fi
    echo "   $uuid"
done

# O Zorin OS 18 é GNOME 46. Este GNOME Shell pode ser mais novo, e o GNOME
# recusa carregar extensão cujo metadata não lista a versão em execução. Em vez
# de editar a cópia do repositório (que é fiel à ISO), liberamos a versão só na
# cópia instalada e deixamos registrado o que foi liberado.
step "Liberando a versão $SHELL_MAJOR do Shell na cópia instalada"
RELEASED="$(python3 - "$EXT_DIR" "$SHELL_MAJOR" <<'PY'
import json, pathlib, sys

ext_dir = pathlib.Path(sys.argv[1])
major = sys.argv[2].strip()
released = []
if not major or major == "0":
    print("")
    raise SystemExit

for meta_path in sorted(ext_dir.glob("*/metadata.json")):
    try:
        meta = json.loads(meta_path.read_text())
    except (OSError, json.JSONDecodeError):
        continue
    versions = [str(v) for v in meta.get("shell-version", [])]
    if major in versions:
        continue
    highest = max((int(v) for v in versions if str(v).isdigit()), default=0)
    if int(major) <= highest:
        continue
    versions.append(major)
    meta["shell-version"] = versions
    meta_path.write_text(json.dumps(meta, indent=2, ensure_ascii=False) + "\n")
    released.append(meta_path.parent.name)
print(" ".join(released))
PY
)"
if [[ -n "$RELEASED" ]]; then
    for uuid in $RELEASED; do echo "   $uuid agora aceita $SHELL_MAJOR"; done
else
    echo "   nada a liberar"
fi

# ------------------------------------------------- temas, ícones e fontes
step "Instalando temas em $THEME_DIR"
mkdir -p "$THEME_DIR"
for src in "$ROOT"/zorin/themes/*/; do
    name="$(basename "$src")"
    rm -rf "${THEME_DIR:?}/$name"
    cp -a "$src" "$THEME_DIR/"
done
echo "   $(ls -1 "$THEME_DIR" | grep -c '^Zorin' || true) temas Zorin"

step "Instalando ícones em $ICON_DIR"
mkdir -p "$ICON_DIR"
for src in "$ROOT"/zorin/icons/*/; do
    name="$(basename "$src")"
    rm -rf "${ICON_DIR:?}/$name"
    cp -a "$src" "$ICON_DIR/"
done
echo "   $(ls -1 "$ICON_DIR" | grep -c '^Zorin' || true) temas de ícones Zorin"

step "Instalando fontes em $FONT_DIR"
mkdir -p "$FONT_DIR"
for src in "$ROOT"/zorin/fonts/*/; do
    name="$(basename "$src")"
    rm -rf "${FONT_DIR:?}/$name"
    cp -a "$src" "$FONT_DIR/"
done
if command -v fc-cache >/dev/null 2>&1; then
    fc-cache -f "$FONT_DIR" >/dev/null 2>&1 || warn "fc-cache falhou"
fi
echo "   $(find "$FONT_DIR" -name '*.ttf' | wc -l) fontes"

step "Instalando wallpapers em $BG_DIR"
mkdir -p "$BG_DIR"
cp -f "$ROOT"/zorin/wallpapers/* "$BG_DIR/"

step "Instalando o tema de sons em $SOUND_DIR/zorin"
mkdir -p "$SOUND_DIR"
rm -rf "${SOUND_DIR:?}/zorin"
cp -a "$ROOT/zorin/sounds/zorin" "$SOUND_DIR/zorin"

for icon_theme in "$ICON_DIR"/Zorin* "$ICON_DIR/zorin-appearance" ; do
    [[ -f "$icon_theme/index.theme" ]] || continue
    command -v gtk-update-icon-cache >/dev/null 2>&1 &&
        gtk-update-icon-cache -f -t "$icon_theme" >/dev/null 2>&1 || true
done
command -v gtk-update-icon-cache >/dev/null 2>&1 &&
    gtk-update-icon-cache -f -t "$ICON_DIR/hicolor" >/dev/null 2>&1 || true

# -------------------------------------------------- Zorin Appearance (app)
step "Instalando o Zorin Appearance em $APP_DIR"
rm -rf "$APP_DIR"
mkdir -p "$APP_DIR/python" "$APP_DIR/data"
cp -a "$ROOT/zorin/appearance/zorin_appearance" "$APP_DIR/python/"
cp -a "$ROOT/zorin/appearance/data/." "$APP_DIR/data/"
mkdir -p "$LOCALE_DIR"
cp -a "$ROOT/zorin/locale/." "$LOCALE_DIR/"
install -Dm755 "$ROOT/zorin/appearance/zorin-appearance" "$BIN_HOME/zorin-appearance"
cp -a "$ROOT/zorin/appearance/hicolor/." "$ICON_DIR/hicolor/" 2>/dev/null || true

mkdir -p "$DESKTOP_DIR"
# O .desktop da ISO chama "zorin-appearance" pelo PATH; aqui ele é instalado em
# ~/.local/bin, que o shell gráfico normalmente não tem no PATH, então a cópia
# instalada leva o caminho absoluto.
sed -E "s|^Exec=.*|Exec=$BIN_HOME/zorin-appearance|" \
    "$ROOT/zorin/appearance/zorin-appearance.desktop" \
    > "$DESKTOP_DIR/zorin-appearance.desktop"
command -v update-desktop-database >/dev/null 2>&1 &&
    update-desktop-database "$DESKTOP_DIR" >/dev/null 2>&1 || true
echo "   app + launcher + atalho + $(ls "$LOCALE_DIR" | wc -l) traduções"

# ------------------------------------------------------- gsettings do Zorin
if [[ "$APPLY_SETTINGS" -eq 1 ]]; then
    step "Aplicando os padrões do Zorin OS 18 (com backup)"
    python3 "$ROOT/scripts/zorin-settings.py" apply

    step "Habilitando as extensões do Zorin"
    if [[ "$MODE" == "lite" ]]; then
        python3 "$ROOT/scripts/zorin-extensions.py" enable --lite
    else
        python3 "$ROOT/scripts/zorin-extensions.py" enable
    fi
else
    warn "--no-settings: gsettings intocado; habilite as extensões à mão."
fi

cat <<EOF

Pronto. O Zorin OS 18 está instalado em $DATA_HOME.

Saia da sessão e entre de novo (Wayland) ou use Alt+F2, "r", Enter (X11):
o GNOME Shell só carrega extensões na inicialização.

Depois disso:
  • barra, menu e ícones:       extensões zorin-taskbar / zorin-menu
  • temas e os 4 layouts:       "Zorin Appearance" no menu de aplicativos
                                (ou $BIN_HOME/zorin-appearance)

Backups desta instalação: $CONFIG_HOME/pad2ps-zorin/
Desfazer tudo:            bash scripts/uninstall-local.sh
EOF
