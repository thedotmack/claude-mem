# Claude-Mem Open Plugin for goose

An Open Plugins bundle and official MCP Registry manifest (`server.json`) that brings automatic, project-scoped cross-session memory to [goose](https://github.com/aaif-goose/goose).

## Why this plugin exists

goose's built-in `memory` extension (`crates/goose-mcp/src/memory/mod.rs`) appends raw entries to `.txt` files with no semantic ranking, deduplication, or staleness tracking, and iterates Rust `HashMap` entries directly into system instructions (which randomizes prompt ordering across restarts and busts LLM prompt caches, `#12507`). Built-in `chatrecall` runs `LIKE` keyword queries across all sessions without project scoping and only loads the first 3 and last 3 messages of a session.

This plugin fixes all four gaps using goose's native extension points:

1. **`.mcp.json`** registers `claude-mem:memory` via goose Open Plugins (`crates/goose/src/plugins/mcp_servers.rs`).
2. **`hooks/hooks.json` + `scripts/hook-bridge.py`** passively capture observations on `SessionStart`, `UserPromptSubmit`, `PostToolUse`, `AfterFileEdit`, `AfterShellExecution`, `Stop`, and `SessionEnd`.
3. **Deterministic `tom` digest** (`GOOSE_MOIM_MESSAGE_FILE`) injects active, canonically sorted, project-scoped memories into every turn without busting prompt caches.
4. **`server.json`** provides the official MCP Registry manifest (replacing goose's retired `servers.json`).

## Local install

Copy or symlink this `plugin/` directory into goose's user or project Open Plugins folder:

```bash
# User-wide install
mkdir -p ~/.agents/plugins
cp -R play1/goose/plugin ~/.agents/plugins/claude-mem

# Or project-scoped install (inside a git repo)
mkdir -p .agents/plugins
cp -R play1/goose/plugin .agents/plugins/claude-mem
```

### Optional: enable automatic Top-of-Mind (`tom`) digest injection

Point goose's built-in `tom` extension at a per-project digest file:

```bash
export GOOSE_MOIM_MESSAGE_FILE="$HOME/.claude-mem/goose-tom.md"
```

When set, `hook-bridge.py` atomically refreshes that file only when active memories for the current project actually change, keeping byte-for-byte prefix stability across turns and restarts.

## Validation tests

```bash
python3 -m unittest discover -s play1/goose/plugin/tests -v
```
