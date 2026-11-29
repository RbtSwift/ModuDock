#!/usr/bin/env bash
# Pad2PS Dock — local installer (unified Dash to Panel + ArcMenu extension)
set -euo pipefail

UUID="pad2ps-dock-beta-zorin@rbtswift"
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
EXTENSION_DIR="$DATA_HOME/gnome-shell/extensions/$UUID"
ICON_DIR="$DATA_HOME/icons/hicolor/scalable/apps"

for tool in glib-compile-schemas glib-compile-resources msgfmt; do
    if ! command -v "$tool" >/dev/null 2>&1; then
        echo "$tool não encontrado. Instale glib2-devel e gettext (Fedora) ou libglib2.0-bin e gettext (Debian)." >&2
        exit 1
    fi
done

SCHEMA_DIR="$ROOT/extension/schemas"
RES_DIR="$ROOT/extension/data"

# O schema precisa estar compilado ANTES da cópia: é o gschemas.compiled que o
# GNOME Shell e o ExtensionPreferences consultam.
echo "→ Compilando schemas em $SCHEMA_DIR"
rm -f "$SCHEMA_DIR/gschemas.compiled"
glib-compile-schemas --strict "$SCHEMA_DIR"

# O ArcMenu carrega seus ícones (incluindo a logo Pad2PS) deste GResource.
echo "→ Compilando recursos em $RES_DIR"
glib-compile-resources \
    --sourcedir="$RES_DIR" \
    --target="$RES_DIR/resources.gresource" \
    "$RES_DIR/resources.gresource.xml"

# O catálogo pt-BR precisa estar dentro da extensão: initTranslations() vincula
# o domínio pad2ps-dock-beta-zorin ao diretório locale/ da extensão.
echo "→ Compilando traduções pt_BR"
mkdir -p "$ROOT/extension/locale/pt_BR/LC_MESSAGES"
msgfmt --check -o "$ROOT/extension/locale/pt_BR/LC_MESSAGES/pad2ps-dock-beta-zorin.mo" "$ROOT/po/pt_BR.po"

echo "→ Instalando Pad2PS Dock em $EXTENSION_DIR"
rm -rf "$EXTENSION_DIR"
mkdir -p "$EXTENSION_DIR"
cp -R "$ROOT/extension/." "$EXTENSION_DIR/"

for schema in org.gnome.shell.extensions.pad2ps-dock-beta-zorin \
              org.gnome.shell.extensions.pad2ps-dock-beta-zorin.panel \
              org.gnome.shell.extensions.pad2ps-dock-beta-zorin.menu \
              org.gnome.shell.extensions.pad2ps-dock-beta-zorin.modules; do
    if ! gsettings --schemadir "$EXTENSION_DIR/schemas" list-keys "$schema" >/dev/null 2>&1; then
        echo "Falha: o schema $schema não foi encontrado em $EXTENSION_DIR/schemas." >&2
        exit 1
    fi
    echo "   schema ok: $schema ($(gsettings --schemadir "$EXTENSION_DIR/schemas" list-keys "$schema" | wc -l) chaves)"
done

if [[ ! -f "$EXTENSION_DIR/data/resources.gresource" ]]; then
    echo "Falha: data/resources.gresource não foi gerado." >&2
    exit 1
fi

echo "→ Instalando ícones em $ICON_DIR"
install -Dm644 "$ROOT/assets/pad2ps-dock-beta-zorin.svg" "$ICON_DIR/pad2ps-dock-beta-zorin.svg"
install -Dm644 "$ROOT/assets/pad2ps-dock-beta-zorin-symbolic.svg" "$ICON_DIR/pad2ps-dock-beta-zorin-symbolic.svg"
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
    gtk-update-icon-cache -f -t "$DATA_HOME/icons/hicolor" >/dev/null 2>&1 || true
fi

# ------------------------------------------------ aparência do Zorin OS 18
# Os temas vêm do pacote zorin-desktop-themes (GPL-2+, © Zorin OS Technologies)
# e os ícones do zorin-icon-themes (CC-BY-SA-4.0, © Sam Hewitt), copiados da ISO
# oficial para zorin/ neste repositório. Sem eles a barra, os popups e os ícones
# ficam com o tema do sistema, e este canal não se parece com o Zorin.
THEME_NAME="${PAD2PS_THEME_NAME:-ZorinBlue-Light}"
USER_THEME_UUID='user-theme@gnome-shell-extensions.gcampax.github.com'

apply_setting() {
    local schema="$1" key="$2" value="$3"
    if gsettings list-schemas 2>/dev/null | grep -qx "$schema"; then
        gsettings set "$schema" "$key" "$value" >/dev/null 2>&1 || true
    fi
}

if [[ "${PAD2PS_SKIP_THEME:-0}" == 1 ]]; then
    echo "→ Aparência do Zorin ignorada (PAD2PS_SKIP_THEME=1)"
    USER_THEME_UUID=''
else
    echo "→ Instalando temas, ícones e fontes do Zorin em $DATA_HOME"
    mkdir -p "$DATA_HOME/themes" "$DATA_HOME/icons" "$DATA_HOME/fonts"
    cp -a "$ROOT/zorin/themes/." "$DATA_HOME/themes/"
    cp -a "$ROOT/zorin/icons/." "$DATA_HOME/icons/"
    cp -a "$ROOT/zorin/fonts/." "$DATA_HOME/fonts/"
    if command -v fc-cache >/dev/null 2>&1; then
        fc-cache -f "$DATA_HOME/fonts" >/dev/null 2>&1 || true
    fi

    # Os mesmos valores que o Zorin OS aplica por padrão (zorin-desktop-session).
    apply_setting org.gnome.desktop.interface gtk-theme "'$THEME_NAME'"
    apply_setting org.gnome.desktop.interface icon-theme "'$THEME_NAME'"
    apply_setting org.gnome.desktop.interface cursor-theme "'Adwaita'"
    apply_setting org.gnome.desktop.interface font-name "'Inter 10'"
    apply_setting org.gnome.desktop.interface document-font-name "'Sans 10'"
    apply_setting org.gnome.desktop.interface monospace-font-name "'JetBrains Mono 10'"
    apply_setting org.gnome.desktop.interface color-scheme "'default'"
    apply_setting org.gnome.desktop.wm.preferences titlebar-font "'Inter Bold 10'"
    apply_setting org.gnome.desktop.wm.preferences button-layout "'appmenu:minimize,maximize,close'"

    # O tema do Shell (barra, popups, visão geral) só entra pela extensão User
    # Themes: ela lê ~/.local/share/themes/<nome>/gnome-shell/gnome-shell.css.
    if gsettings list-schemas 2>/dev/null | grep -qx 'org.gnome.shell.extensions.user-theme'; then
        apply_setting org.gnome.shell.extensions.user-theme name "'$THEME_NAME'"
        echo "   tema do Shell: $THEME_NAME"
    else
        USER_THEME_UUID=''
        echo "   aviso: extensão User Themes ausente — a barra fica com o tema do sistema." >&2
    fi
fi

# --------------------------------------------- menu oficial do Zorin OS 18
# O menu que aparece no Zorin (categorias, "Todos os aplicativos", busca,
# locais e botões de sessão) é uma extensão separada: zorin-menu@zorinos.com.
# O código é o do pacote oficial, copiado da ISO para zorin/extensions/ e
# ensinado a reconhecer este dock como barra (constants.js/utils.js).
MENU_UUID='zorin-menu@zorinos.com'
LAMP_UUID='zorin-magic-lamp-effect@zorinos.com'

install_bundled_extension() {
    local uuid="$1"
    local src="$ROOT/zorin/extensions/$uuid"
    local dest="$DATA_HOME/gnome-shell/extensions/$uuid"

    [[ -d "$src" ]] || return 0

    echo "→ Instalando extensão do Zorin: $uuid"
    rm -rf "$dest"
    mkdir -p "$dest"
    cp -R "$src/." "$dest/"

    if [[ -d "$dest/schemas" && -n "$(ls -A "$dest/schemas")" ]]; then
        glib-compile-schemas --strict "$dest/schemas"
    fi
}

install_bundled_extension "$MENU_UUID"
install_bundled_extension "$LAMP_UUID"

# Tradução do menu (domínio "zorinmenu"), a mesma .mo do Zorin OS.
MENU_MO="$ROOT/zorin/extensions/$MENU_UUID/locale/pt_BR/LC_MESSAGES/zorinmenu.mo"
if [[ -f "$MENU_MO" ]]; then
    install -Dm644 "$MENU_MO" "$DATA_HOME/locale/pt_BR/LC_MESSAGES/zorinmenu.mo"
fi

# Layout "Todos os aplicativos" e o logo do Zorin no botão — os padrões do
# Zorin OS 18 (50_zorin-desktop-session.gschema.override).
if [[ -f "$DATA_HOME/gnome-shell/extensions/$MENU_UUID/schemas/gschemas.compiled" ]]; then
    gsettings --schemadir "$DATA_HOME/gnome-shell/extensions/$MENU_UUID/schemas" \
        set org.gnome.shell.extensions.zorin-menu layout "'ALL'" >/dev/null 2>&1 || true
    gsettings --schemadir "$DATA_HOME/gnome-shell/extensions/$MENU_UUID/schemas" \
        set org.gnome.shell.extensions.zorin-menu logo-icon true >/dev/null 2>&1 || true
fi

if command -v gnome-extensions >/dev/null 2>&1; then
    gnome-extensions enable "$UUID" >/dev/null 2>&1 || true
    gnome-extensions enable "$MENU_UUID" >/dev/null 2>&1 || true
fi

# The running Shell only discovers new extensions after a restart, so enable the
# UUID through GSettings as well to make it active on the next login. As outras
# duas versões do dock (estável e Beta) saem da lista: as três são o mesmo dock e
# registram as mesmas classes GObject, então com duas habilitadas o Shell aborta
# esta com "Type name ... already registered". Elas continuam instaladas, só não
# rodam junto.
OTHERS="pad2ps-dock@rbtswift pad2ps-dock-beta@rbtswift"
if command -v gjs >/dev/null 2>&1; then
    gjs -c "const Gio = imports.gi.Gio; const s = new Gio.Settings({schema_id: 'org.gnome.shell'}); const others = '$OTHERS'.split(' '); const list = s.get_strv('enabled-extensions').filter(u => !others.includes(u)); for (const uuid of ['$UUID', '$MENU_UUID', '${USER_THEME_UUID:-}']) if (uuid && !list.includes(uuid)) list.push(uuid); s.set_strv('enabled-extensions', list);" >/dev/null 2>&1 || true
fi

VERSION_NAME="$(python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['version-name'])" "$ROOT/extension/metadata.json")"
SCHEMA_VERSION="$(python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['version'])" "$ROOT/extension/metadata.json")"

echo
echo "Versão instalada: $VERSION_NAME (schema $SCHEMA_VERSION)"

cat <<'EOF'

Pad2PS Dock instalado (Dash to Panel + ArcMenu unificados).

Wayland: saia da sessão e entre novamente (log out / log in), pois o GNOME Shell
não recarrega extensões em tempo de execução.
X11: pressione Alt+F2, digite "r" e Enter para reiniciar o Shell.

Depois abra as preferências com:
  gnome-extensions prefs pad2ps-dock-beta-zorin@rbtswift

Se a barra não aparecer, confirme que a extensão está ativa:
  gnome-extensions enable pad2ps-dock-beta-zorin@rbtswift

A versão estável (pad2ps-dock@rbtswift) e a Beta (pad2ps-dock-beta@rbtswift) ficam
desabilitadas enquanto esta Beta Zorin estiver habilitada: as três são o mesmo dock
e registram os mesmos tipos GObject, então não podem rodar na mesma sessão.

Aparência: tema, ícones e fontes do Zorin OS foram instalados em ~/.local/share e
aplicados. PAD2PS_SKIP_THEME=1 instala só a extensão, sem tocar no tema.

Menu do Zorin: a extensão zorin-menu@zorinos.com foi instalada junto (é o menu
oficial do Zorin OS 18) e se encaixa nesta barra como se fosse o zorin-taskbar.
As preferências agora têm a página "Aparência do Zorin" com Layout, Tema,
Efeitos, Área de trabalho, Janelas, Interface e Fontes — as mesmas sete seções do
app do Zorin.
EOF
