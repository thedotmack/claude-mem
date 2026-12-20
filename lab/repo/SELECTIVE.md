# Selective reminders experiment

The new run uses 50 matched tasks across five private projects. Each task receives two fresh Claude Haiku sessions in randomized order, for 100 sessions total. One gets the filtered installed Claude-Mem context. The other gets the same context plus a qualifying reminder. The [previous automatic experiment](RECURRENCE.md) supplies a historical comparison. Its sessions are separate from the fresh comparison.

The selector uses the original 300 historical grades, excluding the current commit. No results from the earlier automatic run are added to training. The selector ranks eligible checks by failure rate and sends at most one short label. Live evidence comes from retrieved paths. The benchmark has a reference grader and groups prior results by project and task family. These checks measure proposed repairs, declarations and Git history in filtered snapshots. They do not establish the effect on production edits or ordinary human sessions.

The rollout criteria were fixed before launching. Total provider tokens must fall, net completion must hold or improve, and exact repeated fields must not increase. Keep every session, including unusually large ones. Report both the complete run and the subset receiving a reminder. The remaining identical-prompt pairs provide a check on variation between sessions.

| Frozen input measure | Automatic | Selective |
|---|---:|---:|
| Tasks receiving reminders | 49 | 24 |
| Total characters added | 11,793 | 3,144 |

The selected label concerned historical lookup in all 24 cases. Eight of the 13 tasks with prior misses received a reminder, covering 14 of 23 previously missed fields. An exact repeat is the same nonempty wrong answer in the same field as either attempt in the original 50-task experiment. A different incorrect answer is counted as another miss but does not count as an exact repeat.

Run `.venv/bin/python lab/repo/four_way.py sessions.csv --selective` on the graded ledger. Use methods `memory` and `selective`, the [usual usage fields](README.md#matched-four-way-evaluation) and the columns `shown`, `opportunities`, `repeated`, `missed_again` and `new_errors`. The scorer pairs by task before grouping both rows using the selective session's reminder receipt. Positive token savings mean fewer tokens. Totals include cache reads, cache writes, input and output, including unsuccessful attempts. Intervals resample paired tasks and are exploratory because tasks share repositories.
