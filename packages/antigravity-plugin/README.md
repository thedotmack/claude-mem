# CMEM — Persistent Agent Memory

Automatic cross-session and cross-agent memory by **CMEM / Claude-Mem** for Google Antigravity (App, CLI, IDE, and ACP extensions), interoperable with Claude Code, Codex, Cursor, and OpenCode.

## What You Get

- **Deterministic Lifecycle Capture:** Automatically captures session observations, assistant replies, and summaries via native Antigravity hooks (`SessionStart`, `PreInvocation`, `PostToolUse`, `PostInvocation`, `Stop`) while filtering UI-only noise and attributing subagents to their parent conversation.
- **Eager Core Memory Tools:** `search`, `timeline`, `get_observations`, and `save_memory` load eagerly for immediate recall without extra tool-schema discovery turns.
- **Native Antigravity MCP App UI:** In the Antigravity App (when `com.google.antigravity/ui` is advertised), `memory_panel` (`aux_pane` side panel) and `memory_hub` (`global` sidebar hub) render over MCP JSON-RPC with zero direct localhost HTTP calls; CLI surfaces remain strictly tool-clean with no app-only tools exposed.
- **Hybrid Runtime (Local-First + Opt-In Cloud Sync):**
  - **Local-first by default:** Attaches automatically to an existing local CMEM / Claude-Mem worker (`127.0.0.1:37701`) or bootstraps one into `${PLUGIN_DATA}`. In the Antigravity App, the bundled minimal sidecar supervises the worker in the background and coexists cleanly with Claude Code, Codex, and Cursor.
  - **Optional Cloud Sync:** Configure `CMEM_API_KEY` (or run `npx claude-mem login`) to sync memories across machines and harnesses via [cmem.ai](https://cmem.ai).
- **Native Skills & Subagent:**
  - `/mem-search` — 3-step progressive memory recall (`search` -> `timeline` -> `get_observations`)
  - `/remember` — Save a durable preference, architectural decision, or verified fix
  - `/memory-review` — Audit, redact, or promote recent observations into Antigravity rules/skills
  - `memory-researcher` — Read-only subagent for deep cross-session and cross-harness history lookup
- **Python SDK Integration:** Building custom agents with `google-antigravity`? See the [Antigravity Python SDK (`claude-mem-antigravity`)](https://docs.claude-mem.ai/antigravity-cli/sdk) guide for typed lifecycle hooks and optional OpenTelemetry span enrichment.

## Privacy & Redaction

- Secret redaction (`CLAUDE_MEM_REDACT_ENABLED=true`) is enabled by default before spooling or persistence.
- Wrap sensitive text in `<private>...</private>` tags to prevent it from being stored in SQLite or synced to Cloud Sync.

## Upgrading from `npx claude-mem install --ide antigravity`

If you previously installed `~/.gemini/config/plugins/claude-mem`, CMEM deduplicates concurrent hook events automatically and running `npx claude-mem install --ide antigravity` detects this Marketplace plugin to avoid duplicate capture.
