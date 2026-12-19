#!/usr/bin/env sh
# Launches the Claude-Mem MCP stdio server for goose Open Plugins.
# Resolution order:
#   1. Explicit CLAUDE_MEM_MCP_ENTRY environment variable
#   2. Local claude-mem plugin installation (mcp-server.cjs)
#   3. Globally installed claude-mem CLI
#   4. npx fallback

set -eu

if [ -n "${CLAUDE_MEM_MCP_ENTRY:-}" ] && [ -f "${CLAUDE_MEM_MCP_ENTRY}" ]; then
  exec node "${CLAUDE_MEM_MCP_ENTRY}" "$@"
fi

for candidate in \
  "${HOME}/.claude-mem/plugin/scripts/mcp-server.cjs" \
  "${HOME}/.agents/plugins/claude-mem/scripts/mcp-server.cjs"; do
  if [ -f "${candidate}" ]; then
    exec node "${candidate}" "$@"
  fi
done

if command -v claude-mem >/dev/null 2>&1; then
  exec claude-mem mcp "$@"
fi

exec npx -y claude-mem@latest mcp "$@"
