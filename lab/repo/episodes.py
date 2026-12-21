"""Scoped links to historical work. Source text stays in the original store."""

import json
import os
import re
from collections import defaultdict
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

from attribution import evaluation
from postings import terms
from practice import PRIVATE
from profile_graph import DAY, identifier
from scope import eligible, recorded_path
from signals import checkout_boundary, locate

MAX_AGE = 180 * DAY
GENERAL = {
    "project",
    "setup",
    "working",
    "changes",
    "previous",
    "status",
    "next",
    "build",
    "implement",
    "please",
    "running",
    "review",
    "finish",
    "continue",
    "ahead",
    "tests",
    "test",
    "testing",
    "done",
    "again",
    "make",
    "update",
    "current",
    "existing",
    "issue",
    "need",
    "ready",
    "local",
    "today",
    "requested",
    "used",
    "following",
    "approach",
    "request",
}
SENSITIVE = re.compile(
    r"(?i)(?:credential|password|keychain|vault|private.key|auth.token|api.key|\.env\b|backup|recovery|transcript|[a-z0-9_-]{48})"
)


def schema(c):
    c.executescript("""
    create table if not exists episodes(
      root text, obs integer, fingerprint text, session text, at integer,
      primary key(root,obs)) without rowid;
    create table if not exists episode_paths(
      root text, obs integer, path text, role text, primary key(root,obs,path)) without rowid;
    create index if not exists episode_file on episode_paths(root,path,obs);
    create table if not exists episode_terms(
      root text, obs integer, word text, primary key(root,obs,word)) without rowid;
    create index if not exists episode_topic on episode_terms(root,word,obs);
    """)


def anchors(text):
    if not isinstance(text, str) or PRIVATE.search(text):
        return set()
    return {w for w in terms(text) if 4 <= len(w) <= 32 and w not in GENERAL}


def tokens(text):
    return [identifier("word", w) for w in sorted(anchors(text))[:32]]


def paths(raw):
    try:
        value = json.loads(raw or "[]")
        return (
            [v for v in value if v and isinstance(v, str)]
            if isinstance(value, list)
            else []
        )
    except (TypeError, ValueError):
        return []


def candidates(m, allowed, selected, parents, obs):
    """Use the worker's existing path index to narrow parent-session work.

    Resolve the full original path arrays afterwards. A prefix hit is only a
    candidate, never positive evidence by itself.
    """
    if obs is not None:
        yield "id", [obs]
        return
    active = []
    ancestors = set()
    for mid, (root, cwd, _) in allowed.items():
        if cwd in parents and root not in selected:
            ancestors.add(cwd)
        else:
            active.append(mid)
    for i in range(0, len(active), 350):
        yield "memory_session_id", active[i : i + 350]
    if not ancestors:
        return
    prefixes = set()
    for root in selected:
        for folder in Path(root).parents:
            if str(folder) in ancestors:
                rel = str(Path(root).relative_to(folder))
                prefixes.update({root, rel, "./" + rel})
    oids = set()
    for prefix in prefixes:
        oids.update(
            row[0]
            for row in m.execute(
                "select observation_id from observation_files where path>=? and path<?",
                (prefix + "/", prefix + "0"),
            )
        )
    oids = sorted(oids)
    for i in range(0, len(oids), 350):
        yield "id", oids[i : i + 350]


def prompt_checkout(c, permitted):
    """Direct checkout sessions only. Parent observations grant no prompt access."""
    from personal import SENSITIVE as private_source

    known = {r for (r,) in c.execute("select root from projects")}
    nested = checkout_boundary()

    @lru_cache(maxsize=2048)
    def match(folder, project):
        path = recorded_path(None, folder)
        if not path or evaluation(project, path):
            return None
        for value in (path, project or ""):
            if (
                SENSITIVE.search(value)
                or private_source.search(value)
                or not permitted(value)
            ):
                return None
        root = locate(path, known)
        return root if root and not nested(root, path) else None

    return match


def request_revision(c, m, selected, permitted, now):
    """Cheap watcher hint over local row metadata. Never fingerprint prompt text."""
    checkout = prompt_checkout(c, permitted)
    ids = set()
    for root in selected:
        # Use the cwd index to include subdirectories, then check the nearest
        # known checkout. A sibling with a common prefix is never a descendant.
        for sid, folder, project in m.execute(
            """select id,cwd,project from sdk_sessions
               where cwd=? or (cwd>=? and cwd<?)""",
            (root, root + "/", root + "0"),
        ):
            if checkout(folder, project) == root:
                ids.add(sid)
    columns = {r[1] for r in m.execute("pragma table_info(user_prompts)")}
    sync = "max(sync_rev)" if "sync_rev" in columns else "null"
    revision = m.execute(
        f"""select session_db_id,count(*),max(id),max(created_at_epoch),{sync}
            from user_prompts where session_db_id in (select value from json_each(?))
              and coalesce(submitted_by_agent_id,'')='' and created_at_epoch<=?
            group by session_db_id order by session_db_id""",
        (json.dumps(sorted(ids)), now),
    )
    return identifier("request-state", list(revision))


def records(
    m,
    now,
    checkouts,
    permitted,
    *,
    obs=None,
    selected=None,
    parent_history=False,
    historical=False,
):
    """Filter sessions before reading linked source rows. Do not infer a cwd from a name."""
    # Historical diagnostics must not use a later Git directory to interpret
    # a recorded event. They still enforce the authorized inventory and filters.
    nested = (lambda root, folder: False) if historical else checkout_boundary()

    @lru_cache(maxsize=2048)
    def match(path):
        if (
            not path
            or SENSITIVE.search(path)
            or evaluation("", path)
            or not permitted(path)
        ):
            return None
        return locate(path, checkouts)

    if obs is None:
        sessions = m.execute("""select memory_session_id,content_session_id,cwd,project
        from sdk_sessions where memory_session_id is not null and cwd is not null""")
    else:
        sessions = m.execute(
            """select s.memory_session_id,s.content_session_id,s.cwd,s.project
        from sdk_sessions s join observations o using(memory_session_id) where o.id=?""",
            (obs,),
        )
    allowed = {}
    duplicates = set()
    seen_mid = set()
    parents = set()
    if parent_history and selected:
        # Never attribute a session by its ancestor folder alone. An observation
        # must identify an enrolled child with every one of its file references.
        parents = {str(p) for r in selected for p in Path(r).parents if p.parent != p}
    for mid, sid, cwd, project in sessions:
        if mid in seen_mid:
            duplicates.add(mid)
        seen_mid.add(mid)
        root = match(cwd)
        if (
            (root and nested(root, os.path.normpath(cwd)))
            or (
                (not root or (selected is not None and root not in selected))
                and cwd not in parents
            )
            or not cwd
            or not permitted(cwd)
            or SENSITIVE.search(cwd)
            or not sid
            or not mid
            or evaluation(project, cwd)
            or not permitted(project or "")
            or SENSITIVE.search(project or "")
        ):
            continue
        allowed[mid] = root, cwd, identifier("session", sid)
    for k in duplicates:
        allowed.pop(k, None)
    for field, batch in candidates(m, allowed, selected, parents, obs):
        sql = (
            """select memory_session_id,id,project,type,created_at_epoch,substr(title,1,400),files_read,files_modified
             from observations where """
            + field
            + " in ("
            + ",".join("?" for _ in batch)
            + """)
             and created_at_epoch>? and created_at_epoch<? and type in
             ('decision','bugfix','feature','refactor','change','discovery')"""
        )
        args = (*batch, now - MAX_AGE, now)
        for mid, oid, project, kind, at, title, reads, edits in m.execute(sql, args):
            if mid not in allowed:
                continue
            root, cwd, session = allowed[mid]
            if (
                obs is None
                and field == "id"
                and (cwd not in parents or root in selected)
            ):
                continue
            if (
                not title
                or evaluation(project)
                or SENSITIVE.search(project or "")
                or not permitted(project or "")
                or PRIVATE.search(title)
                or SENSITIVE.search(title)
            ):
                continue
            references = paths(reads) + paths(edits)
            # Apply the current scope rule before fingerprint reuse so a previously
            # accepted mixed record is retired without invalidating unrelated pins.
            if len(references) > 24:
                continue
            resolved = [recorded_path(cwd, f) for f in references]
            if not all(resolved):
                continue
            if cwd in parents:
                destinations = {match(f) for f in resolved}
                if len(destinations) != 1:
                    continue
                target = next(iter(destinations))
                if target not in selected or not (
                    target == root or Path(target).is_relative_to(cwd)
                ):
                    continue
                root = target
            # Enforce policy before fingerprint reuse. Do not save a source-only
            # cache entry for a temporarily excluded or newly nested reference.
            if any(
                match(full) != root or nested(root, Path(full).parent)
                for full in resolved
            ):
                continue
            data = json.dumps(
                (session, cwd, kind, at, title, reads, edits), ensure_ascii=False
            )
            yield (
                root,
                oid,
                identifier("episode-v1", data),
                session,
                at,
                title,
                kind,
                cwd,
                reads,
                edits,
            )


def links(row, checkouts, permitted, *, distinguish_edits=False):
    root, _, _, _, _, _, kind, cwd, reads, edits = row
    result = {}
    for field, role in [(reads, "reference"), (edits, "edit")]:
        for path in paths(field):
            full = recorded_path(cwd, path)
            if not full:
                return {}
            p = Path(os.path.relpath(full, root))
            # A mixed source may include an inaccessible project. Omit the entire record.
            if (
                locate(full, checkouts) != root
                or not permitted(full)
                or SENSITIVE.search(full)
                or not eligible(p)
                or not str(p).isprintable()
                or len(str(p)) > 240
            ):
                return {}
            result[str(p)] = (
                "decision"
                if kind == "decision" and not (distinguish_edits and role == "edit")
                else role
            )
    return result if len(result) <= 24 else {}


def reconcile(
    c,
    m,
    selected,
    now,
    permitted=lambda path: True,
    *,
    choices=None,
    active=lambda: True,
    parent_history=False,
):
    """Only derive terms and paths for changed inputs. Remove withdrawn or aged rows."""
    known = {r for (r,) in c.execute("select root from projects")}
    existing = {
        (r, oid): fp
        for r, oid, fp in c.execute("select root,obs,fingerprint from episodes")
    }
    changed = []
    removed = set(existing)
    for row in records(
        m, now, known, permitted, selected=selected, parent_history=parent_history
    ):
        r, oid, fp, sid, at, title, *_ = row
        if r not in selected or (choices and choices.get((oid, at)) == "hide"):
            continue
        if existing.get((r, oid)) == fp:
            removed.discard((r, oid))
            continue
        # Keep a marker for empty sources to avoid deriving them on every scan.
        changed.append(((r, oid, fp, sid, at), links(row, known, permitted), title))
    if not active():
        return
    with c:
        for table in ("episodes", "episode_paths", "episode_terms"):
            c.executemany(f"delete from {table} where root=? and obs=?", removed)
        c.executemany(
            "insert into episodes values(?,?,?,?,?)",
            (values for values, _, _ in changed),
        )
        c.executemany(
            "insert into episode_paths values(?,?,?,?)",
            (
                (values[0], values[1], p, role)
                for values, files, _ in changed
                for p, role in files.items()
            ),
        )
        c.executemany(
            "insert into episode_terms values(?,?,?)",
            (
                (values[0], values[1], word)
                for values, files, title in changed
                if files
                for word in tokens(title)
            ),
        )
    return {
        "rows": len(existing) - len(removed) + len(changed),
        "updated": len(changed),
        "pruned": len(removed),
    }


@dataclass(frozen=True)
class Evidence:
    path: str
    role: str
    at: int
    obs: int
    sessions: int
    common: int
    score: float
    title: str


def retrieve(
    c,
    m,
    idx,
    query,
    session,
    now,
    permitted=lambda path: True,
    *,
    parent_history=False,
    choices=None,
):
    """At most one vote per session and path. Read back live evidence before offering it."""
    words = tokens(query)
    if len(words) < 2 or not session:
        return []
    params = (idx.root, identifier("session", session), now - MAX_AGE, now, *words)
    candidates = c.execute(
        """select e.obs,e.fingerprint,e.session,e.at,count(*)
       from episode_terms t join episodes e using(root,obs)
       where e.root=? and e.session<>? and e.at>? and e.at<? and t.word in ("""
        + ",".join("?" for _ in words)
        + """)
       group by e.obs having count(*)>=2 order by count(*) desc,e.at desc,e.obs desc limit 24""",
        params,
    )
    supported = []
    checkouts = {r for (r,) in c.execute("select root from projects")}
    for oid, fp, sid, at, hits in candidates:
        if choices and choices.get((oid, at)) == "hide":
            continue
        source = next(
            records(
                m,
                now,
                checkouts,
                permitted,
                obs=oid,
                selected={idx.root},
                parent_history=parent_history,
            ),
            None,
        )
        if not source or source[:3] != (idx.root, oid, fp):
            continue
        # A parent session can mention other work. Its title never leaves this process.
        title = source[5] if Path(source[7]).is_relative_to(idx.root) else ""
        for path, role in links(source, checkouts, permitted).items():
            if not idx.valid(path):
                continue
            supported.append((path, role, hits, at, oid, sid, title))
    return consolidate(supported, now)


def consolidate(supported, now):
    """Score verified historical candidates. Share the policy with retrospective evaluation."""
    votes = defaultdict(dict)
    for path, role, hits, at, oid, sid, title in supported:
        if hits < 2 or not now - MAX_AGE < at < now:
            continue
        weight = {"reference": 0.5, "edit": 1.4, "decision": 1.8}[role]
        score = weight * min(5, hits) / (1 + (now - at) / (45 * DAY))
        value = (score, at, oid, role, hits, title)
        if value > votes[path].get(sid, ()):
            votes[path][sid] = value
    result = []
    for path, rows in votes.items():
        ordered = sorted(rows.values(), reverse=True)
        score, at, oid, role, hits, title = ordered[0]
        score += sum(v[0] for v in ordered[1:4]) * 0.5
        if role == "reference" and len(rows) < 2:
            continue
        result.append(Evidence(path, role, at, oid, len(rows), hits, score, title))
    return sorted(result, key=lambda v: (-v.score, -v.at, v.path))


def resume(
    c, m, idx, session, now, permitted, choices, proofs, *, parent_history=False
):
    """Resume an explicit user bookmark only if the underlying link still exists."""
    if not session:
        return
    current = identifier("session", session)
    known = {r for (r,) in c.execute("select root from projects")}
    for (oid, at), action in list(choices.items()):
        if action != "pin" or not now - MAX_AGE < at < now:
            continue
        saved = c.execute(
            "select fingerprint from episodes where root=? and obs=? and session<>? and at=?",
            (idx.root, oid, current, at),
        ).fetchone()
        if not saved or proofs.get(oid) != saved[0]:
            continue
        row = next(
            records(
                m,
                now,
                known,
                permitted,
                obs=oid,
                selected={idx.root},
                parent_history=parent_history,
            ),
            None,
        )
        if not row or row[:3] != (idx.root, oid, saved[0]) or row[4] != at:
            continue
        verified = links(row, known, permitted)
        priority = {"decision": 0, "edit": 1, "reference": 2}
        for path, role in sorted(
            verified.items(), key=lambda item: (priority[item[1]], item[0])
        ):
            if idx.valid(path):
                title = row[5] if Path(row[7]).is_relative_to(idx.root) else ""
                return Evidence(path, role, at, oid, 1, 0, 0, title)
