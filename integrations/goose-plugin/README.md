# Claude-Mem Open Plugin for goose

This bundle adds Claude-Mem capture and search to [goose](https://github.com/aaif-goose/goose). Hooks send Goose events to the local Claude-Mem worker. The MCP server searches that same worker. The plugin does not keep a separate database.

`npx claude-mem install --ide goose` registers memory search only. The default setup page offers session capture when Goose is selected, and that choice starts off. A scripted install opts in with:

```bash
npx claude-mem install --ide goose --capture
```

That copies this folder to `~/.agents/plugins/claude-mem`. Restart goose afterward.

## What it does

1. **`.mcp.json`** registers the Claude-Mem MCP server through goose Open Plugins.
2. **`hooks/hooks.json` + `scripts/hook-bridge.py`** forward `SessionStart`, `UserPromptSubmit`, `PostToolUse`, `PostToolUseFailure`, `Stop`, and `SessionEnd` to the worker. Goose reports a failed tool call only on `PostToolUseFailure`.
3. **Optional digest.** When `GOOSE_MOIM_MESSAGE_FILE` is set, the bridge writes the worker's project context to that file.
4. **`server.json`** is the MCP Registry manifest.

Run `npx claude-mem install` first. Search and capture both need the worker. The bridge removes `<private>` text before it sends anything. When a whole prompt is private, it sends an empty marker instead, so the worker leaves out that turn's tool results too.

Capture needs `python3`. Goose runs hook commands with `sh`.

## Copy from a checkout

From a repository checkout, inside a git repo:

```bash
mkdir -p .agents/plugins
cp -R integrations/goose-plugin .agents/plugins/claude-mem
```

If goose's own config already launches the `claude-mem` MCP server from `npx claude-mem install --ide goose`, the capture install removes that entry so the session does not start two copies.

### Optional digest

```bash
export GOOSE_MOIM_MESSAGE_FILE="$HOME/.claude-mem/goose-tom.md"
```

The bridge refreshes that file from the worker only when the digest text changes.

## Tests

```bash
python3 -m unittest discover -s integrations/goose-plugin/tests -v
```
