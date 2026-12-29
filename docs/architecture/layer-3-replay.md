# Layer 3 and question-driven observation

An observer might record that two cats appear in a series. A later question asks **which cats actually played with a marble**. The names alone cannot answer that question. We need to revisit what each animal did, separate interaction from proximity, and recognize the same animal across sightings.

The local worker can now keep the evidence for that second pass. A transcript records what a host reported. It can contain errors, claims, instructions and failed attempts. A tool result can contradict the agent's final reply.

## What gets recorded

**Archive transcript events** is on by default for new installs and upgrades. It applies to new turns when Memory capture and Keep conversation transcripts are on. To opt out, turn off **Archive transcript events** in Record and summarize or set `"CLAUDE_MEM_TRANSCRIPT_ARCHIVE_ENABLED": "false"`. Existing opt-outs are preserved. Capture adds no model call. Historical TITANS runs only when someone starts it.

```mermaid
flowchart TD
    A[Live prompt and tool hooks] --> B{Capture allowed?}
    B -->|Yes| C[Partial local events]
    B -->|No| D[Skip capture]
    E[Local Claude Code or Codex Stop] --> F{Turn matches?}
    F -->|Yes| G[Filter the visible turn]
    F -->|No| C
    C --> H[SQLite event archive]
    G -->|Replace live fragments| H
    H --> I[Compressed JSON records]
    H --> J[FTS5 terms]
```

The Stop hook reads the current turn from the host's local JSONL. It checks session and turn boundaries and the final reply. The worker checks the stored prompt and applies tool exclusions. A matching turn can include intermediate assistant messages, tool calls with inputs, outputs, errors and retries. Repeated delivery of an identical turn preserves its event IDs.

The archive is a normalized text record. It omits private blocks, hidden reasoning and raw images. An image description is useful only for what it actually describes. Reading the original pixels with a visual observer would be a separate feature. Existing redaction settings still matter. Tool inputs and output may contain sensitive information.

A missing, malformed, oversized or unsupported transcript leaves whatever eligible live events arrived, marked partial. The native handoff is bounded by the existing 5 MiB request limit and 4,096 events. The prompt check uses the existing transcript text limit of 200,000 characters. Other integrations can retain live fragments. There is no promise of byte-for-byte reconstruction or recovery of lost host events.

## Where the data lives

The default database is `~/.claude-mem/claude-mem.db`. A custom data directory moves it. Gzip reduces payload size and does not encrypt it. Index terms, metadata and saved findings remain readable locally. Disk use grows with retained history. Existing prompt, reply and tool stores still have their own copies.

| SQLite data | Purpose |
| --- | --- |
| `transcript_segments` | Existing prompt and final reply lookup by observation |
| `transcript_events` | Session, prompt number, sequence, part, timestamp, completeness flag, SHA-256 digest and one gzip member per fragment of up to 8,000 UTF-16 code units |
| `transcript_event_fts` | Contentless FTS5 index over tool names and text. Search inflates only selected records |
| `transcript_meta` and `transcript_meta_fts` | Explicitly saved local findings and their searchable text |
| `transcript_meta_events` and `transcript_meta_observations` | Indexed links between findings and their evidence |
| `observations` and `search_vectors` | Existing memory and semantic search, including ordinary conversation observations when indexed |

The new tables stay local. Returning evidence to a connected agent makes that evidence available in its context. Consider that agent's provider when deciding which projects to exclude. Disabling the option stops new capture and archive access. It leaves existing rows on disk. Deleting the prompt, its numbered summary or the session removes the corresponding archive records and index entries. This is a logical deletion, with no guarantee of physical erasure from backups.

## Backfill TITANS after upgrading

TITANS reads what the user and assistant said. For example, a tool observation might record a deployment while missing the user's correction to deploy only after the archive is ready. The historical pass can recover that correction on the original project's timeline.

After Layer 3 storage is ready, the local worker records the highest existing prompt ID once. This startup step runs no model and reads no transcript bodies. If there was history, the first session completion writes one line to the worker log with the command that counts past turns, `npx claude-mem observer backfill-titans`, and the one that observes them, the same with `--apply`. The worker does not count by itself: on a long history that held its thread for over 28 minutes and dropped live capture (#8430). A count or run someone starts works in short steps and rests as long as it works, so live capture still gets through. Saved source data must not trigger automatic paid backfill, and a later session end, restart, login or quota reset never starts one (`observer-lifecycle.md`, `AGENTS.md`). The person decides when to spend.

`--apply` runs on the person's own Claude-Mem observer, the same one that writes their other observations: the provider and model in their settings, through the one-request path live TITANS uses. Ollama answers only when someone chose it as their observer. Each window is one observer request with no retry and is billed like any other observer call. The observer's off switch, an unhealthy observer and a quota cooldown stop the run before its first request and between requests. There is no timer or retry queue.

With the local worker running, use these commands to check coverage or process history on demand. An explicit run considers all current local prompts, including imports made after the upgrade.

```sh
# Preview counts and estimated observer requests. No generation or writes.
claude-mem observer backfill-titans

# Process all eligible turns on your Claude-Mem observer.
claude-mem observer backfill-titans --apply

# Process up to ten new turns. Repeat to continue.
claude-mem observer backfill-titans --apply --limit 10

# Stop after at most five observer requests.
claude-mem observer backfill-titans --apply --max-paid-sends 5
```

`--max-paid-sends` accepts 1–50 requests per command. Long turns need multiple requests. A turn that cannot fit the remaining limit is left for the next run. The worker stops on an unhealthy observer, quota cooldown or provider failure. The CLI streams progress to stderr and prints aggregate JSON to stdout.

### Coverage and privacy

- The pass looks for a retained local human prompt and an assistant response. It reads compressed events through the last page, including intermediate assistant words. It falls back to older transcript segments even when the event table has never been created.
- For missing replies, it checks local Claude Code and Codex files for a unique match to an existing prompt by session, checkout, text, time and available native identity. There is no date cutoff. Ambiguous, unreadable, oversized (over 256 MiB), unanchored and unsupported sources can leave gaps. Replies that were interrupted or aborted are skipped. A summary cannot stand in for a reply.
- Memory, transcript, archive and conversation-observer opt-outs apply. Private turns, excluded projects, replica prompts, child agents and tool payloads are excluded. A setup-only prompt without a workspace sharing grant needs an explicit run. A grant for another account stays out. Saved TITANS observations follow ordinary memory and Cloud Sync settings. Raw transcripts stay out of the sync payload.
- Each exchange is independent. The observer reads long exchanges in bounded windows and must return valid TITANS blocks or an explicit skip for every window. An existing TITANS observation for that turn counts as covered. A newer observation elsewhere in the session does not hide an earlier gap.
- The worker rechecks the source and settings before committing. New memories and a receipt in `history_replay_receipts` commit together. The receipt holds a source key, digest and observation IDs, including an empty list for a valid skip. Reruns skip completed turns and preserve deleted results. Incomplete replies and changed evidence receive no receipt.
- In the report, `scanned` counts prompt rows inspected. `eligible` counts new exchanges with both speakers, including `native` matches. `windows` is the number of requests those exchanges need. `calls` counts actual requests. `completed` includes `nothingNoted` skips. `stored` counts new observations. Review `busy`, `changed`, `failed`, `limited` and `stopped` for partial runs.

## When ordinary search falls short

```mermaid
flowchart TD
    A[Question] --> B[Ordinary memory search]
    B -->|Sufficient| C[Answer from memory]
    B -->|Miss or explicit deeper read| D[Search archive terms]
    D --> E{Evidence sufficient?}
    E -->|Yes| F[Read and cite events]
    E -->|No| G[Plan from notes for the selected series]
    G -->|Evidence missing| H[Revisit selected events]
    G -->|Notes suffice| I[Search combined findings]
    H --> I
    I --> J{Coverage and support?}
    J -->|Yes| K[Answer with citations]
    J -->|No| L[Report gaps or inspect another page]
```

1. An eligible local `search` with a named project and zero ordinary hits can return up to five archived excerpts. For weak hits, repeat with `includeTranscripts=true`. Use `false` to skip this step. Exports, viewer feeds, incompatible filters and active branch scopes skip it. This does not change ordinary vector ranks.
2. A hit includes a session, prompt number, sequence, event ID and any same-turn observation IDs. `get_transcript_segment` can open that turn three fragments at a time. Pass the question and use `cursor=sequence-1` to start at the match. A calling agent can reread and cite the material directly.
3. For a different observation task, preview `reobserve_transcript`. A selected range or project page can contain relevant events even if **no word in the question appears in the archive**. With explicit `apply=true`, the user's own Claude-Mem observer proposes an observation rule, then extracts findings with exact, checked event quotes. It is the same observer that writes their other observations: the provider and model in their settings, through the request path TITANS uses. Each analysis window contains at most four fragments from one session. The service rejects unknown source IDs and unrelated observation citations.
4. MemSearch embeds the question and combined findings when its local embedding model is ready and idle. It ranks them by similarity. If unavailable it uses a temporary SQLite FTS5 index. The CLI uses this lexical path. No transcript text or temporary finding enters the persistent vector index. The synthesis step sees the full bounded candidate set including contradictory evidence.
5. A model selects supporting finding indices. For distinct counts, it groups evidence by identity. The code normalizes labels and counts unique groups. Evidence checks establish that quoted text exists. Identity resolution and whether the evidence supports the claim still require judgment. A similarity score cannot establish an interaction.

Top of mind's layer 3 is the one automatic use of this archive that saves ([top-of-mind.md](top-of-mind.md#layer-3-re-observe-a-real-miss-and-write-what-it-finds)). It runs only after a prompt that asked for a job no how node covers, because the owner asked for exactly that: "if it doesn't find an answer it re-observes and writes an observation". It reads one page of the work (assistant replies and tool events, never the user's prompt) and hands it to the memory observer that is already running, as one tool event through the observer's own ingest and queue. The observer writes the observation under its own rules (provider, quota cooldown, off switches, `<private>`); layer 3 makes no model call of its own. The page is not copied into the `tool_uses` backup or archived again, the observer's observation becomes a learned how node that syncs like other top-of-mind rows, and its sources' deletion turns it off. One miss is handed over at most once, with no retries, backfill or startup sweep.

A page covers up to 16 archived fragments. **Coverage is relative to the selected archive**, never a guarantee that every real-world event was recorded. Prefer an explicit session and turn range when the series is known. A partial, resumed, oversized or unfinished page yields findings without a whole-series answer. Inspect the remaining pages, combine cited findings and reconcile repeated identities before reporting totals. A preview costs zero model calls. Dynamic analysis costs at most one call per window plus planning and synthesis, up to 18 observer requests per page; the preview's `maxCalls` says how many. Each request is one send with no retry. The observer's off switch, an unhealthy observer and a quota cooldown stop a run before its first request and between requests. Archived events are stored without `<private>` blocks, so those never reach the observer. There is no automatic continuation, restart replay or paid recovery queue.

## Reusing evidence after a clarification

If the original notes answer the revised question, cite them directly. For
example, a deployment summary and an earlier note about a timeout might
together identify the successful retry. A question about the timeout duration
may still require the tool result. Use the clarified question and keep the
same scope when requesting another pass.

The worker reads the bounded archive page locally to validate access and
coverage. Up to eight ordinary observation titles and their short, redacted
facts help the planner identify gaps. These hints alone cannot support an
answer in this pass. It considers up to eight recent linked notes per turn, newest first
within an 8,000-character budget across the page. Every cited event and linked
observation must be in scope. It rechecks this evidence before inference and
before returning or saving findings. A saved note has source IDs but no stored
quote. The planner can skip extraction when those notes suffice.

The focused observer uses TITANS conversation categories when relevant and
records quotes with event IDs. For sums, the model proposes one quantity per
contributing event and cites the quantity and qualifying action together.
The worker checks the references and computes the sum. Distinguishing two
accounts of one event from two independent events still requires judgment.

A null quantity excludes an entire event from a sum. The worker accepts it
only when the original event is a single explicit exclusion or duplicate
statement and all linked findings in the pass reproduce it verbatim. The
observer must cite the finding and copy the phrase establishing exclusion.
If one event reports completed work for one service and excludes another,
the completed work still counts. The worker withholds the total if it cannot
verify the contribution or the exclusion, including when the wording falls
outside the supported English patterns or a note paraphrases the exclusion.

In the report, `reusedIds` identifies saved notes, `revisitedEventIds` identifies
events sent for extraction, and `newFindingIndexes` points into `findings`.
Use `matched` to distinguish evidence for the answer from other candidates.
The CLI's explicit `--save` keeps prior notes and indexes the additions in the
local full-text index. When using MCP, request saves separately.

## Try it

```sh
# Preview ranked passages from the project. No inference.
claude-mem observer dream --project orchard --question "What caused the rollout to stall?"

# Preview a series irrespective of literal matches, then re-observe it with your observer.
claude-mem observer dream --project orchard --session-db-id 42 --from 3 --to 5 \
  --question "Which retries hid a timeout?" --dynamic
claude-mem observer dream --project orchard --session-db-id 42 --from 3 --to 5 \
  --question "Which retries hid a timeout?" --dynamic --apply
```

`--apply` runs in the local worker on your Claude-Mem observer, so the worker must be running. The observer's model comes from your settings. Use `next.from` and `next.cursor` for a session range, or `next.cursor` alone for a dynamic project scan. A project cursor is an event ID. A session cursor is a sequence number. An explicit `--apply --save` stores verified findings with links. The MCP re-observation call is read-only. Its separate `save_meta_observation` tool accepts a finding and cited IDs on explicit request.

## How to trace a finding

```mermaid
flowchart TD
    M["#M7 · Pip batted the bead"] -->|Based on| O["#31 · Two cats appeared"]
    M -->|Quotes| E["#E82 · Pip batted a glass bead"]
    M -->|Quotes| R["#E87 · Pip chased it again"]
    O --> T[Original turn]
    E --> T
    R --> U[Later turn in same session]
```

These IDs are illustrative. Each saved finding must cite at least one event. Any cited observation must belong to a cited turn in the same session and project. A turn the first observer missed can still support a finding. Opening a source turn returns its linked notes. Deleting a cited event or observation invalidates the finding and all its links. Changing a cited observation's relevant content or replacing an archived turn also invalidates dependent findings.

## How to evaluate it

Freeze a post-capture snapshot and keep `--save` off. For each question compare ordinary retrieval, archive excerpts, and fresh observation with a second search. Hold source scope and response budget fixed. Track answer support, corrections to wrong answers, abstentions, coverage gaps, model calls, time and peak memory. Evaluate repeated identities, non-interactions and absent evidence. Switch the order of questions and check that the stored graph is unchanged.

The regression fixture for the cat example uses scripted model outputs and vectors. It tests citation checks, rank order, deduplication and isolation. It does not measure a live model's accuracy or establish a benchmark improvement.
