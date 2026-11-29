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

if command -v gnome-extensions >/dev/null 2>&1; then
    gnome-extensions enable "$UUID" >/dev/null 2>&1 || true
fi

# The running Shell only discovers new extensions after a restart, so enable the
# UUID through GSettings as well to make it active on the next login. As outras
# duas versões do dock (estável e Beta) saem da lista: as três são o mesmo dock e
# registram as mesmas classes GObject, então com duas habilitadas o Shell aborta
# esta com "Type name ... already registered". Elas continuam instaladas, só não
# rodam junto.
OTHERS="pad2ps-dock@rbtswift pad2ps-dock-beta@rbtswift"
if command -v gjs >/dev/null 2>&1; then
    gjs -c "const Gio = imports.gi.Gio; const s = new Gio.Settings({schema_id: 'org.gnome.shell'}); const others = '$OTHERS'.split(' '); const list = s.get_strv('enabled-extensions').filter(u => !others.includes(u)); if (!list.includes('$UUID')) list.push('$UUID'); s.set_strv('enabled-extensions', list);" >/dev/null 2>&1 || true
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
EOF
