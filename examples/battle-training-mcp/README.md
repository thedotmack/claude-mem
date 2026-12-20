# Claude-Mem + battle.training Streamable HTTP MCP Example

Demonstrates how a remote Streamable HTTP MCP agent (`https://api.battle.training/mcp`)
persists tactical Season 3 ladder and match observations into **Claude-Mem** (`save_memory`,
`search`, `timeline`, `get_observations`) with project-scoped arguments.

## Security Model

- **Read-only remote telemetry:** Only allowlisted read-only tools (`get_ladder`, `get_rules`,
  `list_matches`, `get_match`, `get_bot`, `list_bots`, `list_ladders`) can be called on
  `https://api.battle.training/mcp`.
- **Keyless public endpoint:** No credentials or `Authorization` headers are sent.
- **Scoped memory:** Every Claude-Mem tool call is scoped to the explicit `--project` namespace.

## Setup & Usage

```bash
pip install -r examples/battle-training-mcp/requirements.txt

# Live keyless probe against battle.training + local Claude-Mem memory formatting
python examples/battle-training-mcp/arena_memory.py --probe

# Offline mock run (no network or running Claude-Mem worker required)
python examples/battle-training-mcp/arena_memory.py --mock
```

## Offline Tests

```bash
pip install -r examples/battle-training-mcp/requirements-test.txt
pytest -q examples/battle-training-mcp/test_arena_memory.py
```
