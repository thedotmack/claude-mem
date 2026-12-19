# openclaw-claude-mem

External OpenClaw memory slot plugin backed by local Claude-Mem-compatible SQLite FTS5 storage (`node:sqlite`, zero runtime dependencies, no `npx` spawning).

## Features

- Implements OpenClaw's `MemoryProviderHandle` (`search`, `get`, `health`, `candidates`, `store`, `refresh`, `close`) via `api.registerMemoryCapability`.
- **Git `projectKey` isolation**: Normalizes SSH/HTTPS/`git:` remotes identically to OpenClaw (`github.com/owner/repo`) and isolates sibling repositories while preserving global preferences.
- **Provenance & trust boundaries**: Classifies `owner`, `agent`, `system`, and `untrusted` origins; automatically quarantines network-tainted, prompt-injection, and leaked-secret payloads into `quarantine_log`.
- **`MemoryAudience` scoping**: Enforces `owner-private`, `conversation` `(sessionKey, sessionId)`, `operator`, and `host` read boundaries plus `assertCurrent()` / `AbortSignal` leases.
- **Preference superseding & temporal recall**: Suppresses stale superseded facts from default recall while keeping full history for temporal queries ("before", "previously", "originally").
- **Bounded `session_end` drain**: Honors OpenClaw's 2-second drain budget (`sessionEndDrainBudgetMs <= 2000`).

## Install (once published to npm / ClawHub)

```bash
openclaw plugins install openclaw-claude-mem
```

Enable it as the exclusive memory slot in `~/.openclaw/openclaw.json`:

```json
{
  "plugins": {
    "slots": {
      "memory": "openclaw-claude-mem"
    }
  }
}
```

To roll back to OpenClaw's built-in memory at any time, remove `plugins.slots.memory` or set it back to `"memory-core"`.
