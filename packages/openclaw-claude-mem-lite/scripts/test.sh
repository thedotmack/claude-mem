#!/usr/bin/env bash
set -euo pipefail

PKG_DIR="$(cd "$(dirname "$0")/.." && pwd)"
REPO_ROOT="$(cd "$PKG_DIR/../.." && pwd)"

if ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' 2>/dev/null; then
  if [[ -x /opt/homebrew/bin/node ]]; then
    export PATH="/opt/homebrew/bin:$PATH"
  fi
fi

OPENCLAW_ROOT="${OPENCLAW_ROOT:-$(cd "$PKG_DIR/../../../../v13/checkout" 2>/dev/null && pwd || true)}"

if [[ -z "$OPENCLAW_ROOT" || ! -d "$OPENCLAW_ROOT/node_modules/vitest" ]]; then
  echo "ERROR: Set OPENCLAW_ROOT to an OpenClaw checkout with vitest & src/plugin-sdk installed." >&2
  exit 1
fi

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

cat >"$TMP_DIR/vitest.config.mts" <<EOF
import { defineConfig } from "$OPENCLAW_ROOT/node_modules/vitest/dist/config.js";
import { createVitestResolveConfig } from "$OPENCLAW_ROOT/test/vitest/vitest.resolve.ts";

const baseResolve = createVitestResolveConfig("$OPENCLAW_ROOT");

export default defineConfig({
  resolve: {
    ...baseResolve,
    alias: [
      ...baseResolve.alias,
      {
        find: /^vitest$/,
        replacement: "$OPENCLAW_ROOT/node_modules/vitest/dist/index.js",
      },
    ],
  },
  test: {
    environment: "node",
    include: ["$PKG_DIR/src/**/*.test.ts"],
  },
});
EOF

COMMON_ROOT="$(cd "$PKG_DIR/../../../.." && pwd)"

node -e '
const fs = require("fs");
const path = require("path");
const openclawRoot = process.argv[1];
const pkgDir = process.argv[2];
const commonRoot = process.argv[3];
const outFile = process.argv[4];
const base = JSON.parse(fs.readFileSync(path.join(openclawRoot, "tsconfig.json"), "utf8"));
const paths = {};
for (const [k, vals] of Object.entries(base.compilerOptions?.paths ?? {})) {
  paths[k] = vals.map((v) => v.startsWith("./") ? path.join(openclawRoot, v.slice(2)) : v);
}
paths["vitest"] = [path.join(openclawRoot, "node_modules/vitest/dist/index.d.ts")];
const cfg = {
  extends: path.join(openclawRoot, "tsconfig.extensions.json"),
  compilerOptions: {
    rootDir: commonRoot,
    declaration: false,
    declarationMap: false,
    incremental: false,
    noEmit: true,
    tsBuildInfoFile: null,
    typeRoots: [path.join(openclawRoot, "node_modules/@types")],
    paths,
  },
  include: [path.join(pkgDir, "src/**/*.ts"), path.join(openclawRoot, "src/**/*.d.ts")],
  exclude: ["node_modules", "dist"],
};
fs.writeFileSync(outFile, JSON.stringify(cfg, null, 2));
' "$OPENCLAW_ROOT" "$PKG_DIR" "$COMMON_ROOT" "$TMP_DIR/tsconfig.json"

TSC_BIN="${TSC_BIN:-}"
if [[ -z "$TSC_BIN" ]]; then
  if [[ -x "$REPO_ROOT/node_modules/typescript/bin/tsc" ]]; then
    TSC_BIN="$REPO_ROOT/node_modules/typescript/bin/tsc"
  elif [[ -x "$OPENCLAW_ROOT/node_modules/.bin/tsgo" ]]; then
    TSC_BIN="$OPENCLAW_ROOT/node_modules/.bin/tsgo"
  elif [[ -x "$OPENCLAW_ROOT/node_modules/.bin/tsc" ]]; then
    TSC_BIN="$OPENCLAW_ROOT/node_modules/.bin/tsc"
  else
    echo "ERROR: Neither tsc nor tsgo found." >&2
    exit 1
  fi
fi

echo "Running plugin typecheck ($TSC_BIN)..."
"$TSC_BIN" --noEmit -p "$TMP_DIR/tsconfig.json"

echo "Running standalone Vitest suite..."
NODE_PATH="$OPENCLAW_ROOT/node_modules" "$OPENCLAW_ROOT/node_modules/.bin/vitest" run --config "$TMP_DIR/vitest.config.mts"
