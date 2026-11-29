#!/usr/bin/env bash
# Pad2PS Dock — local installer (unified Dash to Panel + ArcMenu extension)
set -euo pipefail

UUID="pad2ps-dock-beta@rbtswift"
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
# o domínio pad2ps-dock-beta ao diretório locale/ da extensão.
echo "→ Compilando traduções pt_BR"
mkdir -p "$ROOT/extension/locale/pt_BR/LC_MESSAGES"
msgfmt --check -o "$ROOT/extension/locale/pt_BR/LC_MESSAGES/pad2ps-dock-beta.mo" "$ROOT/po/pt_BR.po"

echo "→ Instalando Pad2PS Dock em $EXTENSION_DIR"
rm -rf "$EXTENSION_DIR"
mkdir -p "$EXTENSION_DIR"
cp -R "$ROOT/extension/." "$EXTENSION_DIR/"

for schema in org.gnome.shell.extensions.pad2ps-dock-beta \
              org.gnome.shell.extensions.pad2ps-dock-beta.panel \
              org.gnome.shell.extensions.pad2ps-dock-beta.menu \
              org.gnome.shell.extensions.pad2ps-dock-beta.modules; do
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
install -Dm644 "$ROOT/assets/pad2ps-dock-beta.svg" "$ICON_DIR/pad2ps-dock-beta.svg"
install -Dm644 "$ROOT/assets/pad2ps-dock-beta-symbolic.svg" "$ICON_DIR/pad2ps-dock-beta-symbolic.svg"
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
    gtk-update-icon-cache -f -t "$DATA_HOME/icons/hicolor" >/dev/null 2>&1 || true
fi

if command -v gnome-extensions >/dev/null 2>&1; then
    gnome-extensions enable "$UUID" >/dev/null 2>&1 || true
fi

# The running Shell only discovers new extensions after a restart, so enable the
# UUID through GSettings as well to make it active on the next login. A versão
# estável sai da lista: é o mesmo dock e registra as mesmas classes GObject, e
# com as duas habilitadas o Shell aborta a Beta com "Type name ... already
# registered". Ela continua instalada, só não roda junto.
if command -v gjs >/dev/null 2>&1; then
    gjs -c "const Gio = imports.gi.Gio; const s = new Gio.Settings({schema_id: 'org.gnome.shell'}); const list = s.get_strv('enabled-extensions').filter(u => u !== 'pad2ps-dock@rbtswift'); if (!list.includes('$UUID')) list.push('$UUID'); s.set_strv('enabled-extensions', list);" >/dev/null 2>&1 || true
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
  gnome-extensions prefs pad2ps-dock-beta@rbtswift

Se a barra não aparecer, confirme que a extensão está ativa:
  gnome-extensions enable pad2ps-dock-beta@rbtswift

A versão estável (pad2ps-dock@rbtswift) fica desabilitada enquanto a Beta estiver
habilitada: as duas são o mesmo dock e não podem rodar na mesma sessão.
EOF
