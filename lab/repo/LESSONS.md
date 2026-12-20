# Decisions and outcomes experiment

This follow-up keeps the [earlier repair tasks](FOUR_WAY.md) and uses fresh independent model sessions. The independent comparison units are 25 tasks from five projects. Each task receives all four conditions in randomized order. No session sees the results of another session in this run.

| Condition | Evidence supplied |
| --- | --- |
| Memory | Existing filtered Claude-Mem observation titles |
| Portfolio | Same memory plus the frozen portfolio locations from the earlier experiment |
| Decisions | Same locations plus a relevant design-related subject from the retained history strictly before the target commit, if available |
| Lessons | Decision context plus aggregate pass and failure counts from other tasks in the same project in the previous experiment, and an eligible outcome signal when it fits |

The harness uses the change subject as the search query for historical evidence. The live hook uses the actual request. The experiment aggregates by project and excludes all four prior attempts on the same task. The live checks command aggregates by retrieved path. Only check descriptions and counts enter hints. The check labels distinguish historical lookup from repair and declaration correctness and split the latter by whether both callers received explicit reads. Other inspection can include search. This grouping is observational. It cannot show that a particular tool use caused a success.

Design signals changed 18 of 25 portfolio prompts. All 25 lesson prompts added graded checks. One also included a failure-related subject. The input budget is 800 characters beyond the common baseline. Design subjects are weak proxies for decisions. The experiment tests the use of past check outcomes and historical hints, with little coverage of explicit failure rationales or detailed implementation notes. Those notes are exercised separately through the local CLI. No prior answer, replacement identifier or commit ID is copied from a graded result into the model prompt. The retained history remains readable to every arm.

The 25 tasks are reused and share repositories. The study measures simulated repair proposals with independently checked source, declarations and history. It cannot establish generalization to new projects, production code edits, or long-term user learning. Interpret any comparison alongside the changed-hint subset and the variability of identical prompts.

Run `.venv/bin/python lab/repo/four_way.py sessions.csv --lessons` on a private graded ledger using the same [column names](README.md#matched-four-way-evaluation), with methods `memory`, `portfolio`, `decisions` and `lessons`. The paired bootstrap resamples tasks. Token totals include cache reads and unsuccessful proposals. Indexing and offline preparation are excluded.
