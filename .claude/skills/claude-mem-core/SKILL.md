---
name: claude-mem-core
description: How the claude-mem core works, for agents developing in this repo. Use when changing capture, the observer, storage, search, context injection, the viewer/My Work, integrations, install, cloud sync, TeamBrain, or skills, or when explaining how claude-mem works from source. Read AGENTS.md in the repo root first; if this skill and AGENTS.md or the architecture docs disagree, they win.
---

# Claude-Mem core — dev guide for agents

## The loop everything hangs off

Capture → observe → store → inject → search. A second agent (the observer) watches the working agent through hooks, writes typed observations and a session summary, stores them locally in SQLite (`~/.claude-mem/claude-mem.db`), and the next session opens with a compact index, expanding details by ID only when needed. My Work, cloud sync, TeamBrain, and the shipped skills in `plugin/skills/` all sit on that substrate.

## Non-negotiable contracts (repo `AGENTS.md`)

1. **Observer lifecycle** (`docs/architecture/observer-lifecycle.md` — read it before touching capture, queueing, retries, provider dispatch, or recovery):
   - The local observer is a stateful reducer, not a durable job consumer.
   - Live observation / file-edit / summary inputs are **never persisted for automatic replay**. Use the common live handoff (`src/cli/live-observer-event.ts`, 250 ms default deadline, no retry) and the RAM-only `SessionMessageBuffer` (≤128/session, ≤1,024/worker, 5-minute expiry; constants in `src/shared/observer-work-policy.ts`).
   - Quota/auth failures **discard** pending inference inputs. Sole exception: a trusted pre-inference CMEM credit refusal (gateway 402 `allowance_exhausted`) with an immediate live handoff inside the same paid-send budget.
   - A quota reset, login, restart, timer, or later successful store never authorizes backfill. Paused work is never resumed on such proof.
   - Keep active buffering bounded. Do not add another batching queue, retry store, startup sweep, or platform-specific recovery loop.
   - Preserve the paid-send budget and completed-observation deduplication. An ambiguous request must not acquire a fresh budget by changing its path.
   - Transcripts, raw evidence, saved memories, receipt IDs, and sync of already-saved records are distinct from inference work. Never delete them to clear a queue or trigger paid replay.
   - Recovery is a separately specified explicit workflow. A last observation ID, delivery receipt, byte offset, or pending-fragment collection alone is not a checkpoint.
   - Tests must prove an outage cannot create later, unrequested inference spend. A queue-drain test is insufficient.
2. **State rules** (`docs/architecture/state-machines.md`): a user/agent-visible state has one definition, imported by types, request checks, label tables, and tests. Word each state for people in a `Record<State, …>` so a new state fails typecheck until every screen has words. Delete written-never-read states. No state-machine library.
3. **Bundles are the product**: installed clients execute `plugin/` bundles. Edit `src/`, never generated `plugin/scripts/`. Never call a source-only change shipped. Run relevant behavioral tests, root typecheck, and the bundle build.

## Where things live

| Area | Path | Notes |
|---|---|---|
| CLI entry | `src/npx-cli/index.ts` | install, repair, doctor, start, search; Node-only install side |
| Hook dispatch | `src/cli/hook-command.ts`, `src/cli/adapters/` | one adapter per agent; shell-free `claude-mem hook <agent> <event>` |
| Claude Code hook wiring | `plugin/hooks/hooks.json` | SessionStart, UserPromptSubmit, PostToolUse(+Failure), Stop, SubagentStop, SessionEnd, PreToolUse file-context. Note: `plugin/hooks.json` is a different (Devin) wiring |
| Live handoff | `src/cli/live-observer-event.ts` | direct POST, at-most-once, loss ledgered in `observer-loss.json` |
| Worker | `src/services/worker-service.ts`, routes in `src/services/worker/http/routes/` | local HTTP service under Bun; ingest gates in `SessionRoutes.ts` + `http/shared.ts` |
| Observer | prompts in `src/sdk/`, providers in `src/services/worker/` | dispatch order in `provider-dispatch.ts` (`globalPrimary`): Codex → OpenRouter → Gemini → OpenAI-compatible → Claude, each only when selected and configured, with overrides |
| Buffer | `src/services/worker/SessionMessageBuffer.ts` | RAM-only, dedupe by `toolUseId` |
| Response handling | `src/services/worker/agents/ResponseProcessor.ts`, `src/sdk/parser.ts` | XML observations/summaries; title-less observations dropped; one-transaction commit |
| Storage (local) | `src/services/sqlite/` (`SessionStore.ts`, `SessionSearch.ts`) | sessions, observations, summaries, user_prompts + satellites; FTS5 |
| Storage (server/hosted) | `src/storage/sqlite/schema.ts`, `src/storage/postgres/schema.ts` | teams/projects/memory_items; Postgres multi-tenant, pgvector optional |
| Vectors | `src/services/vector/` | local embeddings: the worker uses `WORKER_DEFAULT_EMBEDDING_MODEL` (granite-embedding-97m-multilingual-r2, 384-dim, q8); all-MiniLM-L6-v2 is the server path's default (`CLAUDE_MEM_EMBEDDING_MODEL`) |
| Context injection | `src/services/context/ContextBuilder.ts` | 10,000-char cap (`ContextBudget.ts`), progressive disclosure, branch-scoped option |
| MCP recall | `src/servers/mcp-server.ts` (local), `src/server/mcp/recall-mcp-server.ts` (remote, read-only, 5 tools) | search → timeline → get_observations discipline |
| Viewer / My Work | `src/ui/viewer/` (`/viewer`), `src/ui/my-work/` (`/`), backend `src/services/work-view/` | |
| Integrations | `src/integrations/` (opencode-plugin dual v1/v2, pi-extension, dsh-plugin, imessage-observer, gbrain-import), `openclaw/`, `hermes/`, `cowork/` | |
| Install | `src/npx-cli/commands/install.ts`, `ide-detection.ts`, `src/services/install/` | `npx claude-mem install [--ide <id>] [--setup browser\|defer]`; `npm install -g` is SDK-only |
| Cloud sync | `src/services/sync/` | push: DB-as-queue, ack-stamped, dead-letter; pull: poll + transactional cursor, WebSocket advisory-only |
| TeamBrain | `src/services/teambrain/` | per-person sharing gates; apps excluded by default; gate enforced at capture |
| Skills | `plugin/skills/` (shipped to users) | mem-search, learn-codebase, knowledge-agent, how-it-works, wowerpoint, make-plan/do/babysit, … |
| Modes | `plugin/modes/` | `code`, `code--chill`, `code--[lang]` via `CLAUDE_MEM_MODE` |
| Server pieces | `services/sync-hub/` (Cloudflare DO per user), `services/sync-api/`, `services/viewer-host/` | closed cmem.ai Pro server is NOT in this repo |

## Integration tiers (state them honestly)

- **Capture + recall** (hooks + MCP or native plugin): Claude Code, Codex, Cursor, Kimi Code, ZCode, Kiro, MiniMax Code, Muse Code, AtomCode, Antigravity, Devin, Gemini CLI, Windsurf, OMP, T3 Code, OpenCode (≥1.3.4 incl. v2), OpenClaw, Hermes, Pi (capture source-reviewed for 1.0.2 and 1.0.4 only; Pi 0.79.6 is manual recall only, see `PiInstaller.ts`), DeepSeek Harness.
- **Search-only** (sessions not recorded): Copilot CLI, Goose, Roo Code, Warp, Zed, Amp.
- **Transcript-watched**: Grok Bot (no host hooks; watches chat logs, default CMEM Pro hosted).
- Never imply a search-only harness captures. Verify a harness's tier in `ide-detection.ts` + its adapter before claiming it.

## Data model essentials

- Observation types: decision, bugfix, feature, refactor, discovery, change (+ parser-emitted security_alert/security_note/sensitive). Fields: title, subtitle, facts, narrative, concepts, files_read/modified, prompt_number, discovery_tokens, platform_source, branch, commit_sha, tool_use_id, content_hash, reinforcement fields, sync_rev, origin_device_id.
- Summary fields: request, investigated, learned, completed, next_steps, files_read, files_edited, notes.
- Provenance (`platform_source`) is denormalized onto memory rows server-side; ingest requires it, never defaults to 'claude'.
- `<private>` blocks are stripped before storage/search/sync on automatic capture.

## Build, test, verify

```bash
npm run build        # sync manifests + build hooks + cloud work view + plugin lockfile
npm run typecheck    # root + viewer
npm test             # fast lane (bun scripts/test-lanes.ts fast)
# Narrower suites, one command each:
npm run test:integration
npm run test:sqlite
npm run test:search
npm run test:context
npm run test:server
```

- Requirements: Node ^20.19 || ≥22.12, Bun ≥1.2.16 (auto-installed by installer), bundled SQLite.
- User-facing words follow `docs/story.md`. Releases ship from `main` to npm; version lives in `package.json` and plugin manifests (synced by build).
- Memory injection starts on the **second** session in a project. Settings: `~/.claude-mem/settings.json`. Telemetry on by default; `npx claude-mem telemetry disable` opts out.

## Recall discipline (when answering from memory)

Always the full three steps, never index titles alone: `search` (compact index) → `timeline` (context around anchor) → `get_observations` (full details for filtered IDs, batched). Never claim real-time sync: batch + poll, WebSocket advisory only.

## Gotchas

- `plugin/hooks.json` ≠ `plugin/hooks/hooks.json` (Devin vs Claude Code wiring).
- `src/services/agent-runner/` is not the observer; it runs read-only task jobs (My Work refresh, install extraction).
- The disk hook spool is for non-inference metadata only; legacy live-observer spool entries are discarded without inference by `hook-spool-drain.ts`.
- A generator never starts on an empty buffer (avoids a paid INIT turn per prompt); starts are serialized per session.
- Postgres search degrades to keyword-only without pgvector ≥0.8.0 rather than failing boot.
- Cowork/Pro endpoint spec (`cowork/PRO-ENDPOINT-SPEC.md`) is a contract; deployed status must be verified live, not assumed from the spec.
- Version-sensitive facts in this skill (skill counts, schema versions, harness tiers) drift. Re-verify against the clone in hand before relying on them.
