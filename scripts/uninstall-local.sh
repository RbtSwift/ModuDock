#!/usr/bin/env bash
# ModuDock — desfaz o install-local.sh.
#
# Remove só o que o instalador criou (extensões do Zorin, temas, ícones, fontes,
# wallpapers, sons, app Aparência, launcher e atalho) e devolve as chaves de
# gsettings e as listas de extensões salvas em ~/.config/modudock/.
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
BIN_HOME="${XDG_BIN_HOME:-$HOME/.local/bin}"
CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}"

EXT_DIR="$DATA_HOME/gnome-shell/extensions"
THEME_DIR="$DATA_HOME/themes"
ICON_DIR="$DATA_HOME/icons"
FONT_DIR="$DATA_HOME/fonts"
BG_DIR="$DATA_HOME/backgrounds"
SOUND_DIR="$DATA_HOME/sounds"
APP_DIR="$DATA_HOME/zorin-appearance"
DESKTOP_DIR="$DATA_HOME/applications"

step() { printf '\n→ %s\n' "$*"; }

step "Restaurando gsettings e listas de extensões"
if [[ -f "$CONFIG_HOME/modudock/gsettings.json" || -f "$CONFIG_HOME/pad2ps-zorin/gsettings.json" ]]; then
    python3 "$ROOT/scripts/zorin-settings.py" restore
else
    echo "   sem backup de gsettings"
fi
if [[ -f "$CONFIG_HOME/modudock/extensions.json" || -f "$CONFIG_HOME/pad2ps-zorin/extensions.json" ]]; then
    python3 "$ROOT/scripts/zorin-extensions.py" restore
else
    echo "   sem backup de extensões"
fi

step "Removendo extensões do Zorin"
if [[ -d "$EXT_DIR" ]]; then
    # Só os diretórios que existem em zorin/extensions/: nada de extensão
    # de terceiros é tocado.
    for src in "$ROOT"/zorin/extensions/*/; do
        uuid="$(basename "$src")"
        if [[ -d "$EXT_DIR/$uuid" ]]; then
            rm -rf "${EXT_DIR:?}/$uuid"
            echo "   $uuid"
        fi
    done
fi

step "Removendo temas, ícones, fontes, wallpapers e sons do Zorin"
for src in "$ROOT"/zorin/themes/*/; do
    rm -rf "${THEME_DIR:?}/$(basename "$src")"
done
for src in "$ROOT"/zorin/icons/*/; do
    rm -rf "${ICON_DIR:?}/$(basename "$src")"
done
# Reversal (opcional, instalado por install-local.sh --icons).
rm -rf "${ICON_DIR:?}/Reversal"
for variant in black blue brown cyan green grey lightblue orange pink purple red; do
    rm -rf "${ICON_DIR:?}/Reversal-$variant"
done
for src in "$ROOT"/zorin/fonts/*/; do
    rm -rf "${FONT_DIR:?}/$(basename "$src")"
done
rm -f "$BG_DIR"/Zorin.jpg "$BG_DIR"/Zorin-Dark.jpg "$BG_DIR"/Zorin*.svg
rm -rf "${SOUND_DIR:?}/zorin"
command -v fc-cache >/dev/null 2>&1 && fc-cache -f "$FONT_DIR" >/dev/null 2>&1 || true

step "Removendo o Zorin Appearance"
rm -rf "$APP_DIR"
rm -f "$BIN_HOME/zorin-appearance" "$DESKTOP_DIR/zorin-appearance.desktop"
rm -rf "$ICON_DIR/hicolor"/*/apps/zorin-appearance.png \
       "$ICON_DIR/hicolor"/*/apps/zorin-appearance.svg \
       "$ICON_DIR/hicolor/symbolic/apps/zorin-appearance-symbolic.svg" 2>/dev/null || true

cat <<EOF

Removido. Os backups ficaram em $CONFIG_HOME/modudock/ (instalações antigas
usam $CONFIG_HOME/pad2ps-zorin/; apague a pasta se não quiser mais voltar).

Saia da sessão e entre de novo para o GNOME Shell deixar de carregar as
extensões do Zorin.
EOF
