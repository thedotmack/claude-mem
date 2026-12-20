"""Summarize matched, independently graded four-arm runs without source or prompts."""

import csv
import json
import random
import sys
from statistics import mean, median

ARMS = ("memory", "static", "portfolio", "personal")
TOKENS = (
    "input_tokens",
    "output_tokens",
    "cache_creation_input_tokens",
    "cache_read_input_tokens",
)


AUTO_ARMS = ("memory", "automatic")
LESSON_ARMS = ("memory", "portfolio", "decisions", "lessons")


def summarize(records, arms=ARMS):
    groups = {arm: {} for arm in arms}
    sessions = set()
    for row in records:
        task, arm, session = row["task"], row["method"], row["session"]
        if not session or session in sessions or not task or task in groups[arm]:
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


if __name__ == "__main__":
    with open(sys.argv[1], newline="") as stream:
        print(
            json.dumps(
                summarize(
                    csv.DictReader(stream),
                    AUTO_ARMS
                    if "--automatic" in sys.argv[2:]
                    else LESSON_ARMS
                    if "--lessons" in sys.argv[2:]
                    else ARMS,
                ),
                indent=2,
            )
        )
