#!/usr/bin/env bash
set -euo pipefail

PKG_DIR="$(cd "$(dirname "$0")/.." && pwd)"
REPO_ROOT="$(cd "$PKG_DIR/../.." && pwd)"

if ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' 2>/dev/null; then
  if [[ -x /opt/homebrew/bin/node ]]; then
    export PATH="/opt/homebrew/bin:$PATH"
  fi
fi

resolve_clawhub() {
  if [[ -n "${CLAWHUB_BIN:-}" && -x "$CLAWHUB_BIN" ]]; then
    printf '%s\n' "$CLAWHUB_BIN"
    return 0
  fi
  for candidate in \
    "$REPO_ROOT/node_modules/.bin/clawhub" \
    "$PKG_DIR/../../../../node_modules/.bin/clawhub"; do
    if [[ -x "$candidate" ]]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  if command -v clawhub >/dev/null 2>&1; then
    command -v clawhub
    return 0
  fi
  echo "ERROR: clawhub CLI not found. Set CLAWHUB_BIN or install clawhub." >&2
  return 1
}

"$PKG_DIR/scripts/build.sh"

CLAWHUB="$(resolve_clawhub)"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

echo "Validating dist/ with clawhub package validate..."
"$CLAWHUB" package validate "$PKG_DIR/dist" --out "$TMP_DIR/reports" --json

echo "Packing dist/ with clawhub package pack..."
PACK_DEST="${PACK_DEST:-$TMP_DIR}"
"$CLAWHUB" package pack "$PKG_DIR/dist" --pack-destination "$PACK_DEST" --json

if [[ "${1:-}" == "--dry-run" ]]; then
  OWNER="${CLAWHUB_OWNER:-claude-mem}"
  COMMIT_SHA="$(git -C "$REPO_ROOT" rev-parse HEAD 2>/dev/null || echo "0000000000000000000000000000000000000000")"
  BRANCH_REF="$(git -C "$REPO_ROOT" rev-parse --abbrev-ref HEAD 2>/dev/null || echo "feat/openclaw-claude-mem-lite-0.19.1")"
  echo "Running clawhub package publish --dry-run (owner=$OWNER)..."
  "$CLAWHUB" package publish "$PKG_DIR/dist" \
    --owner "$OWNER" \
    --family code-plugin \
    --tags experimental \
    --display-name "Claude-Mem Lite" \
    --source-repo thedotmack/claude-mem \
    --source-ref "$BRANCH_REF" \
    --source-commit "$COMMIT_SHA" \
    --source-path packages/openclaw-claude-mem-lite/dist \
    --dry-run \
    --json
fi
