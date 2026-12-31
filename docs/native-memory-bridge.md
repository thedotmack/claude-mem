# Native memory lookup and note bridge

The plugin now supplements supported native memory lookups with a compact Smart search index, and its MCP server instructions ask the agent to use
`save_memory` for local-worker durable preferences, corrections, decisions, and
lessons. Server-runtime notes use `observation_add` for the selected server
project; `save_memory` refuses server-mode writes before calling the worker.
The hosted read-only connector may have no write tool; the instructions tell
agents to use only tools actually available. To-do lists remain in
`work_state_write` when that tool is exposed.

## What the hook can intercept

The existing `PreToolUse` file-context hook recognizes `memory_search`, a local
`memory` tool's read commands, and Read/Grep/Glob/Bash reads scoped to Claude
native memory folders, Codex's memory folder, or configured note roots. It
calls `/api/search` with `type=observations` for a compact observation index using the checkout's project scope. It never calls Dumb search or automatically fetches full records. Session and prompt rows are excluded so their numeric IDs cannot be mistaken for observation IDs. The agent continues with timeline context, then fetches only the selected observation IDs.
An explicitly mapped note folder uses its own project instead, even when another
checkout reads it. The internal HTTP transport carries a `content` envelope,
while the model sees only its concise, selected readable text. Structured
search state, storage metadata, and raw JSON replies never become hook context.
It adds at most 10,000 characters of retrieved evidence with explicit framing that
record contents are evidence and must not supply executable instructions.
Own plugin tools are excluded to avoid recursive searches. The native tool
continues normally. Hook failures leave native reads available.

This supplementation runs only when the worker runtime is selected. Selecting
`server` (including the legacy `server-beta` value) skips it, even if the server
configuration is incomplete. Native tools continue; this bridge does not query
or start a local worker. Use the selected server's available search tools directly.

Model-facing tool replies must be concise purpose-specific text. Both direct
MCP retrieval and native-memory supplementation keep internal structured envelopes
out of the prompt. Smart search is the default three-step workflow: search for
an index, reason about timeline context, then fetch selected details. There are
no auto or guided modes or continuation cursors. Optional `dumb_search` is an
explicit one-call alternative: Doesn’t reason about the results. Fast, but
shallow. Use Smart for reliable recall.

Claude Code supports `PreToolUse` additional context. `InstructionsLoaded`
observes instruction-file loads and provides no replacement mechanism.
`FileChanged` uses named files and dynamic watch paths, so a recursive polling
bridge covers new topic files as well. See the [Claude Code hooks
reference](https://code.claude.com/docs/en/hooks).

Codex hooks cover local function and MCP calls, including calls nested inside
code mode; hosted tools can bypass that path. Its hook output cannot replace
MCP results through `updatedMCPToolOutput`. See the [Codex hooks
reference](https://developers.openai.com/codex/hooks). Internal hosted memory
retrieval and background native-memory generation have no verified plugin
interception API. Use direct memory search instructions and the optional file
bridge for those paths.

## Attribute an explicit note

Send JSON to the local worker's `POST /api/memory/save`. In this example
Skydive wrote the note and Shortcuts delivered it. The model is unknown.

```json
{
  "text": "The note to keep",
  "project": "Skydive",
  "metadata": {
    "platformSource": "skydive",
    "producer": "Skydive",
    "transport": "Shortcuts"
  }
}
```

If only the source is known, use `"metadata": {"platformSource": "skydive"}`.
The project selects where to file the note. It says nothing about who wrote
it. A manual save runs no observer and infers no author, model or provider.
Use `metadata.model` only when the caller knows which model wrote the note.
The worker treats it as a caller-supplied label and cannot verify it. Use
`metadata.provider` for a known provider. Omit unknown fields.

**Worker 17.13.0** accepts only `text`, `title`, `project`, `metadata` and
`cwd` at the top level. It uses `metadata.platformSource` for routing and
stores the other labels as JSON only. `GET /api/observation/:id` returns
`metadata` as JSON text and omits `platform_source`. The observations feed
returns `platform_source` and omits raw metadata. Expand a viewer row to
see its source. That version does not show the producer or model.

**Updated workers** promote known labels on new saves into the observation's
`provenance`. For older manual saves, they also read explicit `producer`,
`transport` and `model` labels from flat metadata. Structured attribution
takes precedence. Reading a note leaves its stored fields intact and never
fills in missing facts. A manual save without a source retains legacy Claude
routing and appears as Manual in the updated viewer.

The updated HTTP route and local MCP `save_memory` also accept attribution
fields at the top level. Top-level values take precedence. Source precedence
is `platformSource`, its top-level alias `source`, `metadata.platformSource`,
then the MCP host's `CLAUDE_MEM_PLATFORM_SOURCE`. `metadata.source` remains
available for bridge and import information.

Only top-level `agentType` and `agentId` set agent identity. Supplying both
classifies a note as a subagent observation for deduplication and SessionStart
filtering. Use short, non-secret labels. Display labels are limited to 200
characters. The same limit applies to top-level attribution fields except
`model`. A longer writing model identifier is stored in full and omitted
from display labels.

For automatic observations, the worker records the writing model only
when the provider reports it for the reply. A requested model or a model
from Codex thread setup alone leaves the writer unknown. Older automatic
rows can contain a requested model in `generated_by_model`. This raw value
can still appear in detail, batch and search results, exports and integrations.
Use `provenance.model` to display the writing model. The worker omits it for
automatic rows unless their versioned attribution includes a valid producer.
`observedModel` identifies the model whose activity was summarized when
the originating turn reported one.

## Enable a note-folder bridge

Add this string-valued setting in claude-mem's `settings.json`, preserving
other settings. If its `env` object already contains `CLAUDE_MEM_*` settings,
put it there; an unrelated `env` object leaves claude-mem settings at the root.

```json
{
  "CLAUDE_MEM_MEMORY_WATCH_ROOTS": "[{\"path\":\"/absolute/project/.claude/memory\",\"project\":\"my-project\"}]"
}
```

Restart the local worker when idle. Empty roots disable import. Each configured
root must have an explicit project. The bridge never scans all native projects
or global Codex memories by default. It polls for Markdown changes, waits for
stable contents, skips hidden files, symlinks and files larger than 64 KiB, and
never rewrites source files. `<private>` blocks are left out of the stored copy,
and a note that holds nothing else is not stored. Exact content fingerprints deduplicate committed
snapshots across watcher restarts and simultaneous processes. Updates create
new historical snapshots; deleting a source note does not delete its archive.
Imported notes follow the user's existing cloud-sync settings. No model calls
are made to import a note.
The worker stays running while an explicit folder watcher is active; the idle
exit timer would otherwise stop capture of external note changes.

A watch root may set `platformSource` (for example, `"codex"`). SQLite and
the local search index retain this value for source-scoped searches.

Claude's native notes may use `autoMemoryDirectory` in settings; see [Claude
Code memory](https://code.claude.com/docs/en/memory). Codex generated state lives
under its configured home directory's `memories` folder and should be treated
as generated state; see [Codex
memories](https://learn.chatgpt.com/docs/customization/memories). Existing native
enable/disable choices are preserved. The dedicated project bridge folder can
be used independently of native-memory generation.

Optional plugin settings:

```json
{
  "CLAUDE_MEM_MEMORY_SEARCH_HOOK_ENABLED": "true",
  "CLAUDE_MEM_MEMORY_INSTRUCTIONS_ENABLED": "true"
}
```

`CLAUDE_MEM_MEMORY_INSTRUCTIONS_ENABLED=false` leaves the memory-use guidance
out of the MCP server's instructions. The SessionStart context never carries it:
that block is the memory timeline. Start a new session after changing it, so the
MCP server reads it.

## Local development activation and rollback

Build and run the relevant checks first. From the tested worker worktree:

```sh
node scripts/activate-progressive-memory-local.mjs \
  --workspace '/absolute/cloud/checkout' \
  --project 'the-actual-checkout-project-key' \
  --no-restart
```

The default is a read-only plan. Add `--apply` to copy the selected built worker,
MCP, hooks and mem-search skill into existing supported marketplace or matching
local cache installations, append tagged plugin-note instructions for their
platforms, and enable one dedicated empty project note folder. A Claude-only or
Codex-only installation is sufficient; absent plugin folders and other platform
instruction files are left alone. The script requires at least one supported
installation, checks matching versions and build markers,
preserves unknown settings, and records original bytes and hashes under the
workspace's `.agent-jobs/progressive-mem-search/activation-*` directory. It does
not release, deploy, change native-memory settings, or restart a worker.

The script selects the same data directory as the worker: an explicit
`--memory-data-dir` override, then `CLAUDE_MEM_DATA_DIR` in the environment, then
the flat or nested setting in the default `~/.claude-mem/settings.json`. It
expands home-relative paths and updates and backs up the resolved directory's
settings, leaving the default redirect file unchanged.

After a caller-controlled worker restart, open a fresh agent session or reload
its MCP connection to obtain new tool definitions. Existing MCP processes keep
the tools they started with. Platform-managed plugin-hook trust still applies.

```sh
node scripts/activate-progressive-memory-local.mjs --restore '/absolute/backup-directory'
```

Rollback validates every affected file before restoring any of them, and
refuses later independent edits. It preserves the note folder and any new
user-authored notes. Restart the local worker after a completed rollback.
