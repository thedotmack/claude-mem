"""Identify already-indexed projects from provenance, never from a loose name match."""

import os
import re
import json
import subprocess
from collections import defaultdict
from pathlib import Path

from indexer import git

# Imported evaluations can contain requests from fictional users and test agents.
# Match collection namespaces, not ordinary conversations about benchmarking.
_CORPUS = re.compile(
    r"^(?:cmem-bench(?:-corpus|-microdose|-obs)?(?:/|$)|"
    r"paired-edit-[0-9a-f]{8,}(?:/|$)|llm-writes-benchmark(?:/|$))",
    re.IGNORECASE,
)


def evaluation(project, cwd=None):
    return bool(_CORPUS.match(project or "") or "/.claude-mem-lab/" in (cwd or ""))


def registered(c, roots, blocked, skip):
    """Existing family metadata can identify sessions in linked checkouts.

    Do not enroll, index or use those locations for live prompt routing. Require a
    live entry in this Git family's registry and a matching reverse pointer. Never
    follow a path to a different nested checkout based on basename alone.
    """
    families = {}
    for root, family in c.execute("select root,family from projects"):
        if root in roots:
            families.setdefault(family, root)
    votes = defaultdict(set)
    for family, root in families.items():
        if not family or not Path(family, "worktrees").is_dir():
            continue
        try:
            record = git(root, "worktree", "list", "--porcelain", "-z")
        except (OSError, subprocess.SubprocessError):
            continue
        for item in record.split(b"\0\0"):
            line = item.split(b"\0", 1)[0]
            if not line.startswith(b"worktree ") or b"\0prunable " in item:
                continue
            raw = os.fsdecode(line[9:])
            if raw in roots or raw in blocked or not os.path.isabs(raw) or skip(raw):
                continue
            path = Path(raw)
            marker = path / ".git"
            try:
                if (
                    path.resolve() != path
                    or not marker.is_file()
                    or marker.is_symlink()
                    or marker.stat().st_size > 4096
                ):
                    continue
                text = marker.read_text().strip()
                if not text.startswith("gitdir: "):
                    continue
                sub = (path / text[8:]).resolve()
                if sub.parent != Path(family, "worktrees"):
                    continue
                reverse = sub / "gitdir"
                if reverse.is_symlink() or reverse.stat().st_size > 4096:
                    continue
                if (sub / reverse.read_text().strip()).resolve() != marker:
                    continue
            except (UnicodeError, OSError, RuntimeError):
                continue
            votes[raw].add(roots[root])
    return {path: next(iter(keys)) for path, keys in votes.items() if len(keys) == 1}


def tool_locations(m, sessions, match, sensitive, scoped=False):
    """An explicit tool-to-observation link wins over a fallback session folder.
    Never borrow evidence from a different session, even after sync or import.
    """
    if not any(
        row[1] == "observation_id" for row in m.execute("pragma table_info(tool_uses)")
    ):
        return {}, set()
    seen = defaultdict(set)
    omitted = set()
    sql = """
        select t.observation_id,t.session_db_id,t.cwd,o.memory_session_id
        from tool_uses t join observations o on t.observation_id=o.id
        where t.cwd is not null"""
    args = ()
    if scoped:
        sql += " and t.session_db_id in (select value from json_each(?))"
        args = (json.dumps(list(sessions)),)
    for oid, sid, path, mid in m.execute(sql, args):
        if sid not in sessions or not mid or sessions[sid][1] != mid:
            continue
        i = match(path)
        if i == -1 or sensitive(path) or (scoped and i is None):
            omitted.add(oid)
        elif i is not None:
            seen[oid].add(i)
    return dict(seen), omitted
