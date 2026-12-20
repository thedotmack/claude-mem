# Just-in-time recall evaluation

The question is whether moving the same reminder to the first relevant tool event reduces repeated mistakes and model usage without reducing completion. The preregistered decision rule requires fewer total tokens, no net loss in complete tasks, and no increase in exact repeated fields. All sessions, including unusually expensive ones, count.

## Matched experiment

The 50 tasks from the [selective experiment](SELECTIVE.md) run once per condition in fresh randomized Claude Haiku sessions. Each session starts with the same filtered memory context. Both conditions use the same read-only tools and hook plumbing. No reminder appears at prompt submission. The 24 previously eligible tasks retain exactly the same reminder text and the other 26 have no candidate. Eligibility is frozen before launch.

The reference grader previously identified one recurring check about finding the nearest older Git change. The benchmark associates that check with its history file. Only a direct read or search of that file can deliver the reminder after the tool returns. The private harness uses the shared path filter and single-delivery logic with a frozen candidate. Live retrieval instead consults file-linked validation records. Failed edits and builds are tested separately in local fixtures.

The primary comparisons cover all pairs and the 24 eligible pairs. Actual delivery is reported separately. A comparison restricted to delivered prompts can be biased because delivery depends on model actions. The earlier upfront run is a historical reference. There is no simultaneous third arm.

## Scoring

Strict completion requires both exact repairs, both declarations, the correct change ID and both previous changes. A repeated mistake matches an earlier nonempty incorrect value on the same task and field. There are 23 previously missed fields across 13 tasks. Never include the current commit's earlier grades in the reminder candidate.

Use `.venv/bin/python lab/repo/four_way.py sessions.csv --jit` with the [selective ledger columns](SELECTIVE.md), methods `memory` and `jit`, and an extra `eligible_hint` indicator for whether that session has a frozen candidate. `shown` records actual delivery. The scorer validates matched fields and groups the controls with their corresponding treatment tasks. Totals include cache reads, cache writes, input, output and failed proposals. Positive savings mean lower usage. Intervals resample matched tasks, which share five repositories. Offline preparation and local hook CPU are excluded.
