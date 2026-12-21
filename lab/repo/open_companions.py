"""Open retrieval diagnostic. No candidate list, LLM, provider or disk copies of Git trees."""

import json
from collections import Counter
from pathlib import Path
from statistics import median

from continuity_bench import local_selection, prepare
from episodes import anchors
from history_eval import Historical
from paired import compare, wilson


def static_neighbor(idx, focus, tree):
    """A deterministic baseline. Use a direct import, shared stem or common dependency."""
    tokens = anchors(Path(focus).stem)
    direct = idx.deps.get(focus, set())
    scores = Counter()
    for path in tree:
        if path == focus:
            continue
        common = tokens & anchors(Path(path).stem)
        same = Path(path).parent == Path(focus).parent
        linked = path in direct
        shared = direct & idx.deps.get(path, set())
        if common or linked or shared:
            scores[path] = (
                2 * linked + 1.5 * len(common) + 0.5 * same + 0.5 * bool(shared)
            )
    if not scores:
        return None
    return min(scores, key=lambda path: (-scores[path], path))


def run(plan):
    # Replay the same held-out tasks. Never persist paths or revision IDs.
    tracked = set()
    history = Historical(lambda root, p: p in tracked)
    rows = []

    def diagnostic(cluster, root, case, tree):
        tracked.clear()
        tracked.update(tree)
        idx = history.load(root, case["parent"])
        focus = case["focus"]
        candidate = case["open_pair"]
        baseline = static_neighbor(idx, focus, tree)
        targets = set(case["other"])
        assert case["choices"][case["answer"]] in targets
        rows.append(
            (
                cluster,
                len(tree) - 1,
                baseline is not None,
                baseline in targets,
                candidate is not None,
                candidate in targets,
                candidate == case["choices"][case["answer"]],
                len(targets),
            )
        )

    try:
        tasks = prepare(*local_selection(), diagnostic=diagnostic)
    finally:
        history.c.close()
    if json.loads(json.dumps(tasks)) != json.loads(plan.read_text()):
        raise ValueError("Source sample changed. Do not compare to the earlier trial.")
    offered = [r for r in rows if r[4]]
    baseline = [r for r in rows if r[2]]

    def summary(group, idx):
        n = len(group)
        hits = sum(r[idx] for r in group)
        return {
            "total": n,
            "hits": hits,
            "groups": len({r[0] for r in group}),
            "wilson": wilson(hits, n),
        }

    return {
        "trees": len(rows),
        "median_alternatives": median(r[1] for r in rows),
        "range_alternatives": [min(r[1] for r in rows), max(r[1] for r in rows)],
        "median_targets": median(r[-1] for r in rows),
        "static": summary(baseline, 3),
        "cochange": summary(offered, 5),
        "same_selected_target": summary(offered, 6),
        "static_when_cochange_available": summary(offered, 3),
        "cochange_else_static": compare(
            (r[0], r[3], r[5] if r[4] else r[3], 0, 0) for r in rows
        ),
    }


if __name__ == "__main__":
    import argparse

    p = argparse.ArgumentParser()
    p.add_argument("plan", type=Path)
    print(json.dumps(run(p.parse_args().plan)))
