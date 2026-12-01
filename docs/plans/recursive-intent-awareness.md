# Recursive intent awareness

Status: plan only. Nothing in this document is built. Alex approves the plan before any phase is implemented.

Estimates are agent hours for one implementation agent that already has this repo open. They are not calendar time.

## Primary goal

A new session already knows what the user wants right now — a few lines such as "finish things end to end" or "check, don't guess" — kept current from the user's own prompts, without the user asking for it or restating it.

The name is **awareness**. The list is the awareness list. The seven-line block in the session-start context is the awareness cache. Do not call this user state.

## What this is not

Owner-goals (`plugin/skills/owner-goals/SKILL.md`, list `owner-goals`) already maps prompts into focus areas, asks, and rules, with dated quotes. It is a skill a person or a refresh runs. `isSessionStartWorkStateList` in `src/services/context/sections/WorkStateRenderer.ts` keeps that list, My Rules, and My Focus out of the session-start block on purpose.

Awareness is the automatic, smaller, always-visible cousin:

| | Owner-goals | My Rules | Awareness |
| --- | --- | --- | --- |
| When it runs | A refresh or the skill | When rules are saved | Once, after a summary is stored |
| What it holds | Focus areas and finishable asks | If-then rules the owner approved | What the user wants right now, weeks-scale |
| Shown every session | No | Via `MY-RULES.md`, not the timeline | Yes, about seven lines in the context cache |
| One odd session can rewrite it | The skill replaces a snapshot, but kept titles stay | Owner decisions stick | No. Statement text is sticky. See Phase 1 |

Do not write awareness into `owner-goals`, `my-rules`, `my-focus`, or `MY-RULES.md`.

## Phase 0: Documentation discovery

**How this serves the primary goal:** The pass has to hook the real summary write, store in the real work-state log, and ride in the real context cache. Those three places already exist. This phase names them so later phases copy them.

### Allowed APIs

**Summary write (the hook).** The Stop hook, not SessionEnd, writes the summary.

- Plugin wiring: `scripts/build-hooks.js` maps `Stop` to `hook claude-code summarize` and `SessionEnd` to `session-end`.
- `src/cli/handlers/summarize.ts` `summarizeHandler.execute` hands the event off live. `src/shared/observer-work-policy.ts` `isLiveObserverEvent` includes `summarize`. SessionEnd is a durable spool and only schedules wrap-up. It does not store a summary.
- `src/services/worker/http/shared.ts` `ingestSummarize` calls `SessionManager.queueSummarize`, then the generator.
- The prompt is `buildSummaryPrompt` in `src/sdk/prompts.ts`. The model call is the summary tier: `ClaudeProvider.getSummaryModelId` (around line 1665) via `resolveSummaryTierModel`. `CLAUDE_MEM_TIER_SUMMARY_MODEL` empty means the normal model (`src/shared/SettingsDefaultsManager.ts`).
- The row lands in `processAgentResponse` (`src/services/worker/agents/ResponseProcessor.ts`). `sessionStore.storeObservations(...)` returns `summaryId`. The batch is confirmed at `sessionManager.confirmClaimedMessages` (around line 1199). That confirm is the irreversible step. After it, a crash must not replay the observation batch.
- A summary is stored per `prompt_number` (`session_summaries`), and an empty progress summary is not stored (`docs/architecture/summary-content.md`). The pass runs per **stored summary**, which is per turn that had something to record, not once per Claude session and not on `<skip_summary />`.
- The turn's prompt text is `SessionStore.getUserPrompt(contentSessionId, promptNumber, sessionDbId)` (`src/services/sqlite/SessionStore.ts`, around line 4431). `''` means the turn is private. `null` means no row.

**Work state (the canonical list).**

- Table `work_state_entries`: append-only, latest value of each key wins. `src/services/sqlite/work-state.ts` `appendWorkStateEntry`, `getWorkStateEntries`, `foldWorkStateList` in `WorkStateRenderer.ts`.
- One write is at most 2,000 characters of JSON (`MAX_WORK_STATE_FIELDS_JSON_CHARS` in `src/services/work-view/work-state-limits.mjs`). The HTTP route checks this with `isWorkStateFields` (`src/shared/work-state-fields.ts`). `appendWorkStateEntry` does not, so a direct writer has to check before it inserts.
- My Rules and My Focus are rejected on `POST /api/work-state/entries` (`WorkStateRoutes.ts` around lines 91–100) so an agent cannot rewrite them. Awareness must get the same rejection. The worker writes with `appendWorkStateEntry`, not the agent tool.
- Rows sync as content kind `work_state` with no extra registration (`src/services/sync/CloudSync.ts`, `SyncApply.applyWorkState`).
- The person's one list, not one list per repo, uses the home project: `WorkViewRoutes` `this.homeProject ?? getProjectContext(homedir()).primary` (around line 1499). My Rules already lives there (`src/services/work-view/my-rules.mjs`).

**Context cache (the seven lines).**

- `ContextBuilder.buildAgentContextOutput` (`src/services/context/ContextBuilder.ts`, around line 171) renders header, then health, then work state, then timeline.
- The header is `renderHeader` in `src/services/context/sections/HeaderRenderer.ts`. The budget fitter drops full observations, the last summary, the prior reply, and timeline rows. The header survives (`src/services/context/ContextBudget.ts`). The awareness lines have to be part of that surviving header, or a busy project will push them out of the 10,000-character hook limit (`CONTEXT_OUTPUT_LIMIT`).
- The worker writes the block to `~/.claude-mem/state/context-cache/`. SessionStart reads it (`src/cli/handlers/context.ts`). `ContextCacheService.changesSessionStartWorkState` refreshes a variant when a shown work-state list changes. Awareness is user-scoped, so a write must refresh every variant, not only the home project's.
- UserPromptSubmit does not re-send this block. The host keeps the session-start context for the turns of the session. PostCompaction injects again. That is what "in front of the agent every turn" means here. Re-sending on every user message would stack copies and fight the 10,000-character cap.

**Timeline and observations (the tiers).**

- There is no timeline table. `TimelineService.TimelineItem` is a merge of observations, summaries, and prompts, with ids `#n`, `#Sn`, `#Pn` (`src/services/worker/FormattingService.ts`).
- A full observation is a row from `storeObservations` / `getObservationsByIds`. Permanent facts belong there.
- Weeks-scale intents do not belong there. A fake observation would be permanent and would scroll out of the timeline window. They live on the awareness list, and the seven-line cache cites their ids. Opening an id is `work_state_read` with `list: "awareness"`, the same progressive-disclosure idea as `get_observations`.
- Nothing in the repo deletes memories on a clock. ACT-R `reinforcement_dates` (`src/services/reinforcement/rank.ts`) only changes which observations are selected. Do not reuse it as a delete switch.

**Observer lifecycle (the constraint).** Read `docs/architecture/observer-lifecycle.md` before touching the pass.

- Do not enqueue the pass on `SessionMessageBuffer`. A new buffer message is a new inference input with its own paid-send budget (`PaidSendBudget`, default 2 sends per batch, `src/services/worker/paid-send-budget.ts`). An ambiguous summary must not get a fresh budget by changing path.
- Do not spool the pass. Do not add a startup sweep. Do not replay a skipped turn after quota, login, restart, or a later successful store.
- The pass reads rows that are already saved (one `user_prompts` row, the folded awareness list). Those rows are source data. Reading them for this turn is allowed. Saving them into a queue to try again later is not.
- On quota, auth failure, or a crash: write nothing for the items, record that this `summaryId` was considered, and stop. The next stored summary sees only its own prompt.

**Seen states.** `docs/architecture/state-machines.md`: a status a person or an agent can see has one definition. Awareness statuses live in one module. A `Record<Status, string>` words them. No state-machine library.

### Prior art

Borrow the split and the evidence link. Do not borrow instant overwrite.

| System | What to borrow | What not to borrow |
| --- | --- | --- |
| [Letta memory blocks](https://docs.letta.com/v1-sdk/memory/memory-blocks) / [MemGPT](https://arxiv.org/html/2310.08560) | A small block that is always in context, separate from a large archival store. Size-cap the block. | Agents editing that block in place. Letta documents last-write-wins: a full replace drops earlier text. Awareness is not agent-writable. |
| [Mem0 extraction](https://docs.mem0.ai/core-concepts/how-it-works) and [Dream](https://docs.mem0.ai/platform/features/dream) | Extract from new messages against existing memories. Merge duplicates. Keep a link from a pattern back to the memories it came from. Run consolidation off the request path. | Supersede-on-one-contradiction. Mem0 will mark "lives in Lisbon" outdated because the next message says Berlin. One odd session must not do that here. Mem0 decay is a ranking multiplier (floor 0.3×), not removal. Alex asked for items to leave the short list. |
| [Zep / Graphiti](https://www.getzep.com/blog/context-graphs-two-timelines-every-fact/) | Do not delete a contradicted fact. End its validity and keep the source episode. Two clocks: when it was true, and when we learned it. | A graph, four timestamps, and an invalidation LLM call per fact. One sticky statement plus two quotes is enough. |
| [ChatGPT memory](https://openai.com/index/chatgpt-memory-dreaming/) (saved memories, then dreaming, June 2026) | A short reviewable summary in front of the model, plus a background pass that updates it for freshness. Saved memories went stale; dreaming exists because a note written once becomes wrong. | Dreaming as a rebuild of the whole summary. Our update is a diff. Also do not pull in chat history beyond the one prompt just stored. |
| Generative Agents reflection (Park et al., 2023) and MemoryBank's Ebbinghaus curve | Promote something that keeps recurring into a higher-level record. Fade what has not been restated. | A hand-written importance formula. The model proposes the tier. The code only enforces the quorum and the clock. |

The drift guard, in one sentence: the model may propose, and the code keeps the oldest quote and refuses to change the statement until a later day asks for the same change.

### Anti-patterns

- A second batching queue, a disk outbox, or a boot sweep of prompts that never got an awareness pass.
- Rebuilding the list from the latest session.
- Putting the seven lines in the open-todo section (`Work state, still open:`), where they mix with tasks and get truncated at 3,000 characters (`WORK_STATE_SECTION_CHARACTER_LIMIT`).
- Inserting awareness rows into `observations` so they show up on the timeline. That promotes them by accident.
- Triggering the pass from the SessionEnd spool. That turns a metadata retry into paid inference.
- Spending the summary batch's paid-send budget on this call, or giving this call the summary batch's retry.
- Committing anyone's real prompts as the month fixture.

## Phase 1: Data shape, diff, decay

**How this serves the primary goal:** The list has to survive an odd session and go quiet when the user stops repeating it. That behavior is a pure function, testable with no model and no hook.

**Agent hours:** 4.

### What to implement

Copy the work-state task fold (`foldWorkStateList`) and the quote line format in `my-rules.mjs` `quoteLines` (`YYYY-MM-DD HH:MM | quote`, at most two quotes, each cut at 240 characters the way owner-goals cuts at 240).

Add one module, for example `src/services/work-view/awareness.mjs`, that owns the list name and the statuses. Suggested shape:

```json
{
  "task": "Intent: aw_1a2b3c4d",
  "status": "active",
  "statement": "Finish things end to end; don't make me the gate.",
  "pending_statement": null,
  "tier": "weeks",
  "evidence": "2026-11-02 09:14 | finish things end to end, don't make me the gate\n2026-12-01 18:02 | ship it, don't stop to ask me to publish",
  "first_seen": "2026-11-02",
  "last_evidence_at": "2026-12-01T18:02:00Z",
  "sessions_seen": 6,
  "observation_id": null
}
```

`aw_` plus the first 8 hex chars of a hash of the normalized statement. The id is stable for the life of the item. Cut `statement` and `pending_statement` to 240 characters before that hash and before the row is built, the same cut `quoteLines` uses, so the id matches the text that is stored.

**Write size.** One work-state write is at most 2,000 characters of JSON (`MAX_WORK_STATE_FIELDS_JSON_CHARS`). The HTTP route enforces that with `isWorkStateFields` in `src/shared/work-state-fields.ts`. `appendWorkStateEntry` does not. The awareness writer calls `appendWorkStateEntry` directly, so it must run `isWorkStateFields` on the row first. With both statements capped at 240 and both quotes capped at 240, a normal row is about 1,300 characters and fits. A row that still fails the check is skipped. It does not throw, and it does not drop the other ops from that summary. Drop `pending_statement` (set it to null) and recheck once before skipping, so a sticky statement and its quotes survive a long restate.

Statuses, one list, one `Record` of words for people: `active`, `contested`, `faded`, `dropped`, `promoted`. `active` and `contested` can appear in the seven lines. The others do not. `dropped` and `promoted` are closed for the header and still readable with `work_state_read`.

A second kind of task, `applied:<summaryId>` with `status: applied`, is the cursor. It is never rendered. It is never decayed. Applying the same summary id twice is a no-op.

List name: `awareness`. Project: the home project, same key as My Rules.

**Diff the code will apply** (the model proposes; this function disposes):

| Proposal | Code does |
| --- | --- |
| `keep` | No write, except the applied-cursor row. |
| `add`, tier `ephemeral` | No item row. Daily notes ("we take a shower every day") are not written. |
| `add`, tier `weeks` or `permanent` | New `active` item. Tier `permanent` is stored as `weeks` until Phase 4's quorum. The quote must occur in this turn's saved prompt after whitespace is collapsed. Otherwise the op is dropped. |
| `merge` | Appends the new verified quote. Slot 1 stays the earliest quote. Slot 2 becomes the newest. `sessions_seen` and `last_evidence_at` update. `statement` does not change. |
| `restate` | Stores the new wording on `pending_statement` only, after one shared cut: collapse whitespace, then take 240 characters. A later calendar day commits it only when that same cut of the new proposal equals the stored `pending_statement`. The next day's full sentence is cut before the comparison, so a 5,000-character proposal confirms against the 240 characters already stored. Two proposals that differ only after character 240 count as the same wording, because the tail is not kept. Any other cut result clears `pending_statement` and leaves `statement` unchanged. A row that still fails `isWorkStateFields` after dropping `pending_statement` is skipped. |
| `contest` | Sets `contested`. Leaves `statement` and both quotes. |
| `delete` or a full new list | Refused. The function has no delete op. |

**Decay clock** (code, one place, not a prompt): if `last_evidence_at` is 21 days old, status becomes `faded` (off the seven lines, still in the log). At 42 days it becomes `dropped`. A new verified quote brings it back to `active`. These two numbers are constants at the top of the module so a later change is one edit. They match "no new evidence for weeks," not a fitted forgetting curve.

Quote check: copy the idea of `save_goals.py` verifying a quote against the prompt at that minute. Here the source is the single `getUserPrompt` string for this `prompt_number`. A quote that is not in that string is dropped. An add with no surviving quote is dropped.

### Documentation references

- `src/services/sqlite/work-state.ts` lines 1–91 (append-only contract).
- `src/services/context/sections/WorkStateRenderer.ts` `foldWorkStateList`.
- `src/services/work-view/my-rules.mjs` `quoteLines` and the 2,000-character write cap.
- `docs/architecture/state-machines.md` (one status list).

### Verification checklist

- Unit tests call the pure function with a folded list and a fixture prompt. No SQLite required for the function itself.
- One new quote does not change `statement`.
- The earliest quote is still there after several merges.
- An ephemeral add produces no item.
- A quote that is not in the prompt is ignored.
- Day 22 without evidence is `faded`. Day 43 is `dropped`. A quote on day 30 returns it to `active`.
- A second `restate` with different text does not change `statement`.
- The same `restate` text on a later calendar day does.
- A `restate` of 5,000 characters stores 240, the row passes `isWorkStateFields`, and a sibling `merge` in the same batch is still returned.
- The same 5,000-character wording on a later calendar day, compared after the shared cut, updates `statement` to those 240 characters. A later wording that differs inside the first 240 does not.
- A row that fails `isWorkStateFields` even after `pending_statement` is cleared is omitted, and the other ops in that batch are kept.
- Adding a throwaway status to the definition fails the typecheck at the word table.

### Anti-pattern guards

- Do not add a table. Do not add a sync content kind.
- Do not store more than two quotes, and do not store a statement longer than 240 characters. Three quotes, or an uncapped `pending_statement`, can push one row past 2,000 characters.
- Do not treat a single oversized row as a failed pass. The cursor still records the summary, and the ops that fit are still written.
- Do not let `work_state_write` target `awareness`. Reject it in `WorkStateRoutes.handleWrite` the way `my-rules` is rejected.

## Phase 2: The pass after a stored summary

**How this serves the primary goal:** The list moves on its own when a summary is saved. Nobody runs a skill.

**Agent hours:** 5.

### What to implement

In `processAgentResponse`, after `confirmClaimedMessages` and only when `result.summaryId` is not null:

1. If an `applied:<summaryId>` task already exists, return.
2. Load `getUserPrompt` for this turn. If it is `null` or `''` (missing or private), append only the applied-cursor row with outcome `skipped` and return. Do not call a model.
3. Fold the `awareness` list from the home project.
4. One provider call on the summary tier. One attempt. No `withRetry`. Do not record it against the summary batch's `PaidSendBudget`. Do not `queueSummarize` or `SessionMessageBuffer.enqueue`.
5. The prompt receives the folded active and contested items (cap 24 items) and this turn's prompt (cap 8,000 characters). It returns JSON ops: `keep`, `add`, `merge`, `restate`, `contest`, each add/merge carrying a tier of `permanent`, `weeks`, or `ephemeral`. The tier is a field on the op, not a second call. Copy the "reply with only this shape" discipline from `buildSummaryPrompt`, but the root is JSON, not `<summary>`, so a bad reply cannot fall into the observation parser.
6. Run the Phase 1 function. Append each accepted row on its own. A row that fails `isWorkStateFields`, and a throw from one `appendWorkStateEntry`, is logged and skipped. The remaining rows are still appended. Then append the applied-cursor row, then `getCloudSync()?.notify()` the way other work-state writes do. One bad row does not erase the cursor or the other updates from that summary.
7. On a throw from the provider call, quota, auth, or unparseable output, before any item row is written: append the applied-cursor row with outcome `failed` and no item writes. Log the reason, not the prompt. Then stop. A failure while appending rows is step 6, not this step.

Input the model sees, besides the rules above: the current statement, id, first-seen date, and the two quotes. Not the month of history. The month replay is Phase 5, and it is a test.

**Cost.** One summary-tier call per stored summary. A turn that stores nothing (`skip_summary`, or `CLAUDE_MEM_DISABLE_SUMMARY=1`) costs nothing. A session that stores ten summaries costs ten calls, not one. Each call is capped at about 24 items plus one prompt: on the order of a few thousand input tokens and under a thousand output tokens, a small fraction of the observation call that just finished. There is no second call for tier sorting.

Gate it with `CLAUDE_MEM_AWARENESS=1`, default off, checked beside `isSummarizeDisabledByEnv` in `src/shared/hook-constants.ts`. Merging the code must not spend until Alex turns it on.

### Documentation references

- `src/services/worker/agents/ResponseProcessor.ts` around lines 1124–1200 (store, then confirm).
- `docs/architecture/observer-lifecycle.md` (no replay, no new queue).
- `src/services/worker/paid-send-budget.ts` (do not share this budget).
- `src/services/worker/model-aliases.ts` `resolveSummaryTierModel`.
- `SessionStore.getUserPrompt`.
- `src/shared/work-state-fields.ts` `isWorkStateFields` (the 2,000-character check the SQLite helper does not apply).

### Verification checklist

- A stored summary with the flag on invokes the provider once.
- The same `summaryId` invokes it zero times on a second call.
- A private prompt and a null prompt invoke it zero times and still write the cursor.
- A thrown provider call writes the cursor and no item, and leaves no buffer message and no spool file.
- A batch of two accepted rows, the first of which fails `isWorkStateFields`, still appends the second row and the cursor. The summary is not left for a later pass.
- Restarting the worker does not call the provider for that `summaryId` again.
- `CLAUDE_MEM_AWARENESS` unset leaves the provider uncalled.
- Grep: the awareness function is not referenced from `queueSummarize`, `SessionMessageBuffer`, or `HookSpool`.

### Anti-pattern guards

- Do not put the pass inside the generator loop as another message. That is a new batch and a fresh budget of two, and a restart can still be holding it.
- Do not read every prompt in the session. One `prompt_number`.
- Do not await this in the Stop hook's process. It runs in the worker after confirm. If the worker dies mid-call, the cursor is absent, so a **manual** re-entry is not provided. The gap stands. Do not add a boot scan that looks for summaries without a cursor. That scan is the forbidden startup sweep.
- Server runtime (`EndSessionService`, Postgres) is out of this phase. The local worker Stop path is the one that stores `session_summaries` today.

The crash window, stated so nobody "fixes" it later: if the process dies after the model responds and before the rows append, that summary's signal is lost. Recovering it would be unrequested spend. The next stored summary starts clean.

## Phase 3: The awareness cache

**How this serves the primary goal:** The list is useless if the agent only sees it when something calls `work_state_read`. The short form has to be in the block SessionStart already injects.

**Agent hours:** 3.

### What to implement

Render the cache in `renderHeader`'s result, directly under the rules-file pointer, so `fitContextToBudget` cannot drop it.

Shape, at most seven lines and 700 characters:

```text
Awareness (what you want right now):
- aw_1a2b3c4d (Dec 1) Finish things end to end; don't make me the gate.
- aw_9c0d1e2f (Nov 20) Check the code; don't guess.
- +4 more; work_state_read list=awareness
```

Rules for the renderer:

- Heading plus items counts toward seven lines. Six items, or five plus the overflow line.
- Only `active` and `contested`. A contested line ends with `(contested)`.
- Order by last evidence, newest first. Ties keep id order so two devices render the same block.
- No items: render nothing. Do not spend a line on an empty heading.
- Dates use `relativeTimePlaceholder` (`src/shared/context-cache.ts`) so a cached block stays honest until SessionStart fills it.
- The section is user-scoped. `generateContext` loads the home-project awareness rows even when the session's cwd is another repo.
- `changesSessionStartWorkState` (or a sibling that `ContextCacheService` already calls on invalidation) treats list `awareness` as a change to every variant.
- `isSessionStartWorkStateList` returns false for `awareness`, so the lines do not also appear under `Work state, still open:`.
- Empty-state renders (`renderAgentEmptyState`) include the cache too. A new project with no observations still shows the user's current wants.

### Documentation references

- `src/services/context/sections/HeaderRenderer.ts`
- `src/services/context/ContextBuilder.ts` `buildAgentContextOutput` and the empty-state branch around line 554
- `src/services/context/ContextBudget.ts` (header survives)
- `src/services/worker/ContextCacheService.ts` `changesSessionStartWorkState`
- `src/services/context/sections/WorkStateRenderer.ts` `isSessionStartWorkStateList`

### Verification checklist

- A context render with three active items contains those three lines and the ids.
- A render with nine active items is still ≤ seven lines and ≤ 700 characters and names `work_state_read`.
- Fitting a 10,000-character overflow still leaves the awareness lines in the result.
- A work-state write on `awareness` removes the old context-cache body (existing invalidation test style in `tests/worker/sync/sync-client-realtime.test.ts`).
- A project with no observations still shows the cache when the home list is non-empty.
- The open-todo section does not contain `Intent:` or `aw_`.

### Anti-pattern guards

- Do not inject on UserPromptSubmit.
- Do not raise `CONTEXT_OUTPUT_LIMIT`.
- Do not put quotes in the seven lines. Quotes stay in the work-state row.

## Phase 4: Tiers, promotion, and what never gets written

**How this serves the primary goal:** The seven lines stay about what is true for weeks. Lasting facts move into observations, where search already finds them. One-off daily notes never land.

**Agent hours:** 4.

### What to implement

The model's tier field is the sorter. There is no keyword list and no hand-written classifier. The prompt sentence is the product decision: "Sort each item by how long it stays true. `permanent` means still true next year. `weeks` means a current want that can change. `ephemeral` means a one-day habit or a passing errand. When unsure, choose `weeks`."

Code gates, all in the Phase 1 function:

- `ephemeral`: no row, no observation.
- `weeks`: awareness item only.
- `permanent` on an item that does not yet have verified quotes from two different calendar days: store as `weeks`. Do not call `storeObservation`.
- `permanent` when that quorum is already met, and `observation_id` is empty: write one observation through the existing manual path `saveMemory` / `storeObservation` (`src/services/memory/save-memory.ts`). Title is the statement. Narrative says it was promoted from awareness id `aw_…` and includes the two quotes. Then set the item `promoted` and store `observation_id`. A later pass that says `permanent` again sees `observation_id` and does not write a second observation.
- Promotion is skipped if the awareness flag is on but observation capture is off (`CLAUDE_MEM_DISABLE_OBSERVATION`). The item stays on the list.

Fading and dropping are the Phase 1 clock, applied at the start of the pass to items already in the fold, before the model result is applied. A faded item can still be merged back to `active` if this prompt verifies a new quote. The model is not asked to delete it.

### Documentation references

- `src/services/memory/save-memory.ts` (one observation, no observer buffer).
- `docs/architecture/summary-content.md` (a stored summary is the trigger; a skip is not).
- `src/services/sqlite/types.ts` `ObservationRow` (the fields a promotion must fill: type, title, narrative).

### Verification checklist

- A scripted `ephemeral` op leaves `work_state_entries` and `observations` unchanged except the cursor.
- A `permanent` op on day 1 writes an awareness row and zero observations.
- The same item with quotes on two dates and a `permanent` op writes exactly one observation and sets `observation_id`.
- A second `permanent` op writes zero additional observations.
- A faded item is absent from the seven lines and present in `work_state_read`.

### Anti-pattern guards

- Do not promote into My Rules or owner-goals.
- Do not delete the awareness row when promoting. The row is the evidence; the observation is the durable copy.
- Do not run a separate tier-sorting call.

## Phase 5: Replay a month of prompts

**How this serves the primary goal:** The only way to see that a month of signal beats one odd session is to replay a month.

**Agent hours:** 4.

### What to implement

Add `tests/fixtures/awareness/month-prompts.md` in the owner-goals export shape (`## YYYY-MM-DD HH:MM · tool · project`, then the prompt). The corpus is synthetic. It is a month long and includes:

- the same end-to-end want, repeated across weeks, in the user's words
- one later session that says the opposite ("stop and ask me before every step")
- a daily ephemeral line ("we take a shower every day")
- a fact repeated on three different weeks that should become one observation ("the worker listens on port 37777" is fine; do not use a real secret)
- a want that appears once in week 1 and never again, so the clock can fade it

Add `tests/awareness/month-replay.test.ts` that walks the file in order. For each prompt it feeds a **recorded** model JSON file (`tests/fixtures/awareness/month-ops.json`), not a live provider. It runs the Phase 1 function and the Phase 4 gates. Assert:

- the end-to-end statement is unchanged after the contrary session, the earliest quote is still the first one, and the contrary session is at most `contested` or a `pending_statement`
- the shower line produced no row
- the port fact produced one observation id
- the one-off want is `faded` when the clock is advanced to day 22 and `dropped` at day 43
- the rendered cache is ≤ seven lines
- replaying the same summary id does not change the fold a second time

Recorded ops are allowed to be wrong on purpose for the contrary session (the model tries to replace the statement). The assertion is that the code refuses. That is the drift test. A test that only checks a happy diff is not enough.

Do not point CI at `~/.claude` or at `export_owner_prompts.py`. That script (`plugin/skills/owner-goals/scripts/export_owner_prompts.py`) is the right reader for a person replaying their own month locally. Document that as an operator command in this file's Phase 5 notes, behind a path argument, and do not call it from CI. Real prompts stay on the machine.

### Documentation references

- `plugin/skills/owner-goals/SKILL.md` section 1 (export shape and the agent-written-prompt filter). Copy the heading format, not the save path.
- `tests/work-view/owner-goals-replay.test.ts` (replay style already in the repo).

### Verification checklist

- The test passes with the network disabled (no provider client constructed).
- The fixture contains no `<private>` material and no credentials. Review the file by reading it.
- Flipping the recorded contrary op to a `restate` still leaves `statement` unchanged on that day.

### Anti-pattern guards

- Do not call a live model from this test.
- Do not commit a transcript export from a developer machine.

## Phase 6: Verification

**How this serves the primary goal:** Installed clients run the bundles. A green unit test on unbundled source does not put the seven lines in front of anyone.

**Agent hours:** 3.

### What to implement

No new product behavior. Prove the earlier phases.

1. Re-read `docs/architecture/observer-lifecycle.md` and `docs/architecture/state-machines.md` and confirm the pass still matches them.
2. Run the awareness tests, the work-state renderer tests, and the context-cache tests touched in Phase 3.
3. Run the root TypeScript check (`npm run typecheck`) and `npx tsc -b` in `src/ui/my-work` if a status word is rendered in My Work. My Work display is not required for this plan. If no My Work screen shows the status, do not add one in this phase.
4. Run the bundle build. `AGENTS.md`: installed clients execute the bundles.
5. Grep for a second status list, a `SessionMessageBuffer` enqueue of awareness, and the string `user state` in the new files.

### Documentation references

- `AGENTS.md` (tests, typecheck, bundle).
- `docs/architecture/observer-lifecycle.md`
- `docs/architecture/state-machines.md`

### Verification checklist

- The commands above exit 0.
- With `CLAUDE_MEM_AWARENESS` unset, a summary store test still stores the summary and does not call the awareness provider.
- The context cache file written in the Phase 3 test contains the awareness lines.

### Anti-pattern guards

- Do not turn the flag on by default in this phase.
- Do not start the server-runtime port here.

## Not in this plan

- Server-runtime / Postgres summary jobs.
- Injecting the cache again on every UserPromptSubmit.
- Editing My Rules, owner-goals, or `MY-RULES.md` from this pass.
- A My Work page for the list. `work_state_read` is the viewer until a later plan.
- Translating the README into `docs/i18n/`.
- Tuning 21 and 42. They are constants, not a fitted model.
- Backfill of old sessions. Turning the flag on starts from the next stored summary. A person who wants history runs the Phase 5 operator replay on purpose. That replay is explicit, one shot, and not a worker boot path.

## Suggested order

Phase 1, then 2, then 3. Phase 4 lands on the Phase 1 function before Phase 5's fixture is frozen. Phase 6 last. Phases 3 and 4 can swap if the cache is wanted before promotion exists: the cache already hides non-active statuses.

Total: about 23 agent hours, plus the discovery already recorded in Phase 0.
