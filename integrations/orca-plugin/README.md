# Claude-Mem Plugin for Orca Marketplace

Declarative Orca v2 plugin (`orca-plugin.json`) that adds the Claude-Mem memory search MCP server to Orca-launched agents. Run `npx claude-mem install` first. The server command is unpinned (`npx -y claude-mem mcp`) so a later Claude-Mem release can replace it. This plugin does not record Orca sessions by itself.

## Files

- `orca-plugin.json` — Orca Manifest v2 (`execution: "declarative"`, `engines.orca: ">=1.4.276"`, `contributes.mcpServers` set to `npx -y claude-mem mcp`).
- `mcp-host-config.json` — Recommended Orca host-level MCP settings enabling **`sharedProcess: true`** and **opt-in workspace scoping** (`workspaces.later: false`, keyed by `<repo-id>` or `folder:<id>`).

## Why `sharedProcess: true` + Workspace Scoping Matters in Orca

1. **One shared process across parallel worktrees (`sharedProcess: true`):** Orca runs many agent panes side-by-side across Git worktrees. Enabling `sharedProcess: true` routes all sessions through Orca's `SharedMcpProcesses` multiplexer (`src/main/mcp-servers/shared-process/shared-mcp-processes.ts`), keeping a single `claude-mem` stdio process alive instead of spawning N competing processes against the same local SQLite database.
2. **Repo / folder scoping (`workspaces`):** Orca's `McpServerWorkspaceKey` (`src/shared/mcp-servers/mcp-servers.ts`) explicitly forbids worktree IDs (`<repo>::<path>`) and keys by `<repo-id>` or `folder:<id>`. That means every worktree of the same repository automatically shares one Claude-Mem project namespace.
3. **Why `sharedProcess` is in `mcp-host-config.json` and not `orca-plugin.json`:** Orca's `pluginMcpServerContributionSchema` (`src/shared/plugins/contributions/plugin-mcp-server-contribution.ts`) is a `.strict()` Zod schema accepting only `name`, `url`/`command`, `args`, and `env`. `sharedProcess` and `workspaces` are host-managed switches in `mcp-host-list-launch.ts` that persist across plugin updates.

## Privacy & Opt-In Disclosure

- **Host setting, not a plugin default:** `mcp-host-config.json` is a suggested Orca host setting. Installing `orca-plugin.json` does not by itself turn the server off for new workspaces. Enable or disable it in Orca Settings → MCP Servers.
- **Local-first storage:** Observations and search indexes are stored locally on your machine in SQLite (`~/.claude-mem/`). No credentials or API keys are included in this manifest.
- **No cloud sync unless configured by you:** Cloud sync is disabled unless you explicitly sign in and configure sync tokens in your own environment.
- **No background worker code:** This plugin uses `"execution": "declarative"` and requests zero host worker capabilities (`capabilities` omitted).

## Local Validation

Validated directly with Orca's official plugin validator:

```bash
node config/scripts/plugin-authoring/content-validation/validate-plugin-files.mjs /path/to/marketplace-plugin/orca-plugin.json
```
