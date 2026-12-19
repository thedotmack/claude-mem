---
name: memory
description: Search and save Claude-Mem observations from a goose session.
---

# Claude-Mem memory in goose

Claude-Mem records this goose session in the local worker when the plugin hooks can reach it. Search uses the same memory.

## When to use the MCP tools

1. Search with `search`, then `timeline`, then `get_observations` when you need a saved observation.
2. Call `save_memory` only when the user asks to keep a decision.
3. Pass the current project when the tool asks for one, so another repository's memory stays out of the answer.

## Rules

- Do not copy secrets, tokens, or credentials into a saved memory.
- Text the user marked with `<private>` is not stored by automatic capture. A prompt that is only private still keeps that turn's tool results out of memory.
- If search fails, say that the worker is unavailable. Do not invent a saved memory.
