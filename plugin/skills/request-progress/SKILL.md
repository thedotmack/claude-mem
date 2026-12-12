---
name: request-progress
description: Group recent conversations into overall requests, review each one's progress from memory, sort each into one of the owner's focus areas and group each area's requests into sub focuses, and write the build story, so My Work shows progress meters, shipping velocity and learned working preferences. Use when asked to "group requests", "group by overall request", "review request progress", "refresh progress", "build story", "shipping velocity", or "how do I like to work with agents".
---

# Request Progress

My Work shows one card per **human request**, built from the human's own prompts: a conversation's first substantive ask owns its follow-ups, and agent work, activity and progress sit beneath it, even before any work is recorded. People rarely finish a goal in one conversation, though. They `/clear`, switch worktrees, hand off to Codex, come back the next day. This skill checks each new conversation's opening ask against the open requests in its project to join those conversations into one **overall request**, then reviews each request from memory, names it, and writes the build story.

`${CLAUDE_SKILL_DIR}` is the folder holding this file. Every step runs one CLI:

```bash
CLI="bun ${CLAUDE_SKILL_DIR}/scripts/request-groups.mjs"
```

It reads `claude-mem.db` and saves the ledger in `work-view/` under the worker's data directory. An environment setting for `CLAUDE_MEM_DATA_DIR` takes precedence over the value in `~/.claude-mem/settings.json`. With neither set, the directory is `~/.claude-mem`. The `record-focus` and `record-sub-focus` commands save through the running claude-mem worker because focus areas and sub focuses sync between computers. My Work picks up changes within a second: grouped conversations show as one card that starts at the earliest ask, with a progress meter; the request page shows the build story, how released work landed (usage, value, regressions, why each change was made) and its work product; each card shows the focus area it sits in; the build story's first paragraph is My Work's recap, and the story sheet shows shipping velocity, the narrative and preferences. A review never changes a request's recorded status.

**Language.** Write every value My Work shows (request titles, review summaries, narratives, milestones and outcome texts, focus-area names, goals and abouts, sub focus names, the build story and preferences) in the human language most of the owner's asks are written in, ignoring code, file paths, URLs, repository and product names. Decide that language once, from the asks across this run's requests, and give it to every subagent. The automatic refresh, which asks for one section at a time, names it in each question: `CLAUDE_MEM_WORK_VIEW_TEXT_LANGUAGE` when it is set, otherwise the language its grouping step found in the asks, kept for later runs, and with none found yet the computer's own language. The grouping question itself names only the setting, so a language decided earlier never steers the answer that decides it again. A step that runs on its own and is not told the language decides it from all of the owner's words its input holds, previous reviews' quotes included, not from the latest asks alone. Quotes stay verbatim, in the language they were typed in. A review or the story's narrative written earlier in another language is rewritten in the owner's language the next time it is updated. Two things keep their wording: the title of an open request a conversation continues, and every preference statement carried over from the previous story, because My Rules ties the owner's decisions to that exact text. New titles and new statements follow the owner's language.

Default window: 14 days. Use the window the user asks for.

## 1. Group conversations into overall requests

A human request is the top level of My Work: every conversation's opening ask either starts a request or continues one. Grouping decides **once per conversation**, from its opening substantive ask, and decisions already in the ledger are kept. Requests stay inside one project root (the project key before its first `/`, so worktrees of one repo share requests): `apply` refuses a group whose conversations come from different roots unless the decision names the request's `projectRoot`, in which case every conversation it lists joins that request and the request records that root.

Before any batch reaches you, the worker's judge files each new conversation on its own (`$CLI judge --days 14` shows what it would do; `--apply` writes it). A code link (the conversation wrote to the same work-state list, or recorded the same `request_id`, as one open request) joins at once. On a CMEM Pro or OpenRouter install, Jev then checks the opening ask against the root's open requests: a check score of 0.8 or more joins the request (a `judge` link whose evidence names the judge and its score, and the request records its root), 0.5 to 0.8 makes the conversation its own request with a suggestion the owner accepts or declines on its card in My Work ("Looks like part of …"), and below 0.5 it starts its own request. A request the judge starts is titled with its opening ask's first sentence, copied, until section 3 names it. Only conversations the judge could not place (no code link and no Jev, or a refused or failed call) come to `grouping-input`.

```bash
$CLI grouping-input --days 14
```

It returns one batch: up to 20 conversations the ledger has not decided yet, earliest first, all from one project `root`, each with its `openingAsk` and work lists; that root's `openRequests` (title, `anchor` conversation, `anchorAsk`, `recentAsks`; shipped and abandoned requests are left out); and `proposedLinks`, conversations code already linked because they wrote to the same work-state list or recorded the same `request_id` (keep these unless the list is obviously a generic bucket). `remaining` counts the undecided conversations left for later batches. Apply each batch, then run `grouping-input` again until `conversations` is empty.

Decide every conversation in the batch:

- **continue**: it serves one of the `openRequests` (or another conversation in the same batch).
- **new**: it starts its own overall request (a group of one).
- **ignore**: it is not a human goal (an automated naming prompt, a bot kickoff, a pasted transcript with no ask).

Evidence for **continue**, strongest first:

1. The ask refers back to earlier work: "this is excellent work, can you now …", "continue the X", a PR or branch name, a pasted handoff.
2. The same named artifact (feature, page, skill, release, bug) appears in both asks within a few days.
3. Memory confirms it: `mem_search` for the artifact finds observations from both conversations describing the same change.

Similar wording alone is not evidence, and neither is sharing a repo. When unsure, make it **new**: a wrongly merged card hides work, a split card only shows up twice. To continue an open request, list its `anchor` first, then the new conversations, keep its title, and add a link with the evidence. List only conversations from the batch (and an open request's anchor first).

Apply the decisions:

```bash
$CLI apply - <<'JSON'
{
  "groups": [
    {
      "title": "Live My Work request cards",
      "conversations": ["[\"conversation\",\"claude\",\"<earliest>\"]", "[\"conversation\",\"codex\",\"<later>\"]"],
      "links": [{ "kind": "agent-judgment", "conversations": ["…", "…"], "evidence": "Oct 16 ask: \"this is excellent work, can you now add request cards\" continues the Oct 15 build" }]
    },
    { "title": "Rewrite the pricing page copy", "conversations": ["[\"conversation\",\"claude\",\"<id>\"]"] }
  ],
  "ignored": [{ "conversation": "[\"conversation\",\"codex\",\"<id>\"]", "reason": "Automated workspace naming prompt" }]
}
JSON
```

The command fails fast; fix the input and rerun. Its rules:

- List `conversations` **earliest first**. The first one anchors the group id, so reviews survive later merges.
- A group of more than one conversation needs at least one link (`shared-work-list`, `shared-request-id` or `agent-judgment`) with evidence text. Quote the human's words where you can.
- `title` names the task in about 5 to 7 plain words: what is being built, fixed, investigated, decided or explained, and what it is on ("Live My Work request cards", not "this is excellent work, can you now add request cards"). Never copy or trim the owner's ask, and never describe the process ("Follow-up on…", "Conversation about…"). When the opening ask does not say what the task is ("figure it out", "check the status"), use its first sentence as typed: section 3 names the request once its review shows what the work was. At most 120 characters.
- Every conversation in a group comes from one project root, unless the group gives an explicit `projectRoot` (a root as `grouping-input` reports it), which lets conversations from other roots join and is recorded on the request.

Then run `$CLI pending --days 14 --limit 48`. `ungroupedConversations` should be 0; `groups` lists the overall requests due for a review (new, or active since their last review).

## 2. Review each due request from memory

Split the due groups into batches of about 8 and give each batch to a subagent, in parallel, with this task (fill in the CLI path, the groups and the owner's language):

> Review the progress of these overall requests from claude-mem memory. For EACH groupId:
>
> 1. Run `<CLI> show <groupId>` for its conversations, every human ask in full (with prompt ids and times), each conversation's own observations (id, time, type, title), work lists, dates, any previous review and a `reviewBasis`. When `mode` is `"amend"`, the group has the same conversations as its `previousReview`, and `asks` holds only the asks after `amendSince`: start from `previousReview`, search memory only for what happened after `amendSince`, and change only what that new evidence moves (state, percent, dates, summary, new milestones, outcome, preferences). Keep the rest of the previous review as it is, except `ownerMove`, which you decide again every time (step 3). When `mode` is `"full"` (no previous review, or the conversations changed), review from scratch.
> 2. Search memory (`mem_search`, `timeline`, `get_observations`) for the outcome: merged PRs, releases, deploys, work-state items marked done, the owner confirming or rejecting the result, or work that stopped. Search for the named artifacts in the asks, not generic words. Fetch the observations you rely on.
> 3. Decide from the evidence only:
>    - `state`: `shipped` (merged and released or deployed, or the owner confirmed it done) | `in-progress` | `stalled` (no activity for 3+ days and not finished) | `abandoned` (explicitly dropped or replaced) | `unknown` (memory has too little).
>    - `ownerMove`, for a request whose next action is the owner's: they have to confirm, reply, review, decide or merge before the work goes on (omit it otherwise, and always when `state` is `shipped` or `abandoned`). Set it from evidence only, and cite that evidence in `evidence`: the agent's last message asking the owner something, an open PR waiting on the owner's merge, a finished deliverable nobody confirmed. In `show`, look for an observation whose title or subtitle records that question, PR or deliverable (fetch it with `get_observations` for its full text), and read the owner's later asks: an ask that answers it means the owner already moved. When the owner already gave the go (for example asked for a PR to be merged or a thing to be shipped) and what remains is agent work (a rebase, a conflict fix, a re-run), it is not the owner's move: omit `ownerMove`. `show` holds no session summaries and names work lists without their items; search memory for those. Never set it from the age of the work or the percent alone. `{what, since}`: `what` is the one thing the owner has to do, as one sentence (about 150 chars and never over 200); `since` is the ISO date the wait began, or null. In `"amend"` mode decide it again from all the evidence: keep or add it only if the next action is still the owner's; leave it out once they did it or the work went on without them.
>    - `percent`: 0 not started · 10–30 exploring or planning · 40–70 building · 80–95 in review, PR open or awaiting release · 100 shipped only.
>    - `startedAt` (earliest ask), `shippedAt` (only when shipped), `lastActivityAt`, as ISO dates.
>    - `summary` (about 210 chars and never over 280: what it delivers for the person), `narrative` (about 900 chars and never over 1200: how the build went, including turns, rework and lessons), `milestones` (at most 12, dated, each `text` about 150 chars and never over 200, each citing observation ids or PR numbers in `evidence`). Aim for the shorter length: text over a cap is refused, and a refusal costs another pass.
>    - `outcome`, for any request that shipped or released something (omit it otherwise). Research it, then answer from evidence only; "no-evidence" and "unclear" are honest answers:
>      - `landed`: `{text, at, evidence}` (`text` about 300 chars and never over 400) where and how it shipped: merged PR, release version, deploy, published page.
>      - `usage`: `{level: in-use | some-use | no-evidence | unknown, text, evidence}` (`text` about 300 chars and never over 400). Look for the owner or users coming back to it in later asks, observations of it running, analytics or logs the agents checked, issues filed against it.
>      - `value`: `{level: high | medium | low | unclear, text, evidence}` (`text` about 300 chars and never over 400) for us: did later work build on it, did the owner praise, rely on or replace it, did it remove a cost or a chore.
>      - `regressions` (at most 10): `{text, at, fixedBy, evidence}` (`text` about 220 chars and never over 300, `fixedBy` about 150 chars and never over 200) for anything it broke: later fix PRs or commits that name it, reverts, bug reports, the owner's corrections. `fixedBy` is null while unfixed.
>      - `changes` (at most 12): `{what, why, at, evidence}` (`what` about 150 chars and never over 200, `why` about 300 chars and never over 400) for each meaningful change, with the WHY from the owner's own ask (quote it), the commit or PR message, or the incident that caused it. Never write a why you cannot cite.
>    - `preferences` (at most 10) require an explicit durable preference or repeated independent requests for how to work. Omit one-off tasks, temporary constraints, repeated nudges on one task, pasted agent text, secrets and unsupported inferences. Use only the owner's own asks in `show`. Give `preference` (about 150 characters, at most 200), a verbatim `quote` supporting it (at most 300), the ask's `at` and `kind` (`directive`, `correction`, `praise` or `frustration`). An emotional reaction alone is insufficient.
>    - Preserve `scopeTier`, `scopeName` and `when` on each preference. For `project`, copy the quoted conversation's exact `project` key from `show`, including any slash. For `situation`, name the recurring activity. Use `everywhere` without a name only for a general preference. A trigger goes in `when`. File conditions require project scope and exactly the form `when="files: src/foo/**, tests/*.ts"`, with comma-separated repo-relative patterns and no natural-language suffix. Never invent a project, path or glob. Omit a preference if its scope is unclear.
>    - Write `summary`, `narrative`, milestone texts, outcome texts, `ownerMove.what` and each `preference` in <owner's language> (if this task names none, the language most of the owner's words in `show` are written in, the quotes in `previousReview` included); `quote` stays verbatim. In `"amend"` mode, if the previous review is in another language, rewrite all of it in <owner's language>.
> 4. Record it: `<CLI> record-progress - <<'JSON' {...} JSON` with `groupId`, `state`, `percent`, the dates, `summary`, `narrative`, `milestones`, `outcome`, `ownerMove` (when the owner has a move), `preferences`, `evidence` and `reviewBasis` copied verbatim from that group's `show` output (it marks which conversations and activity you reviewed). Pass the JSON through the heredoc; never write review files to disk, because other reviewers run at the same time. Fix and retry if it rejects. A subtask finishing does not mean the request shipped.
>
> Return the groups you recorded and any you could not, with the reason.

## 3. Name each request

A card's title is how the owner tells requests apart at a glance, so it names the task, not the owner's words. A request the judge started, or one a grouping answer titled with its ask, still shows its opening ask's first sentence as a placeholder ("figure it out", "check the status"). Name those after the reviews, so a vague ask is named from what the work turned out to be.

```bash
$CLI title-input
```

It returns `requests`: one batch of up to 20 requests still titled with their placeholder, each with its `groupId`, the placeholder `title`, its `firstAsk`, every conversation's opening ask (`conversationAsks`) and its review's `state` and `summary` when it has one; and `remaining`, the requests left for later batches. If `requests` is empty, go to section 4.

Write one title per request:

- About 5 to 7 words that say what the task is: the thing built, fixed, investigated, decided or explained, and what it is on. Read the summary first, since an ask can be as vague as "figure it out": write "Fix the checkout page loading error", not "figure it out", and "One-page digest of the setup docs", not "Make a one-page digest of the setup docs in digest.md in this folder."
- Name the task, not its progress or the conversation: no "Shipped…", "Still working on…", "Follow-up on…" or "Conversation about…". A finished request keeps its task title.
- Never copy or trim the owner's ask. Keep product, repository and feature names as written. Plain words, no closing period, at most 120 characters, in the owner's language.

```bash
$CLI record-titles - <<'JSON'
{"titles": [{"groupId": "g_…", "title": "Fix the checkout page loading error"}]}
JSON
```

`record-titles` refuses a title that repeats the placeholder or is the words the ask starts with; fix it and rerun. It replaces only a placeholder, so a title written meanwhile stays. Run `title-input` again until `requests` is empty.

## 4. Sort each request into a focus area

A **focus area** is a part of the owner's work you could ask for things inside of. Every request sits in exactly one area, or in **Other** when it fits none. Run this yourself after section 3. Areas are only ever proposed: the owner keeps, renames, merges or dismisses them.

1. Run `$CLI focus-input`. It returns:
   - `areas`: the owner's kept and suggested focus areas (`focusAreaId`, `name`, `goal`, `about`).
   - `dismissed`: areas the owner dismissed. They take no requests and are never proposed again, under any name.
   - `requests`: one batch of up to 20 requests to place now (new, changed since they were placed, or whose area is gone). Each has its `anchor`, title, first ask, progress state and summary, `repo`, how many `conversations` it holds and each conversation's opening ask (`conversationAsks`). A request may also carry `judgeSuggestion` (`focusAreaId`, `confidence`, `evidence`): Jev's pick among the kept areas, which is only a suggestion; you decide the placement from the request and the areas.
   - `remaining`: requests left for later batches.

   If `requests` is empty, go to step 3. A request the owner moved stays where they put it and is never listed.
2. Place every listed request exactly once, by the exact `focusAreaId` of the area you could ask for it inside of (read the area's goal and about), or `"other"` when no area fits. Sharing a repo is not evidence. Never invent an id. Each placement needs `evidence` (about 220 chars and never over 300) quoting the request's or the area's words. A request you cannot decide — its asks do not say what work it is — goes in `"ignored"` with a one-line `"reason"` instead of a placement; it is recorded in Other with that reason, and the owner can move it later. If a request's conversations hold several separate asks (read `conversationAsks`), it is really an area: you may also **promote** it with a `promote` proposal holding that one request. Record the batch, then run `focus-input` again until `requests` is empty:

```bash
$CLI record-focus - <<'JSON'
{"placements": [{"anchor": "<anchor>", "focusAreaId": "fa_…", "evidence": "…"}, {"anchor": "<anchor>", "focusAreaId": "other", "evidence": "…"}],
 "proposals": [{"kind": "promote", "name": "…", "goal": "…", "about": "…", "anchors": ["<anchor>"], "sameAs": null, "evidence": "…"}],
 "ignored": [{"anchor": "<anchor>", "reason": "…"}]}
JSON
```

3. Run `$CLI focus-input --other`. It lists the requests the router put in Other (`other`, not the ones the owner put there) and `due`. If `due` is false, skip this step: these requests were already looked at. Otherwise propose areas from them, placing nothing:
   - `new`: ask of each Other request whether it is **one step of a larger effort rather than a complete ask that stands on its own**. Two or more requests that are steps of the same larger effort become one proposed area.
   - `promote`: one request whose conversations hold several separate asks.

   Propose nothing when nothing qualifies, and still record the empty answer so the pass is not repeated:

```bash
$CLI record-focus --other - <<'JSON'
{"placements": [], "proposals": [{"kind": "new", "name": "…", "goal": "…", "about": "…", "anchors": ["<anchor>", "<anchor>"], "sameAs": null, "evidence": "…"}]}
JSON
```

Every proposal has `kind`, `name` (a short label, about 60 chars and never over 80, that must never reuse a nav label as whole words, in any case: My Focus, My Work, My Rules, Other, Suggested, Past focus, Monitor, Steer ("Work viewer" is fine, "Other tools" is not). claude-mem refuses such a name and the save fails), `goal` (one sentence, about 220 chars and never over 300: what the area is for), `about` (about 220 chars and never over 300: what belongs in it), `anchors` (the requests it holds), `evidence` (about 220 chars and never over 300, quoting the asks) and `sameAs`: the id of the area in `areas` or `dismissed` that this proposal already is, else `null`. A proposal that is an area in `areas` adds no area: its requests are placed in that area. One that is a dismissed area is refused for good. `record-focus` validates and saves through the claude-mem worker, so fix and retry if it rejects.

My Work shows each request's area, Other, or "Sorting…" until this step places it. Proposed areas wait under Suggested for the owner.

## 5. Write the build story

Run `$CLI story-input`. Without a previous story it returns every review; with one (`update: true`) it returns only the reviews whose facts (state, percent, dates, milestones, preferences or outcome) changed since that story was written. If it lists no reviews, skip this step: the story still holds. Aim for about `narrativeTarget` characters. `narrativeLimit` is a hard cap: a longer story is refused. When updating, `previousParts` lists the previous story's recap and chapters, each with its length in characters and words (`chars`, `words`), a budget counted for you (`budgetChars`, `budgetWords`) and how far it is over that budget (`overBudgetChars`).

- When `condenseChars` is 0, keep the previous story's chapters and wording where they still hold, change only what the listed reviews move, and add at most `roomChars` characters. If the new facts need more room, condense the parts furthest over their budget.
- When `condenseChars` is above 0, the previous story is past the target. Rewrite every part whose `overBudgetChars` is above 0 in at most its `budgetWords` words, the recap and the chapters the listed reviews change included. Keep each chapter's dates, ids and outcomes, fit the listed reviews' new facts into those budgets, and merge finished chapters into one where that reads better. Count the words of each rewritten part before you answer.
- When `mergeOldestChapters` is above 0, the story has more chapters than the budgets fit: merge that many of the oldest chapters into one chapter within its budget first, keeping their dates, ids and outcomes, then follow the rules above.
- If a refusal names parts with their budgets, rewrite each of those parts within its budget, and condense any other part it says is over budget too. If it names the oldest chapters to merge, merge them into one first.
- If the previous story's narrative is in another language than the owner's asks, rewrite it in the owner's language, keeping its dates, ids and outcomes and its length limits. Preference statements carried over from the previous story keep their wording.

Write:

- `narrative` (markdown, about 8000 chars and never over 12000, blocks separated by blank lines, `## ` headings for chapters): a chronological build story. Lead with a short paragraph on shipping velocity (My Work shows it as the recap), then what was set out, what shipped and when, how long ask-to-ship took, where work stalled or was reworked, and what that teaches. Use only the dated facts in the reviews. Refer to the person as "the owner" or "they"; never guess pronouns. A heading that starts with a date writes it as `show` and `story-input` give it, in UTC, like `## Nov 16 01:56: …` (My Work shows it in the reader's own time).
- `preferences` (≤30) require dated owner quotes showing an explicit durable preference or the same practice across independent requests. Omit one-off tasks and unsupported inferences. Count distinct supporting requests in `supportCount` and copy one to three verbatim quotes and dates from the matching review preferences. Never use summaries as quotes.
- Keep the exact `scopeTier`, `scopeName` and `when` from section 2. Check project keys against each review's `projects`. Never invent a project or path. Keep `when="files: src/foo/**, tests/*.ts"` conditions project-scoped and repo-relative, without prose. Merge only within the same scope and trigger. Never borrow quotes across projects. Carry forward prior statements, scope, conditions and evidence verbatim.
- In `mergeSuggestions`, compare the actual instructions in activeRules, ownerGoalsRules and the preferences in this answer, including across languages. Only suggest pairs with the same intent, object, scope and trigger that one instruction could cover without losing a requirement. A shared topic is insufficient. Reject differing polarity, limits, tools, filenames, timing or approval requirements. Never merge them yourself. Copy each pair verbatim as {"left":"first action","right":"second action","scopeTier":"project","scopeName":"org/repo","when":"files: src/**"}. Copy only the action (then or preference), never the quote. Use an empty when for standing rules. Retain valid pairs from earlier parts, at most 20 pairs. Return [] when none qualify.
- `dismissedRules` lists the statements the owner rejected in My Rules. Never propose one of them again, in any wording: a preference that says the same thing reworded, narrowed, widened or merged into another is that rejected rule. Leave it out, also when the previous story still lists it. A plain string was rejected everywhere, so it covers every project and every trigger. An object was rejected in its own scope and trigger (`scopeTier`, `scopeName`, `when`): only a preference with its own quotes from another project or trigger is a different one.
- Never repeat a rule in `activeRules` (on or off) or `ownerGoalsRules` in the same scope and trigger, in any wording. Never add an approval step the quotes do not ask for: "explain the plan" is not "wait for my approval".

```bash
$CLI record-story - <<'JSON'
{"narrative": "...", "mergeSuggestions": [], "preferences": [{"preference": "...", "kind": "directive", "supportCount": 3, "quotes": [{"quote": "...", "at": "ISO"}]}]}
JSON
```

## 6. Group each focus area's requests into sub focuses

A **sub focus** is a named group of related requests inside one focus area: a subject the owner would look for when the area holds more than they can scan. A request sits in at most one sub focus of its area. One that shares a subject with no other request stays ungrouped, and My Work lists it under "More in <area>". The goal and the priority stay on the area. Run this after section 4. Sub focuses are only ever proposed: the owner renames and merges them and moves requests between them, and no later pass overrides that.

1. Run `$CLI sub-focus-input`. `due` lists the kept areas to group now: each holds at least 4 placed requests (fewer cannot make two sub focuses of two), and its set of requests changed since this computer last grouped it. `failed` lists areas whose last automatic pass failed on the same requests; group them too when the user asked for this run. If both are empty, skip this section.
2. For each area to group, run `$CLI sub-focus-input --area <focusAreaId>`. It returns:
   - `area`: its `focusAreaId`, `name` and `goal`.
   - `subFocuses`: the area's sub focuses (`subFocusId`, `name`) with their `members` (`anchor`, `title`, `summary`). They stay as they are. Do not list their members; decide only the requests in `requests`.
   - `requests`: the requests to decide now (`anchor`, `title`, `summary`): new to the area, left ungrouped last time, or left alone in a sub focus that lost its other requests. A request the owner placed is never listed.
   - `alreadyUngrouped`: those of `requests` left ungrouped last time. Decide them like the others.
   - `passHash`: which requests this pass looks at. `record-sub-focus` records it, so the area is not asked again until its requests change.
3. Decide every listed request exactly once, by its `anchor`:
   - `groups`: into a listed sub focus, by its exact `subFocusId`, when the request serves that sub focus's subject.
   - `newGroups`: a new sub focus, only for **two or more** listed requests that serve the same subject or outcome: the same feature, page, product, experiment or recurring task (each release's announcement image is one recurring task). Its `name` says that subject (a short label, about 60 chars and never over 80). A group of one is not a group: its request is left ungrouped. Never name one like a listed sub focus: put those requests in `groups` with its `subFocusId`.
   - `ungrouped`: every other listed request.

   Check each group before you record it:
   - **Subject, not format.** Requests that share only a format or a kind of deliverable (decks, images, infographics, videos, mockups, reports, docs, PRs) but are about different subjects are not a group. "Decks and infographics" is wrong; "Pricing page", holding its copy and its mockup, is right.
   - **No catch-all.** Every request in the group serves the one thing its name says. A name that needs "and" to join unrelated things, or a word such as "features", "misc", "other", "general" or "updates", means it is not one group: leave those requests ungrouped.
   - **Not the area's name.** The card already sits inside the area, so the name does not repeat or start with the area's `name` (in an area "Releases": "Announcement images", not "Releases: announcement images"), and it is not named like another focus area.
   - **Unsure means ungrouped.** Read the titles and summaries, not only their first words: similar wording alone is not evidence, and neither is sharing a repo. Two requests about the same named feature are one subject even when they are worded differently (two test runs of one feature); a request you cannot tie to another by its subject stays ungrouped.

   Never invent a `subFocusId`, never rename a sub focus, and never place a request that is not listed. Record the area, then go on to the next one:

```bash
$CLI record-sub-focus --area <focusAreaId> - <<'JSON'
{"groups": [{"subFocusId": "sf_…", "anchors": ["<anchor>"]}],
 "newGroups": [{"name": "Announcement images", "anchors": ["<anchor>", "<anchor>"]}],
 "ungrouped": ["<anchor>"]}
JSON
```

`record-sub-focus` validates and saves through the claude-mem worker. It refuses a request or a sub focus id that was not listed, a request placed twice and a new group named like a listed sub focus, so fix and retry if it rejects. My Work opens an area on its sub focus cards when two or more of its sub focuses hold two or more requests each, with "More in <area>" for the rest.

Finish by telling the user how many requests were reviewed, how many were named, how many were placed in focus areas and which areas were proposed, which areas were grouped into sub focuses and which new sub focuses were proposed, the shipping velocity in two sentences, and the five strongest preferences.
