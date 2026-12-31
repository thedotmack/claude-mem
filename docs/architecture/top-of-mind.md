# Top of mind, version 2: the how-to graph, asked from a primed corpus

The shared shape claude-mem and cmem.ai build to. Version 1 (Dec 23, 2026) put
every record in work_state rows; it still holds for everything this page does
not change. If one side has to change this shape, change this page (and the
shared contract it copies) first and tell the other side.

## Storage

- **New writes are observations.** Every mark, repeat, correction and miss is
  one new observation:
  - `type: "top_of_mind"`, `project: "__top_of_mind__"`, under the project's
    manual session (`manual-__top_of_mind__-claude`).
  - `metadata.cmem_tom_v1` holds the record (below). The title is
    `Top of mind: <event> <kind> <node or first words>`. The narrative is the
    one line, then a blank line and the longer words when there are any (a how
    node's full steps). The node *is* that observation.
  - Each write is stored through `SessionStore.storeObservations` with
    `skipTitleDedup: true` and `sourceEventKey: <event_id>`, so its
    `content_hash` is `event-…` and unique per write. Two identical repeats stay
    two rows on every device (the hash travels with the row; a pulled row is
    inserted `ON CONFLICT(memory_session_id, content_hash) DO NOTHING`).
  - Nothing is ever edited. A change is a new observation; the later write wins.
- **`shown` and `open` stay work_state events** (`top-of-mind:events`), as in
  version 1. They are high volume, move no prose, and their counting works.
- **Nothing already marked is lost or converted.** Readers fold version-1
  work_state item rows and `top_of_mind` observations by `item_id`, ordered by
  write time (work_state first on a tie). Old rows are never rewritten.

### The record, `metadata.cmem_tom_v1`

| Field | Type | Meaning |
|---|---|---|
| `v` | `1` | |
| `event` | `mark`, `repeat`, `correction`, `miss`, `layer3` | `repeat` and `correction` also carry the whole item state, so one row per write. `layer3` is one layer 3 run's record; it adds no item |
| `event_id` | string (uuid) | Also the write's `sourceEventKey` |
| `at_epoch` | number | ms |
| `item_id` | string | See item ids |
| `kind` | `rule`, `tool`, `how` | `how` is new; older readers skip it |
| `status` | `on`, `off` | |
| `set_by` | `owner`, `agent`, `my-rules`, `layer3` | `layer3`: a how node written from the memory observer's observation after a miss (see Layer 3). Callers of the mark route cannot set it. Older readers skip it |
| `text` | string | One line (a storage bound of 2,000 chars, the most a mark or import request takes; never cut when shown) |
| `title` | string or null | A how node's name, e.g. "publish a blog post" |
| `skill` | string or null | As in version 1 |
| `rule_id` | string or null | As in version 1 |
| `node` | string or null | A how node's key (`publish-a-blog-post/newsletter`), or the node a rule or tool sits under |
| `parent` | string or null | A how node's parent key; null for a top node. Cycles are refused |
| `links` | string[] | Node keys a step points to |
| `target` | `observation:<43>` or null | The marked observation (version 1's `observation`) |
| `sources` | `observation:<43>`[] | Related observations, rendered in the corpus when held |
| `key` | string or null | The stable key an import wrote a rule or tool under |
| `import` | `{graph, version, hash}` or null | Set by the import |
| `pinned` | boolean, optional | `true`: always keep it up. Written only by a write that sets it. A record without it changes nothing: the reader carries the last value forward, so a write from a version that doesn't know pins can't drop one |
| `dates` | string[], optional | When it came up before it was marked: `2006-04-09`, `2006-04` or `2006`. Written and carried forward like `pinned`; a write that has it replaces the whole list |
| `job` | string | Miss only: the job in a few words, ≤ 200 chars |
| `content_session_id`, `prompt_number`, `source_project`, `platform_source` | | Miss only |
| `layer3` | object | A layer 3 run record: `job`, `key`, `outcome` (`reobserved`, `learned`, `nothing_found`, `failed`, `turned_off_sources`; `turned_off_cap` is only read, from builds before the learned-node cap was removed), `miss_event_ids`, `tool_use_id` (the re-observation in the observer's queue), `learned_item_id`; a `reobserved` record also has `content_session_id`, `platform_source`, `source_event_ids` and `source_turns`. On a learned node's mark: `miss_event_ids`, `source_event_ids`, `source_turns` (local ids on the device that learned it), `tool_use_id` |

### Item ids

- how node: `tom_` + sha256(`how\n<node>`)[:20]
- rule or tool imported under a key: sha256(`<kind>\n<key>`)
- rule or tool marked by hand: sha256(`<kind>\n<observation>`), as in version 1

Re-pointing a node or a keyed rule keeps its id, history and score.

### Kept out of other views

`src/shared/hidden-projects.ts` lists `__observer_sessions__` and
`__top_of_mind__`. Only these sites use it: viewer search scope, project lists
and catalogs, viewer timeline pagination, the live broadcast and the Notion,
Hindsight and GBrain exports (`shouldEmitProjectRow`), and the vector index.
Unscoped non-viewer search leaves out `__top_of_mind__` only. Opening by id
(`get_observations`) is never narrowed. The v12.4.3 cleanup keeps naming the
observer project alone.

## Sync: older clients never see these observations

- Capability `top-of-mind-observations` in `X-Sync-Capabilities`, beside
  `top-of-mind-lists`.
- **Two pull decisions, one per kind of row**, each with its own stand-in:
  - work_state rows under `__top_of_mind__` (and their tombstones): held from a
    pull without `top-of-mind-lists`, stand-in `held_back: "top-of-mind"`;
  - observations under `__top_of_mind__` (and tombstones of entities that were
    one): held from a pull without `top-of-mind-observations`, stand-in
    `held_back: "top-of-mind-observations"`.
  A 17.20.x client has the first capability and not the second: it gets the
  lists and stand-ins for the observations, never their content.
- Catch-ups: `only=top-of-mind` stays work_state-only. `only=top-of-mind-observations`
  returns only the held observations, in seq order; the client runs it once
  (marker `top_of_mind_observations_catch_up`) and clears only its own stand-ins.
- **Push gate.** A hub that holds them back says so in its `GET /v1/sync/status`
  record: `capabilities: ["top-of-mind-observations"]`, beside `content_kinds`.
  Until a hub says so, CloudSync keeps `__top_of_mind__` observations in the
  local outbox (every observation reader built from the account exclusions, the
  recovery and repair readers, and the pending counts), and top of mind works
  locally. cmem.ai's `cmem-sync` adds the field in the claude-mem-pro follow-up.

## The graph

- A how node is an item of kind `how` with a `node` key. Every how node that is
  `on` is always in top of mind ("the top nodes are always in top of mind"),
  whatever its score. So is every rule and tool that is `on`: the score only
  orders them. A correction or age sinks an item; no count and no score
  takes one out. Only `status: off` does.
- **Order** of the listing, of the corpus tail and of the steps under a node:
  pinned first, then the highest score, then the newest use. Equal how nodes go
  by key. The jobs a prompt asks for still go by how well they fit.
- **A pin** (`pinned: true` on a mark or in a graph file) is the owner's
  "always keep this up". It changes the order and never the score, and setting
  one is not a repeat.
- **Dates** each add what a repeat on that day adds to the score, so an import
  starts in the order its past gives instead of all equal. A day counts from
  its noon, a month or a year from its middle (the one still running, from the
  middle of what has passed). A date still to come adds nothing.
- Link: `top-of-mind:<node>` opens the node's current mark observation through
  `get_observations` (local worker and MCP; hosted in the follow-up) and records
  an `open`. `observation:<43>` ids open through the same route. A doc id is
  found through `sync_entity_heads` (every pulled or pushed row, whatever its
  age) or a dead letter (a row the hub refused); else this device's own rows
  are hashed, at most 50,000: first those that never left it, then the newest.
- Import: `npx claude-mem top-of-mind import <path> [--off]` posts a graph file
  (`{graph, version, nodes, rules}`) to `POST /api/top-of-mind/import`. Running
  it twice writes nothing the second time; `--off` turns off what that graph
  added. A node or a rule may carry `pinned` and `dates`. A file that leaves
  `pinned` out keeps a pin set by hand; one that names it puts it back. The
  dates are the file's: without any, the entry has none. Neither is part of the
  import hash, so a graph imported before they existed is still unchanged.
  Nothing runs it by itself.

## The corpus (consecutive, append-only)

- Entries in the order their records arrived on this device: version-1
  work_state markers already present at the first prime come first, then every
  record not yet held, at the end, whatever its store or date. A record synced
  in late (an old device's work_state mark, an older `created_at`) still goes at
  the end, so the cached start never changes.
- An entry is a header line (entry number, item id, kind, node, parent, links,
  link, one-line text), then the mark observation in full, then the target
  observation and each source the device holds. Entry text is rendered once,
  with absolute dates, and stored in the corpus file, so its bytes never drift.
- "Last entry wins": an id that appears twice is current at its last entry.
  An appended entry is the item's folded state (its latest write by date), so
  a late write with an older date adds nothing.
- Scores travel in the tail, after the cached part: every `on` item id with its
  score (rules and tools highest first, then every `on` how node; a pinned one
  goes before the rest of its kind and its line ends in `pinned`), the working
  project, and the prompt (≤ 4,000 chars). An id that isn't listed was turned off.
- Re-prime when dead entries pass 30% of the estimated tokens, the corpus passes
  25,000 estimated tokens while it holds dead entries, or the model, system
  text, thinking or cache lifetime changes. A corpus of only live entries is
  never re-primed for its size. A key whose prime or extend fails waits 1
  minute before the next, doubling to 1 hour, until one succeeds. The corpus file (`<data dir>/top-of-mind/corpus.json`) is a
  derived cache; the SQLite timeline is the record.

## Asking

| Provider path | Layout |
|---|---|
| `claude` | A primed session (`maxTurns: 1`, persisted) forked per prompt: `resume: <head>, forkSession: true, persistSession: false`, the tail as the prompt. Prime, extend and fork share config folder, `cwd`, system text, model, thinking and `promptCacheTtl: '1h'`. No head yet: the whole corpus as one one-shot (system text = corpus system text + corpus, prompt = tail), and a prime is scheduled |
| `openrouter`, `openai-compatible`, `cmem` | Fixed prefix: system message = corpus system text + corpus, user message = tail. OpenRouter and the cmem.ai gateway (OpenRouter-shaped; it passes `session_id` through) also get body `session_id` = a hash of the corpus head |
| `gemini` | `generateContent` with the user's first Gemini key and model: `systemInstruction` = corpus system text + corpus (the same bytes every prompt, for Gemini's implicit cache), user turn = tail, `responseMimeType: application/json`. No `maxOutputTokens` (Gemini counts thinking against it); the deadline bounds the call |
| `codex` | One turn on top of mind's own Codex app-server (never the observer's pool, so it doesn't wait behind a batch), with the user's Codex path, model and effort. The app-server takes no system text or cache setting from us, so corpus system text + corpus + tail are the turn's input every prompt |

Every path asks the corpus of full observations once it has an entry. The
short layout (one line per item, every `on` item, no size cut) is used only
when no corpus can be read at all. The answer may run to 2,000 output tokens,
room for about 80 matches.

## The answer and the note

- Answer: `{"matches":[{"id","fit","next"?}],"miss":"<job or empty>"}`.
  `next` is one child of a matched how node to open one more step; a `next`
  that isn't a child is ignored. `miss` counts only when no how node matched
  (a fixed check in code).
- Outcomes: matches → `answered`; none and no miss → `no_match` (nothing shown);
  none and a miss → `missed` (nothing shown, one miss observation written).
- Note lines, rendered from the graph, never from model text:
  - `- How to <title> (<fit>% fit): <text> Open: top-of-mind:<node>`
  - each child, indented: `  - <title>: <text> Open: top-of-mind:<child>`, or
    `  - <title> → Open: top-of-mind:<target>` for a child that only points elsewhere
  - only the `next` child expands one more level
  - rules and tools as in version 1
- What's shown is every match the ask judges fits: the relevance bar is the
  model's own, since it is asked to include every item that clearly applies
  and nothing that only might, so every match it names with a fit above 0 is
  shown (a fit of 0 is the model saying it does not apply), the same as
  cmem.ai. No fixed fit floor, no count of matches, no count of children:
  every child of a match and every child of its `next` child.
- The one size bound is the host's: Claude Code drops a prompt hook's whole
  context past 10,000 characters, so the prompt hook sends `noteMaxChars`, the
  room its block has left, and the note fits it. Only then, lines go deepest
  first, the least used of a level before the rest, then the lowest-fit match's
  children, then the lowest-fit match; a line is never cut, and every line left keeps the `Open:` link of the node a
  dropped child sits under. An agent's own `top_of_mind` call sends none and
  gets every line.

### Test vector (the made-up CI graph, `tests/fixtures/top-of-mind/example-how-to.json`)

"publish a blog post about 17.20", answer
`{"matches":[{"id":"<publish-a-blog-post item id>","fit":92}],"miss":""}`:

```
Top of mind for this prompt:
- How to publish a blog post (92% fit): A choice comes first, because there are two blogs: Open: top-of-mind:publish-a-blog-post
  - newsletter: a separate site with its own RSS feed. Open: top-of-mind:publish-a-blog-post/newsletter
  - project blog: a markdown file in `docs/blog/`, with the newest post as the template. Open: top-of-mind:publish-a-blog-post/project-blog
```

Neither child has been used, so they are equal and go by key. "ok thanks", answer `{"matches":[],"miss":""}`:
`''`, outcome `no_match`, no events.

## Layer 3: re-observe a real miss and write what it finds

When a prompt asked for a job no how node covers, the ask writes one `miss`
(above). An agent's own `top_of_mind` call that misses, and an agent's own
memory search (the MCP `search` tool) that finds nothing, write one too. Claude-Mem is an observer: layer 3 hands the missed work to the memory
observer that is already running, and the observer re-observes it and writes the
observation. That observation becomes a how node the next question can match.
Layer 3 makes no model call of its own.

- **Which turn.** The prompt hook's ask names its turn. An agent's miss (its
  `top_of_mind` call, or a memory search whose answer and transcript archive
  were both empty, first page only) is filed under the turn in progress in its
  project: the active session whose user prompt was recorded last, at its
  current prompt number (`findCurrentTurnSession`). The search's job is the
  agent's query, private tags stripped and secrets redacted, at most 200
  characters; never the user's prompt. With no such session (an MCP client
  without Claude-Mem's hooks) the miss is recorded with no turn and counted as
  `skipped_no_turn`: there is no archived turn to re-observe.
- **When.** The summarize ingest calls `onTurnArchived` right after the turn's
  reply is archived, never awaited (`shared.ts`). The run waits 30 seconds (and
  again, up to three times, while the session still has observer work), then
  looks up every miss this device wrote with the turn's session and prompt
  number, oldest first. "Nothing applies", a timeout and a pulled miss start
  nothing.
- **What it hands over.** One page of the work: the missed turn's archived
  assistant replies and tool events first, then earlier archived turns that
  match the job's words (each read from just before the event the search
  matched), at most 16 events and 12,000 characters. Never the user's prompt
  (it only restates the job) and never an earlier re-observation.
- **How.** One tool event, `TopOfMindReobserve`, through the observer's own
  ingest and queue (`ingestObservation`, the path every PostToolUse event
  takes), filed under the missed turn by its prompt number (never by time, so
  a late Stop or a later prompt cannot take it). Its tool use id is
  `top-of-mind-layer3:<job key>:<miss event id>`, so one miss is handed over at
  most once: the queue's dedupe, the committed-tool-use record and the
  observation link all refuse it a second time. The observer applies its own
  rules: the provider the user chose, its quota cooldown, the capture off
  switch, `<private>` prompts and tags, excluded projects and tools. The event
  is not archived again and its page is not copied into the `tool_uses`
  backup; that row keeps only the job, so the observer's observation links back
  to it. A `reobserved` run record lists the miss.
- **What it writes.** Once the observer has stored observations for that tool
  use, a learned how node: `kind: how`, `set_by: layer3`, node
  `learned-<words>-<6 hex>` from the job's words (the same on every device),
  `text`/`title` the job, the narrative the observer's own title, narrative and
  facts (memory and host control tags stripped as the mark route does, secrets
  redacted), `sources` the observer's observations. Plus a `learned` run
  record. An answer with no observation closes as `nothing_found`; one still
  unanswered after a day was lost with the queue (a worker restart) and closes
  as `failed`. All are ordinary `__top_of_mind__` observations, so they sync
  like every other top-of-mind row and the corpus appends the node. The answer
  is looked for once the session's observer work is done, before every run,
  and at most hourly after any turn's Stop.
- **Once per miss, no loop.** Every real miss is handed over once; there is no
  wait between misses of the same job, and a new miss re-learns into the same
  node. A miss already listed by a run record (a repeated Stop, or the same job
  earlier in its turn) is never handed over again. A hand-over lists only its
  own turn's misses, so another turn's miss of the same job is its own.
  The observer's observation is not a prompt, so it writes no miss. The words
  never decide that a job is covered: the model's miss does. A node the owner
  turned off is never re-learned.
- **Bounded only by work, never by nodes.** Every learned node stays on; none
  is turned off to make room. Its notes are every observation the observer
  wrote for the re-observation, each a source. A learned node whose archived
  sources are all deleted on the device that learned it is turned off by a
  check (no observer work) that runs before every run and, at most hourly,
  after any turn's Stop, even with layer 3 off. An off keeps the row; it does
  not erase it. Both offs sync. One run at a time. At most 64 turns wait out their delay; past that a
  turn with a miss is queued at once. No miss is dropped for a full queue;
  nothing is persisted for replay and nothing runs at startup.
- **Trusted like any observation.** The node's steps are the memory
  observer's own observation, so it reads like every other how node, with no
  label. `status: off` takes a wrong one out.
- **Telemetry.** `top_of_mind_layer3`: outcome and evidence size. Never the
  job, the prompt, the steps, an id, a project or a model. The observer's own
  request is counted where every observer request is.

## cmem.ai follow-up (claude-mem-pro): "Top of mind reads observation marks"

1. `cmem-sync` holds back `__top_of_mind__` observations from clients without
   the capability (the two decisions, the new `held_back` value), answers
   `only=top-of-mind-observations`, and adds `capabilities` to its status reply.
2. Hosted search doesn't embed or index them.
3. `service.ts` folds `top_of_mind` observations with work_state, as the device does.
4. The hosted ask uses the fixed-prefix corpus layout.
5. Hosted `get_observations` opens `top-of-mind:<node>` links.

Until it ships, Cowork and Duet keep the version-1 hosted path (which skips
`how` and never sees the new observations), and the new notes stay on the
devices that wrote them.
