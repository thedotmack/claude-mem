# Codex Subscription Provider

Use an existing ChatGPT subscription through a locally installed Codex CLI.
No OpenAI API key is used. To keep your existing primary provider and use Codex
only during its quota hold, set `CLAUDE_MEM_QUOTA_FALLBACK_PROVIDER` to `codex`.
See [Quota Fallback](public/usage/quota-fallback.mdx).

1. Install Codex CLI and run `codex login` as the user running claude-mem.
2. Run `npx claude-mem install --provider codex` (optionally add `--model gpt-6-luna`), or select Codex in the viewer, or set `CLAUDE_MEM_PROVIDER` to `codex` in `settings.json`.
3. Restart the claude-mem worker.

If `--model` is omitted, the installer keeps any saved Codex model. On a first
install the model setting is empty, so Codex chooses its default. To return to
that default after choosing a model, clear the Codex Model field in the viewer
or set `CLAUDE_MEM_CODEX_MODEL` to an empty string in `settings.json`.

Optional settings:

| Setting | Default | Purpose |
| --- | --- | --- |
| `CLAUDE_MEM_CODEX_MODEL` | empty | Use Codex's default model, or name a model available to your subscription. |
| `CLAUDE_MEM_CODEX_REASONING_EFFORT` | `low` | Reasoning effort. Override in `settings.json` or the environment when the selected model supports a different effort. |
| `CLAUDE_MEM_CODEX_PATH` | `codex` | CLI executable, resolved through PATH unless an explicit path is supplied. Set it in `settings.json` or the environment; the settings API does not accept executable paths. |

Each request uses the observer's shared deadline, `CLAUDE_MEM_LLM_TIMEOUT_MS`
(180 seconds by default); oversized-field condensation uses
`CLAUDE_MEM_FIELD_OPTIMIZE_TIMEOUT_MS`, as it does for every provider.

The provider uses `codex app-server` over stdio. It reuses claude-mem's existing
observation, summary, payload compression and persistence workflow. Requests
use ephemeral threads in a private workspace with tools, MCP servers, hooks
and project instructions disabled. The CLI manages subscription authentication;
claude-mem does not store credentials in its own settings.

File-backed ChatGPT login in `CODEX_HOME/auth.json` (or `~/.codex/auth.json`) is
required. On Unix, the auth file must be owned by the worker user and private
to that user. API-key login is rejected. Use a Codex CLI version that supports
app-server ephemeral threads and instruction-source attestation; unsupported
protocol responses fail rather than silently relaxing isolation.

What happens after a failure depends on its cause.

- After a spent usage limit or a refused login, new activity can trigger one
  check after the 30-minute cooldown. A successful request clears the pause.
- A missing CLI, a missing ChatGPT login or an auth file other users can read
  triggers a `codex_cli` setup warning. The next eligible start can check again
  after five minutes. For a missing login, run `codex login status` as the
  user running claude-mem. If needed, run `codex login` and sign in with ChatGPT.
- Quota and authentication pauses, including a missing ChatGPT login, discard
  pending observer inputs. Signing in does not replay them. Saved memories remain available.
- Timeouts and connection faults resume on the observer's transport backoff.

When testing from source, build the worker with `node scripts/build-hooks.js`
before starting it. The installer requires a release that includes the Codex
worker bundle.

### Concurrent requests

`CLAUDE_MEM_CODEX_MAX_CONCURRENT_AGENTS` defaults to `2` (integer 1-8; invalid values use 2). Set it in settings.json; the settings API does not expose this key. Restart the worker after changing it. Requests enter a FIFO pool of exclusive app-server clients, each with its own private workspace and process. Queued cancellation does not send a request; shutdown cancels work and closes every client. Quota/setup admission is checked immediately before sending, and failures publish cooldowns before the slot is reused. Already admitted concurrent requests may still finish after a quota failure.

### Observation backlog batching

Codex immediately combines up to `CLAUDE_MEM_CODEX_OBSERVATION_BATCH_SIZE=8` observations (integer 1-32). The rendered observation turn is capped by `CLAUDE_MEM_CODEX_OBSERVATION_BATCH_MAX_CHARS=32000` (integer 4000-128000); invalid settings use defaults. This budget excludes prior conversation history. There is no wait to fill a batch. FIFO summaries, prompt numbers, working directories, and agent attribution changes stop a batch. Each input retains its timestamp, tool fields, tool-use ID and pending ID. Oversized next items run separately through existing field compression; an oversized first item uses explicit field elision after compression to respect the cap (if even its metadata does not fit, both fields are elided).

Only included items are claimed, and the existing response/storage path acknowledges them after an accepted response (including an explicit `<skip_summary />`). A reply that is neither XML nor the skip sentinel asks for the whole batch once more, like any provider's. Transport pauses and conversation recycling can retain live work within the buffer limits. Other providers keep single-observation requests. A process crash clears the in-memory buffer.
