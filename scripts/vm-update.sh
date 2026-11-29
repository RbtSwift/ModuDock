#!/usr/bin/env bash
# Pad2PS Dock — atualiza a Beta dentro da VM de testes.
#
# Uso (na VM):
#   ~/Pad2PS-Dock-Beta-Zorin/scripts/vm-update.sh          # puxa o main e reinstala
#   ~/Pad2PS-Dock-Beta-Zorin/scripts/vm-update.sh --check  # só relata as versões
#
# O primeiro uso sem checkout clona o repositório em ~/Pad2PS-Dock-Beta-Zorin.
#
# Por que o relogin continua necessário: o GNOME Shell carrega os módulos ES da
# extensão uma única vez por processo (o GJS mantém o registro de módulos), e
# este dock ainda registra tipos GObject que não podem ser desregistrados. Este
# script deixa os arquivos e os schemas atuais; quem carrega o código novo é o
# próximo gnome-shell, ou seja, sair e entrar na sessão no Wayland.
set -euo pipefail

UUID="pad2ps-dock-beta-zorin@rbtswift"
REPO_URL="${PAD2PS_REPO_URL:-https://github.com/RbtSwift/Pad2PS-Dock-Beta-Zorin.git}"
REPO_BRANCH="${PAD2PS_BRANCH:-main}"
CHECK_ONLY=0
TARGET=""

usage() {
    cat <<EOF
Uso: $(basename "$0") [--check] [diretório]

Atualiza o checkout, instala a Beta em ~/.local/share/gnome-shell/extensions
e relata a versão do código, a versão instalada e se as duas coincidem.

  --check       não altera nada: só relata o estado atual
  diretório     checkout a usar (padrão: o deste script ou ~/Pad2PS-Dock-Beta-Zorin)

Variáveis: PAD2PS_REPO_URL, PAD2PS_BRANCH, PAD2PS_DIR.
EOF
}

for arg in "$@"; do
    case "$arg" in
        --check|-n) CHECK_ONLY=1 ;;
        --help|-h) usage; exit 0 ;;
        -*) echo "Opção desconhecida: $arg" >&2; usage >&2; exit 2 ;;
        *) TARGET="$arg" ;;
    esac
done

# Chamado de dentro de um checkout, ele é o alvo — não faz sentido clonar de novo.
# Em "curl ... | bash" não existe arquivo (BASH_SOURCE fica vazio), por isso a
# checagem: aí o alvo é PAD2PS_DIR ou ~/Pad2PS-Dock-Beta-Zorin, que o script clona.
SCRIPT_DIR=""
if [[ -n "${BASH_SOURCE[0]:-}" ]]; then
    SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
fi
if [[ -z "$TARGET" && -n "$SCRIPT_DIR" && -d "$SCRIPT_DIR/../extension" ]]; then
    TARGET="$(cd -- "$SCRIPT_DIR/.." && pwd)"
fi
TARGET="${TARGET:-${PAD2PS_DIR:-$HOME/Pad2PS-Dock-Beta-Zorin}}"

DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
EXTENSION_DIR="$DATA_HOME/gnome-shell/extensions/$UUID"

read_version() {
    python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["version-name"])' "$1"
}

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
    bash "$TARGET/scripts/install-local.sh"
fi

CODE_VERSION="$(read_version "$TARGET/extension/metadata.json")"
CODE_COMMIT="$(git -C "$TARGET" rev-parse --short HEAD 2>/dev/null || echo 'sem git')"

if [[ -f "$EXTENSION_DIR/metadata.json" ]]; then
    INSTALLED_VERSION="$(read_version "$EXTENSION_DIR/metadata.json")"
else
    INSTALLED_VERSION="não instalada"
fi

echo
echo "Código em $TARGET: $CODE_VERSION ($CODE_COMMIT)"
echo "Instalado em $EXTENSION_DIR: $INSTALLED_VERSION"

if [[ -d "$EXTENSION_DIR" ]]; then
    # A mesma version-name pode ser reinstalada com commit diferente, por isso a
    # comparação é do conteúdo, não do número.
    if diff -rq "$TARGET/extension/src" "$EXTENSION_DIR/src" >/dev/null 2>&1 &&
        cmp -s "$TARGET/extension/extension.js" "$EXTENSION_DIR/extension.js"; then
        echo "Conteúdo instalado: idêntico ao checkout."
    else
        echo "Conteúdo instalado: diferente do checkout — rode este script sem --check."
    fi
fi

if command -v gnome-extensions >/dev/null 2>&1; then
    gnome-extensions info "$UUID" 2>/dev/null |
        grep -E '^(  )?(State|Enabled):' || true
fi

cat <<'EOF'

O código novo só entra em execução no próximo gnome-shell:
  Wayland: saia da sessão e entre de novo.
  X11:     Alt+F2, "r", Enter.
EOF
