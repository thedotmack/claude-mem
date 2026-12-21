"""Strictly earlier evidence for retrieval on observed working sessions.

The output consists of aggregate counts. Prompts and historical trees stay in memory.
"""

import argparse
import json
import os
import subprocess
from collections import defaultdict
from contextlib import closing
from dataclasses import dataclass
from pathlib import Path

from attribution import evaluation
from continuity import file_mentions, permitted_prompt, select_paths
from continuity_bench import time_scoped_search
from episodes import MAX_AGE, anchors, consolidate, paths
from history_eval import Historical
from indexer import git
from paired import compare, wilson
from postings import terms
from practice import PRIVATE
from profile_graph import identifier
from session_cases import (
    CLIENTS,
    cmem_turns,
    codex_turns,
    counts,
    independent,
    sources,
)
from signals import memory


@dataclass(frozen=True)
class Prior:
    ref: int
    at: int
    session: str
    project: str
    files: tuple
    kind: str
    title: str
    available: int
    scope: str


def prior_work(m, scope, needed, latest):
    """Keep earlier single-project history with unanimous allowed file references."""
    mids = {}
    for mid, uid, cwd, project, source in m.execute(
        "select memory_session_id,content_session_id,cwd,project,platform_source from sdk_sessions"
    ):
        if (
            not mid
            or not uid
            or not cwd
            or source not in CLIENTS
            or not scope.allowed(cwd, project)
        ):
            continue
        mids[mid] = None if mid in mids else (identifier("session", uid), cwd, project)
    for mid, oid, t, kind, title, rd, ed, project, synced in m.execute(
        """
      select memory_session_id,id,created_at_epoch,type,substr(title,1,401),files_read,files_modified,project,synced_at
      from observations where created_at_epoch<? and coalesce(occurrence_count,1)<=1 and
       type in ('decision','bugfix','feature','change','discovery','refactor') order by created_at_epoch,id""",
        (latest,),
    ):
        if (
            not mids.get(mid)
            or not t
            or not title
            or not scope.safe(title)
            or len(title) > 400
            or PRIVATE.search(title)
        ):
            continue
        if not scope.safe(project) or evaluation(project):
            continue
        available = max(t, synced or 0)
        if available >= latest:
            continue
        uid, cwd, _ = mids[mid]
        refs = {}
        for tags, role in [(rd, "reference"), (ed, "edit")]:
            for p in paths(tags):
                value = scope.location(cwd, p)
                refs[value] = "decision" if kind == "decision" else role
        if not refs or None in refs or len(refs) > 24:
            continue
        projects = {k for k, p in refs}
        if len(projects) != 1:
            continue
        key = next(iter(projects))
        if key not in needed:
            continue
        yield Prior(
            oid,
            t,
            uid,
            key,
            tuple((path, role) for (_, path), role in refs.items()),
            kind,
            title,
            available,
            project,
        )


def sessions_for_control(m, turns):
    wanted = {t.session for t in turns}
    return {
        identifier("session", uid): project
        for uid, project in m.execute(
            "select content_session_id,project from sdk_sessions where content_session_id is not null"
        )
        if identifier("session", uid) in wanted
    }


def chronological_control(turns, history, projects):
    """Use earlier observation titles indexed by the real SessionSearch. Hold out all test threads."""
    groups = defaultdict(list)
    held = {t.session for t in turns}
    for i, item in enumerate(turns):
        label = item.scope or projects.get(item.session)
        if label:
            groups[label].append(
                {
                    "index": i,
                    "at": item.start,
                    "query": " ".join(dict.fromkeys(terms(item.text)))[:120],
                }
            )
    by_label = defaultdict(list)
    for v in history:
        if v.session in held or v.scope not in groups:
            continue
        by_label[v.scope].append(
            {"at": v.available, "id": v.ref, "title": v.title, "kind": v.kind}
        )
    index = {v.ref: v for v in history}
    result = {}
    for label, cases in groups.items():
        hits = time_scoped_search(by_label[label], cases)
        for k, ids in hits.items():
            result[int(k)] = [index[oid] for oid in ids]
    return result


def lineage(root):
    try:
        out = git(
            root, "log", "--first-parent", "--format=%ct %H", "HEAD", "--"
        ).decode()
    except (subprocess.SubprocessError, OSError):
        return []
    result = []
    stamp = 0
    for row in reversed(out.splitlines()):
        ts, rev = row.split()
        stamp = max(stamp, int(ts) * 1000)
        result.append((stamp, rev))
    return result


def revision_at(history, stamp):
    """All first-parent ancestors must predate the turn, including on clock reversals."""
    return next((rev for at, rev in reversed(history) if at < stamp), None)


def prepare(cutoff, include_codex=False):
    scope = sources()
    with closing(memory()) as m:
        m.execute("begin")
        raw = cmem_turns(m, scope, cutoff)
        if include_codex:
            raw.extend(codex_turns(scope, cutoff, Path.home() / ".codex"))
        turns = independent(raw)
        if not turns:
            raise ValueError("No independently labeled prompts")
        projects = sessions_for_control(m, turns)
        priors = list(
            prior_work(m, scope, set(scope.representative), max(t.start for t in turns))
        )
    print(
        "inputs",
        counts(turns, scope),
        "independent prior observations",
        len(priors),
        flush=True,
    )
    control = chronological_control(turns, priors, projects)
    print("earlier matches", sum(bool(rows) for rows in control.values()), flush=True)
    print(
        "explicit label",
        sum(bool(t.scope or projects.get(t.session)) for t in turns),
        flush=True,
    )
    return scope, turns, priors, control


ARMS = ("literal", "memory", "static", "continuity")


def prior_candidates(turn, history, limit=None):
    eligible = [
        r
        for r in history
        if r.available < turn.start
        and r.session != turn.session
        and turn.start - MAX_AGE < r.at < turn.start
    ]
    if limit is not None:
        recent = {r.session: r.at for r in eligible}
        selected = set(sorted(recent, key=recent.get, reverse=True)[:limit])
        eligible = [r for r in eligible if r.session in selected]
    words = set(sorted(anchors(turn.text))[:32])
    votes = []
    if len(words) >= 2:
        for r in eligible:
            overlap = len(words.intersection(sorted(anchors(r.title))[:32]))
            if overlap >= 2:
                votes.append((overlap, r))
    return sorted(votes, key=lambda x: (-x[0], -x[1].at, -x[1].ref))[:24]


def available_paths(query, key, idx, rows, evidence):
    def valid(p):
        return p in idx.stamps and idx.valid(p)

    explicit, _ = file_mentions(idx, query)
    paths, _, prior = select_paths(rows, query, valid, evidence, explicit=explicit)
    return [(key, p) for p in paths], prior


def base_files(items, n=2):
    return list(
        dict.fromkeys(
            (item.project, path) for item in items for path, role in item.files
        )
    )[:n]


def vote_paths(turn, idx, priors, limit=None):
    votes = prior_candidates(turn, priors, limit)
    supported = [
        (path, role, n, r.at, r.ref, r.session, "")
        for n, r in votes
        for path, role in r.files
        if path in idx.stamps
    ]
    return consolidate(supported, turn.start)


def literal(t):
    """Control for a user naming the repository file without retrieval."""
    import re

    return {
        (key, path)
        for key, path in t.files
        if re.search(
            r"(?<![\w.-])" + re.escape(Path(path).name) + r"(?![\w.-])",
            t.text,
            re.IGNORECASE,
        )
    }


def subsystem(path):
    parts = Path(path).parts[:-1]
    return next(
        (
            d
            for d in parts
            if d
            not in (
                "src",
                "lib",
                "test",
                "tests",
                "__tests__",
                "app",
                "packages",
                "Sources",
            )
        ),
        None,
    )


def higher(pairs, unit):
    return {(k, item) for k, p in pairs if (item := unit(p)) and item != "."}


def metrics(turn, project, locations):
    labels = turn.files
    overlap = literal(turn)
    new = labels - overlap
    target_dirs = higher(new, os.path.dirname)
    target_components = higher(new, subsystem)
    paths = set(locations) - overlap
    observed = {(k, p) for k, p, role in turn.target if role != "tool target"} - overlap
    return {
        "direct_file": bool(paths & observed) if observed else None,
        "project": project in turn.projects,
        "answered": project is not None,
        "wrong": project is not None and project not in turn.projects,
        "supplied": bool(paths),
        "exact": bool(paths & new) if new else None,
        "folder": bool(higher(paths, os.path.dirname) & target_dirs)
        if target_dirs
        else None,
        "component": bool(higher(paths, subsystem) & target_components)
        if target_components
        else None,
        "exact_including_named": bool(set(locations) & labels or overlap),
        "edit": bool(paths & (turn.edited - overlap))
        if turn.edited - overlap
        else None,
    }


def stats(rows):
    output = {}
    for arm in ARMS:
        output[arm] = {}
        for metric in (
            "project",
            "answered",
            "wrong",
            "supplied",
            "direct_file",
            "exact",
            "folder",
            "component",
            "edit",
            "exact_including_named",
        ):
            vals = [
                r["results"][arm][metric]
                for r in rows
                if r["results"][arm][metric] is not None
            ]
            output[arm][metric] = [sum(vals), len(vals), wilson(sum(vals), len(vals))]
    return output


def comparisons(rows):
    result = {}
    for arm, base in [
        ("memory", "literal"),
        ("static", "memory"),
        ("continuity", "static"),
    ]:
        result[arm] = {
            k: compare(
                (r["cluster"], r["results"][base][k], r["results"][arm][k], 0, 0)
                for r in rows
                if r["results"][arm][k] is not None
            )
            for k in ("project", "exact")
        }
    return result


def parent_test(turn, scope):
    """Hypothetical prior opt-in. Never inspect today's pins or use event labels."""
    from continuity import RESUME
    from workspace import starting_checkout

    if RESUME.fullmatch(turn.text) or not turn.cwd or not os.path.isabs(turn.cwd):
        return
    folder = Path(turn.cwd)
    if folder.resolve() != folder:
        return
    cfg = {
        "exact": True,
        "memory": True,
        "recall": True,
        "ranking": "continuity",
        "from_folder": [turn.cwd],
        "folders": scope.shareable,
        "share": scope.shareable,
    }
    item = starting_checkout(
        None, cfg, turn.text, folder, scope.shareable, scope.patterns
    )
    if item:
        return item[0]


def run(inputs, *, test_parents=False):
    scope, turns, priors, control = inputs
    held = {t.session for t in turns}
    grouped = defaultdict(list)
    for prior in priors:
        if prior.session not in held:
            grouped[prior.project].append(prior)
    revisions = {}
    snapshots = Historical(lambda root, p: scope.location(root, p) is not None)
    rows = []
    stages = (0, 10, 25, 50, 100)
    try:
        for i, t in sorted(
            enumerate(turns),
            key=lambda pair: (scope.checkout(pair[1].cwd) or "", pair[1].start),
        ):
            cwd = scope.checkout(t.cwd)
            fts = control.get(i, [])
            memory_paths = base_files(fts)
            memory_project = cwd or (fts[0].project if fts else None)
            target = cwd
            named = None
            if test_parents and not cwd:
                named = parent_test(t, scope)
                if named:
                    if named not in revisions:
                        revisions[named] = lineage(named)
                    if revision_at(revisions[named], t.start):
                        target = scope.roots[named]
                    else:
                        named = None
            record = {
                "named_parent": named is not None,
                "first": t.first,
                "private": bool(t.projects & scope.private),
                "ambiguous": cwd is None,
                "direct": any(role != "tool target" for k, p, role in t.target),
                "cluster": min(t.projects),
                "single": len(t.projects) == 1,
                "snapshot": False,
                "earlier": False,
                "offered": False,
                "eligible": False,
                "changed": False,
                "source": t.source,
                "stages": {},
                "results": {
                    "literal": metrics(t, cwd, []),
                    "memory": metrics(t, memory_project, memory_paths),
                },
            }
            static_paths = dynamic_paths = []
            if target and permitted_prompt(t.text):
                root = named or scope.representative.get(target)
                if root:
                    if root not in revisions:
                        revisions[root] = lineage(root)
                    rev = revision_at(revisions[root], t.start)
                    if rev:
                        idx = snapshots.load(root, rev)
                        record["snapshot"] = True
                        record["eligible"] = any(
                            key == target and path in idx.stamps
                            for key, path in t.files - literal(t)
                        )
                        record["earlier"] = any(
                            r.available < t.start for r in grouped[target]
                        )
                        direct = idx.rank(t.text)
                        static_paths, _ = available_paths(
                            t.text, target, idx, direct, []
                        )
                        for w in (*stages, None):
                            votes = vote_paths(t, idx, grouped[target], w)
                            dynamic_paths, selected = available_paths(
                                t.text, target, idx, direct, votes
                            )
                            if w is not None:
                                record["stages"][str(w)] = [
                                    bool(selected),
                                    bool((set(dynamic_paths) - literal(t)) & t.files),
                                ]
                            else:
                                record["offered"] = bool(selected)
                                record["changed"] = dynamic_paths != static_paths
            # Use a fixed budget of two candidate locations for all augmented arms.
            for arm, offered in (
                ("static", static_paths),
                ("continuity", dynamic_paths),
            ):
                combined = list(dict.fromkeys(offered + memory_paths))[:2]
                record["results"][arm] = metrics(t, target or memory_project, combined)
            rows.append(record)
    finally:
        snapshots.c.close()
    eligible = [r for r in rows if r["eligible"]]
    return {
        "n": len(rows),
        "distinct_projects": len(set().union(*(t.projects for t in turns))),
        "clusters": len({r["cluster"] for r in rows}),
        "coverage": {
            key: sum(bool(r[key]) for r in rows)
            for key in (
                "first",
                "private",
                "ambiguous",
                "named_parent",
                "single",
                "direct",
                "snapshot",
                "eligible",
                "earlier",
                "offered",
                "changed",
            )
        },
        "by_arm": stats(rows),
        "contrasts": comparisons(rows),
        "subsets": {
            flag: stats([r for r in rows if r[flag]])
            for flag in (
                "first",
                "private",
                "ambiguous",
                "named_parent",
                "single",
                "direct",
                "eligible",
            )
        },
        "stages": {
            str(w): {
                "n": len(eligible),
                "offered": sum(r["stages"][str(w)][0] for r in eligible),
                "exact": sum(r["stages"][str(w)][1] for r in eligible),
            }
            for w in stages
        },
    }


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--codex", action="store_true")
    p.add_argument(
        "--test-parents",
        action="store_true",
        help="Also test an explicit sharing scenario for eligible parent starts",
    )
    p.add_argument("--before-ms", type=int, required=True)
    args = p.parse_args()
    inputs = prepare(args.before_ms, args.codex)
    print(json.dumps(run(inputs)))
    if args.test_parents:
        print(json.dumps(run(inputs, test_parents=True)))
