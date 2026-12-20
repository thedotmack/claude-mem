"""Summarize matched, independently graded runs without source or prompts."""

import csv
import json
import random
from statistics import mean, median

ARMS = ("memory", "static", "portfolio", "personal")
TOKENS = (
    "input_tokens",
    "output_tokens",
    "cache_creation_input_tokens",
    "cache_read_input_tokens",
)


JIT_ARMS = ("memory", "jit")
SELECTIVE_ARMS = ("memory", "selective")
AUTO_ARMS = ("memory", "automatic")
LESSON_ARMS = ("memory", "portfolio", "decisions", "lessons")


def summarize(records, arms=ARMS):
    groups = {arm: {} for arm in arms}
    sessions = set()
    for row in records:
        task, arm, session = row["task"], row["method"], row["session"]
        if (
            not session
            or session in sessions
            or task in ("", None)
            or task in groups[arm]
        ):
            raise ValueError("Duplicate or missing task or session")
        sessions.add(session)
        usage = [int(row[k]) for k in TOKENS]
        complete = int(row["complete"])
        if complete not in (0, 1) or min(usage) < 0 or not sum(usage):
            raise ValueError("Invalid outcome or token count")
        groups[arm][task] = (complete, sum(usage), sum(usage[:-1]), int(row["tools"]))
    # Preserve the seeded resampling order across integer IDs and their CSV strings.
    tasks = sorted(groups["memory"], key=lambda t: (len(str(t)), str(t)))
    if not tasks or any(g.keys() != groups["memory"].keys() for g in groups.values()):
        raise ValueError("Each task needs exactly one session per arm")

    results = {}
    for arm, group in groups.items():
        success, tokens, uncached, tools = zip(*(group[t] for t in tasks))
        results[arm] = {
            "sessions": len(tasks),
            "complete": sum(success),
            "tokens": sum(tokens),
            "median_tokens": median(tokens),
            "tokens_excluding_cache_reads": sum(uncached),
            "tools": sum(tools),
            "tokens_per_completion": sum(tokens) / sum(success)
            if sum(success)
            else None,
        }
    for i, arm in enumerate(arms[1:], 1):
        for base in dict.fromkeys(("memory", arms[i - 1])):
            delta = [groups[arm][t][0] - groups[base][t][0] for t in tasks]

            def savings(sample, current=arm, reference=base):
                return 100 * (
                    1
                    - sum(groups[current][t][1] for t in sample)
                    / sum(groups[reference][t][1] for t in sample)
                )

            rng = random.Random(137)
            draws = sorted(
                savings(rng.choices(tasks, k=len(tasks))) for _ in range(5000)
            )
            results[arm]["vs_" + base] = {
                "gains": delta.count(1),
                "losses": delta.count(-1),
                "change_pp": 100 * mean(delta),
                "token_savings_pct": savings(tasks),
                "paired_bootstrap_95_pct": [draws[125], draws[4874]],
            }
    return results


def selective_summary(records, *, jit=False):
    """Separate tasks with an intervention from pairs with identical prompts."""
    arms = JIT_ARMS if jit else SELECTIVE_ARMS
    records = list(records)
    overall = summarize(records, arms)
    groups = {}
    eligible = {}
    opportunities = {}
    for r in records:
        seen, repeated, missed, new = (
            int(r[k])
            for k in ("opportunities", "repeated", "missed_again", "new_errors")
        )
        if not 0 <= repeated <= missed <= seen or new < 0:
            raise ValueError("Inconsistent mistake counts")
        if opportunities.setdefault(r["task"], seen) != seen:
            raise ValueError("Both arms must score the same previous mistakes")
        shown = int(r["shown"])
        if shown not in (0, 1) or (shown and r["method"] == "memory"):
            raise ValueError("Invalid reminder receipt")
        if jit:
            candidate = int(r["eligible_hint"])
            if (
                candidate not in (0, 1)
                or shown > candidate
                or (candidate and r["method"] == "memory")
            ):
                raise ValueError("Inconsistent just-in-time eligibility")
            if r["method"] == "jit":
                eligible[r["task"]] = candidate
        if r["method"] == arms[1]:
            groups[r["task"]] = shown

    def measures(subset, stats):
        for arm in arms:
            rows = [r for r in subset if r["method"] == arm]
            for field in ("opportunities", "repeated", "missed_again", "new_errors"):
                stats[arm][field] = sum(int(r[field]) for r in rows)
            stats[arm]["eligible_tasks"] = sum(
                int(r["opportunities"]) > 0 for r in rows
            )
            stats[arm]["tasks_with_repeats"] = sum(int(r["repeated"]) > 0 for r in rows)
        return stats

    result = {"all": measures(records, overall)}
    splits = [("reminder", groups, 1), ("identical", groups, 0)]
    if jit:
        splits.extend([("eligible", eligible, 1), ("ineligible", eligible, 0)])
    for name, split, shown in splits:
        subset = [r for r in records if split[r["task"]] == shown]
        if subset:
            result[name] = measures(subset, summarize(subset, arms))
    return result


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser()
    parser.add_argument("ledger")
    flags = parser.add_mutually_exclusive_group()
    for mode in ("jit", "selective", "automatic", "lessons"):
        flags.add_argument("--" + mode, action="store_true")
    args = parser.parse_args()
    with open(args.ledger, newline="") as stream:
        reader = csv.DictReader(stream)
        if args.selective or args.jit:
            report = selective_summary(reader, jit=args.jit)
        else:
            arms = (
                AUTO_ARMS if args.automatic else LESSON_ARMS if args.lessons else ARMS
            )
            report = summarize(reader, arms)
        print(json.dumps(report, indent=2))
