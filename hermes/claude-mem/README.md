# claude-mem memory for Hermes Agent

A Hermes memory provider that keeps claude-mem notes per project and per Hermes
profile. Sharing them with your other coding agents is a setting.

## What it does

| Hermes event | claude-mem call | Why |
|---|---|---|
| `on_turn_start` | `POST /api/sessions/init` | Records each user prompt, in order |
| `post_tool_call` hook | `POST /api/sessions/observations` | Records each tool call after its prompt |
| `prefetch(query)` | `POST /api/context/semantic` | Notes that match this prompt, from this profile's work in the project |
| `system_prompt_block()` | `GET /api/context/inject` | The project's recent work, once at session start |
| `on_memory_write` (add/replace) | `POST /api/memory/save` | Hermes's own memory notes become claude-mem notes |
| `on_session_end` / `on_session_switch` | `POST /api/sessions/summarize` | Closes the session with its last answer |

- **Profile isolation by default.** Each Hermes profile is scoped under its own
  project namespace (`hermes:<profile>::<project>` derived from the active
  Hermes home path), so automatic recall in one profile never brings in another
  profile's notes from the same folder. This scopes recall, not storage: every
  profile uses the same worker database, the worker files raw tool results under
  the plain project name, and its MCP search tools can read every project. For
  full separation, give each profile its own `CLAUDE_MEM_DATA_DIR`,
  `CLAUDE_MEM_WORKER_PORT` and worker, with the same two values set for Hermes
  and for that worker. To opt in to sharing memory
  across Hermes profiles and with other coding agents in the same checkout, set
  `CLAUDE_MEM_HERMES_SHARE_PROFILES=1` in the environment or
  `~/.claude-mem/settings.json`.
- Writes go through one background thread, in order, so Hermes never waits on
  them. Reads wait at most 3 seconds.
- Scheduled jobs and other non-primary Hermes agents read memory but record nothing.
- When claude-mem is not running, every call fails quietly; three failures in a row
  pause calls for 30 seconds.
- With `CLAUDE_MEM_RUNTIME=server` and `CLAUDE_MEM_SERVER_URL`,
  `CLAUDE_MEM_SERVER_API_KEY` and `CLAUDE_MEM_SERVER_PROJECT_ID` set through
  the active Hermes profile secret scope, the same events go to the hosted
  server's `/v1` API instead. `CLAUDE_MEM_SERVER_URL` must use `https://`
  (plain `http://` is allowed only on loopback hosts such as `127.0.0.1`,
  `localhost`, or `[::1]`), and HTTP redirects are refused when an
  `Authorization` header is attached. If any value is missing, the URL is
  rejected, or Hermes lacks scoped secrets, hosted recall and storage stay off.

## Hermes catalog install (recommended)

When installed from the Hermes catalog:

```bash
hermes plugins install claude-mem
```

This copies the reviewed commit to `$HERMES_HOME/plugins/claude-mem/`. The
catalog install does not set `memory.provider` and does not add the MCP search
server. Enable the provider in `$HERMES_HOME/config.yaml`:

```yaml
memory:
  provider: claude-mem
```

To run **only** the local claude-mem worker at a pinned version (requires Node
and Bun), without touching the catalog-reviewed plugin or any other agent:

```bash
npm install --prefix ~/.claude-mem/hermes-worker claude-mem@17.18.1
bun ~/.claude-mem/hermes-worker/node_modules/claude-mem/plugin/scripts/worker-service.cjs start
```

Use `stop` in place of `start` to stop it. (`npx claude-mem start` only starts a
worker that `npx claude-mem install` already set up.)

> Do **not** run `npx claude-mem install --ide hermes` after a catalog install
> unless you intend to replace the catalog-reviewed files in
> `$HERMES_HOME/plugins/claude-mem/`.

## Standalone install (outside the Hermes catalog)

If you are not using the Hermes catalog and want the claude-mem CLI to install
both the plugin and its MCP search server:

```bash
npx -y claude-mem@17.18.1 install --ide hermes
```

This copies the plugin to `$HERMES_HOME/plugins/claude-mem/` (default
`~/.hermes/plugins/claude-mem/`), and in `$HERMES_HOME/config.yaml` sets:

```yaml
memory:
  provider: claude-mem
mcp_servers:
  claude-mem:
    command: "/path/to/node"
    args:
      - "/path/to/claude-mem/plugin/scripts/mcp-server.cjs"
    enabled: true
```

The MCP entry gives Hermes claude-mem's search tools (`dumb_search`, `search`,
`timeline`, `get_observations`, `save_memory`). An existing `mcp_servers.claude-mem`
entry you wrote yourself is left alone.

`npx -y claude-mem@17.18.1 uninstall` removes the plugin files, puts back the
memory provider you had before, and removes the MCP entry only if the installer
added it and it has not been edited since.

Hermes's built-in `MEMORY.md` and `USER.md` stay on either way. Notes Hermes saves
there are also sent to claude-mem.

## Disclosure

- **Network.** By default the plugin sends session events over HTTP to the local
  claude-mem worker on `127.0.0.1`. The port comes from settings, or from the
  worker's own default when none is set. With `CLAUDE_MEM_RUNTIME=server` and a
  server URL, API key, and project id, the same events go to that hosted server's
  `/v1` API instead. Hosted mode requires `https://` for `CLAUDE_MEM_SERVER_URL`
  (except on `localhost` / loopback addresses) and refuses HTTP redirects when
  an `Authorization` header is sent.
- **Reads outside this folder.** The plugin reads claude-mem environment variables
  and `settings.json` in the claude-mem data directory (`CLAUDE_MEM_DATA_DIR`,
  default `~/.claude-mem`). Only nonsecret settings are used from this file.
  Migrate older hosted credentials to Hermes. The plugin does not read Hermes `auth.json` or a `.env` file.
- **Shell.** Runs `git rev-parse` in the session's working directory to derive
  the checkout project key (isolated per Hermes profile by default unless
  `CLAUDE_MEM_HERMES_SHARE_PROFILES=1` is set). It does not invoke a shell.
- **Background work.** Writes use one daemon thread. Each request times out.
  Three failures in a row pause calls for 30 seconds. The plugin does not start
  the worker. If claude-mem is not running, Hermes continues without these notes.
- **What is recorded.** User prompts, tool names, tool arguments, a tool result
  cut to 1000 characters, notes from Hermes's memory tool, and the last assistant
  message when the session ends. Text inside `<private>` and the other stripped
  tags is removed first.
- **Removal.** When Hermes supplies the full committed text on a memory removal,
  the plugin stores its length and SHA-256 digest under the active Hermes home
  in `claude-mem/removed.sqlite3` (retaining the newest 256 distinct lengths and
  evicting older ones rather than disabling recall). It suppresses exact,
  whitespace-delimited matches in later automatic context within this profile,
  including identical entries in other projects and re-added text. Replacements
  preserve history. Removal does not delete shared worker data or cover MCP
  searches, other profiles, partial or rewritten summaries, or older hosts
  missing the committed text. Remove sensitive data in Claude-Mem separately.
- **Telemetry and updates.** This Hermes plugin itself sends no telemetry and
  does not self-update (a catalog install stays on the pinned commit until
  `hermes plugins update claude-mem`). The separate local `claude-mem` worker
  sends anonymous usage analytics by default; opt out at any time with:

  ```bash
  npx -y claude-mem@17.18.1 telemetry disable
  ```
