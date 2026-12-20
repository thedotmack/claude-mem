# Claude-Mem + battle.training Streamable HTTP MCP Example

Preview and offline-mock example showing how a remote Streamable HTTP MCP client
(`https://api.battle.training/mcp`) formats Season 3 ladder telemetry into
project-scoped **Claude-Mem** tool arguments (`save_memory`, `search`, `timeline`,
`get_observations`).

> **Note:** The CLI commands below are preview/mock only and do not write to a
> live Claude-Mem worker. To persist live telemetry into Claude-Mem, call
> `sync_arena_to_memory(fetch_arena_telemetry, memory_caller, project=...)` with
> your Claude-Mem MCP tool caller.

## Security Model

- **Read-only remote telemetry:** Only allowlisted read-only tools (`get_ladder`, `get_rules`,
  `list_matches`, `get_match`, `get_bot`, `list_bots`, `list_ladders`) can be called on
  `https://api.battle.training/mcp`.
- **Keyless public endpoint:** No credentials or `Authorization` headers are sent.
- **Strict project scoping:** Every Claude-Mem tool call sets `project` to the explicit
  `--project` namespace, and read calls (`search`, `timeline`, `get_observations`) also
  pin `projects` to `json.dumps([project])` so checkout-project expansion cannot leak
  memories from other namespaces.

## Setup & Usage

```bash
pip install -r examples/battle-training-mcp/requirements.txt

# Live keyless read-only preview (formats a save_memory payload without saving)
python examples/battle-training-mcp/arena_memory.py --probe --project battle-training-s3

# Offline mock run (exercises sync_arena_to_memory with an in-memory store)
python examples/battle-training-mcp/arena_memory.py --mock --project battle-training-s3
```

## Offline Tests

```bash
pip install -r examples/battle-training-mcp/requirements-test.txt
pytest -q examples/battle-training-mcp/test_arena_memory.py
```
