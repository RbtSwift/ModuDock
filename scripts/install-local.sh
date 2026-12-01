#!/usr/bin/env bash
# ModuDock — barra de tarefas e menu de aplicativos do Zorin OS 18.
#
# Padrão: instala e habilita SOMENTE
#   • zorin-taskbar@zorinos.com — UMA extensão, com a barra de tarefas e o menu
#     de aplicativos do Zorin juntos (extension/, montada por
#     scripts/build-extension.py a partir das duas cópias da ISO)
# e os dois schemas que ela usa, mais três chaves para a barra e o menu
# ficarem como no Zorin (layout do menu, margem e raio da barra).
#
# Nada de tema, ícones, fontes, papel de parede, sons, atalhos ou preferências
# de mouse/touchpad é tocado: o resto do desktop continua como está.
#
# Opcional:
#   --appearance  instala também os 16 temas, os 17 temas de ícones, as fontes
#                 Inter/JetBrains Mono, os wallpapers, o tema de sons e o app
#                 Zorin Appearance (para escolher tema e layout). Não aplica
#                 nada disso sozinho.
#   --full        o desktop completo do Zorin: as 16 extensões e os padrões de
#                 gsettings da ISO (tema, fontes, atalhos, wallpaper...).
#   --no-settings não escreve nenhuma chave de gsettings; só copia arquivos.
#
# Tudo sai da ISO oficial (Zorin-OS-18.1-Core-64-bit.iso), copiado em zorin/.
# Nada é escrito fora do prefixo do usuário (~/.local) e as chaves alteradas são
# salvas em ~/.config/modudock/ para o uninstall-local.sh devolver.
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
BIN_HOME="${XDG_BIN_HOME:-$HOME/.local/bin}"
CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}"

# Rebranding: o backup do nome anterior vira o do ModuDock com o mesmo conteúdo.
if [[ ! -d "$CONFIG_HOME/modudock" && -d "$CONFIG_HOME/pad2ps-zorin" ]]; then
    cp -a "$CONFIG_HOME/pad2ps-zorin" "$CONFIG_HOME/modudock"
fi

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

MODE="bar"
APPLY_SETTINGS=1
WITH_ICONS=0

usage() {
    cat <<EOF
Uso: $(basename "$0") [--bar|--appearance|--full] [--icons] [--no-settings]

  (padrão)        barra de tarefas + menu de aplicativos do Zorin, numa
                  extensão só
  --appearance    o acima + temas, ícones, fontes, wallpapers, sons e o app
                  Zorin Appearance (sem aplicar tema nenhum)
  --full          o desktop inteiro do Zorin: as demais extensões da ISO +
                  os padrões de gsettings
  --icons         instala também o tema Reversal (ícones e pastas) em
                  \$XDG_DATA_HOME/icons, nas 12 cores de pasta; nada é
                  aplicado — a escolha fica na página "ModuDock" das preferências
  --no-settings   copia arquivos mas não escreve em gsettings

Instala em \$XDG_DATA_HOME (padrão ~/.local/share). Depois de instalar, saia e
entre na sessão: o GNOME Shell só carrega extensões na inicialização.
EOF
}

for arg in "$@"; do
    case "$arg" in
        --bar) MODE="bar" ;;
        --appearance) MODE="appearance" ;;
        --full) MODE="full" ;;
        --icons) WITH_ICONS=1 ;;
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

SHELL_MAJOR=""
if command -v gnome-shell >/dev/null 2>&1; then
    SHELL_MAJOR="$(gnome-shell --version 2>/dev/null | grep -oE '[0-9]+' | head -1 || true)"
fi
SHELL_MAJOR="${SHELL_MAJOR:-0}"

# ---------------------------------------------------------------- schemas
# Só os schemas do que vai ser instalado: a barra e o menu usam os seus, e o app
# Aparência precisa também do user-theme (tema do Shell) e do dele próprio.
# O schema dos Módulos Extras não vem da ISO: é do ModuDock e vive em modules/.
MODULES_SCHEMA="$ROOT/modules/schemas/org.gnome.shell.extensions.zorin-modules.gschema.xml"
# O schema do menu sai do build, não da cópia da ISO: o builder acrescenta o
# layout Windows 11 (WIN11) ao enum de layouts.
MENU_SCHEMA="$ROOT/extension/schemas/org.gnome.shell.extensions.zorin-menu.gschema.xml"
[[ -f "$MENU_SCHEMA" ]] || MENU_SCHEMA="$ROOT/zorin/schemas/org.gnome.shell.extensions.zorin-menu.gschema.xml"
if [[ "$MODE" == "full" ]]; then
    # O schema do menu entra por último para valer o do build (com o WIN11).
    SCHEMA_FILES=("$ROOT"/zorin/schemas/*.gschema.xml "$MODULES_SCHEMA" "$MENU_SCHEMA")
elif [[ "$MODE" == "appearance" ]]; then
    SCHEMA_FILES=(
        "$ROOT/zorin/schemas/org.gnome.shell.extensions.zorin-taskbar.gschema.xml"
        "$MENU_SCHEMA"
        "$ROOT/zorin/schemas/org.gnome.shell.extensions.user-theme.gschema.xml"
        "$ROOT/zorin/schemas/com.zorin.desktop.appearance.gschema.xml"
        "$MODULES_SCHEMA"
    )
else
    SCHEMA_FILES=(
        "$ROOT/zorin/schemas/org.gnome.shell.extensions.zorin-taskbar.gschema.xml"
        "$MENU_SCHEMA"
        "$MODULES_SCHEMA"
    )
fi

step "Instalando schemas em $SCHEMA_DIR"
mkdir -p "$SCHEMA_DIR"
cp -f "${SCHEMA_FILES[@]}" "$SCHEMA_DIR/"
glib-compile-schemas --strict "$SCHEMA_DIR"
echo "   $(ls -1 "$SCHEMA_DIR"/*.gschema.xml | wc -l) schemas no diretório do usuário"

# ------------------------------------------------------------- extensões
# Barra e menu são UMA extensão (extension/, uuid zorin-taskbar@zorinos.com).
# As cópias em zorin/extensions/ são só a matéria-prima do build.
MERGED="zorin-taskbar@zorinos.com"
if [[ ! -f "$ROOT/extension/metadata.json" ]]; then
    echo "extension/ não existe: rode python3 scripts/build-extension.py" >&2
    exit 1
fi

if [[ "$MODE" == "full" ]]; then
    mapfile -t WANT_EXTENSIONS < <(
        ls -1 "$ROOT/zorin/extensions" |
            grep -vE '^zorin-(taskbar|menu)@zorinos\.com$'
    )
    WANT_EXTENSIONS=("$MERGED" "${WANT_EXTENSIONS[@]}")
elif [[ "$MODE" == "appearance" ]]; then
    WANT_EXTENSIONS=(
        "$MERGED"
        user-theme@gnome-shell-extensions.gcampax.github.com
    )
else
    WANT_EXTENSIONS=("$MERGED")
fi

step "Instalando extensões em $EXT_DIR"
mkdir -p "$EXT_DIR"
# Instalações antigas traziam o menu como extensão separada: com a barra
# entregando o menu, a cópia separada abriria um segundo botão no painel.
rm -rf "${EXT_DIR:?}/zorin-menu@zorinos.com"
for uuid in "${WANT_EXTENSIONS[@]}"; do
    if [[ "$uuid" == "$MERGED" ]]; then
        src="$ROOT/extension"
    else
        src="$ROOT/zorin/extensions/$uuid"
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
if [[ "$SHELL_MAJOR" != "0" ]]; then
    step "Liberando a versão $SHELL_MAJOR do Shell na cópia instalada"
    RELEASED="$(python3 - "$EXT_DIR" "$SHELL_MAJOR" "${WANT_EXTENSIONS[@]}" <<'PY'
import json, pathlib, sys

ext_dir = pathlib.Path(sys.argv[1])
major = sys.argv[2].strip()
released = []

for uuid in sys.argv[3:]:
    meta_path = ext_dir / uuid / "metadata.json"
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
    released.append(uuid)

print(" ".join(released))
PY
)"
    if [[ -n "$RELEASED" ]]; then
        for uuid in $RELEASED; do echo "   $uuid agora aceita $SHELL_MAJOR"; done
    else
        echo "   nada a liberar"
    fi
fi

# --------------------------------------------------- opcional: aparência
if [[ "$MODE" != "bar" ]]; then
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

    for icon_theme in "$ICON_DIR"/Zorin*; do
        [[ -f "$icon_theme/index.theme" ]] || continue
        if command -v gtk-update-icon-cache >/dev/null 2>&1; then
            gtk-update-icon-cache -f -t "$icon_theme" >/dev/null 2>&1 || true
        fi
    done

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
    # O .desktop da ISO chama "zorin-appearance" pelo PATH; aqui ele é instalado
    # em ~/.local/bin, que o lançador do GNOME não tem no PATH.
    sed -E "s|^Exec=.*|Exec=$BIN_HOME/zorin-appearance|" \
        "$ROOT/zorin/appearance/zorin-appearance.desktop" \
        > "$DESKTOP_DIR/zorin-appearance.desktop"
    if command -v update-desktop-database >/dev/null 2>&1; then
        update-desktop-database "$DESKTOP_DIR" >/dev/null 2>&1 || true
    fi
    echo "   app + launcher + atalho + $(find "$LOCALE_DIR" -name 'zorin-appearance.mo' | wc -l) traduções"
fi

# ------------------------------------------------------ ícones do Reversal
# Opcional e nunca aplicado sozinho: preferências → ModuDock → "Usar o Reversal".
if [[ "$WITH_ICONS" -eq 1 ]]; then
    step "Instalando o tema Reversal (ícones e pastas) em $ICON_DIR"
    bash "$ROOT/scripts/install-reversal.sh" --dest "$ICON_DIR"
fi

# ---------------------------------------------------------- gsettings
if [[ "$APPLY_SETTINGS" -eq 1 ]]; then
    if [[ "$MODE" == "full" ]]; then
        step "Aplicando os padrões do Zorin OS 18 (com backup)"
        python3 "$ROOT/scripts/zorin-settings.py" apply --mode full
    else
        step "Ajustando barra e menu (com backup)"
        python3 "$ROOT/scripts/zorin-settings.py" apply --mode bar
    fi

    step "Habilitando as extensões"
    python3 "$ROOT/scripts/zorin-extensions.py" enable --mode "$MODE"
else
    warn "--no-settings: gsettings intocado; habilite as extensões à mão."
fi

if [[ "$MODE" == "bar" ]]; then
    cat <<EOF

Pronto: barra de tarefas + menu de aplicativos do Zorin, numa extensão só.
O resto do desktop não foi alterado (tema, ícones, fontes, wallpaper, atalhos).

Saia da sessão e entre de novo (Wayland) ou use Alt+F2, "r", Enter (X11):
o GNOME Shell só carrega extensões na inicialização.

  • painel:  clique no logo à esquerda abre o menu com as 7 categorias
  • ajustes: clique com o botão direito na barra, ou
             gnome-extensions prefs zorin-taskbar@zorinos.com

Backups desta instalação: $CONFIG_HOME/modudock/
Desfazer tudo:            bash scripts/uninstall-local.sh
EOF
else
    cat <<EOF

Pronto. Instalado em $DATA_HOME (modo $MODE).

Saia da sessão e entre de novo (Wayland) ou use Alt+F2, "r", Enter (X11).

  • barra e menu:          zorin-taskbar@zorinos.com (barra + menu juntos)
  • temas e layouts:       "Zorin Appearance" no menu de aplicativos
                           (ou $BIN_HOME/zorin-appearance)

Backups desta instalação: $CONFIG_HOME/modudock/
Desfazer tudo:            bash scripts/uninstall-local.sh
EOF
fi
