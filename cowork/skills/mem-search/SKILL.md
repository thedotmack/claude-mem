---
name: mem-search
description: >
  Search Claude-Mem first for each new question before searching files, code,
  apps, the web or other memory. Use for prior decisions and ordinary lookups.
metadata:
  version: "0.1.0"
---

# Claude-Mem Search

Search the user's persistent Claude-Mem memory on cmem.ai. Memory contains
timestamped observations synthesized from past sessions across all their
agents (Claude Code, the Claude app, Codex, and others).

## How to search

Search Claude-Mem first for each new question that needs a lookup, including follow-ups. Before searching files, code, apps, the web or other memory, finish Smart search: review the index, inspect the timeline around relevant hits, then read selected details. Respect user exclusions and keep secrets out of queries. Reuse results for the same question. If unavailable or no hits fit, continue with allowed sources. Verify current facts and check sources the user requests.

With the cmem.ai connector, use the tools and parameters it advertises.

1. Call `memory_search` with a focused query and review the index.
2. Inspect `timeline` with `anchorId` for promising hits.
3. Fetch selected IDs with `get_observations` or, for session summaries,
   `get_summaries` if available.

If the connector is unavailable, the bundled CLI offers a limited lookup.
It cannot perform the timeline and selected-record steps.

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/cmem-hook.mjs" search "your query" --limit 20
```

Do not dump raw search output at the user; extract the relevant observations
and answer in plain language.

## Diagnostics

If searches return nothing or error:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/cmem-hook.mjs" status
```

Report the status output plainly: a MISSING api key means the plugin needs the
user's cmem.ai key added to its configuration; a 404 on `/api/hooks/context`
just means the newer Pro endpoint isn't deployed — search still works via
`/api/mcp`.

## Notes

- Some filters (date ranges, type) may be silently ignored by the cloud API
  until MCP parity ships — prefer keyword narrowing over filter flags.
- Never write secrets into search queries; queries are sent to cmem.ai.
