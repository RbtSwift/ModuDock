#!/usr/bin/env bash
# Pad2PS Dock — local uninstaller
set -euo pipefail

UUID="pad2ps-dock-beta-zorin@rbtswift"
DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
EXTENSION_DIR="$DATA_HOME/gnome-shell/extensions/$UUID"

if command -v gnome-extensions >/dev/null 2>&1; then
    gnome-extensions disable "$UUID" >/dev/null 2>&1 || true
fi

rm -rf "$EXTENSION_DIR"
rm -f "$DATA_HOME/icons/hicolor/scalable/apps/pad2ps-dock-beta-zorin.svg"
rm -f "$DATA_HOME/icons/hicolor/scalable/apps/pad2ps-dock-beta-zorin-symbolic.svg"

if command -v gtk-update-icon-cache >/dev/null 2>&1; then
    gtk-update-icon-cache -f -t "$DATA_HOME/icons/hicolor" >/dev/null 2>&1 || true
fi

reset_setting() {
    if command -v gsettings >/dev/null 2>&1; then
        gsettings reset "org.gnome.shell.extensions.pad2ps-dock-beta-zorin" "$1" >/dev/null 2>&1 || true
    fi
}

echo "Pad2PS Dock removido. Saia e entre na sessão novamente para concluir."
