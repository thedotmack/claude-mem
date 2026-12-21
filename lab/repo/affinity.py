"""Local change history. Keep file relationships independent of content revisions."""

import re
import subprocess
from collections import Counter, defaultdict
from itertools import permutations
from pathlib import Path

from indexer import git
from scope import eligible


def schema(c):
    c.executescript("""
    create table if not exists history_head(
      root text primary key, head text, samples integer, oldest integer, newest integer);
    create table if not exists together(
      root text, path text, peer text, overlap integer, touches integer,
      first_at integer, last_at integer, primary key(root,path,peer)) without rowid;
    """)


def source(path):
    p = Path(path)
    return (
        path.isprintable()
        and len(path) <= 240
        and eligible(p)
        and p.suffix.lower()
        in {
            ".py",
            ".ts",
            ".tsx",
            ".js",
            ".jsx",
            ".mjs",
            ".go",
            ".rs",
            ".swift",
            ".c",
            ".cpp",
            ".h",
            ".java",
            ".kt",
            ".rb",
            ".cs",
            ".vue",
            ".css",
            ".scss",
            ".php",
            ".dart",
            ".scala",
            ".sql",
            ".svelte",
            ".lua",
            ".ex",
            ".exs",
            ".clj",
            ".jl",
            ".zig",
            ".hs",
            ".m",
            ".mm",
            ".sh",
            ".html",
            ".md",
        }
        and not re.search(
            r"(?i)\.min\.|\.generated\.|\.bundle\.|(?:^|/)(?:license|changelog|readme)\.",
            path,
        )
    )


def history(root, revision, *, limit=500):
    """Git NUL delimiters preserve spaces. No authors, messages, diffs or file contents."""
    if not re.fullmatch(r"[0-9a-f]{40,64}", revision or ""):
        return
    raw = git(
        root,
        "log",
        "--no-merges",
        "--no-ext-diff",
        "--no-textconv",
        "--no-renames",
        f"-{min(500, max(1, limit))}",
        "--format=%x00%ct%x00%H",
        "--name-only",
        "-z",
        revision,
        "--",
    )
    current = None
    # Empty record separates a commit header from paths, which are never empty.
    items = iter(raw.split(b"\0"))
    for item in items:
        if not item:
            epoch = next(items, b"")
            if epoch == b"":
                epoch = next(items, b"")
            if not epoch:
                continue
            rev = next(items, b"")
            if not epoch.isdigit() or not re.fullmatch(rb"[0-9a-f]{40,64}", rev):
                raise ValueError("Unexpected history header")
            if current:
                yield current
            current = (int(epoch), rev.decode(), set())
        elif current:
            path = item.removeprefix(b"\n").decode(errors="replace")
            if "\ufffd" not in path and source(path):
                current[2].add(path)
    if current:
        yield current


class Changes:
    def __init__(self):
        self.count = Counter()
        self.pairs = defaultdict(Counter)
        self.first = {}
        self.last = {}
        self.size = 0

    def observe(self, at, paths):
        paths = set(paths)
        if not 1 <= len(paths) <= 16:
            return
        self.count.update(paths)
        self.size += 1
        for a, b in permutations(paths, 2):
            self.pairs[a][b] += 1
            self.first[a, b] = min(at, self.first.get((a, b), at))
            self.last[a, b] = max(at, self.last.get((a, b), at))

    def rows(self):
        for p, related in self.pairs.items():
            for peer, n in related.items():
                if n >= 2:
                    yield (
                        p,
                        peer,
                        n,
                        self.count[p],
                        self.first[p, peer],
                        self.last[p, peer],
                    )


def refresh(c, root):
    from scope import denied, exclusions

    head = c.execute("select head from projects where root=?", (root,)).fetchone()
    if not head:
        return False
    if c.execute(
        "select 1 from history_head where root=? and head=?", (root, head[0])
    ).fetchone():
        return False
    changes = Changes()
    oldest = newest = 0
    patterns = exclusions()
    try:
        for at, _, paths in history(root, head[0]):
            if patterns:
                paths = [p for p in paths if not denied(Path(root, p), patterns)]
            changes.observe(at, paths)
            oldest = min(at, oldest or at)
            newest = max(at, newest)
    except (subprocess.SubprocessError, OSError):
        return False
    with c:
        c.execute("delete from together where root=?", (root,))
        c.executemany(
            "insert into together values(?,?,?,?,?,?,?)",
            ((root, *row) for row in changes.rows()),
        )
        c.execute(
            "insert or replace into history_head values(?,?,?,?,?)",
            (root, head[0], changes.size, oldest, newest),
        )
    return True


def rank(rows, now):
    """Favor repeated, recent pairs, discount single bursts and high-degree files."""
    scored = []
    for peer, n, count, first, last in rows:
        if (
            n < 2
            or count < n
            or last > now
            or last < now - 365 * 86400
            or not source(peer)
        ):
            continue
        score = n / (count + 2) * min(1, n / 4) * (1 if last - first >= 86400 else 0.6)
        score /= 1 + max(0, now - last) / (90 * 86400)
        scored.append((score, peer, n, count, first, last))
    return sorted(scored, key=lambda row: (-row[0], row[1]))


def related(c, idx, path, now):
    if not idx.valid(path):
        return []
    try:
        head = git(idx.root, "rev-parse", "--verify", "HEAD").decode().strip()
    except (OSError, subprocess.SubprocessError, ValueError):
        return []
    neighbors = c.execute(
        """
      select a.peer,a.overlap,a.touches,a.first_at,a.last_at
      from together a join history_head h using(root) join projects p using(root)
      where a.root=? and a.path=? and h.head=p.head and h.head=?""",
        (idx.root, path, head),
    )
    return [row for row in rank(neighbors, now) if idx.valid(row[1])]


def impact_map(c, root, permitted, *, now, focus=None, remote=False, learned=False):
    """Inspect one file or build a private, bounded path map without source text.

    Import direction comes from the current index. Historical associations have
    independent support and dates. Never turn the latter into dependency edges.
    """
    from episodes import SENSITIVE
    from practice import PRIVATE
    from recall import current_file

    row = c.execute(
        "select head,checked from projects where root=?", (root,)
    ).fetchone()
    unavailable = {"state": "refresh"}
    if not row:
        return unavailable
    head, checked = row

    def current():
        if remote:
            return True
        try:
            value = git(root, "rev-parse", "--verify", "HEAD").decode().strip()
            return value == head
        except (OSError, ValueError, subprocess.SubprocessError):
            return False

    if not current():
        return unavailable
    if (
        not focus
        and c.execute("select count(*) from files where root=?", (root,)).fetchone()[0]
        > 25000
    ):
        return {"state": "large"}

    def incident(a, b):
        if not focus:
            return "", ()
        return f" and ({a}=? or {b}=?)", (focus, focus)

    condition, args = incident("source", "target")
    links = c.execute(
        "select source,target from edges where root=?"
        + condition
        + " order by source,target limit 100001",
        (root, *args),
    ).fetchall()
    if len(links) > 100000:
        return {"state": "large"}
    snapshot = None
    signals = defaultdict(list)
    if (
        learned
        and not remote
        and c.execute(
            "select 1 from sqlite_master where type='table' and name='history_head'"
        ).fetchone()
    ):
        snapshot = c.execute(
            "select samples,oldest,newest from history_head where root=? and head=?",
            (root, head),
        ).fetchone()
        if snapshot:
            for a, b, n, total, first, last in c.execute(
                """select path,peer,overlap,touches,first_at,last_at from together
                where root=?"""
                + (" and path=?" if focus else "")
                + " order by path,peer",
                (root, focus) if focus else (root,),
            ):
                signals[a].append((b, n, total, first, last))
    candidates = None
    if focus:
        candidates = {focus}
        candidates.update(b for b, *_ in signals.get(focus, ()))
        for a, b in links:
            candidates.update((a, b))

    files = []
    for path, stamp in c.execute(
        "select path,stamp from files where root=? order by path", (root,)
    ):
        if candidates is not None and path not in candidates:
            continue
        if (
            not source(path)
            or SENSITIVE.search(path)
            or PRIVATE.search(path)
            or not permitted(path)
            or (not remote and not current_file(root, path, stamp))
        ):
            continue
        files.append(path)
    if focus and focus not in files:
        return unavailable
    pos = {path: i for i, path in enumerate(files)}
    edges = [[pos[a], pos[b]] for a, b in links if a in pos and b in pos and a != b]
    pairs = []
    for a, values in signals.items():
        if a not in pos:
            continue
        for _, b, n, total, first, last in rank(values, now):
            if b in pos and a != b:
                pairs.append([pos[a], pos[b], n, total, first, last])
    if not current():
        return unavailable
    return {
        "state": "ready",
        "checked": checked,
        "files": files,
        "imports": edges,
        "pairs": pairs,
        "sample": snapshot,
    }


def inspect_file(c, root, path, permitted, *, now, learned=False):
    data = impact_map(c, root, permitted, focus=path, now=now, learned=learned)
    if data["state"] != "ready":
        raise ValueError(
            "Choose a current, eligible source file in this checkout. Run deepwiki refresh after edits or branch changes."
        )
    files = data["files"]
    index = files.index(path)
    return {
        "path": path,
        "checked": data["checked"],
        "imports": [files[b] for a, b in data["imports"] if a == index],
        "imported_by": [files[a] for a, b in data["imports"] if b == index],
        "sampled_commits": data["sample"][0] if data["sample"] else None,
        "changed_together": [
            {
                "path": files[b],
                "together": n,
                "touches": total,
                "first": first,
                "last": last,
            }
            for a, b, n, total, first, last in data["pairs"]
            if a == index
        ],
        "limits": "Only resolved imports are shown. Repeated changes together suggest a file to inspect, without proving dependency or task success. Times use Unix seconds.",
    }
