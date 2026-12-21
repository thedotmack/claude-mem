"""Validate the frozen four-arm plan and emit only aggregate results."""

import json
from collections import Counter
from hashlib import sha256
from math import isfinite
from pathlib import Path
from statistics import median

from companion_trial import MAX_CALLS, SYSTEM
from continuity_bench import ARMS, WINDOWS, prompt
from paired import compare
from prospective import COUNTS


def load(directory):
    provider = directory / "provider"
    plan = (directory / "tasks-v1.json").read_bytes()
    if (provider / "plan").read_text() != sha256(plan + SYSTEM.encode()).hexdigest():
        raise ValueError("Plan digest mismatch")
    tasks = json.loads(plan)
    calls = int((provider / "calls").read_text())
    if len(tasks) != 100 or not 400 <= calls <= MAX_CALLS:
        raise ValueError("Unexpected trial size")
    if len(list(provider.glob("*.json"))) != 400:
        raise ValueError("Incomplete or extra responses")
    ids = set()
    rows = []
    for i, task in enumerate(tasks):
        batch = {}
        if type(task["answer"]) != int or task["answer"] not in range(6):
            raise ValueError("Invalid ground truth")
        for arm in ARMS:
            r = json.loads((provider / f"{i:03}-{arm}.json").read_text())
            if r["key"] != sha256(prompt(task, arm).encode()).hexdigest():
                raise ValueError("Prompt does not match")
            if not r["id"] or r["id"] in ids:
                raise ValueError("Missing or reused session")
            ids.add(r["id"])
            if (
                set(r["usage"]) != set(COUNTS)
                or any(type(v) != int or v < 0 for v in r["usage"].values())
                or not sum(r["usage"].values())
                or not isfinite(r["cost"])
                or r["cost"] < 0
                or type(r["choice"]) != int
                or r["choice"] not in range(-1, 6)
            ):
                raise ValueError("Invalid usage or prediction")
            batch[arm] = dict(
                **r,
                correct=r["choice"] == task["answer"],
                tokens=sum(r["usage"].values()),
            )
        rows.append((task, batch))
    return rows, calls


def score(rows, calls):
    def contrasts(base, arm):
        pairs = [(t["project"], b[base], b[arm]) for t, b in rows]

        def subset(values):
            return compare(
                (g, l["correct"], r["correct"], l["tokens"], r["tokens"])
                for g, l, r in values
            )

        different = [r for r in pairs if r[1]["key"] != r[2]["key"]]
        identical = [r for r in pairs if r[1]["key"] == r[2]["key"]]
        return {
            "all": subset(pairs),
            "changed": subset(different),
            "same": subset(identical),
            "changed_answer_on_same_prompt": sum(
                left["choice"] != right["choice"] for _, left, right in identical
            ),
        }

    def totals(arm):
        items = [batch[arm] for t, batch in rows]
        reported = {k: sum(obj["usage"][k] for obj in items) for k in COUNTS}
        return {
            "usage": reported,
            "tokens": sum(reported.values()),
            "correct": sum(obj["correct"] for obj in items),
            "invalid": sum(obj["choice"] < 0 for obj in items),
            "cost": sum(obj["cost"] for obj in items),
            "median_seconds": median(obj["seconds"] for obj in items),
            "distinct_prompts": len({obj["key"] for obj in items}),
        }

    models = Counter(item["model"] for _, batch in rows for item in batch.values())

    def stage(values):
        return {
            "tasks": len(values),
            "offered": sum(bool(v) for v, t in values),
            "hit": sum(bool(v) and v[0] == t["answer"] for v, t in values),
        }

    return {
        "tasks": len(rows),
        "calls": calls,
        "completed": sum(models.values()),
        "models": dict(models),
        "groups": len({t["project"] for t, b in rows}),
        "max_group": max(Counter(t["project"] for t, b in rows).values()),
        "eligible_database": sum(bool(t["available"]) for t, b in rows),
        "memory_hits": sum(bool(t["memory"]) for t, b in rows),
        "steps": {
            str(w): stage([(t["stages"][str(w)], t) for t, b in rows]) for w in WINDOWS
        },
        "fixed_steps": {
            str(w): stage(
                [(t["stages"][str(w)], t) for t, b in rows if t["history"] >= 100]
            )
            for w in WINDOWS
        },
        "full": stage([(t["prior"], t) for t, b in rows]),
        "arms": {arm: totals(arm) for arm in ARMS},
        "paired": {
            arm + "_vs_" + base: contrasts(base, arm)
            for i, arm in enumerate(ARMS)
            for base in ARMS[:i]
        },
    }


if __name__ == "__main__":
    import argparse

    p = argparse.ArgumentParser()
    p.add_argument("directory", type=Path)
    print(json.dumps(score(*load(p.parse_args().directory)), indent=2))
