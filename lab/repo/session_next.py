"""Next-file replay after the first observed action. No private inputs leave the machine."""

import argparse
import json
import subprocess
from collections import Counter, defaultdict
from contextlib import closing
from dataclasses import dataclass
from pathlib import Path

from affinity import Changes, history, rank
from continuity_bench import WINDOWS, time_scoped_search
from episodes import anchors
from history_eval import Historical
from open_companions import static_neighbor
from paired import compare, wilson
from profile_graph import identifier
from session_cases import sources
from session_replay import lineage, prior_work, revision_at
from signals import memory

HOUR = 3600000
ARMS = ("focus_only", "memory", "static", "continuity")


@dataclass(frozen=True)
class Case:
    uid: str
    project: str
    scope: str
    at: int
    initial: tuple
    targets: frozenset
    first: frozenset
    edits: frozenset
    prompted: bool


def cases(events, starts, prompted, cutoff):
    """One first event per source thread. Discard exact repetitions in chronological order."""
    sessions = defaultdict(list)
    for h in events:
        if (
            starts.get(h.session)
            and starts[h.session] <= h.at < cutoff
            and h.available < cutoff
        ):
            sessions[h.session].append(h)
    seen = set()
    result = []
    for uid, rows in sorted(
        sessions.items(), key=lambda pair: (min(r.at for r in pair[1]), pair[0])
    ):
        rows = sorted(rows, key=lambda h: (h.at, h.ref))
        h = rows[0]
        if h.at + HOUR >= cutoff or len(h.files) > 4 or not h.files:
            continue
        base = tuple(sorted({f for f, _ in h.files}))
        later = [
            r for r in rows[1:] if r.project == h.project and h.at < r.at < h.at + HOUR
        ]
        targets = [
            (r.at, f, role) for r in later for f, role in r.files if f not in base
        ]
        if not targets:
            continue
        other = frozenset(f for _, f, _ in targets)
        first = frozenset(f for t, f, _ in targets if t == targets[0][0])
        edits = frozenset(f for _, f, role in targets if role == "edit")
        marker = (h.project, base, other)
        if marker in seen:
            continue
        seen.add(marker)
        result.append(
            Case(
                uid,
                h.project,
                h.scope,
                h.at,
                base,
                other,
                first,
                edits,
                uid in prompted,
            )
        )
    return result


def previous_search(tasks, events):
    """The first filenames are the query. Prior same-scope titles use real FTS term statistics."""
    by_label = defaultdict(list)
    for i, task in enumerate(tasks):
        query = " ".join(
            sorted(set().union(*(anchors(Path(f).stem) for f in task.initial)))
        )[:120]
        if query:
            by_label[task.scope].append({"index": i, "at": task.at, "query": query})
    rows = defaultdict(list)
    lookup = {}
    for u in events:
        if u.scope in by_label:
            rows[u.scope].append(
                {"at": u.available, "id": u.ref, "title": u.title, "kind": u.kind}
            )
            lookup[u.ref] = u
    hits = {}
    for label, group in by_label.items():
        for s, values in time_scoped_search(rows[label], group).items():
            i = int(s)
            task = tasks[i]
            found = [lookup[ref] for ref in values]
            hits[i] = next(
                (
                    f
                    for v in found
                    if v.available < task.at
                    and v.project == task.project
                    and v.session != task.uid
                    for f, _ in v.files
                    if f not in task.initial
                ),
                None,
            )
    return hits


def repeated_peers(task, events):
    """Only first-hour windows ending before this query. Earlier sessions contribute one vote each."""
    by_session = defaultdict(list)
    for r in events:
        if (
            r.project == task.project
            and r.session != task.uid
            and r.available < task.at
            and r.at < task.at
        ):
            by_session[r.session].append(r)
    prior = sorted(
        by_session, key=lambda s: max(r.at for r in by_session[s]), reverse=True
    )
    votes = Counter()
    selections = {}
    for i, uid in enumerate(prior, 1):
        rows = by_session[uid]
        times = [r.at for r in rows if any(p in task.initial for p, _ in r.files)]
        if times and min(times) + HOUR < task.at:
            peers = {
                p
                for r in rows
                if min(times) < r.at < min(times) + HOUR
                for p, _ in r.files
                if p not in task.initial
            }
            votes.update(peers)
        if i in WINDOWS:
            selections[i] = supported(votes)
    choices = {
        k: selections.get(k) if k <= len(prior) else supported(votes) for k in WINDOWS
    }
    return choices, supported(votes), len(prior)


def supported(votes):
    if not votes:
        return
    order = votes.most_common(2)
    if order[0][1] >= 2 and (len(order) == 1 or order[0][1] > order[1][1]):
        return order[0][0]


def site_changes(root, rev, now, paths):
    signal = Changes()
    try:
        for at, _, files in history(root, rev):
            if at * 1000 < now:
                signal.observe(at, [p for p in files if p in paths])
    except (OSError, subprocess.SubprocessError):
        return Changes()
    return signal


def score(row, pred):
    return {
        "offer": bool(pred),
        "hit": pred in row.targets,
        "first": pred in row.first,
        "edit": (pred in row.edits if row.edits else None),
    }


def summary(records):
    result = {"tasks": len(records), "projects": len({v["group"] for v in records})}
    for arm in ARMS:
        output = {}
        for key in ("offer", "hit", "first", "edit"):
            vals = [v[arm][key] for v in records if v[arm][key] is not None]
            output[key] = [sum(vals), len(vals), wilson(sum(vals), len(vals))]
        result[arm] = output
    result["contrasts"] = {}
    for arm, base in zip(ARMS[1:], ARMS):
        x = compare((v["group"], v[base]["hit"], v[arm]["hit"], 0, 0) for v in records)
        if x:
            result["contrasts"][arm] = {k: x[k] for k in ("gains", "losses", "delta")}
    return result


def run(scope, tasks, events):
    hits = previous_search(tasks, events)
    by_project = defaultdict(list)
    for r in events:
        by_project[r.project].append(r)
    snapshots = Historical(lambda root, p: scope.location(root, p) is not None)
    records = []
    changes = None
    try:
        for project in sorted({t.project for t in tasks}):
            root = scope.representative[project]
            revisions = lineage(root)
            last = None
            selected = [(i, t) for i, t in enumerate(tasks) if t.project == project]
            for i, task in selected:
                rev = revision_at(revisions, task.at)
                baseline = hits.get(i)
                earlier, personal, n = repeated_peers(task, by_project[project])
                static = pair = None
                eligible = False
                if rev:
                    idx = snapshots.load(root, rev)
                    paths = set(idx.stamps)
                    if last != rev:
                        changes = site_changes(root, rev, task.at, paths)
                        last = rev
                    for focus in task.initial:
                        if focus not in paths:
                            continue
                        eligible = bool(paths & task.targets)
                        if not static:
                            static = static_neighbor(
                                idx, focus, paths - (set(task.initial) - {focus})
                            )
                        if not pair:
                            raw = [
                                (
                                    p,
                                    count,
                                    changes.count[focus],
                                    changes.first[focus, p],
                                    changes.last[focus, p],
                                )
                                for p, count in changes.pairs[focus].items()
                                if p not in task.initial
                            ]
                            pair = next(
                                (
                                    p
                                    for s, p, *_ in rank(raw, task.at // 1000)
                                    if s >= 0.1
                                ),
                                None,
                            )
                original = static or baseline
                learned = personal or pair or original
                records.append(
                    {
                        "group": project,
                        "private": project in scope.private,
                        "prompt": task.prompted,
                        "snapshot": bool(rev),
                        "eligible": eligible,
                        "prior": n,
                        "git": bool(pair),
                        "repetition": bool(personal),
                        "focus_only": score(task, None),
                        "memory": score(task, baseline),
                        "static": score(task, original),
                        "continuity": score(task, learned),
                        "git_baseline": score(task, pair or original),
                        "windows": {
                            k: score(task, v or pair or original)
                            for k, v in earlier.items()
                        },
                        "order": task.at,
                    }
                )
    finally:
        snapshots.c.close()
    counts = Counter()
    balanced = []
    for row in sorted(records, key=lambda r: r["order"]):
        counts[row["group"]] += 1
        if counts[row["group"]] <= 25:
            balanced.append(row)

    def stages(rows):
        return {
            k: [sum(r["windows"][k]["hit"] for r in rows), len(rows)] for k in WINDOWS
        }

    return {
        "all": summary(records),
        "balanced": summary(balanced),
        "max_per_project": max(counts.values(), default=0),
        "without_largest": summary(
            [r for r in records if counts[r["group"]] < max(counts.values())]
        ),
        "subsets": {
            k: summary([r for r in records if r[k]])
            for k in ("private", "prompt", "snapshot", "eligible", "git", "repetition")
        },
        "windows": stages(records),
        "prior_100": stages([r for r in records if r["prior"] >= 100]),
        "git_fallback": sum(r["git_baseline"]["hit"] for r in records),
    }


def prepare(cutoff):
    from personal import short_request

    scope = sources()
    with closing(memory()) as m:
        m.execute("begin")
        e = list(prior_work(m, scope, set(scope.representative), cutoff))
        starts = {
            identifier("session", uid): at
            for uid, at in m.execute(
                "select content_session_id,started_at_epoch from sdk_sessions"
            )
            if uid
        }
        requests = {
            identifier("session", uid)
            for uid, text in m.execute(
                "select content_session_id,substr(prompt_text,1,601) from user_prompts where coalesce(submitted_by_agent_id,'')='' and created_at_epoch<?",
                (cutoff,),
            )
            if uid and short_request(text)
        }
    return scope, cases(e, starts, requests, cutoff), e


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--before-ms", required=True, type=int)
    opts = parser.parse_args()
    print(json.dumps(run(*prepare(opts.before_ms))))
