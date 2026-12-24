#!/usr/bin/env bash
set -euo pipefail

PKG_DIR="$(cd "$(dirname "$0")/.." && pwd)"
REPO_ROOT="$(cd "$PKG_DIR/../.." && pwd)"

resolve_esbuild() {
  if [[ -n "${ESBUILD_BIN:-}" && -x "$ESBUILD_BIN" ]]; then
    printf '%s\n' "$ESBUILD_BIN"
    return 0
  fi
  if [[ -x "$REPO_ROOT/node_modules/.bin/esbuild" ]]; then
    printf '%s\n' "$REPO_ROOT/node_modules/.bin/esbuild"
    return 0
  fi
  if command -v esbuild >/dev/null 2>&1; then
    command -v esbuild
    return 0
  fi
  echo "ERROR: esbuild binary not found. Set ESBUILD_BIN or install root dependencies." >&2
  return 1
}

sha256_file() {
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  else
    sha256sum "$1" | awk '{print $1}'
  fi
}

ESBUILD="$(resolve_esbuild)"
DIST_DIR="$PKG_DIR/dist"
EXPECTED_INDEX_SHA="cdf5696469797306d44940ab632e9684163f56110235d4ca17b4b416526fb05e"
EXPECTED_MANIFEST_SHA="34527aa59ed06ebe7f0a54a4fbc642cd3bc6792ce61f3d8c90b4388b81285011"

rm -rf "$DIST_DIR"
mkdir -p "$DIST_DIR"

cd "$PKG_DIR"

"$ESBUILD" src/index.ts \
  --bundle --platform=node --format=esm \
  '--external:openclaw/*' \
  --tsconfig-raw='{}' \
  --outfile=dist/index.js

cp "$PKG_DIR/src/openclaw.plugin.json" "$DIST_DIR/openclaw.plugin.json"
cp "$PKG_DIR/package.json" "$DIST_DIR/package.json"
cp "$PKG_DIR/README.md" "$DIST_DIR/README.md"
cp "$PKG_DIR/LICENSE" "$DIST_DIR/LICENSE"

node --check "$DIST_DIR/index.js"

ACTUAL_INDEX_SHA="$(sha256_file "$DIST_DIR/index.js")"
ACTUAL_MANIFEST_SHA="$(sha256_file "$DIST_DIR/openclaw.plugin.json")"

if [[ "$ACTUAL_INDEX_SHA" != "$EXPECTED_INDEX_SHA" ]]; then
  echo "ERROR: dist/index.js SHA-256 mismatch: expected $EXPECTED_INDEX_SHA, got $ACTUAL_INDEX_SHA" >&2
  exit 1
fi
if [[ "$ACTUAL_MANIFEST_SHA" != "$EXPECTED_MANIFEST_SHA" ]]; then
  echo "ERROR: dist/openclaw.plugin.json SHA-256 mismatch: expected $EXPECTED_MANIFEST_SHA, got $ACTUAL_MANIFEST_SHA" >&2
  exit 1
fi

echo "Built $DIST_DIR cleanly (esbuild $("$ESBUILD" --version)):"
echo "  index.js             $ACTUAL_INDEX_SHA"
echo "  openclaw.plugin.json $ACTUAL_MANIFEST_SHA"
