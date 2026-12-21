"""Historical companion-file tasks. Preparation is local. No model calls in this module."""

import hashlib
import json
import random
import subprocess
from collections import defaultdict
from contextlib import closing
from datetime import UTC, datetime
from functools import lru_cache
from pathlib import Path

import affinity
from attribution import evaluation
from episodes import SENSITIVE, anchors
from indexer import EXT, PARSERS, git, parse, resolve
from main import denied, exclusions
from personal import HOME, inventory, read
from personal import SENSITIVE as PERSONAL
from portrait import ROLES
from practice import PRIVATE
from signals import locate, memory

ARMS = ("bare", "memory", "static", "continuity")
OPTIONS = "ABCDEF"
WINDOWS = (0, 10, 25, 50, 100)
SEED = 181031
KINDS = (
    "Tests",
    "Interface",
    "Storage",
    "Services",
    "Integration",
    "Documentation",
    "Source",
)
TAGS = (
    "same folder",
    "similar filename",
    "imports focus",
    "focus imports it",
    "shared dependency",
    "memory hit",
    "prior pair",
    "repeated pair",
)
LANGUAGES = {
    "py": "Python",
    "ts": "TypeScript",
    "tsx": "TypeScript",
    "js": "JavaScript",
    "jsx": "JavaScript",
    "swift": "Swift",
    "rs": "Rust",
    "c": "C",
    "cpp": "C++",
    "go": "Go",
    "java": "Java",
    "kt": "Kotlin",
    "md": "Markdown",
    "css": "CSS",
    "html": "HTML",
}
LANGS = set(LANGUAGES.values()) | {"other"}


def keyed(s):
    return hashlib.sha256((str(SEED) + s).encode()).hexdigest()


def honest_source(path, root, patterns):
    return (
        affinity.source(path)
        and not SENSITIVE.search(path)
        and not PERSONAL.search(path)
        and not denied(str(Path(root, path)), patterns)
        and not PRIVATE.search(path)
    )


def local_selection():
    patterns = exclusions()
    with closing(read(HOME / "map.sqlite")) as c:
        rows, groups, blocked, _ = inventory(c, patterns)
        known = {r for (r,) in c.execute("select root from projects")} | blocked
    allowed = []
    for k, group in groups.items():
        if group and rows[k].get("private") and rows[k]["scope"] == "local":
            root = max(group)[2]
            allowed.append(root)
    return sorted(set(allowed)), known


def options(tree, changed, seed):
    """One positive sampled from two or more pre-existing paths. All distractors are untouched."""
    positives = sorted(set(tree) & set(changed))
    others = sorted(set(tree) - set(changed))
    if len(positives) < 2 or len(others) < 5:
        return
    rng = random.Random(seed)
    focus, target = rng.sample(positives, 2)
    choices = rng.sample(others, 5) + [target]
    rng.shuffle(choices)
    return focus, choices, choices.index(target)


def blob_roles(path):
    return [
        LANGUAGES.get(Path(path).suffix[1:].lower(), "other"),
        next((k for k, r in ROLES if r.search(path)), "Source"),
    ]


def static_features(focus, choices, tree, imports):
    """Only pre-change names and resolved imports can contribute static tags."""
    features = []
    for peer in choices:
        tags = []
        if Path(focus).parent == Path(peer).parent:
            tags.append("same folder")
        if anchors(Path(focus).stem) & anchors(Path(peer).stem):
            tags.append("similar filename")
        if peer in imports[focus]:
            tags.append("focus imports it")
        if focus in imports[peer]:
            tags.append("imports focus")
        if imports[focus] & imports[peer]:
            tags.append("shared dependency")
        features.append(tags)
    return features


def prior_pairs(changes, focus, choices, now):
    rows = [
        (p, n, changes.count[focus], changes.first[focus, p], changes.last[focus, p])
        for p, n in changes.pairs.get(focus, {}).items()
    ]
    # Same eligibility rule as the live prompt handler. At most one related location.
    for score, p, n, count, first, last in affinity.rank(rows, now):
        if score < 0.1:
            break
        if last >= now:
            continue
        if p in choices:
            return choices.index(p), "repeated pair" if n >= 4 else "prior pair"
    return None


def tree_at(root, rev, patterns):
    tree = {}
    for record in git(root, "ls-tree", "-rlz", rev).split(b"\0"):
        if not record:
            continue
        info, name = record.split(b"\t", 1)
        mode, _kind, oid, size = info.split()
        if (
            mode not in (b"100644", b"100755")
            or not size.isdigit()
            or int(size) > 524288
        ):
            continue
        path = name.decode(errors="replace")
        if "\ufffd" not in path and honest_source(path, root, patterns):
            tree[path] = oid.decode()
    return tree


@lru_cache(maxsize=5000)
def imports_at(root, oid, ext):
    lang = EXT.get(ext, ext)
    if lang not in PARSERS:
        return ()
    body = git(root, "cat-file", "blob", oid)
    return tuple(json.loads(parse(lang, body)[1]))


def structural(root, tree, focus, choices):
    imports = {}
    for path in [focus, *choices]:
        specs = imports_at(root, tree[path], Path(path).suffix[1:].lower())
        imports[path] = {p for s in specs if (p := resolve(path, s, tree))}
    return static_features(focus, choices, tree, imports)


def history_cases(root, patterns, *, open_search=False):
    """Current branch first-parent lineage. No current file data or held-out messages."""
    head = git(root, "rev-parse", "--verify", "HEAD").decode().strip()
    linear = git(
        root, "log", "--first-parent", "-500", "--format=%ct %H %P", head, "--"
    ).decode()
    by_sha = {rev: (at, paths) for at, rev, paths in affinity.history(root, head)}
    cases = []
    past = []
    full = affinity.Changes()
    latest = 0
    seen = set()
    for line in reversed(linear.splitlines()):
        stamp, rev, *parents = line.split()
        at = int(stamp)
        paths = by_sha.get(rev, (0, set()))[1]
        touched = sorted(set(paths))
        legal = {p for p in touched if honest_source(p, root, patterns)}
        before = latest
        latest = max(at, latest)
        if (
            len(parents) == 1
            and 2 <= len(touched) <= 8
            and before < at
            and len(legal) >= 2
            and sum(full.count[p] > 0 for p in legal) >= 2
        ):
            tree = tree_at(root, parents[0], patterns)
            trio = options(tree, legal, keyed(rev))
            if trio:
                focus, choices, answer = trio
                marker = tuple(sorted(legal))
                if marker not in seen:
                    seen.add(marker)
                    staged = {}
                    for window in WINDOWS:
                        recent = affinity.Changes()
                        for prior, observed in past[-window:] if window else ():
                            recent.observe(prior, observed)
                        staged[str(window)] = prior_pairs(recent, focus, choices, at)
                    extra = {}
                    if open_search:
                        candidates = sorted(set(tree) - {focus})
                        choice = prior_pairs(full, focus, candidates, at)
                        peer = candidates[choice[0]] if choice else None
                        extra = {
                            "open_pair": peer,
                            "open_overlap": full.pairs[focus][peer] if peer else 0,
                            "open_span": full.last[focus, peer]
                            - full.first[focus, peer]
                            if peer
                            else 0,
                            "other": sorted((legal & set(tree)) - {focus}),
                        }
                    cases.append(
                        {
                            **extra,
                            "stamp": at,
                            "rev": rev,
                            "parent": parents[0],
                            "focus": focus,
                            "choices": choices,
                            "answer": answer,
                            "history": len(past),
                            "pair": prior_pairs(full, focus, choices, at),
                            "staged": staged,
                        }
                    )
        if 1 <= len(touched) <= 16 and legal:
            past.append((at, legal))
            full.observe(at, legal)
    return cases


def time_scoped_search(rows, cases):
    if not rows or not cases:
        return {}
    obj = {"rows": rows, "cases": cases}
    raw = subprocess.check_output(
        ["bun", str(Path(__file__).with_name("chronological_search.ts"))],
        input=json.dumps(obj).encode(),
        timeout=60,
    )
    return json.loads(raw)


def earlier_memory(m, root, known, cases, patterns):
    # Isolate observations from sessions with the same unambiguous checkout.
    if not cases:
        return {}
    floor = max(v["stamp"] for v in cases) * 1000
    sessions = set()
    for mid, cwd, project in m.execute(
        "select memory_session_id,cwd,project from sdk_sessions where cwd is not null"
    ):
        if (
            mid
            and locate(cwd, known) == root
            and not evaluation(project, cwd)
            and not denied(cwd, patterns)
            and not denied(project or "", patterns)
            and not PERSONAL.search(cwd)
        ):
            sessions.add(mid)
    rows = []
    refs = {}
    for mid in sorted(sessions):
        for oid, title, ts, kind, project, reinforced, synced, occurrences in m.execute(
            """
           select id,title,created_at_epoch,type,project,last_reinforced,synced_at,occurrence_count from observations
           where memory_session_id=? and created_at_epoch<? and type in
           ('decision','change','bugfix','feature','refactor','discovery')""",
            (mid, floor),
        ):
            if (
                not title
                or len(title) > 400
                or PRIVATE.search(title)
                or evaluation(project)
                or denied(project or "", patterns)
                or PERSONAL.search(project or "")
                or not ts
            ):
                continue
            # Exclude rows with later updates when a reliable last event is available.
            available = max(ts, synced or 0)
            if (occurrences or 0) > 1:
                try:
                    end_of_day = (
                        int(
                            datetime.fromisoformat(reinforced)
                            .replace(tzinfo=UTC)
                            .timestamp()
                            * 1000
                        )
                        + 86400000
                    )
                except (ValueError, TypeError):
                    continue
                available = max(available, end_of_day)
            rows.append({"id": oid, "at": available, "title": title, "kind": kind})
            refs[oid] = title.casefold()
    cases_q = [
        {
            "index": i,
            "at": case["stamp"] * 1000,
            "query": " ".join(sorted(anchors(Path(case["focus"]).stem)))
            or Path(case["focus"]).stem,
        }
        for i, case in enumerate(cases)
    ]
    results = time_scoped_search(rows, cases_q)
    return {
        i: (
            [
                j
                for j, path in enumerate(case["choices"])
                if any(
                    Path(path).name.casefold() in refs[oid]
                    for oid in results.get(str(i), [])
                )
            ],
            len(results.get(str(i), [])),
            sum(row["at"] < case["stamp"] * 1000 for row in rows),
        )
        for i, case in enumerate(cases)
    }


def choose(pool, n):
    """Round robin by project, newest eligible first. Reserve earlier tasks for development."""
    selected = []
    groups = {r: list(reversed(cases)) for r, cases in pool.items()}
    seen = set()
    while len(selected) < n:
        before = len(selected)
        for r in sorted(groups, key=keyed):
            while groups[r]:
                x = groups[r].pop(0)
                if x["rev"] in seen:
                    continue
                selected.append((r, x))
                seen.add(x["rev"])
                break
            if len(selected) == n:
                break
        if len(selected) == before:
            break
    return selected


def prepare(allowed, known, n=100, *, diagnostic=None):
    patterns = exclusions()
    pool = {}
    for root in allowed:
        if (
            subprocess.run(
                [
                    "git",
                    "--no-optional-locks",
                    "-C",
                    root,
                    "rev-parse",
                    "--verify",
                    "--quiet",
                    "HEAD",
                ],
                check=False,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            ).returncode
            == 0
        ):
            pool[root] = history_cases(
                root, patterns, open_search=diagnostic is not None
            )
    selected = choose(pool, n)
    if len(selected) < n:
        raise ValueError(f"Only {len(selected)} distinct eligible tasks")
    by_root = defaultdict(list)
    for r, case in selected:
        by_root[r].append(case)
    tasks = []
    with closing(memory()) as m:
        m.execute("begin")
        for cluster, (root, group) in enumerate(by_root.items()):
            hits = earlier_memory(m, root, known, group, patterns)
            for i, case in enumerate(group):
                focus, choices = case["focus"], case["choices"]
                tree = tree_at(root, case["parent"], patterns)
                evidence = structural(root, tree, focus, choices)
                if diagnostic is not None:
                    diagnostic(cluster, root, case, tree)
                memory_hits, matched, total = hits[i]
                tasks.append(
                    {
                        "project": cluster,
                        "focus": blob_roles(focus),
                        "choices": list(map(blob_roles, choices)),
                        "answer": case["answer"],
                        "static": evidence,
                        "prior": case["pair"],
                        "stages": case["staged"],
                        "history": case["history"],
                        "memory": memory_hits,
                        "records": matched,
                        "available": total,
                    }
                )
    random.Random(SEED).shuffle(tasks)
    return tasks


def prompt(task, arm):
    """The only provider boundary. Never interpolate a repository-derived string."""
    if arm not in ARMS:
        raise ValueError("Unknown arm")

    def render(role):
        if len(role) != 2 or role[0] not in LANGS or role[1] not in KINDS:
            raise ValueError("Unexpected file category")
        return " ".join(role)

    question = (
        "A developer changed a "
        + render(task["focus"])
        + " file. Which companion was also changed in that commit? Choose the single most likely option from A to F."
    )
    if len(task["choices"]) != 6:
        raise ValueError("Expected six options")
    lines = []
    for i, p in enumerate(task["choices"]):
        tags = []
        if arm != "bare" and i in task["memory"]:
            tags.append("memory hit")
        if arm in ("static", "continuity"):
            tags.extend(task["static"][i])
        if arm == "continuity" and task["prior"] and task["prior"][0] == i:
            tags.append(task["prior"][1])
        if any(tag not in TAGS for tag in tags):
            raise ValueError("Unexpected evidence")
        lines.append(
            OPTIONS[i]
            + " "
            + render(p)
            + (" (" + ", ".join(tags) + ")" if tags else "")
        )
    return question + "\n" + "\n".join(lines)


def save_plan(directory):
    """Prepare the categorical matrix once. The caller must choose a private location."""
    import os

    os.umask(0o077)
    directory = Path(directory).absolute()
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    if (
        directory.resolve() != directory
        or directory.stat().st_uid != os.getuid()
        or directory.stat().st_mode & 0o077
    ):
        raise ValueError("Choose an owner-only directory")
    path = directory / "tasks-v1.json"
    if path.exists():
        raise ValueError("Use a fresh directory to protect the previous trial")
    tasks = prepare(*local_selection())
    for task in tasks:
        for arm in ARMS:
            prompt(task, arm)
    with path.open("x") as f:
        json.dump(tasks, f)
    print(
        len(tasks),
        "paired tasks,",
        len({r["project"] for r in tasks}),
        "projects,",
        sum(bool(r["available"]) for r in tasks),
        "with eligible memory",
    )


if __name__ == "__main__":
    import argparse

    p = argparse.ArgumentParser()
    p.add_argument("directory", type=Path)
    save_plan(p.parse_args().directory)
