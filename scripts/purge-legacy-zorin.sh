#!/usr/bin/env bash
# Remove o canal ANTIGO Pad2PS Dock Beta Zorin (4.2.0-zorin.x) desta sessão.
#
# O canal antigo instalava uma extensão própria, `pad2ps-dock-beta-zorin@rbtswift`
# (fork de Dash to Panel + ArcMenu com a aparência do Zorin), mais duas cópias
# vendorizadas do menu e do Modo Gelatina. O canal novo não tem extensão própria:
# ele instala a base oficial do Zorin, então o uninstall-local.sh não conhece
# esses diretórios. Este script apaga só o que era do canal antigo.
#
# O que é removido:
#   • o diretório da extensão pad2ps-dock-beta-zorin@rbtswift
#   • o menu zorin-menu@zorinos.com SOMENTE se for a cópia antiga (a que tem
#     PAD2PS_DOCK_UUID no constants.js); a cópia da base oficial fica
#   • o ícone e o catálogo pt_BR da extensão
#   • as chaves dconf org.gnome.shell.extensions.pad2ps-dock-beta-zorin.*
#   • o UUID nas listas enabled-extensions / disabled-extensions
#
# O que NÃO é removido (é base compartilhada com o canal novo, que reescreve
# tudo no próximo install): themes/Zorin*, icons/Zorin*, fonts/{Inter,JetBrainsMono},
# backgrounds/Zorin*, sounds/zorin.
#
# Uso:
#   bash scripts/purge-legacy-zorin.sh            # remove
#   bash scripts/purge-legacy-zorin.sh --dry-run  # só mostra o que sairia
set -euo pipefail

DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}"
EXT_DIR="$DATA_HOME/gnome-shell/extensions"

LEGACY_UUID="pad2ps-dock-beta-zorin@rbtswift"
LEGACY_SCHEMA_PATH="/org/gnome/shell/extensions/pad2ps-dock-beta-zorin/"
LEGACY_MENU_UUID="zorin-menu@zorinos.com"
# Marca da cópia antiga do menu: o patch que a fazia reconhecer o dock.
LEGACY_MENU_MARKER="PAD2PS_DOCK_UUID"

DRY_RUN=0
[[ "${1:-}" == "--dry-run" ]] && DRY_RUN=1

# Só mexe no dconf se a extensão antiga realmente estava instalada: sem isso,
# rodar o script numa máquina limpa chamaria "dconf reset" à toa.
LEGACY_WAS_INSTALLED=0
[[ -d "$EXT_DIR/$LEGACY_UUID" ]] && LEGACY_WAS_INSTALLED=1

remove() {
    local target="$1"
    [[ -e "$target" ]] || return 0
    if [[ "$DRY_RUN" -eq 1 ]]; then
        echo "   [dry-run] rm -rf $target"
    else
        rm -rf "$target"
        echo "   removido: $target"
    fi
}

echo "→ Extensão do canal antigo"
remove "$EXT_DIR/$LEGACY_UUID"

echo "→ Menu vendorizado do canal antigo"
LEGACY_MENU="$EXT_DIR/$LEGACY_MENU_UUID"
if [[ -f "$LEGACY_MENU/constants.js" ]] && grep -q "$LEGACY_MENU_MARKER" "$LEGACY_MENU/constants.js"; then
    remove "$LEGACY_MENU"
else
    echo "   não é a cópia antiga (ou não está instalado): mantido"
fi

echo "→ Ícone e tradução da extensão"
for icon in "$DATA_HOME"/icons/hicolor/*/apps/pad2ps-dock-beta-zorin*.svg; do
    remove "$icon"
done
remove "$DATA_HOME/locale/pt_BR/LC_MESSAGES/pad2ps-dock-beta-zorin.mo"

echo "→ Chaves dconf do canal antigo"
if [[ "$LEGACY_WAS_INSTALLED" -eq 0 ]]; then
    echo "   extensão não estava instalada: nada a limpar"
elif command -v dconf >/dev/null 2>&1 && dconf list "$LEGACY_SCHEMA_PATH" >/dev/null 2>&1; then
    if [[ "$DRY_RUN" -eq 1 ]]; then
        echo "   [dry-run] dconf reset -f $LEGACY_SCHEMA_PATH"
    else
        dconf reset -f "$LEGACY_SCHEMA_PATH" && echo "   dconf reset -f $LEGACY_SCHEMA_PATH"
    fi
else
    echo "   sem dconf/sessão: nada a limpar"
fi

echo "→ Listas de extensões do Shell"
python3 - "$LEGACY_UUID" "$LEGACY_MENU_UUID" "$DRY_RUN" <<'PY'
import sys

import gi

gi.require_version("Gio", "2.0")
from gi.repository import Gio

legacy_uuid, menu_uuid, dry_run = sys.argv[1], sys.argv[2], sys.argv[3] == "1"
if Gio.SettingsSchemaSource.get_default().lookup("org.gnome.shell", True) is None:
    print("   schema org.gnome.shell não encontrado")
    raise SystemExit(0)

settings = Gio.Settings.new("org.gnome.shell")
changed = False
# O menu sai de enabled-extensions (era a cópia patcheada do canal antigo), mas
# a lista de desativadas fica como está: desativar é escolha do usuário.
for key in ("enabled-extensions", "disabled-extensions"):
    current = list(settings.get_strv(key))
    drop = {legacy_uuid, menu_uuid} if key == "enabled-extensions" else {legacy_uuid}
    wanted = [u for u in current if u not in drop]
    if wanted == current:
        continue
    removed = [u for u in current if u not in wanted]
    if dry_run:
        print(f"   [dry-run] {key}: sairia {', '.join(removed)}")
        continue
    settings.set_strv(key, wanted)
    changed = True
    print(f"   {key}: removido {', '.join(removed)}")
if changed:
    settings.apply()
PY

cat <<'EOF'

Pronto. Saia da sessão e entre de novo (Wayland) ou Alt+F2, "r" (X11) para o
Shell parar de carregar qualquer resto do canal antigo.

Se quiser testar a base oficial do Zorin por cima: bash scripts/install-local.sh
EOF
