# Personal continuity evaluation

Primary question — does a fresh assistant retrieve something useful from earlier work without needing the user to repeat it? Keep the three evidence sources below separate. The existing [315-session debugging experiment](JIT.md) found no meaningful task completion or cost benefit from tool-time reminders.

## 1. Chronological requests

Run `.venv/bin/python lab/repo/preference_eval.py --before-ms EPOCH_MILLISECONDS` against a reviewed portfolio and existing Claude-Mem store. Only local aggregate results leave this program. Deduplicate matching openings and repeated short text in each source session. Exclude known benchmark namespaces, sensitive sources, markup, long messages, identified agent submissions and known templates. A remaining message can still be automated. These records do not establish human authorship.

Each test starts with the first eligible message. Learn from the most recent 0, 10, 25, 50 or 100 other recorded streams, using only messages available strictly before that opening. The signals are engineering requests in a fixed vocabulary. A category already requested in the opening cannot count as anticipated. A later contrary request prevents a positive label. At the second timing, allow an earlier applicable turn in the same stream, before the first explicit request in that category. A prediction with no later matching or opposing request is unresolved.

| Earlier streams | Candidates on first message | Candidates before a request, any turn | Followed by a matching request | Unresolved |
| ---: | ---: | ---: | ---: | ---: |
| 0 | 0 | 0 | 0 | 0 |
| 10 | 0 | 0 | 0 | 0 |
| 25 | 0 | 1 | 0 | 1 |
| 50 | 1 | 7 | 1 | 6 |
| 100 | 1 | 9 | 2 | 7 |

One local history sample yielded 295 streams, 290 distinct eligible openings, 74 with later messages, 33 with at least one positive later category, 70 positive and 4 contrary category labels. At 100 prior streams only 10/70 had sufficient previous support. Six matched the topic at opening. One met both tests. Waiting for a more relevant turn anticipated a label in 2/33 sessions with a later positive signal, 6.1% with a descriptive Wilson 95% interval of 1.7% to 19.6%. The seven unresolved predictions cannot count as helpful or as unsupported claims. Timing was examined after seeing the first-message result. The two hits are exploratory.

A sensitivity check also deferred every training prompt until its recorded sync timestamp where later. The candidate counts and hits at all five stages stayed the same.

As a separate check, require at least 100 earlier completed streams and use the earliest 0, 10, 25, 50 and 100 of those 100 for the same test sessions. Only 22 eligible streams with follow-ups remained. No window anticipated any of their 30 positive categories. The rolling comparison does not demonstrate longitudinal improvement. Keep user confirmation between the dashboard and automatic preference delivery.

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

## 3. Prospective use

The separately enrolled [prospective study](STUDY.md) observes qualifying interactive sessions. It measures the earlier current, static and learning conditions, with no automatic substitution of this new policy. Retain the assigned condition and require independent outcome confirmation. Model usage in a closed-choice trial does not establish token savings per completed engineering task. Missing outcomes, repeated explanations, project identity, correction handling and historical recall need separate measurements.
