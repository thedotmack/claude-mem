"""Open retrieval diagnostic. No candidate list, LLM, provider or disk copies of Git trees."""

import json
from collections import Counter, defaultdict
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


def connection(edges, a, b):
    """Independently classify one offer on the parent tree, before scoring it."""
    outgoing, incoming = defaultdict(set), defaultdict(set)
    for source, target in edges:
        if source != target:
            outgoing[source].add(target)
            incoming[target].add(source)
    if b in outgoing[a] or a in outgoing[b]:
        return "direct"
    for start, goal in ((a, b), (b, a)):
        seen, frontier = {start}, {start}
        for _ in range(4):
            frontier = {y for x in frontier for y in outgoing[x]} - seen
            if goal in frontier:
                return "path"
            if not frontier:
                break
            seen.update(frontier)
    if outgoing[a] & outgoing[b]:
        return "dependency"
    if incoming[a] & incoming[b]:
        return "importer"
    return "unresolved"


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
        kind = None
        if candidate is not None:
            kind = connection(
                history.c.execute(
                    "select source,target from edges where root=?", (root,)
                ),
                focus,
                candidate,
            )
            assert (kind == "direct") == (candidate in idx.deps.get(focus, set()))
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
                candidate in idx.deps.get(focus, set()),
                case["open_span"] >= 86400,
                case["open_overlap"] >= 3,
                kind,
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
        "resolved_import": summary([r for r in offered if r[7]], 5),
        "without_import": summary([r for r in offered if not r[7]], 5),
        "indirect_or_shared": summary(
            [r for r in offered if r[10] in ("path", "dependency", "importer")], 5
        ),
        "no_short_link": summary([r for r in offered if r[10] == "unresolved"], 5),
        # Would requiring a visible connection hide a useful suggestion?
        # Keep the original static fallback for any withheld offer.
        "require_link_vs_unfiltered": compare(
            (
                r[0],
                r[5] if r[4] else r[3],
                r[5] if r[4] and r[10] != "unresolved" else r[3],
                0,
                0,
            )
            for r in rows
        ),
        "span_under_one_day": summary([r for r in offered if not r[8]], 5),
        "span_at_least_one_day": summary([r for r in offered if r[8]], 5),
        "without_import_at_least_three_over_one_day": summary(
            [r for r in offered if not r[7] and r[8] and r[9]], 5
        ),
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
