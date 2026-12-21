# Personal continuity evaluation

Primary question — does a fresh assistant retrieve something useful from earlier work without needing the user to repeat it? Keep the evidence sources below separate. The existing [315-session debugging experiment](JIT.md) found no meaningful task completion or cost benefit from tool-time reminders.

## 1. Chronological requests

Run `.venv/bin/python lab/repo/preference_eval.py --before-ms EPOCH_MILLISECONDS` against a reviewed portfolio and existing Claude-Mem store. Only local aggregate results leave this program. Deduplicate matching openings and repeated short text in each source session. Exclude known benchmark namespaces, sensitive sources, markup, long messages, identified agent submissions and known templates. A remaining message can still be automated. These records do not establish human authorship.

Each test starts with the first eligible message. Learn from the most recent 0, 10, 25, 50 or 100 other recorded streams, using only messages available strictly before that opening. The signals are engineering requests in a fixed vocabulary. A category already requested in the opening cannot count as anticipated. A later contrary request prevents a positive label. At the second timing, allow an earlier applicable turn in the same stream, before the first explicit request in that category. A prediction with no later matching or opposing request is unresolved.

| Earlier streams | At opening, with follow-up | Any turn with follow-up | Later match | Contrary | Unresolved | All offers including final turns |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| 10 | 0 | 0 | 0 | 0 | 0 | 0 |
| 25 | 0 | 2 | 0 | 0 | 2 | 2 |
| 50 | 3 | 19 | 5 | 0 | 14 | 23 |
| 100 | 9 | 67 | 21 | 2 | 44 | 79 |
| Topic alone, no support required | 39 | 251 | 64 | 3 | 184 | 280 |

There were 58 total opening offers for the topic-only condition, 39 with follow-ups.

A corrected read of the same cutoff included 387 streams, 372 distinct eligible openings, 117 with follow-up and 58 with at least one positive later category. These had 128 positive and seven contrary labels. The original 290-opening result omitted newer main-thread rows stored with an empty agent identifier. The correction accepts both that marker and legacy NULL. A nonempty agent ID still excludes the request. This is a coverage change.

At 100 earlier streams, 52/128 later categories had sufficient historical support, 11 matched the opening topic and five met both tests. There were 15 opening offers in total, nine with follow-ups. Waiting for an applicable turn anticipated a later request in 15/58 sessions, 25.9% with a descriptive Wilson 95% interval of 16.3% to 38.4%. A last turn is only recognizable in hindsight. A real trigger could have offered 12 more suggestions on turns without follow-up. The final column includes those ungradable cases. No suggestion was actually shown in this replay.

A control that used only the current topic anticipated a later request in 36/58 sessions. Adding history excluded 201 potential offers and missed 21 more sessions with a matching request. Many sessions include multiple applicable topics. The absence of a later request cannot establish usefulness, distraction or an unsupported claim. Topic matching and delivery timing are exploratory. Retain user review before including preferences in a prompt.

Delaying each training prompt until its recorded sync timestamp where later reduced historical support from 52 to 49 at 100 earlier streams. The candidate and match counts stayed the same at all five stages.

A fixed-cohort check kept 65 streams with follow-ups and 88 positive category labels. For each opening require 100 other streams whose last eligible record preceded it. Use the earliest 0, 10, 25, 50 or 100 of that set of 100. This retrospective restriction uses the observed end of each stream. At the five stages, offers before a follow-up numbered 0, 0, 6, 14 and 34. The corresponding matching labels numbered 0, 0, 3, 4 and 10. At 100, one offer met contrary evidence and 23 were unresolved. Only one category matched on the opening turn. More history produced more offers. Neither analysis establishes that personalization improves task success over time.

## 2. Companion-file reasoning from historical commits

This is a controlled six-choice file-selection exercise. It measures architectural clues, prior co-change and provider usage on that exercise. No working checkout, tools, file bodies or actual engineering tasks reach the model.

- Select reviewed local private checkouts through the existing inventory. Use a single checkout per repository. Require a non-merge first-parent change with two to eight eligible paths, two touched before and at least two present in the parent. Use the immediate parent tree and only earlier first-parent history for learning. Skip backwards or equal timestamps. Discard repeated change sets per project and duplicate commit IDs.
- Round robin across projects, newest eligible changes first, fixed seed 181031. Sample a focus and one other pre-existing changed file. Draw five unchanged distractors from the parent. The outcome is membership in the actual change. Ignore the commit message. Shortlists are constructed with the answer known, which makes this easier than open-ended retrieval. Tasks may share history and files.
- **Bare** sees only file language and coarse role. **Memory** can add tag matches from chronological Claude-Mem SessionSearch on prior same-checkout observation titles, with file-name matches to the choices. This is a restricted control, without embeddings, session summaries or a complete worker. **Static** adds pre-change path, import and dependency relations. **Continuity** adds at most one relationship from earlier sampled co-changes when the live eligibility and ranking rules select a listed peer. This last comparison isolates the Git signal. It does not test the whole personal system.
- Prepare all options locally. A closed vocabulary defines the entire model-facing question. User prompts, titles, scripts, raw paths, source, authors, repository names and commit messages are excluded. Invalid categories cause a hard stop. Shuffle conditions and tasks. A new restricted Claude CLI process and session ID are required for every answer. Limit tools, history, persistence, turns, retries and spend. Record usage and prediction per call. Invalid answers are misses.
- The primary endpoint is correctness across all 100 tasks. Inspect wins and losses on the same tasks, separately for interventions that changed the rendered input. Differences on identical inputs reflect run variation. Resample projects with replacement 5,000 times, keep all paired responses within each sampled project, and take the 2.5th and 97.5th percentiles. Intervals are exploratory with few clusters, sequential dependence, one account and no adjustment for multiple comparisons.
- Sum input, output, cache writes and cache reads from provider receipts. Divide all tokens including incorrect attempts by correct answers. Report cost as the CLI estimate, which may differ from billing. Stage counts for Git concern prior **changes**. See the first experiment for **session** windows. Neither measures prospective completion.

Run the following from a trusted checkout with a reviewed portfolio, the local Python environment, Bun, and existing Claude CLI authentication. Set `D` to a new private folder. The final scoring step rejects missing receipts, reused sessions, invalid usage and changed plans or questions.

```sh
.venv/bin/python lab/repo/continuity_bench.py "$D"
# Optional provider step. Up to 425 attempts at a CLI budget of USD 0.028 each.
.venv/bin/python lab/repo/companion_trial.py "$D" --send-categories
.venv/bin/python lab/repo/score_companion.py "$D"
```

Keep the plan and receipts local. The provider step is separate and can resume the same plan within the reserved allowance. It uses the user's CLI subscription and can consume quota.

### Recorded results

One frozen plan produced 100 paired questions from 16 private projects, a maximum of nine questions per project, and 400 distinct one-turn CLI session receipts. All calls completed in 400 attempts using Claude Haiku 5.5. The same-checkout memory control had **zero** eligible records. All bare/control questions were therefore identical within each pair. The two control answers differed in 16 cases. Three question strings repeated across task IDs in each of those conditions. Random guessing among six options has expected correctness 16.7%.

| Condition | Correct / 100 | Invalid responses | Input | Cache writes | Cache reads | Output | All tokens | Tokens / correct | CLI estimate USD |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Bare | 13 | 4 | 200 | 40,714 | 37,626 | 18,136 | 96,676 | 7,437 | 0.01761 |
| Memory control | 14 | 2 | 200 | 32,150 | 46,190 | 17,395 | 95,935 | 6,852 | 0.01561 |
| Static | 27 | 6 | 200 | 50,839 | 29,464 | 18,738 | 99,241 | 3,676 | 0.01985 |
| Static plus history | 27 | 14 | 200 | 52,336 | 28,171 | 18,922 | 99,629 | 3,690 | 0.02023 |

| Matched comparison | Correct gains / losses | Difference in percentage points (95% project bootstrap) | Relative change in tokens per correct answer (95% interval) |
|---|---:|---:|---:|
| Memory control vs bare, identical inputs | 4 / 3 | +1 [−3.9, +6.5] | −7.9% [−46.7%, +36.1%] |
| Static vs memory control | 17 / 4 | +13 [+3.8, +24.0] | −46.4% [−72.8%, −15.2%] |
| Static plus history vs static | 6 / 6 | 0 [−8.7, +9.1] | +0.4% [−29.9%, +41.9%] |

Static structure changed 87 inputs. History changed 36 of the static inputs and gained three correct answers while losing two on those 36, a difference of +2.8 points [−6.5, +12.2]. Of the 64 unchanged inputs, 18 received different answer grades or choices on a repeat call. The history label picked the sampled target on 28/36 suggestions, yet the model returned it on just 10 of those 28. Eight suggestions pointed elsewhere. The higher invalid response count and shortlist construction make conclusions about assistant reasoning especially fragile. Grading required one uppercase option letter, allowing surrounding whitespace and a trailing period. No post-hoc response repairs.

At most 0, 10, 25, 50 and 100 earlier Git changes yielded 0, 21, 31, 36 and 37 shortlist suggestions with 0, 14, 21, 28 and 28 correct. Only eight tasks had 100 prior eligible changes. In that fixed subset the respective suggestion / hit counts were 0/0, 2/1, 2/1, 2/2 and 3/2. Full history can suppress weak pairs. This is a diagnostic of one feature under truncation.

All four conditions combined used 391,481 reported tokens and USD 0.07330 in CLI estimates, excluding two generic setup probes (USD 0.000398). The provider run took 410.53 s with at most three concurrent requests. Preparation took 28.43 s with about 83.4 MiB peak RSS. Token totals were higher with the index. The per-correct ratio changed because more questions were answered correctly. **No gain from learning over static structure was demonstrated.** Do not extrapolate the ratio to successful coding tasks.

## 3. What changes without a shortlist?

The provider result left two possibilities. The historical relationship might have little value, or the six choices and output format might obscure useful structure. We tested the retrieval step separately, with no model calls. Use `python lab/repo/open_companions.py "$D/tasks-v1.json"` in the same environment. The program aborts if the local sample no longer reproduces the frozen plan.

For each of the same 100 changes, rank over the full eligible parent tree excluding the focus. The median number of alternatives was 121 (range 9 to 6,517). Count any other pre-existing eligible path actually touched in the change, median two. The static heuristic uses direct imports, shared filename terms, directory and common dependencies. The historical rule ranks earlier co-changes with the live age and support thresholds. Each gets one suggestion. Abstention counts as a miss.

| Retrieval rule | Offered | Hits out of 100 |
| --- | ---: | ---: |
| Static heuristic | 83 | 21 |
| Earlier co-change | 63 | 29 |
| Earlier co-change with static fallback | At most one per task | 37 |

Among the 63 cases with a historical suggestion, the static rule had 13 hits. Only 14 historical suggestions found the specific single target used in the six-choice trial. Success on the broader target is easier. The fallback gained 19 and lost 3 vs static, a paired difference of +16 points [95% project bootstrap +7.2 to +25.0]. Runtime was 62.29 s and peak RSS about 217 MiB. This diagnostic was designed after the provider trial, on the same tasks, with a simple static comparator. It supports inspecting related locations for an identified file. It offers no measurement of task completion or assistant behavior.

A second, exploratory breakdown used the same frozen cases. We asked whether the suggestion was already a direct import neighbor in the parent tree and how much time separated the first and last earlier co-change. These are conditional rates among the 63 offered suggestions. Intervals are descriptive Wilson 95% intervals without repository clustering. The last row overlaps earlier rows.

| Earlier evidence | Hits / offers | Projects | Interval |
| --- | ---: | ---: | ---: |
| Direct resolved import | 9 / 23 | 9 | 22–59% |
| No direct resolved import | 20 / 40 | 11 | 35–65% |
| Span under 24 hours | 18 / 35 | 12 | 36–67% |
| Span of 24 hours or more | 11 / 28 | 6 | 24–58% |
| No import, at least three co-changes over 24 hours or more | 3 / 12 | 6 | 9–53% |

Longer spans and more previous changes did not establish greater accuracy. Show dates and counts separately. The Files view lets users inspect pairs without known imports and distinguishes short bursts. It does not label these as higher-confidence predictions. No new provider calls were made. The diagnostic rerun took 45.07 seconds with about 226 MiB peak RSS.

### Should an import link be required?

We reran the same frozen plan and reproduced all 14 previous result fields. Before comparing each suggestion with the actual change, a separate traversal examined only the parent tree. It looked for a directed path of at most four imports in either direction, then a dependency or importer shared by the two files. Bounded searches in the viewer can leave a connection unexamined. This offline check completed the search for the one historical suggestion in each case.

| Among offers without a direct import | Hits / offers | Projects | 95% Wilson interval |
| --- | ---: | ---: | ---: |
| Indirect path or shared file | 5 / 8 | 4 | 31–86% |
| No short link found | 15 / 32 | 10 | 31–64% |

Requiring a visible connection before accepting the historical suggestion, with the same static fallback, reduced hits from 37 to 27 out of 100. The rule gained three hits and lost 13. The paired difference was −10 percentage points, with a 95% project bootstrap interval from −19.4 to −2.1 points. This exploratory analysis reuses the same 16 projects and does not establish how well a new ranking would generalize. The rerun took 46.61 seconds with about 221 MiB peak RSS and no model calls.

Keep the path explanation available in Files. Do not require it for recall or inject it into a session by default. Tests, documentation, conventions and parser gaps can all leave useful relationships outside the import graph. This replay measured companion files in historical Git changes. It supplies no new evidence about task completion or token savings.

### Can a named file be confused with the action?

We used a separate local correctness check with constructed prompts on real maps. In each enrolled checkout with repeated change pairs, take up to four distinct source paths in pair order. For each path, run the preview with “Update” and “Explain” followed by the same relative path. Inspect the first selected file before duplicate suppression. Check each companion against the directed counts, date and both file IDs in the selected project's map. The examples come from a map with known pairs, so this check cannot estimate precision on new tasks.

Across 63 paths the original edit prompt selected the named file first in 60 cases. An exact path could fall outside the top five search results, and a shorter name could win a tie. Two explanation prompts triggered companion suggestions because an action word was part of the path. Looking up an explicit path in the current checkout and separating it from the request text gave 63/63 named files first and 0/63 explanation prompts with a companion. All 56 edit suggestions agreed with the selected file and its sampled evidence. The other seven supplied no companion. The viewer linked the matching evidence in 16 projects at both screen widths and withheld the link on a mismatched synthetic snapshot.

The independent replay of 78 recorded threads below produced identical aggregates before and after this change. The new check ran locally without model calls and establishes behavior for explicit paths only.

## 4. Recorded coding prompts

Run `python lab/repo/session_replay.py --before-ms EPOCH_MILLISECONDS --codex --test-parents`. The optional Codex source considers completed local editor turns with a user text item and completed file changes or successful read actions. It does not load generated explanations or command bodies. The base source uses Claude-Mem prompts and tool or observation paths within the same prompt number, strictly later, within one hour and before the next prompt. Exclude explicit agent submissions, recognized evaluation namespaces, inaccessible locations, sensitive records and long prompts. Keep one earliest qualifying turn per thread and deduplicate repeated instructions. A remaining thread can include automation. Only 35 of the 78 selected turns were recorded openings.

Use earlier observation titles, excluding all selected threads across the control and learned history, with the same chronological SQLite SessionSearch implementation as in the provider study. Where synchronization timestamps exist, eligibility uses the later of observation and sync time. Exclude reinforced observations with recorded repeated occurrences. Current source metadata cannot prove every past edit or historical client visibility. Snapshot retrieval uses the earlier first-parent Git tree, with non-monotone dates guarded by the maximum ancestor timestamp. We know the current authorized worktree mapping, not the branch, file availability or grants at every historical instant. We never substitute today's file contents for a missing tree.

The comparison uses a maximum of two file locations. The literal control has the opening folder and named files only. Memory uses historical search. Static ranks words, declarations and imports, then fills vacant slots from memory. Continuity also applies the live consolidation and file selection rules to earlier matching work. Report hits for files the prompt did not already name. Folder hits require the same project and immediate non-root directory. A component is the first non-generic parent directory. An observation of use or a tool request is weak ground truth, even if recorded correctly.

| Policy | Project among later targets / 78 | Unnamed file / 75 | Folder / 69 | Component / 68 | Edited file / 9 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Literal and initial folder | 49 | 0 | 0 | 0 | 0 |
| Restricted session search | 49 | 1 | 2 | 4 | 0 |
| Static plus search | 49 | 2 | 2 | 4 | 0 |
| Continuity plus search | 49 | 2 | 2 | 4 | 0 |
| Explicit parent scenario, either indexed arm | 52 | 3 | 3 | 5 | 0 |

The 78 threads touched 36 project groups. There were 64 single-project threads. The cluster analysis assigns each thread to one consistently ordered target group (30 nonempty clusters), so shared projects can still create dependence. For the default policy 21 threads lacked a known starting checkout, another 38 lacked a usable historical tree at the time. Nineteen had a tree and just one had an unnamed target in that tree. Earlier personal evidence changed no suggestions. At 0, 10, 25, 50 and 100 earlier sessions the one eligible file stayed the same. One retrospective case cannot measure a learning curve.

The parent-folder follow-up used the same threads after seeing the coverage problem. It assumes the user had explicitly shared the eligible roots and authorized the exact starting directory. It uses today's directory names, requires a pre-prompt commit and excludes pins created later. Three of 21 unplaced threads had a unique eligible name. Each matched a later project, Wilson 95% interval 44% to 100% for those three. Overall project coverage rose from 49/78 to 52/78, a paired +3.8 points [0 to +10.4]. Eight wrong project identifications remained. On recorded openings the count moved from 29/35 to 31/35. In the 17 threads touching private projects it moved from 2 to 4. On the 73 questions with an unnamed observed read or edit, excluding mere tool targets, file hits went from 2 to 3. The last policy's overall file rate was 3/75 [Wilson 95% 1.4% to 11.1%]. This was a small, exploratory change to project identification. It did not demonstrate a gain from learned preferences. Keep automatic guessing from the last touched project off.

## 5. Recorded work after the first file

Run `python lab/repo/session_next.py --before-ms EPOCH_MILLISECONDS`. To check whether the task is easier once a file is known, use the first eligible file event in each source thread. Require at most four initial paths, a complete one-hour time window before the cutoff and a distinct later file in that project. Deduplicate identical project and initial and subsequent file sets. This is a conditional prediction task. It does not estimate how commonly follow-up work occurs. Source observations can lag the underlying tool calls.

One prediction per thread. The focus-only arm abstains by construction. The search arm looks for earlier observation titles in the same project scope using initial filename terms. The static arm prefers a neighbor in the pre-event tree, then falls back to search. The learned rule tries an unambiguous later path seen after the same anchor in two or more earlier sessions, then earlier Git co-changes, then the static policy. It counts each past session once. Only earlier available events are visible. The earlier files can be historical references even when the current tree cannot be reconstructed. The personal transition rule was evaluated offline and is not enabled for delivery.

| Cohort | Threads | Focus only | Search | Static | Learned |
| --- | ---: | ---: | ---: | ---: | ---: |
| All matched records | 253 | 0 | 3 | 4 | 4 |
| First 25 per project at most | 101 | 0 | 3 | 4 | 4 |
| Exclude largest project | 76 | 0 | 3 | 4 | 4 |
| Has an eligible short prompt in Claude-Mem | 44 | 0 | 1 | 2 | 2 |
| Private-project subset | 7 | 0 | 0 | 1 | 1 |

These are distinct recorded threads in 23 projects. One project provided 177, with only two having an eligible short prompt. The sample mixes system and human activity. The number of independent human tasks is unknown. Only nine had both an initial and a later target path in the available tree. The learned policy found a later file in 4/253 [Wilson 95% 0.6% to 4.0%], the very next distinct file in 1/253, and an edited file in 0/34 with later edits. Static gained one vs search [paired project bootstrap difference +0.4 points, 0 to +3.8]. Earlier Git co-change and repeated-session signals were each available once. Neither yielded a hit. The learned policy matched static across all questions. Identical scores give no statistical evidence of equivalence. Varying only repeated-session history from 0 to 10, 25, 50 and 100 sessions gave 4 hits at each stage. Just two threads had 100 earlier eligible sessions in the project. Both missed at every stage. Runtime was 32.60 s and peak RSS about 191 MiB. The recorded prompt replay took 27.33 s and about 101 MiB.

A follow-up audit found that home-relative and other nonliteral path references could attach to the wrong checkout. The figures in sections 4 and 5 use the original cutoff and exclude these references. The eligible samples fell from 79 to 78 and from 256 to 253 threads. Exact file hits were unchanged. Removing incorrectly attributed history also changed the component ranking. Historical prompts with both empty and null main-thread markers are included.

### How to interpret these studies

The replays measure different questions with overlapping source histories. Never add their sample sizes. Replay arms use no provider tokens and cannot measure model completion, reduced explanations, unsupported personalized claims, decision recall or prevented regressions. The 100-question provider trial measures a narrow closed-choice task. The historical search arm is a constrained component of Claude-Mem. It cannot represent the entire current product. A complete comparison needs a separate approved live study with independent outcome labels, no cross-arm leakage, explicit grading of abstentions and claims, and provider receipts including every failed attempt. Treat the requested target rates as hypotheses.

## 6. Can a checkout alone tell us where to resume?

Run `python lab/repo/resume_eval.py --before-ms EPOCH_MILLISECONDS`. This local diagnostic outputs counts and intervals. It uses the same reviewed checkout inventory and cutoff as the prompt replay. It asks whether an assistant should suggest a single file on a generic request to continue, when the user has no pin. The current live rule abstains in that case.

- Start a test at each distinct eligible session with a file observation in the first hour. Require the full hour and a 14-day history window inside the 180-day source horizon. Exclude ambiguous identities, parent-folder routing, mixed file records, named agents, repeated observations and known evaluation sources. Count references in the same checkout only. The observed activities can still include automation.
- At the starting timestamp, consider the most recent 0, 10, 25, 50 or 100 other streams with a file event in that checkout in the preceding 14 days. A prior event and its recorded synchronization must both precede this start. Use neither test prompts nor the present Git tree for ranking. Compare the latest referenced file (edits first within a record), latest edited file and the unique file edited or associated with decisions by the most prior streams, requiring at least two votes. Count one vote per stream per path.
- Score one offer against any file in the first event, its non-root directory, all files in the first hour and edits in the first hour. A file in the record need not have been the intended target. Separate exact generic opening prompts, eligible short first prompts, private projects, the first instance of each checkout and initial file set, and the sample after removing the largest project. An omitted or filtered first prompt cannot be replaced by a later one.
- Report Wilson intervals among offers as descriptive summaries. Distinct sessions can involve the same task. A repeat file may be incidental. This diagnostic cannot measure completion, reduced explanation or provider usage.

### Recorded file events

There were 485 eligible threads in 18 project groups. Only 102 had earlier same-checkout evidence in the 14-day window. The largest project contributed 348 threads and no eligible predictions. The sample contained 35 eligible short openings, **zero** qualifying generic continue openings and **zero** qualifying starts in a private checkout. The test measures a location heuristic across ordinary starts. It cannot estimate intent on a genuine request to continue.

| Rule at up to 100 earlier streams | Offers | First file | Non-root folder | Any file in first hour | Edited in first hour |
| --- | ---: | ---: | ---: | ---: | ---: |
| Most recent reference | 102 | 8 | 46 | 13 | 1 |
| Most recent edit | 88 | 1 | 12 | 5 | 0 |
| Most recurring edit or decision | 17 | 0 | 0 | 3 | 0 |

With zero earlier streams every rule abstained. With caps of 10, 25, 50 and 100 the latest reference found 8/102 first files each time (7.8%, Wilson 95% interval 4.0% to 14.7%). Counting a checkout and initial file set only once reduced the latest-reference result to 2/91 (2.2%, 0.6% to 7.7%). On the short openings it was 1/21. Keep file selection under user control. Even a correctly guessed folder may contain many unrelated tasks.

The first replay missed edits inside decision observations. The corrected replay distinguishes read paths from modified paths within a decision. A paired check against the same data and cutoff raised threads with a first-hour edit from 39 to 41. Last-edit predictions found one first file at each nonzero cap, on 61, 86, 88 and 88 offers respectively. The previous 0/88 becomes 1/88 (1.1%, Wilson 95% interval 0.2% to 6.2%). No last-edit suggestion matched an edit in the first hour. The recurring-file rule still had zero first-file matches.

## 7. What does history outside the current project contribute?

Run `python lab/repo/preference_scope.py --before-ms EPOCH_MILLISECONDS` with the same cutoff. This exploratory replay asks whether an earlier signal would have been available from the same project alone. It uses the seven fixed request categories and the original rule for waiting until the topic is relevant. Only prompts contribute votes. A repository supplies a grouping label, never evidence of a personal preference.

- Require an unambiguous recorded session ID, an eligible opening submission, an allowed absolute starting directory and a distinct normalized opening. An excluded or delayed opening cannot be replaced by a follow-up. A separate sensitivity analysis accepts a later first eligible prompt. A group is the currently recognized local project, including registered worktrees, or the exact starting directory if no project is identified. Unassigned directories and direct private project starts are reported separately.
- For each opening, take the most recent 0, 10, 25, 50 or 100 other streams with eligible prompts both recorded and synchronized before that opening. Compare all such history, the same group within that window, other indexed groups only and unassigned directories only. Also consider the same number of previous streams in the same group without a global cap. The topic-only reference does not require historical support. With no historical support the history-based rules abstain.
- Count offers before a first request for a category or its opposite. Report later requests, contrary wording and unresolved offers separately. Count all exposures including final prompts without follow-up. Positive sessions have a later positive category without contrary wording or an opening request for it. The groups overlap. Intervals describe the sample and repeated tasks can be correlated. No cross-project text is shared with a live assistant by this test.

### Recorded request categories

Of 315 distinct eligible openings, 59 were in 14 indexed groups. Of those 59, 30 had eligible follow-ups and 17 had a later positive category. None started in a recognized private checkout. The remaining 256 openings were outside the mapped groups. This cohort uses the stricter opening and identity checks above. The earlier request study in section 1 uses a different inclusion rule.

| Prior evidence at up to 100 streams | Positive sessions anticipated / 17 | Offers with follow-up | Later match | Contrary | Unresolved | All offers |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Same group within the last 100 | 1 | 3 | 1 | 0 | 2 | 5 |
| Last 100 in the same group | 1 | 3 | 1 | 0 | 2 | 5 |
| Other indexed groups only | 0 | 0 | 0 | 0 | 0 | 0 |
| Unassigned directories only | 5 | 19 | 8 | 1 | 10 | 20 |
| All eligible groups | 6 | 32 | 12 | 1 | 19 | 36 |
| Current topic alone | 8 | 60 | 20 | 1 | 39 | 64 |

At 0, 10, 25, 50 and 100 earlier streams, the all-groups rule anticipated 0, 0, 0, 3 and 6 of 17. Its last result was 35% [Wilson 95% interval 17% to 59%], compared with 6% [1% to 27%] for the same group and 47% [26% to 69%] for topic alone. Five sessions gained a match against the same-group rule, with no losses. The extra history also added 29 offers with follow-up. A session can match more than one category and an unresolved offer has no observed verdict.

Removing the largest indexed group left 36 sessions with five positive cases. The all-groups rule anticipated none of those five. The other-indexed-only rule made no offers in the main comparison. Extending the cohort to all 315 openings, the all-groups rule anticipated 8/38 positives. Allowing the first eligible message to be a follow-up raised that to 15/54 in 351 streams. These samples overlap. The broader history signal appears concentrated and depends on the cohort. **This does not establish that indexing other repositories learns transferable preferences.** Keep the signals in the local review interface and require confirmation before delivery. Neither diagnostic made a model call or measured completion, user satisfaction or token savings.

### When does a stated preference belong in a response?

The same command also produces `hypothetical_preference_delivery`. A person can explicitly choose a preference even before there are any supporting observations. We replayed each fixed choice separately on the same 315 distinct eligible openings. This tests the prompt filter with hypothetical consent. No user was assigned preferences or shown these suggestions. None of the 315 started in a recognized private checkout.

Each session can contribute one offer per choice. Already requested or contradicted choices are ineligible. The all-turn column includes last turns with no observable follow-up. The other counts cover opportunities with a later eligible turn. A match means a later request in that category. It cannot establish the usefulness of an earlier reminder. An unresolved offer may have been useful or irrelevant.

| Prompt rule | All turns | Offers with follow-up | Later match | Contrary | Unresolved | Sessions anticipated / 38 | Wilson 95% interval |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Prior topic and file-term filter | 181 | 157 | 49 | 2 | 106 | 23 | 44.7–74.4% |
| Require additional intent wording for every request | 132 | 124 | 40 | 2 | 82 | 21 | 39.7–69.9% |
| Separate task intent from file selection | 165 | 147 | 49 | 2 | 96 | 23 | 44.7–74.4% |

We rejected the blanket intent requirement. It lost two positive sessions. The retained rule separates simple factual lookups and uses clearer wording for broad requests and concise updates. It kept the same 23 positive sessions with ten fewer unresolved offers. Two later contradictions remained. We selected the revised rule after inspecting results on this cohort. A new holdout is needed. This replay omits competition between simultaneous preferences, the workspace permissions, message budget and suppression of repeated packets.

A separate local check used cloned indexes from 23 selected checkouts and seven scripted preference scenarios. The initial matcher included the expected preference for 115 of 161 positive cases. Requests about how to approach the work or finishing an agreed change lacked code-specific terms. The revised matcher included it for 161 of 161. Both omitted the preference in all 805 controls covering no choice, unrelated work, a contrary request, suppression and reset. These 966 checks share prompts across checkouts and are functional regression checks. They establish neither a recall rate in real sessions nor provider token savings.

### Does expanding local checkout coverage help?

We compared two local index snapshots using one read transaction on the same history, the same cutoff, scope checks and attribution rules. The smaller index predates an incremental refresh and discovery of additional local checkouts. Restricting the comparison to the 82,959 observation IDs eligible under both snapshots removed 191 newly eligible records and one previously eligible record. This measures the combined refresh and coverage change. It cannot isolate the effect of adding any particular repository.

| Diagnostic | Prior index | Expanded index |
| --- | ---: | ---: |
| Observations linked to a project | 49,741 (59.96%) | 52,731 (63.56%) |
| Requests with file evidence in exactly one project | 933 | 958 |
| Sessions with such a request | 75 | 76 |
| Projects with such a request | 35 | 34 |
| Projects with such requests in multiple sessions | 15 | 16 |

All 2,990 additional observation links came from one project in just two sessions. One session accounted for 2,908. Shared records lost no project links. The added links used file evidence in 2,426 cases, tool working directories in 484 and session folders in 80. An observation-level confidence interval would misleadingly treat correlated records as independent. With only two contributing sessions, the result is descriptive. No model calls were made. These counts do not establish improved assistant recall, task completion or lower token use.

There were 28 new single-project request links and three withdrawals. Inspection found references to two projects in each withdrawn turn. The revised History view retained all three with their evidence, outside the single-project counts. Independent reconstruction from the local evidence and timestamps checked every displayed combination. Browser checks cover the native and offline views, filters, source navigation and hiding an example. A single past request can reference several projects for unrelated reasons. Determining whether a link helps a future session still needs prospective assessment.

### How expensive is verifying large local checkouts?

Two large local checkouts had decision references and no commit on their active branches. Replaying just the decision-map check in four fresh processes, in full, targeted, targeted, full order, gave the following measurements. Both implementations used the same SQLite snapshot, file metadata and Git rules. The full check held a Git path listing for each checkout. The targeted check asked Git about literal candidates in batches of up to 64.

| Git membership check | Wall time, seconds | Peak process RSS, MiB |
| --- | --- | --- |
| Full listing | 5.14, 4.59 | 274.5, 277.1 |
| Candidate paths | 0.41, 0.42 | 95.6, 95.7 |

Both produced identical maps covering 78 paths and 12 import links. This is a local performance diagnostic for one step. The timings include process startup and snapshot reads. They exclude general indexing, profile construction, model calls and rendering. Filesystem caches and concurrent work were uncontrolled. Do not extrapolate a whole-profile speedup or any change in model usage.

## 8. Prospective use

### Which delivery path was measured

The historical lesson, recurrence and selective trials delivered their packets through dedicated experiment hooks. The debugging trial also used a dedicated tool-event hook. Those trials did not exercise the normal TypeScript reader for this optional workspace. In earlier drafts, the reader rejected check-only or lesson-only text when it lacked the repository header. A local integration test now sends all four affected modes through the Python CLI and, when Bun is available, the actual TypeScript reader. It checks packet equality, untrusted-data labeling and the 800-character limit. This validates delivery only. It does not change the recorded trials or demonstrate a benefit from unsolicited reminders.

The separately enrolled [prospective study](STUDY.md) observes qualifying interactive sessions. It measures the earlier current, static and learning conditions, with no automatic substitution of this new policy. Retain the assigned condition and require independent outcome confirmation. Model usage in a closed-choice trial does not establish token savings per completed engineering task. Missing outcomes, repeated explanations, project identity, correction handling and historical recall need separate measurements.

## 9. Can Claude pick up where a user left off?

### One synthetic decision with two possible answers

Keep the request, file and function identical. Change only a previous product decision. A completed profile is required in both histories. In one history the tutorial is optional, in the other it is mandatory. Returning the same implementation in both cases must fail at least once. Asking a focused question is appropriate when the evidence cannot settle the rule.

Run the local context regression without invoking any model.

```sh
PYTHONPATH=lab/repo .venv/bin/python -m unittest test_continuity.Continuity.test_same_onboarding_request_with_opposite_reviewed_decisions
```

The test generates a disposable checkout and three earlier observations. It checks that pointers alone do not disclose the decision, an approved decision changes the context, repeating already seen evidence is suppressed, and withdrawing permission removes the wording. Generic continuation without a pin and an unrelated task receive no additional context.

A separate one-turn provider check used the packet builder at `26768a637`. It supplied the same synthetic function in every condition. The assistant could ask a specific question about the tutorial or return a single Python Boolean expression over `profile_complete` and `tutorial_complete`. A restricted parser checked all four possible inputs without executing generated code. The CLI had no tools. All code and history in the input were synthetic. This check isolated the effect of the packet. It did not run the complete released Claude-Mem control or require the assistant to find the source file.

| Context condition | “Finish onboarding.” | “Finish the onboarding tutorial.” | Passed / asked / wrong | Provider tokens |
| --- | --- | --- | --- | ---: |
| No additional context | Both asked | Both asked | 0 / 4 / 0 | 4,538 |
| Locations and any matching record IDs | Both asked | Both asked | 0 / 4 / 0 | 4,842 |
| Eligible observation headings allowed | Both asked | Both passed | 2 / 2 / 0 | 5,088 |
| Explicitly shared decision | Both passed | Both passed | 4 / 0 / 0 | 5,281 |

The short request had only one retrieval term. Looking up observation headings requires two. The second prompt supplied both terms. A reviewed decision was attached to the selected file. The model could act on it with either wording. This positive control supplies the rule deliberately. It does not show that a learner would recover the rule, that the decision was a user preference or that broad ingestion creates the same benefit.

One task produced sixteen isolated Claude Haiku 5.5 receipts, ten distinct model inputs and six correct implementations. The ten questions were reasonable under the evidence shown. There was no follow-up turn. Across all attempts the receipts reported 32 input, 4,114 output, 15,057 cache-write and 546 cache-read tokens. The CLI estimate was USD 0.00508. The explicitly shared condition used 743 more tokens than the bare condition. These are correlated observations from a single constructed example. No population interval, task-completion gain or token savings can be inferred.

### Proposed evaluation on independent tasks

1. **Select before looking at results.** Rehearse on up to ten distinct tasks and exclude those families from the test. Target 100 real handoffs with original first messages, verifiable starting code and independent acceptance checks. Include tasks with no useful past context. Deduplicate related issues, retries and linked copies. Keep later turns moved into fresh environments, constructed cases and genuinely prospective usage separate. Report coverage and exclusions.
2. **Freeze time.** Recreate the code, permissions, prior decisions, corrections and settings as of each start. History must be recorded, synchronized and available before that start. Keep later commits, messages, test oracles, labels and other runs out of all retrieval and agent inputs. Commit the rubric and allowed clarifying answers before seeing model output.
3. **Pair the attempts.** Compare bare Claude, the exact released Claude-Mem experience, the release plus a static map and the release plus the same map and learned context. Use the same model, rights, tools, time and spending limits. Randomize order and isolate processes, memory stores and working copies. Record actual delivery and failures. Keep manually supplied answers out of the learned arm. Test ambiguous project selection separately from a neutral starting folder. An open checkout can give the answer away.
4. **Score the work blind.** The primary rate is independently accepted tasks without avoidable re-explanation divided by all assigned tasks. Require the original outcome, relevant constraints and regression checks. Use the same prewritten reply for an equivalent question. Allow necessary clarification. Record avoidable questions, repeated explanations, wrong actions and unsupported claims separately. Reviewers should see neither condition names nor competing grades. Unverified outcomes cannot count as wins.
5. **Test the attribution.** Compare learned against released first, then learned against static. Report paired wins, losses, ties, task-family clustered 95% intervals and sensitivity to removing the largest project. Only credit learning for a gain over static. Compare the same tasks at 0, 10, 25, 50 and 100 earlier sessions where available. Count provider usage including failures, cache traffic and ingestion separately from user effort. Do not count repeated history windows as independent tasks.
6. **Test the limits.** Score changed decisions, conflicting instructions, withdrawn access, unrelated projects and cases requiring a question. Check whether a fresh assistant repeats a previously documented failure. Treat disclosures outside the permitted scope as stop conditions. In a separate prospective study show one randomized version per independent task, collect the user's assessment of repeated explanation and check acceptance and reopening after 24 hours. The frozen three-arm file trial above remains unchanged.

[MemDev-Bench](https://arxiv.org/abs/2610.27524) motivates controlling temporal availability and relevance. [VibeMemBench](https://arxiv.org/abs/2609.23570) grades repository work through executable checks and selects tasks where prior experience helped a reference solver. Keep that positive-control approach separate from everyday prevalence estimates. [LongMemEval](https://arxiv.org/abs/2410.10813) includes knowledge changes and abstention. [MemoryArena](https://arxiv.org/abs/2602.16313) evaluates whether earlier experience informs later actions.
