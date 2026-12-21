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
    head = c.execute("select head from projects where root=?", (root,)).fetchone()
    if not head:
        return False
    if c.execute(
        "select 1 from history_head where root=? and head=?", (root, head[0])
    ).fetchone():
        return False
    changes = Changes()
    oldest = newest = 0
    try:
        for at, _, paths in history(root, head[0]):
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
