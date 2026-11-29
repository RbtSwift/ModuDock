#!/usr/bin/env bash
# Pad2PS Dock — publica a release da versão atual (pacotes + notas) e, com ela
# publicada, o workflow "Discord release notification" avisa no Discord.
#
# Uso:
#   ./scripts/release.sh            # usa a versão de extension/metadata.json
#   ./scripts/release.sh --dry-run  # mostra notas e artefatos sem publicar
set -Eeuo pipefail
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
cd "$ROOT"

REPO="RbtSwift/Pad2PS-Dock"
VERSION="$(jq -r '."version-name"' extension/metadata.json)"
TAG="v$VERSION"
DRY_RUN=0
[[ "${1:-}" == "--dry-run" ]] && DRY_RUN=1

command -v gh >/dev/null 2>&1 || { echo "gh (GitHub CLI) não encontrado." >&2; exit 1; }

NOTES="$(mktemp)"
trap 'rm -f -- "$NOTES"' EXIT

# Notas = seção da versão atual em RELEASE_NOTES.md (sem o título em H1).
awk -v version="$VERSION" '
    /^# Pad2PS Dock / { keep = ($0 == "# Pad2PS Dock " version); next }
    keep { print }
' RELEASE_NOTES.md > "$NOTES"

if [[ ! -s "$NOTES" ]]; then
    echo "Sem a seção '# Pad2PS Dock $VERSION' em RELEASE_NOTES.md." >&2
    exit 1
fi

if [[ -n "$(git status --porcelain)" ]]; then
    echo "Aviso: há alterações não commitadas; a release sairia de um estado sujo." >&2
fi

echo "→ Publicando Pad2PS Dock $VERSION ($TAG)"
./scripts/build-packages.sh

if [[ "$DRY_RUN" -eq 1 ]]; then
    echo "--- notas ---"
    cat "$NOTES"
    echo "--- artefatos ---"
    ls -1 dist/
    exit 0
fi

if gh release view "$TAG" -R "$REPO" >/dev/null 2>&1; then
    gh release edit "$TAG" -R "$REPO" --title "Pad2PS Dock $VERSION" --notes-file "$NOTES"
    gh release upload "$TAG" -R "$REPO" dist/* --clobber
else
    gh release create "$TAG" -R "$REPO" --title "Pad2PS Dock $VERSION" --notes-file "$NOTES" dist/*
fi

echo "Release publicada: https://github.com/$REPO/releases/tag/$TAG"
echo "O Discord é avisado pelo workflow 'Discord release notification' (secret DISCORD_WEBHOOK)."
