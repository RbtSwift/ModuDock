#!/usr/bin/env bash
# Pad2PS Dock Beta Zorin — atualiza a base do Zorin dentro da VM de testes.
#
# Uso (na VM):
#   ~/Pad2PS-Dock-Beta-Zorin/scripts/vm-update.sh           # puxa o main e reinstala
#   ~/Pad2PS-Dock-Beta-Zorin/scripts/vm-update.sh --check   # só relata o estado
#   ~/Pad2PS-Dock-Beta-Zorin/scripts/vm-update.sh --full    # desktop inteiro
#
# O primeiro uso sem checkout clona o repositório em ~/Pad2PS-Dock-Beta-Zorin.
#
# Por que o relogin continua necessário: o GNOME Shell carrega as extensões uma
# única vez por processo. O instalador deixa os arquivos e os schemas atuais;
# quem carrega o código novo é o próximo gnome-shell — sair e entrar na sessão
# no Wayland, ou Alt+F2 "r" no X11.
set -euo pipefail

REPO_URL="${PAD2PS_REPO_URL:-https://github.com/RbtSwift/Pad2PS-Dock-Beta-Zorin.git}"
REPO_BRANCH="${PAD2PS_BRANCH:-main}"
CHECK_ONLY=0
INSTALL_ARGS=()
TARGET=""

usage() {
    cat <<EOF
Uso: $(basename "$0") [--check] [--appearance|--full] [diretório]

Atualiza o checkout, reinstala a barra e o menu do Zorin em ~/.local/share e
relata o que está instalado e se bate com o checkout.

  --check        não altera nada: só relata o estado atual
  --appearance   reinstala com temas, ícones, fontes, wallpapers e o app
  --full         reinstala o desktop inteiro do Zorin (16 extensões)
  diretório      checkout a usar (padrão: o deste script ou ~/Pad2PS-Dock-Beta-Zorin)

Variáveis: PAD2PS_REPO_URL, PAD2PS_BRANCH, PAD2PS_DIR.
EOF
}

for arg in "$@"; do
    case "$arg" in
        --check|-n) CHECK_ONLY=1 ;;
        --appearance) INSTALL_ARGS+=(--appearance) ;;
        --full) INSTALL_ARGS+=(--full) ;;
        --bar) INSTALL_ARGS+=(--bar) ;;
        --help|-h) usage; exit 0 ;;
        -*) echo "Opção desconhecida: $arg" >&2; usage >&2; exit 2 ;;
        *) TARGET="$arg" ;;
    esac
done

SCRIPT_DIR=""
if [[ -n "${BASH_SOURCE[0]:-}" ]]; then
    SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
fi
if [[ -z "$TARGET" && -n "$SCRIPT_DIR" && -d "$SCRIPT_DIR/../zorin/extensions" ]]; then
    TARGET="$(cd -- "$SCRIPT_DIR/.." && pwd)"
fi
TARGET="${TARGET:-${PAD2PS_DIR:-$HOME/Pad2PS-Dock-Beta-Zorin}}"

DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
EXT_DIR="$DATA_HOME/gnome-shell/extensions"

sync_checkout() {
    if [[ -d "$TARGET/.git" ]]; then
        echo "→ Atualizando $TARGET"
        if ! git -C "$TARGET" fetch --quiet origin "$REPO_BRANCH"; then
            echo "   falha no fetch: sigo com o commit que está no disco." >&2
            return 0
        fi
        if [[ -n "$(git -C "$TARGET" status --porcelain)" ]]; then
            echo "   há alterações locais: instalo o que está no disco, sem pull." >&2
            return 0
        fi
        local before after
        before="$(git -C "$TARGET" rev-parse --short HEAD)"
        git -C "$TARGET" merge --quiet --ff-only FETCH_HEAD
        after="$(git -C "$TARGET" rev-parse --short HEAD)"
        if [[ "$before" == "$after" ]]; then
            echo "   já no commit $after."
        else
            echo "   $before → $after"
        fi
        return 0
    fi

    if [[ -e "$TARGET" ]]; then
        echo "Falha: $TARGET existe e não é um repositório git." >&2
        exit 1
    fi
    command -v git >/dev/null 2>&1 || {
        echo "git não encontrado: instale git para o script clonar o repositório." >&2
        exit 1
    }
    echo "→ Clonando $REPO_URL em $TARGET"
    git clone --quiet --branch "$REPO_BRANCH" "$REPO_URL" "$TARGET"
}

if [[ "$CHECK_ONLY" -eq 0 ]]; then
    sync_checkout
    bash "$TARGET/scripts/install-local.sh" ${INSTALL_ARGS[@]+"${INSTALL_ARGS[@]}"}
fi

echo
echo "Checkout: $TARGET ($(git -C "$TARGET" rev-parse --short HEAD 2>/dev/null || echo 'sem git'))"

if command -v gnome-shell >/dev/null 2>&1; then
    echo "Shell:    $(gnome-shell --version 2>/dev/null || echo '?')"
fi

echo
echo "Extensões instaladas:"
if [[ -d "$EXT_DIR" ]]; then
    for src in "$TARGET"/zorin/extensions/zorin-*/; do
        uuid="$(basename "$src")"
        if [[ -d "$EXT_DIR/$uuid" ]]; then
            state="$(gnome-extensions info "$uuid" 2>/dev/null | awk -F': *' '/^ *State/{print $2}' || true)"
            printf '  %-52s %s\n' "$uuid" "${state:-instalada}"
        else
            printf '  %-52s %s\n' "$uuid" "não instalada"
        fi
    done
else
    echo "  (nada instalado)"
fi

cat <<'EOF'

O código novo só entra em execução no próximo gnome-shell:
  Wayland: saia da sessão e entre de novo.
  X11:     Alt+F2, "r", Enter.
EOF
