---
name: memory
description: Search, inspect, and save project-scoped cross-session memories using Claude-Mem instead of flat text files.
---

# Claude-Mem Memory Workflow for goose

Claude-Mem automatically captures project conventions, architectural decisions, file edits, and preference updates across goose sessions via Open Plugins lifecycle hooks.

## When to use MCP tools

1. **Check the Top-of-Mind digest first** (when `GOOSE_MOIM_MESSAGE_FILE` is configured): active project conventions and current preferences are already injected deterministically without busting the prompt cache.
2. **Search deeper history** with `claude-mem:memory` (`search` -> `timeline` -> `get_observations`) when you need rationale, prior bugs, or cross-session details not in the compact digest.
3. **Save explicit decisions** with `save_memory` when the user declares a durable architectural decision or changes a convention, passing the current project name so memories stay isolated per repository.

## Rules

- Always pass the current repository/project identifier when searching or saving.
- Treat newer observations on the same topic as superseding older ones.
- Never copy secrets, tokens, or credentials into saved memories.
