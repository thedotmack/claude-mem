# Automatic lesson evaluation

## Protocol

Fifty simulated private-repository repair tasks receive two fresh Claude Haiku sessions each in randomized order. Both conditions use the same filtered installed Claude-Mem context, task, read-only source snapshot and history. The experimental condition adds only automatically selected recurring checks. Each run must identify a change, two callers, the two replacement identifiers, both defining files and the nearest older history entry per caller. All requirements must pass for completion.

The extraction process reads the last answer from each of 300 earlier model transcripts and grades it against the withheld reference. The evaluator supplies fixed labels for four check categories, covering the change identifier, substitutions, declaration paths and previous changes. Each prior session contributes one boolean per check. Within a project, all prior sessions for the target commit are excluded. The two most frequently failed checks with failures in at least two different sessions are eligible for a reminder. 49 of 50 tasks qualified. No earlier answer values or source code enter the reminders. The evidence and assignments are frozen before the first run.

The experiment exercises the recurring-check selector with automatic reference grading. The live transcript adapter instead detects direct validation tool failures and same-command recoveries. It links evidence to relevant files, while this controlled study groups by repository and task family. Neither path infers a causal explanation from a failed command alone. The measured sessions are automated CLI tasks on private code. This is not a prospective trial of ordinary developer activity.

## Recurrence

The original 50-task trial provides the comparison set. Two earlier attempts per task produced 23 previously missed fields on 13 tasks. A field is the change identifier, or a specific caller's symbol, declaration path or prior commit. A repeated mistake is a nonempty proposal matching a previous incorrect value in that same field. Count a task once if any such value recurs. Also count any miss on those fields, including absent answers and different wrong values, plus misses on previously correct fields. The earlier mistakes are available only to the scorer.

Use `.venv/bin/python lab/repo/four_way.py sessions.csv --automatic` with methods `memory` and `automatic` to recompute paired usage and completion statistics. `extraction.compare_fields` computes recurrence from private field-level records. The paired bootstrap resamples tasks. Total model tokens include input, cache reads, cache writes and output, including unsuccessful runs. Offline extraction work and index storage are separate. The small number of previous misses and repeated use of the same projects limit generalization.
