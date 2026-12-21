# claude-mem memory for Hermes Agent

A Hermes memory provider. Hermes and your other coding agents share one claude-mem
memory per project.

## What it does

| Hermes event | claude-mem call | Why |
|---|---|---|
| `on_turn_start` | `POST /api/sessions/init` | Records each user prompt, in order |
| `post_tool_call` hook | `POST /api/sessions/observations` | Records each tool call after its prompt |
| `prefetch(query)` | `POST /api/context/semantic` | Notes that match this prompt, from every agent in the project |
| `system_prompt_block()` | `GET /api/context/inject` | The project's recent work, once at session start |
| `on_memory_write` (add/replace) | `POST /api/memory/save` | Hermes's own memory notes become claude-mem notes |
| `on_session_end` / `on_session_switch` | `POST /api/sessions/summarize` | Closes the session with its last answer |

- The project is never named here: each call carries the session's working
  directory and claude-mem works out the project the same way it does for Claude
  Code, so a Hermes session and a Claude Code session in one checkout share notes.
- Writes go through one background thread, in order, so Hermes never waits on
  them. Reads wait at most 3 seconds.
- Scheduled jobs and other non-primary Hermes agents read memory but record nothing.
- When claude-mem is not running, every call fails quietly; three failures in a row
  pause calls for 30 seconds.
- With `CLAUDE_MEM_RUNTIME=server` and `CLAUDE_MEM_SERVER_URL`,
  `CLAUDE_MEM_SERVER_API_KEY` and `CLAUDE_MEM_SERVER_PROJECT_ID` set through
  the active Hermes profile secret scope, the same events go to the hosted
  server's `/v1` API instead. If any value is missing or Hermes lacks scoped
  secrets, hosted recall and storage stay off.

## Install

```bash
npx claude-mem install --ide hermes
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

`npx claude-mem uninstall` removes the plugin files, puts back the memory provider
you had before, and removes the MCP entry only if the installer added it and it has not been edited since.

## Hermes catalog

When this plugin is listed in the Hermes catalog, `hermes plugins install claude-mem`
copies the reviewed commit to `$HERMES_HOME/plugins/claude-mem/`. The catalog install
does not add the MCP search server. Verify the selected provider in
`$HERMES_HOME/config.yaml` after enabling it:

```yaml
memory:
  provider: claude-mem
```

Until the listing is merged, install with `npx claude-mem install --ide hermes`.
Hermes's built-in `MEMORY.md` and `USER.md` stay on either way. Notes Hermes saves
there are also sent to claude-mem.

## Disclosure

- **Network.** By default the plugin sends session events over HTTP to the local
  claude-mem worker on `127.0.0.1`. The port comes from settings, or from the
  worker's own default when none is set. With `CLAUDE_MEM_RUNTIME=server` and a
  server URL, API key, and project id, the same events go to that hosted server's
  `/v1` API instead.
- **Reads outside this folder.** The plugin reads claude-mem environment variables
  and `settings.json` in the claude-mem data directory (`CLAUDE_MEM_DATA_DIR`,
  default `~/.claude-mem`). Only nonsecret settings are used from this file.
  Migrate older hosted credentials to Hermes. The plugin does not read Hermes `auth.json` or a `.env` file.
- **Shell.** Hosted mode runs `git rev-parse` in the session's working directory
  to name the project. It does not invoke a shell.
- **Background work.** Writes use one daemon thread. Each request times out.
  Three failures in a row pause calls for 30 seconds. The plugin does not start
  the worker. If claude-mem is not running, Hermes continues without these notes.
- **What is recorded.** User prompts, tool names, tool arguments, a tool result
  cut to 1000 characters, notes from Hermes's memory tool, and the last assistant
  message when the session ends. Text inside `<private>` and the other stripped
  tags is removed first.
- **Removal.** When Hermes supplies the full committed text on a memory removal,
  the plugin stores its length and SHA-256 digest under the active Hermes home
  in `claude-mem/removed.sqlite3`. It suppresses exact, whitespace-delimited
  matches in later automatic context within this profile, including identical
  entries in other projects and re-added text. Replacements preserve history.
  Removal does not delete shared worker data or cover MCP searches, other
  profiles, partial or rewritten summaries, or older hosts missing the committed
  text. Remove sensitive data in Claude-Mem separately.
- **No telemetry and no self-update.** A catalog install stays on the pinned
  commit until `hermes plugins update claude-mem`.
