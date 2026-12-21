"""Only store aggregates and file links, never prompts, shell commands or tool output."""

import hashlib
import json
import os
import re
import sqlite3
import statistics
from collections import Counter
from functools import lru_cache
from pathlib import Path

from indexer import db
from scope import data_directory, eligible, recorded_path


def locate(path, roots):
    if not path or not os.path.isabs(path):
        return
    p = Path(os.path.normpath(path))
    return next((str(a) for a in (p, *p.parents) if str(a) in roots), None)


def checkout_boundary():
    """Cache within one pass. A new unselected checkout can appear between scans."""

    @lru_cache(maxsize=8192)
    def nested(root, folder):
        # Only inspect descendants of the known checkout. Stop at links.
        here = Path(root)
        if not Path(folder).is_relative_to(here):
            return True
        for part in Path(folder).relative_to(here).parts:
            here /= part
            if here.is_symlink() or os.path.lexists(here / ".git"):
                return True
        return False

    return nested


def memory():
    return sqlite3.connect(
        (data_directory() / "claude-mem.db").as_uri() + "?mode=ro", uri=True
    )


def attach(c, m, roots):
    pairs = set()
    for path, oid, cwd in m.execute(
        "select f.path,f.observation_id,s.cwd from observation_files f join observations o on f.observation_id=o.id left join sdk_sessions s on o.memory_session_id=s.memory_session_id"
    ):
        path = recorded_path(cwd, path)
        root = locate(path, roots)
        if root:
            pairs.add((root, os.path.relpath(path, root), oid))
    with c:
        c.execute("delete from memories")
        c.executemany(
            "insert or ignore into memories select root,path,? from files where root=? and path=?",
            ((oid, r, p) for r, p, oid in pairs),
        )


RULES = {
    "review": r"\bgh pr (review|diff|checks|view)\b|\bgit (diff|show)\b",
    "test": r"\b(pytest|vitest|jest|(?:bun|npm|swift|cargo|go|pnpm) (?:run )?test)\b",
    "commit": r"\bgit commit\b",
    "publish": r"\b(gh pr create|git push)\b",
}


def session(f, roots):
    root = None
    tools = Counter()
    skills = Counter()
    actions = []
    paths = Counter()
    ids = set()
    with f.open("rb") as fd:
        for line in fd:
            if len(line) > 4000000 or b"tool_use" not in line:
                continue
            try:
                row = json.loads(line)
            except (ValueError, UnicodeDecodeError):
                continue
            if row.get("type") != "assistant" or row.get("isSidechain"):
                continue
            cwd = row.get("cwd") or ""
            r = locate(cwd, roots)
            if not r:
                continue
            if not root:
                root = r
            if root != r:
                continue
            for b in row.get("message", {}).get("content", []) or []:
                if (
                    not isinstance(b, dict)
                    or b.get("type") != "tool_use"
                    or b.get("id") in ids
                ):
                    continue
                if b.get("id"):
                    ids.add(b["id"])
                name = b.get("name", "")
                if not re.fullmatch(r"[\w.:-]{1,120}", name):
                    continue
                tools[name] += 1
                arg = b.get("input") or {}
                if not isinstance(arg, dict):
                    continue
                skill = arg.get("skill")
                if (
                    name == "Skill"
                    and isinstance(skill, str)
                    and re.fullmatch(r"[\w./:-]{1,100}", skill)
                ):
                    skills[skill] += 1
                path = arg.get("file_path")
                if full := recorded_path(cwd, path):
                    rel = Path(os.path.relpath(full, r))
                    if eligible(rel):
                        paths[str(rel)] += 1
                if name in ("Edit", "Write", "MultiEdit"):
                    actions.append("edit")
                if name == "Bash":
                    for k, rx in RULES.items():
                        if re.search(rx, str(arg.get("command", ""))):
                            actions.append(k)
    if tools:
        return (
            root,
            hashlib.sha256(f.name.encode()).hexdigest(),
            *[json.dumps(x) for x in (tools, skills, actions, paths)],
        )


def refresh(c, roots, base):
    rows = []
    for f in base.glob("*/*.jsonl"):
        if (
            "observer-sessions" in f.parent.name
            or f.is_symlink()
            or f.parent.is_symlink()
        ):
            continue
        try:
            row = session(f, roots)
        except OSError:
            continue
        if row:
            rows.append(row)
    with c:
        c.execute("delete from events")
        c.executemany("insert or replace into events values(?,?,?,?,?,?)", rows)


def profile(c, root=None, allowed=None):
    totals = []
    categories = Counter()
    checkouts = set()
    tools = Counter()
    skills = Counter()
    flows = Counter()
    sessions = 0
    paths = Counter()
    actions = Counter()
    for r, t, s, a, p in c.execute(
        "select root,tools,skills,actions,paths from events"
        + (" where root=?" if root else ""),
        (root,) if root else (),
    ):
        if allowed is not None and r not in allowed:
            continue
        checkouts.add(r)
        totals.append(sum(json.loads(t).values()))
        sessions += 1
        tools.update(json.loads(t))
        skills.update(json.loads(s))
        seq = json.loads(a)
        actions.update(set(seq))
        flows.update(set((x + " → " + y) for x, y in zip(seq, seq[1:]) if x != y))
        paths.update({r + "/" + k: v for k, v in json.loads(p).items()})
    for path, n in paths.items():
        relative = os.path.relpath(path, locate(path, checkouts))
        cat = "other"
        if re.search(r"(^|/)(tests?|__tests__)/|[.](spec|test)[.]", relative):
            cat = "tests"
        elif re.search(r"(^|/)docs/|[.](md|rst)$", relative):
            cat = "documentation"
        elif re.search(r"(^|/)[.]github/|[.](ya?ml|toml|json)$", relative):
            cat = "configuration"
        elif re.search(r"[.](py|swift|ts|js|tsx|jsx|rs|go|cpp|java|c)$", relative):
            cat = "source"
        categories[cat] += n
    return dict(
        checkouts=len(checkouts),
        median=statistics.median(totals) if totals else 0,
        file_tool_counts=categories,
        sessions=sessions,
        calls=tools.total(),
        mean=round(tools.total() / max(1, sessions), 2),
        tools=tools.most_common(12),
        skills=skills.most_common(12),
        sessions_with=actions,
        transitions=flows.most_common(10),
        frequent_files=paths.most_common(10),
    )


if __name__ == "__main__":
    c = db()
    roots = {r for (r,) in c.execute("select root from projects")}
    refresh(c, roots, Path.home() / ".claude/projects")
    attach(c, memory(), roots)
    print({k: v for k, v in profile(c).items() if k != "frequent_files"})


def skill_graph(c, allowed):
    """Group related checkouts through recorded skill use or a declared skill."""
    output = {}

    def edge(skill, relation, root, n):
        row = output.setdefault(skill, {"declared": {}, "invoked": {}})
        row[relation][root] = row[relation].get(root, 0) + n

    for r, skills in c.execute("select root,skills from events"):
        if r in allowed:
            for k, n in json.loads(skills).items():
                edge(k, "invoked", r, n)
    for r, p in c.execute("select root,path from files where path like '%/SKILL.md'"):
        if r in allowed:
            edge(Path(p).parent.name, "declared", r, 1)
    return output
