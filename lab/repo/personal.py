"""Build a private, offline portfolio snapshot from reviewed indexes and local history."""

import fcntl
import hashlib
import json
import os
import re
import sqlite3
import stat
import statistics
import tempfile
import time
from collections import Counter, defaultdict
from contextlib import closing
from datetime import UTC, datetime
from itertools import combinations
from pathlib import Path

from attribution import evaluation, registered, tool_locations
from gh_index import origins
from indexer import HOME
from main import denied, exclusions
from portfolio import BASE, PLAN, api_state, reason
from portrait import architecture, infer_domains, installed, inventory_edges, timeline
from practice import PRIVATE, request_basis, signals
from profile_graph import Staging, database, identifier, review_scope
from scope import private_config, recorded_path
from signals import RULES, checkout_boundary, locate, memory

DEST = HOME / "personal"
LOCAL_MAP_BYTES = 8 * 1024 * 1024
DECISION_MAP_BYTES = 2 * 1024 * 1024
SENSITIVE = re.compile(
    r"(?i)secret|creden|keychain|backup|recovery|vault|private.data|agent.transcript|security.evidence|password|api.key|\.env\b|[A-Za-z0-9_-]{48}"
)
LANG = {
    "ts": "TypeScript",
    "tsx": "TypeScript",
    "py": "Python",
    "swift": "Swift",
    "js": "JavaScript",
    "jsx": "JavaScript",
    "go": "Go",
    "rs": "Rust",
    "java": "Java",
    "kt": "Kotlin",
    "cpp": "C++",
    "c": "C",
    "cs": "C#",
    "rb": "Ruby",
    "php": "PHP",
    "dart": "Dart",
    "vue": "Vue",
    "svelte": "Svelte",
    "scala": "Scala",
    "m": "Objective-C",
    "lua": "Lua",
    "zig": "Zig",
    "ex": "Elixir",
    "jl": "Julia",
    "html": "HTML",
    "css": "CSS",
}
TOPICS = {
    "Testing & benchmarks": r"\b(benchmark\w*|regression\w*|test suite|evaluation\w*)\b",
    "Code review & PRs": r"\b(pull requests?|code review|prs?|review comments?)\b",
    "Release & deployment": r"\b(release\w*|publish\w*|deploy\w*|rollout)\b",
    "Product design": r"\b(dashboard\w*|onboarding|design|layout|user experience)\b",
    "Memory & retrieval": r"\b(recall|retrieval|context window|knowledge graph|indexing)\b",
    "Data & reporting": r"\b(analytics|posthog|metrics|reporting|charts?)\b",
}


def short_request(text):
    return bool(
        text
        and len(text) <= 600
        and not PRIVATE.search(text)
        and not re.search(
            r"(?i)^\s*(?:\[?(?:orx|agent message|artifact view context)\b|below is the (?:record|end)|name this chat|using only the startup|\[media prompt\])",
            text,
        )
        and not re.search(
            r"(?i)<[a-z/]|AGENTS\.md|^#|^/|^automation|^system:|^task:|\x00|\x60\x60\x60",
            text.strip(),
        )
    )


def read(path):
    return sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)


def safe(s):
    return (
        isinstance(s, str)
        and 0 < len(s) <= 140
        and s.isprintable()
        and not SENSITIVE.search(s)
    )


def inventory(
    c,
    patterns,
    local_only=False,
    folders=None,
    include_extra=True,
    *,
    exact=False,
    review_targets=None,
):
    if local_only:
        plan = cat = {}
        login = ""
    else:
        api, state, login = api_state()
        cat = api.catalog()
        plan = (
            json.loads(PLAN.read_text())
            if PLAN.is_file() and "selection" not in state
            else {}
        )
        # Normal app selection does not require the account-wide inventory experiment.
        if not plan:
            plan = {
                k: {
                    "name": cat[k]["full_name"],
                    "scope": "remote" if k in state["downloads"] else "local",
                }
                for k in state["ids"]
                if k in cat
                and (
                    "selection" not in state
                    or state["selection"].get(k) == cat[k]["full_name"]
                )
            }
    approved = {}
    for k, v in plan.items():
        r = cat.get(k)
        if (
            v["scope"] not in ("local", "remote")
            or not r
            or r["full_name"] != v["name"]
            or (r["owner"]["login"] != login and k not in state["ids"])
            or reason(r, patterns)
            or r.get("disabled")
        ):
            continue
        if v["scope"] == "remote" and (
            k not in state["downloads"]
            or k not in state["ids"]
            or (state.get("portfolio") and state["portfolio"].get(k) != v["name"])
        ):
            continue
        if not k.isdecimal() or not safe(v["name"]):
            continue
        if (
            review_targets is not None
            and r["owner"]["login"] == login
            and isinstance(r.get("node_id"), str)
        ):
            review_targets[k] = (state["uid"], r["node_id"])
        approved[k] = {
            "name": v["name"],
            "private": r["private"],
            "domains": infer_domains(r.get("description") or ""),
            "scope": v["scope"],
            "pushed": (r.get("pushed_at") or "")[:10],
        }

    def in_scope(root):
        path = Path(root)
        return (
            (
                folders is None
                or (
                    str(path) in folders
                    if exact
                    else any(path.is_relative_to(f) for f in folders)
                )
            )
            and not denied(root, patterns)
            and not SENSITIVE.search(root)
            and path.resolve() == path
            and (path / ".git").exists()
            and not (path / ".git").is_symlink()
        )

    urls = {
        root: name for name, roots in origins(c, in_scope).items() for root in roots
    }
    matched = {
        v["name"].lower(): k for k, v in approved.items() if v["scope"] == "local"
    }
    groups = defaultdict(list)
    blocked = set()
    known = {r["full_name"].lower() for r in cat.values()}
    for root, family, latest, checked in c.execute(
        "select root,family,latest,checked from projects"
    ):
        url = urls.get(root, "")
        key = matched.get(url)
        if (
            not in_scope(root)
            or (not key and not local_only and not include_extra)
            or (key and plan[key].get("roots") and root not in plan[key]["roots"])
            or (not key and (url in known or url.startswith(login.lower() + "/")))
        ):
            blocked.add(root)
            continue
        if not key:
            label = url or Path(family).parent.name
            if not safe(label) or denied(label, patterns):
                blocked.add(root)
                continue
            key = "local/" + (url or family)
            approved[key] = {
                "name": label,
                "private": None,
                "scope": "checkout",
                "pushed": "",
            }
        groups[key].append((latest or 0, checked, root))
    return approved, groups, blocked, len(cat)


def checkout_refs(roots):
    """Opaque local navigation hints. Never authorize a read or a preview."""
    if not roots or len(roots) > 128:
        return []
    refs = set()
    for raw in roots:
        root = Path(raw)
        try:
            if not root.is_absolute() or root.resolve() != root:
                return []
            folder = root.lstat()
            git = (root / ".git").lstat()
        except (OSError, RuntimeError):
            return []
        if not stat.S_ISDIR(folder.st_mode) or not (
            stat.S_ISREG(git.st_mode) or stat.S_ISDIR(git.st_mode)
        ):
            return []
        # The path distinguishes copies. The directory and Git metadata
        # identities also change when a different checkout replaces one.
        parts = [str(root), folder.st_dev, folder.st_ino, git.st_dev, git.st_ino]
        refs.add(identifier("profile-checkout-v1", json.dumps(parts)))
    return sorted(refs) if len(refs) == len(roots) else []


def reviewed_lessons(c, root, *, nested=(), patterns=()):
    """Bounded local-workspace reviewed notes with current/stale validity."""
    from lessons import eligible as eligible_note
    from lessons import entries

    items = []
    try:
        rows = list(entries(c, root))
    except sqlite3.OperationalError:
        return items
    for row in rows:
        path = row.get("path")
        if (
            not isinstance(path, str)
            or not path
            or not path.isprintable()
            or len(path) > 220
            or path.startswith(nested)
            or private_config(Path(path))
            or SENSITIVE.search(path)
            or PRIVATE.search(path)
            or (patterns and denied(Path(root, path), patterns))
        ):
            continue
        if row.get("kind") not in ("decision", "success", "failure") or row.get(
            "status"
        ) not in ("current", "changed", "removed", "superseded"):
            continue
        fields = [row.get(k) for k in ("approach", "reason", "evidence")]
        if not all(eligible_note(v) for v in fields) or not eligible_note(
            " | ".join(fields)
        ):
            continue
        item = {
            "id": int(row["id"]),
            "path": path,
            "kind": row["kind"],
            "approach": row["approach"],
            "reason": row["reason"],
            "evidence": row["evidence"],
            "share": bool(row["share"]),
            "status": row["status"],
        }
        if isinstance(row.get("at"), int) and row["at"] > 0:
            item["at"] = int(row["at"])
        items.append(item)
        if len(items) >= 24:
            break
    return items


def describe(c, root, p, nested=(), *, patterns=()):
    def visible(path):
        return not (
            private_config(Path(path))
            or (nested and path.startswith(nested))
            or (patterns and denied(Path(root, path), patterns))
        )

    row = c.execute(
        "select latest,checked,history from projects where root=?", (root,)
    ).fetchone()
    if not row:
        return
    p.update(
        latest=row[0],
        checked=row[1],
        commits=sum(a.get("#commits", 0) for a in json.loads(row[2]).values())
        if p["scope"] != "remote"
        else None,
    )
    langs = Counter()
    dirs = Counter()
    digests = {}
    paths = set()
    symbols = 0
    for path, lang, digest, n in c.execute(
        "select path,lang,files.digest,json_array_length(symbols) from files left join facts on files.digest=facts.digest where root=?",
        (root,),
    ):
        if not visible(path):
            continue
        paths.add(path)
        if lang in LANG:
            langs[LANG[lang]] += 1
        part = path.split("/")[0] if "/" in path else "(root)"
        if safe(part):
            dirs[part] += 1
        symbols += n or 0
        if digest and n and n >= 3 and safe(path):
            digests.setdefault(digest, path)
    p.update(
        files=len(paths),
        langs=dict(langs.most_common()),
        dirs=dirs.most_common(6),
        symbols=symbols,
        digests=digests,
    )
    architecture(c, root, p, paths, safe)
    timeline(p, json.loads(row[2]), lambda path: visible(path) and safe(path))


def connect(projects, shared=None):
    by = defaultdict(list)
    pairs = defaultdict(list)
    for i, p in enumerate(projects):
        p["links"] = []
        for d, path in p.pop("digests", {}).items():
            by[d].append((i, path))
    for group in by.values():
        if 2 <= len(group) <= 8:
            for (i, a), (j, b) in combinations(group, 2):
                pairs[i, j].append((a, b))
                if shared is not None:
                    shared.setdefault((i, a), []).append((j, b))
                    shared.setdefault((j, b), []).append((i, a))
    for (i, j), examples in pairs.items():
        projects[i]["links"].append([j, len(examples), examples[:3]])
        projects[j]["links"].append(
            [i, len(examples), [(b, a) for a, b in examples[:3]]]
        )
    for p in projects:
        p["links"].sort(key=lambda x: -x[1])
    return len(pairs)


def date(t):
    return datetime.fromtimestamp(t / 1000, UTC).date().isoformat()


def viewer_routes(m, clients, candidates):
    """Allow session navigation only from uniquely mapped checkout sessions."""
    if not candidates or not any(
        row[1] == "content_session_id"
        for row in m.execute("pragma table_info(sdk_sessions)")
    ):
        return {}
    routes = {}
    for sid, token in m.execute(
        """select id,content_session_id from sdk_sessions
           where id in (select value from json_each(?))
            and content_session_id in (select content_session_id from sdk_sessions
            group by content_session_id having count(*)=1)""",
        (json.dumps(sorted(candidates)),),
    ):
        if (
            clients.get(sid) in ("claude", "codex")
            and isinstance(token, str)
            and re.fullmatch(r"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}", token)
        ):
            routes[str(sid)] = [clients[sid], token]
    return routes


def local_maps(projects, representatives):
    """Resolve only paths already included in a requested, current local file map."""
    return {
        i: set(p["map"]["files"])
        for i, p in enumerate(projects)
        if i in (representatives or {})
        and p.get("scope") != "remote"
        and p.get("map", {}).get("state") == "ready"
    }


def extra_map_scope(root, nested, patterns):
    """Reject nested checkouts, including any that appeared after indexing."""
    boundary = checkout_boundary()

    def permitted(path):
        location = Path(root, path)
        return (
            not path.startswith(nested)
            and not SENSITIVE.search(path)
            and not denied(location, patterns)
            and not boundary(root, location.parent)
        )

    return permitted


def admit_map(project, view, remaining):
    """Keep whole maps within the extra export budget, including activity pairs."""
    size = len(json.dumps(view, separators=(",", ":")).replace("<", r"\u003c"))
    if size > remaining:
        project["map"] = {"state": "budget"}
        return remaining
    project["map"] = view
    return remaining - size


def decision_maps(c, stage, projects, items, roots, pending, patterns):
    """Only use the current report's visible, same-checkout decisions as seeds."""
    from affinity import impact_map

    grouped = defaultdict(list)
    for item in items:
        i = item["project"]
        if (
            i in pending
            and item.get("matched")
            and item["origin"] == "selected"
            and not item.get("differentCheckout")
        ):
            grouped[i].append(item)
    budget = DECISION_MAP_BYTES
    stage.flush()
    for i, rows in grouped.items():
        project = projects[i]
        root = roots[i]
        names = list(dict.fromkeys(path for row in rows for path in row["matched"]))
        view = impact_map(
            c,
            root,
            extra_map_scope(root, pending[i], patterns),
            now=int(time.time()),
            decisions=names[:512],
        )
        if view["state"] != "ready":
            continue
        budget = admit_map(project, view, budget)
        if project["map"] is not view:
            continue
        positions = set(view["files"])
        for item in rows:
            # Reuse the checked, unique recording session. Never resolve a link
            # by filename alone or disclose a session directory in the report.
            row = stage.c.execute(
                """select session from incoming where source='observation' and ref=?
                and subject=? and relation='recorded' and at=? and basis='file'""",
                (str(item["ref"]), project["key"], item["at"]),
            ).fetchone()
            if row and row[0]:
                for path in positions.intersection(item["matched"]):
                    map_record(stage, project, item["ref"], item["at"], row[0], path)


def map_record(stage, project, oid, at, session, name):
    # Store stable, project-relative keys. Ordinals belong only to a snapshot.
    file = identifier("file", project["key"] + "/" + name)
    stage.add(
        "observation",
        oid,
        project["key"],
        "file in selected checkout",
        file,
        session,
        at,
        basis="literal path in local map",
    )
    stage.add("index", file, file, "belongs to", project["key"], basis="tracked path")


def gather(
    m,
    projects,
    roots,
    blocked,
    patterns,
    aliases=None,
    stage=None,
    scoped=False,
    titles=False,
    shared=None,
    routes=None,
    decision_notes=False,
    representatives=None,
):
    from functools import lru_cache

    from decisions import Decisions
    from insights import Evidence
    from lessons import classify
    from lessons import eligible as eligible_title

    decisions = Decisions() if decision_notes and titles else None
    decision_files = defaultdict(set)
    example_roots = {}
    ineligible = set()
    aliases = aliases or {}
    lookup = {**aliases, **roots}
    allowed = set(lookup) | blocked
    nested_checkout = checkout_boundary()
    maps = local_maps(projects, representatives) if stage else {}
    mapped = defaultdict(set)
    outside = set()

    @lru_cache(maxsize=30000)
    def match(path):
        r = locate(path, allowed)
        return (
            -1
            if r in blocked
            or (path and patterns and denied(path, patterns))
            or (r in roots and nested_checkout(r, os.path.normpath(path)))
            else lookup.get(r)
        )

    def excluded(project):
        return bool(
            SENSITIVE.search(project or "")
            or (patterns and denied(project or "", patterns))
        )

    client = {}
    corpus = set()
    excluded_corpus = 0
    methods = Counter()
    legacy = set()
    started = {}
    sessions = {}
    skipped = set()
    sources = Counter()
    days = Counter()
    places = Counter()
    for sid, mid, proj, cwd, source, ts in m.execute(
        "select id,memory_session_id,project,cwd,platform_source,started_at_epoch from sdk_sessions"
    ):
        i = match(cwd)
        if evaluation(proj, cwd):
            if mid:
                corpus.add(mid)
            continue
        if (
            i == -1
            or (scoped and i is None)
            or excluded(proj)
            or SENSITIVE.search(cwd or "")
        ):
            skipped.add(mid)
            continue
        sessions[sid] = (i, mid, cwd)
        started[sid] = ts
        if stage and i is not None:
            stage.add(
                "session",
                sid,
                "session/" + str(sid),
                "in",
                projects[i]["key"],
                sid,
                ts,
                basis="directory",
            )
        client[sid] = (
            source
            if source
            in ("claude", "codex", "devin", "cursor", "windsurf", "antigravity-cli")
            else "other"
        )
        sources[client[sid]] += 1
        if ts:
            days[date(ts)] += 1
        if i is not None:
            projects[i]["sessions"] += 1
    mids = {mid: (i, cwd) for i, mid, cwd in sessions.values() if mid}
    ids = {mid: sid for sid, (_, mid, _) in sessions.items() if mid}

    def select(sql, column, values, suffix=""):
        if scoped:
            # Limit the returned history before deserializing titles or tool arguments.
            sql += f" where {column} in (select value from json_each(?))"
            return m.execute(sql + suffix, (json.dumps(list(values)),))
        return m.execute(sql + suffix)

    # A viewer reveals more than a receipt. Fail closed on mixed locations,
    # ambiguous identities, hidden records and unmapped session directories.
    possible_view = set()
    if routes is not None:
        counts = Counter(mid for _, mid, _ in sessions.values() if mid)
        possible_view = {
            sid
            for sid, (i, mid, cwd) in sessions.items()
            if mid
            and mid not in skipped
            and mid not in corpus
            and counts[mid] == 1
            and i is not None
            and locate(cwd, allowed) in roots
        }
    files = defaultdict(set)
    omit = set()
    unresolved = set()
    absolute = defaultdict(set)
    examples = {}
    possible = defaultdict(set)
    for oid, path, mid in select(
        "select f.observation_id,f.path,o.memory_session_id from observation_files f join observations o on f.observation_id=o.id",
        "o.memory_session_id",
        mids,
    ):
        is_absolute = bool(path and os.path.isabs(path))
        cwd = mids.get(mid, (None, None))[1]
        raw = path
        path = recorded_path(cwd, raw)
        if not path:
            possible_view.discard(ids.get(mid))
            unresolved.add(oid)
            if (
                scoped
                or patterns
                or not raw
                or SENSITIVE.search(raw)
                or private_config(Path(raw))
            ):
                omit.add(oid)
            continue
        if maps:
            index = match(path)
            if index not in maps or locate(path, allowed) != representatives[index]:
                outside.add(oid)
            elif oid not in outside:
                relative = os.path.relpath(path, representatives[index])
                if relative in maps[index]:
                    mapped[oid].add(relative)
                    if len(mapped[oid]) > 12:
                        outside.add(oid)
        if decisions and match(path) is None:
            ineligible.add(oid)
        if possible_view and match(path) != mids.get(mid, (None,))[0]:
            possible_view.discard(ids.get(mid))
        if (
            SENSITIVE.search(path)
            or private_config(Path(path))
            or match(path) == -1
            or (scoped and match(path) is None)
        ):
            omit.add(oid)
        elif os.path.isabs(path) and (i := match(path)) is not None:
            files[oid].add(i)
            if titles or shared:
                location = locate(path, allowed)
                file = os.path.relpath(path, location)
                if titles and example_roots.setdefault(oid, location) != location:
                    # A reason or outcome must not span two linked checkouts.
                    ineligible.add(oid)
                if decisions:
                    if (
                        safe(file)
                        and not PRIVATE.search(file)
                        and len(decision_files[oid]) <= 12
                    ):
                        decision_files[oid].add(file)
                    else:
                        ineligible.add(oid)
                if safe(file) and not PRIVATE.search(file):
                    if titles:
                        examples.setdefault((i, oid), file)
                    if shared and (i, file) in shared:
                        possible[oid].add((i, file))
            if is_absolute:
                absolute[oid].add(i)
            if locate(path, allowed) in roots:
                legacy.add(oid)
    tool, skip_tools = tool_locations(
        m, sessions, match, SENSITIVE.search, scoped=scoped
    )
    omit.update(skip_tools)
    topics = {k: {"hits": 0, "ids": [], "weeks": Counter()} for k in TOPICS}
    rules = [(re.compile(v, re.IGNORECASE), topics[k]) for k, v in TOPICS.items()]
    types = Counter()
    linked = 0
    attributed = 0
    timeline = Counter()
    corroboration = Counter()
    now = int(time.time() * 1000)
    connected = set()
    insight = Evidence(now)
    unique = Counter(mid for _, mid, _ in sessions.values() if mid)

    def optional(table, field):
        return (
            field
            if any(r[1] == field for r in m.execute("pragma table_info(" + table + ")"))
            else "null"
        )

    turn = optional("observations", "prompt_number")
    for oid, mid, proj, kind, title, ts, num in select(
        f"select id,memory_session_id,project,type,title,created_at_epoch,{turn} from observations",
        "memory_session_id",
        mids,
        " order by created_at_epoch desc",
    ):
        if mid in corpus or evaluation(proj):
            possible_view.discard(ids.get(mid))
            excluded_corpus += 1
            continue
        if (
            oid in omit
            or (stage and stage.choices.get((oid, ts)) == "hide")
            or (scoped and mid not in mids)
            or (mid and mid in skipped)
            or excluded(proj)
            or kind
            not in (
                "decision",
                "bugfix",
                "feature",
                "refactor",
                "change",
                "discovery",
                "gotcha",
                "pattern",
                "problem-solution",
            )
            or not ts
            or ts > now
        ):
            possible_view.discard(ids.get(mid))
            continue
        if title and (SENSITIVE.search(title) or PRIVATE.search(title)):
            possible_view.discard(ids.get(mid))
            continue
        day = date(ts)
        timeline[day] += 1
        kind = (
            kind
            if kind
            in ("discovery", "decision", "change", "bugfix", "refactor", "feature")
            else "other"
        )
        types[kind] += 1
        if proj and re.fullmatch(r"[\w .-]{2,45}", proj) and safe(proj):
            places[proj.strip()] += 1
        targets = files.get(oid, set())
        session_project, session_dir = mids.get(mid, (None, None))
        if session_project is not None and locate(session_dir, allowed) in roots:
            legacy.add(oid)
        if targets and oid in absolute:
            if len(tool.get(oid, ())) == 1:
                corroboration["toolTotal"] += 1
                if tool[oid] & absolute[oid]:
                    corroboration["toolAgrees"] += 1
            if session_project is not None:
                corroboration["cwdTotal"] += 1
                if session_project in absolute[oid]:
                    corroboration["cwdAgrees"] += 1
            if locate(session_dir, allowed) in aliases:
                corroboration["aliasTotal"] += 1
                if session_project in absolute[oid]:
                    corroboration["aliasAgrees"] += 1
        if targets:
            linked += 1
            method = "file"
        elif oid in unresolved:
            # A non-literal file cannot establish activity in the starting folder.
            method = "unknown"
        elif tool.get(oid):
            if len(tool[oid]) == 1 and (
                session_project is None or session_project in tool[oid]
            ):
                targets = tool[oid]
                method = "tool"
            else:
                method = "ambiguous"
        elif session_project is not None:
            targets = {session_project}
            method = "session"
        else:
            method = "unknown"
        if oid in unresolved:
            methods["unplacedPaths"] += 1
            if targets:
                methods["mixedPaths"] += 1
            # Other literal files may still be charted separately in the wider
            # portfolio. A mixed record cannot supply a title or a session link.
            title = None
        if method == "file" and unique.get(mid) == 1:
            if (
                oid in mapped
                and oid not in outside
                and oid not in unresolved
                and len(targets) == 1
            ):
                project = projects[next(iter(targets))]
                for name in mapped.pop(oid):
                    map_record(stage, project, oid, ts, ids[mid], name)
            example = None
            if (
                titles
                and len(targets) == 1
                and eligible_title(title)
                and safe(title)
                and not PRIVATE.search(title)
            ):
                file = examples.get((next(iter(targets)), oid))
                if file:
                    example = (file, title)
            checkout = example_roots.pop(oid, None)
            # A file's absolute path can point out of the recording worktree.
            # Keep the source separate from the destination of the reference.
            recording = (
                locate(session_dir, allowed)
                if session_project is not None and unique.get(mid) == 1
                else None
            )
            if (
                decisions
                and example
                and checkout
                and oid not in ineligible
                and oid not in unresolved
            ):
                project = next(iter(targets))
                origin = (
                    "unverified"
                    if not recording
                    else "other-project"
                    if session_project != project
                    else "linked"
                    if recording in aliases
                    else "sibling"
                    if representatives and representatives.get(project) != recording
                    else "selected"
                )
                decisions.observe(
                    project,
                    oid,
                    ts,
                    ids[mid],
                    kind,
                    title,
                    decision_files.pop(oid, ()),
                    checkout=identifier("checkout", recording) if recording else None,
                    destination=identifier("checkout", checkout),
                    start_project=session_project
                    if origin == "other-project"
                    else None,
                    origin=origin,
                )
            insight.observe(
                ids[mid],
                num,
                ts,
                oid,
                targets,
                kind,
                example=example
                if oid not in ineligible and oid not in unresolved
                else None,
                checkout=(recording, checkout),
            )
        methods[method] += 1
        if stage and (kind in ("decision", "bugfix", "feature", "refactor") or targets):
            sid = ids.get(mid, "")
            for i in targets:
                stage.add(
                    "observation",
                    oid,
                    projects[i]["key"],
                    "recorded",
                    kind,
                    sid,
                    ts,
                    basis=method,
                )
            if kind in ("decision", "bugfix", "feature", "refactor"):
                for k, rx in TOPICS.items():
                    if re.search(rx, (title or "")[:400], re.IGNORECASE):
                        stage.add(
                            "observation",
                            oid,
                            "observation/" + str(oid),
                            "about",
                            k,
                            sid,
                            ts,
                            basis="title match",
                        )

        if targets:
            attributed += 1
            if oid not in legacy:
                methods["added"] += 1
        if oid in legacy:
            methods["baseline"] += 1
        for i in targets:
            p = projects[i]
            p["observations"] += 1
            p.setdefault("sources", Counter())[method] += 1
            p.setdefault("types", Counter())[kind] += 1
            if (
                len(p.setdefault("decisions", [])) < 6
                and kind == "decision"
                and method == "file"
            ):
                p["decisions"].append(
                    [
                        oid,
                        day,
                        [
                            k
                            for k, rx in TOPICS.items()
                            if re.search(rx, (title or "")[:400], re.IGNORECASE)
                        ],
                    ]
                )
            if method == "file":
                p["direct"] += 1
                p.setdefault("lastDirect", day)
                if (
                    shared
                    and len(targets) == 1
                    and kind in ("decision", "bugfix", "feature", "refactor", "change")
                    and mid in ids
                    and ts <= now
                    and len(possible.get(oid, ())) <= 12
                ):
                    for index, file in sorted(possible.get(oid, ())):
                        if index != i:
                            continue
                        for j, peer in shared[i, file]:
                            if (
                                (i, j, file) in connected
                                or not safe(peer)
                                or PRIVATE.search(peer)
                            ):
                                continue
                            connected.add((i, j, file))
                            dest = projects[j]
                            dest["sharedHistoryCount"] = (
                                dest.get("sharedHistoryCount", 0) + 1
                            )
                            items = dest.setdefault("sharedHistory", [])
                            if len(items) < 12:
                                items.append([i, file, peer, oid, day, kind])
                            if stage:
                                local = identifier("file", p["key"] + "/" + file)
                                other = identifier("file", dest["key"] + "/" + peer)
                                stage.add(
                                    "observation",
                                    oid,
                                    p["key"],
                                    "file mention",
                                    local,
                                    ids[mid],
                                    ts,
                                    basis="file",
                                )
                                stage.add(
                                    "index",
                                    local,
                                    local,
                                    "same snapshot content",
                                    other,
                                    at=1000
                                    * min(
                                        p.get("checked") or 0, dest.get("checked") or 0
                                    ),
                                    basis="exact fingerprint",
                                )
                                stage.add(
                                    "index",
                                    other,
                                    other,
                                    "belongs to",
                                    dest["key"],
                                    basis="tracked path",
                                )
                age = (now - ts) / 86400000
                if 0 <= age < 28:
                    name = "recentFiles" if age < 14 else "priorFiles"
                    p[name] = p.get(name, 0) + 1
                if (
                    titles
                    and eligible_title(title)
                    and safe(title)
                    and not PRIVATE.search(title)
                    and len(targets) == 1
                    and (i, oid) in examples
                ):
                    categories = p.setdefault("claims", {})
                    label = "decision" if kind == "decision" else classify(title)
                    if (
                        label
                        in (
                            "decision",
                            "failure signal",
                            "reported fix",
                            "reported pass",
                        )
                        and len(categories.setdefault(label, [])) < 4
                    ):
                        categories[label].append(
                            [oid, day, examples[i, oid], title, ts]
                        )
            age = (now - ts) / 86400000
            if 0 <= age < 28:
                p["recent" if age < 14 else "prior"] += 1
            if len(p["evidence"]) < 8:
                p["evidence"].append([oid, day, kind])
        for rule, t in rules:
            if rule.search((title or "")[:400]):
                t["hits"] += 1
                t["weeks"][day] += 1
                if len(t["ids"]) < 8:
                    t["ids"].append([oid, day, kind])
    prompts = 0
    summaries = 0
    seen = {}
    matches = defaultdict(dict)
    request_sessions = set()
    for topic in topics.values():
        topic.update(requests=0, summary=0, examples=[])
    timestamp = (
        "created_at_epoch"
        if any(
            r[1] == "created_at_epoch"
            for r in m.execute("pragma table_info(user_prompts)")
        )
        else "null"
    )
    bounds = defaultdict(list)
    if timestamp != "null":
        for sid, stamp in select(
            "select session_db_id,created_at_epoch from user_prompts",
            "session_db_id",
            sessions,
            " order by created_at_epoch",
        ):
            if sid in sessions and stamp:
                bounds[sid].append(stamp)
    turn = optional("user_prompts", "prompt_number")
    # SessionStore writes '' for the main thread. NULL means legacy or unknown
    # attribution. Nonempty child IDs can bound turns but cannot supply goals.
    capture = Counter()
    latest_request = 0
    for sid, pid, text, at, num, legacy_marker in select(
        f"select session_db_id,id,substr(prompt_text,1,4001),{timestamp},{turn},submitted_by_agent_id is null from user_prompts",
        "session_db_id",
        sessions,
        (" and " if scoped else " where ")
        + "coalesce(submitted_by_agent_id,'')='' order by id desc",
    ):
        if possible_view and (not text or len(text) > 4000 or PRIVATE.search(text)):
            possible_view.discard(sid)
        if sid not in sessions or (at and at > now):
            continue
        if not short_request(text):
            if text and len(text) > 600 and short_request(text[:600]):
                insight.brief(sid, num, at, pid, text)
            continue
        normalized = " ".join(text.casefold().split())
        key = (sid, normalized)
        repeated = key in seen
        if not repeated:
            seen[key] = signals(normalized)
        insight.practice(sid, at, pid, seen[key])
        for label, sign in seen[key].items():
            if stage:
                stage.add(
                    "prompt",
                    pid,
                    "self",
                    "requested",
                    label,
                    sid,
                    at or started[sid],
                    sign,
                    request_basis(label, sign, normalized, legacy_marker),
                )
            if sign == 1:
                matches[label].setdefault(sid, pid)
        if repeated:
            # Reusing wording does not erase a distinct turn's project link.
            # Do not count a second goal or duplicate the wording statistics.
            insight.request(sid, num, at, pid, (), text)
            continue
        capture["legacy" if legacy_marker else "main"] += 1
        latest_request = max(latest_request, at or 0)
        request_sessions.add(sid)
        prompts += 1
        prompt_topics = []
        for rule, t in rules:
            if rule.search(text):
                t["requests"] += 1
                key = next(k for k, v in topics.items() if v is t)
                prompt_topics.append(key)
                if stage:
                    stage.add(
                        "prompt",
                        pid,
                        "session/" + str(sid),
                        "about",
                        key,
                        sid,
                        at or started[sid],
                        basis="wording",
                    )
                if len(t["examples"]) < 5:
                    t["examples"].append(pid)
        insight.request(sid, num, at, pid, prompt_topics, text)
    for mid, proj, request in select(
        "select memory_session_id,project,substr(request,1,800) from session_summaries",
        "memory_session_id",
        mids,
    ):
        if (
            (mid and (mid in skipped or mid in corpus))
            or (scoped and mid not in mids)
            or excluded(proj)
            or evaluation(proj)
            or PRIVATE.search(request or "")
        ):
            possible_view.discard(ids.get(mid))
            continue
        summaries += 1
        for rule, t in rules:
            if rule.search(request or ""):
                t["summary"] += 1
    tools = Counter()
    calls = Counter()
    actions = defaultdict(dict)
    patterns_by_action = {
        **RULES,
        "PR inspection": r"\bgh pr (?:list|view|checks|diff|status)\b",
        "review submission": r"\bgh pr review\b",
        "PR creation": r"\bgh pr create\b",
        "compilation": r"\b(?:tsc|(?:bun|npm|pnpm|cargo|go|swift) (?:run )?build)\b",
        "debugging": r"\b(?:lldb|gdb|pdb|debugpy|git bisect|git blame|log show)\b",
    }
    for sid, name, cmd, cwd, ts in select(
        """select session_db_id,tool_name,case when json_valid(tool_input) then substr(json_extract(tool_input,'$.command'),1,1024) end,cwd,created_at_epoch from tool_uses""",
        "session_db_id",
        sessions,
        " order by created_at_epoch",
    ):
        if sid in possible_view and cwd and match(cwd) != sessions[sid][0]:
            possible_view.discard(sid)
        if (
            sid not in sessions
            or match(cwd) == -1
            or (scoped and cwd and match(cwd) is None)
            or SENSITIVE.search(cwd or "")
        ):
            possible_view.discard(sid)
            continue
        calls[sid] += 1
        tools[
            name
            if name
            in (
                "Bash",
                "Read",
                "Edit",
                "Write",
                "Glob",
                "Grep",
                "apply_patch",
                "read_file",
                "run_command",
                "view_image",
                "WebSearch",
            )
            else ("MCP tools" if (name or "").startswith("mcp__") else "Other")
        ] += 1
        if isinstance(cmd, str):
            for label, regex in patterns_by_action.items():
                if re.search(regex, cmd):
                    actions[sid].setdefault(label, ts)
    if stage:
        for sid, ops in actions.items():
            for name, stamp in ops.items():
                stage.add(
                    "tool group",
                    sid,
                    "session/" + str(sid),
                    "attempted",
                    name,
                    sid,
                    stamp,
                    basis="command pattern",
                )
    activity = Counter(a for d in actions.values() for a in d)
    before = sum(
        d.get("test", float("inf")) < d["commit"]
        for d in actions.values()
        if "commit" in d
    )
    clients = {}
    for source in sources:
        values = [v for sid, v in calls.items() if client[sid] == source]
        if values:
            clients[source] = [len(values), sum(values), statistics.median(values)]
    if routes is not None:
        routes.update(viewer_routes(m, client, possible_view))
    requests = {
        k: [len(d), list(d.values())[:8]]
        for k, d in sorted(matches.items(), key=lambda x: -len(x[1]))
    }
    return {
        "requests": requests,
        **(
            {"decisionHistory": decisions.finish(m, projects, stage)}
            if decisions
            else {}
        ),
        "promptCoverage": {
            "legacy": capture["legacy"],
            "main": capture["main"],
            "last": date(latest_request) if latest_request else None,
        },
        "insights": insight.finish(projects, stage, bounds),
        "provenance": methods,
        "agreement": corroboration,
        "corpus": excluded_corpus,
        "aliases": len(aliases),
        "requestSessions": len(request_sessions),
        "clients": clients,
        "topTen": sum(sorted(calls.values(), reverse=True)[:10]),
        "prompts": prompts,
        "summaries": summaries,
        "observations": sum(types.values()),
        "linked": linked,
        "attributed": attributed,
        "types": types,
        "workspaces": places.most_common(10),
        "sessions": len(sessions),
        "sources": sources,
        "days": days,
        "timeline": timeline,
        "topics": topics,
        "tools": tools,
        "calls": sum(calls.values()),
        "recorded": len(calls),
        "median": statistics.median(calls.values()) if calls else 0,
        "activity": activity,
        "before": before,
    }


SOURCES = (
    "sdk_sessions",
    "observations",
    "tool_uses",
    "session_summaries",
    "user_prompts",
)


def workspace_history(
    c,
    m,
    stage,
    roots,
    projects,
    patterns,
    *,
    parents=False,
    checks=False,
    representatives=None,
):
    """Show the scoped evidence used for recall separately from directory aggregates."""
    import episodes
    from insights import file_returns
    from session_evidence import summary

    known = {r for (r,) in c.execute("select root from projects")}
    permitted = lambda p: not denied(p, patterns) and not SENSITIVE.search(p)
    seen = defaultdict(set)
    linked = defaultdict(set)
    per_project = defaultdict(set)
    per_role = defaultdict(set)
    per_session = defaultdict(set)
    dates = defaultdict(set)
    nodes = {}
    maps = local_maps(projects, representatives)
    waiting = set()
    visits = defaultdict(list)
    latest = int(time.time() * 1000)
    for row in episodes.records(
        m, latest, known, permitted, selected=set(roots), parent_history=parents
    ):
        r, oid, fp, session, at, _, _, cwd, *_ = row
        if r not in roots or stage.choices.get((oid, at)) == "hide":
            continue
        i = roots[r]
        item = projects[i]
        via = "checkout" if Path(cwd).is_relative_to(r) else "parent"
        # A profile and the prompt index are separate snapshots. Keep an
        # unindexed source readable, but do not issue a pin proof for it.
        ready = c.execute(
            "select 1 from episodes where root=? and obs=? and fingerprint=? and at=? and session=?",
            (r, oid, fp, at, session),
        ).fetchone()
        for path, role in episodes.links(row, known, permitted).items():
            if not c.execute(
                "select 1 from files where root=? and path=?", (r, path)
            ).fetchone():
                continue
            if not ready:
                waiting.add(oid)
            visits[r, path].append((at, session, oid, role, via))
            seen[i].add(oid)
            per_project[i].add(session)
            per_role[role].add(oid)
            per_session[session].add(oid)
            dates[date(at)].add(oid)
            if via == "parent":
                linked[i].add(oid)
            if i in maps and representatives[i] == r and path in maps[i]:
                map_record(stage, item, oid, at, session, path)
            file = identifier("file", item["key"] + "/" + path)
            nodes[file] = item["key"]
            stage.add(
                "file event",
                oid,
                session,
                role,
                file,
                session,
                at,
                basis=via + "/" + (fp if ready else "pending"),
            )
            item.setdefault("matchedFiles", []).append(
                [oid, date(at), path, role, via, at]
            )
    for file, key in nodes.items():
        stage.add("index", file, file, "belongs to", key, basis="tracked path")
    for i, rows in seen.items():
        item = projects[i]
        item["linkedRecords"] = len(rows)
        item["parentRecords"] = len(linked[i])
        item["linkedSessions"] = len(per_project[i])
        # Offer the same path as resume for a multi-file record. Keep a small
        # selection of decisions and edits even when reads dominate the sample.
        priority = {"decision": 0, "edit": 1, "reference": 2}
        examples = {}
        for row in sorted(item["matchedFiles"], key=lambda x: (priority[x[3]], x[2])):
            examples.setdefault(row[0], row)
        ordered = sorted(examples.values(), key=lambda x: (-x[-1], x[0]))
        keep = {}
        for role in ("decision", "edit"):
            for row in [r for r in ordered if r[3] == role][:3]:
                keep[row[0]] = row
        for row in ordered:
            if len(keep) >= 12:
                break
            keep[row[0]] = row
        item["matchedFiles"] = sorted(keep.values(), key=lambda x: -x[-1])
        pending = sorted(waiting.intersection(keep))
        if pending:
            item["pendingFiles"] = pending
    if checks:
        for root, i in roots.items():
            project = projects[i]
            for row in summary(c, root):
                if not permitted(str(Path(root, row["path"]))):
                    continue
                findings = project.setdefault("checks", [])
                if len(findings) < 12:
                    findings.append(row)
                file = identifier("file", project["key"] + "/" + row["path"])
                stage.add(
                    "index",
                    file,
                    file,
                    "belongs to",
                    project["key"],
                    basis="tracked path",
                )
                for sid, status in c.execute(
                    "select session,status from session_checks where root=? and path=? and label=?",
                    (root, row["path"], row["check"]),
                ):
                    stage.add(
                        "validation",
                        sid,
                        file,
                        row["check"],
                        status,
                        sid,
                        basis="command result",
                    )

    return {
        "records": len(set().union(*seen.values())),
        "pending": len(waiting),
        "returns": file_returns(visits, roots, projects),
        "parent": len(set().union(*linked.values())),
        "sessions": len(per_session),
        "projects": len(seen),
        "largestSession": max(map(len, per_session.values()), default=0),
        "roles": {name: len(items) for name, items in per_role.items()},
        "days": {day: len(dates[day]) for day in sorted(dates)},
    }


def empty_history():
    return {
        "requests": {},
        "provenance": {},
        "agreement": {},
        "corpus": 0,
        "aliases": 0,
        "requestSessions": 0,
        "clients": {},
        "topTen": 0,
        "prompts": 0,
        "summaries": 0,
        "observations": 0,
        "linked": 0,
        "attributed": 0,
        "types": {},
        "workspaces": [],
        "sessions": 0,
        "sources": {},
        "days": {},
        "timeline": {},
        "topics": {},
        "tools": {},
        "calls": 0,
        "recorded": 0,
        "median": 0,
        "activity": {},
        "before": 0,
        "available": dict.fromkeys(SOURCES, 0),
    }


def relate_checkouts(roots, blocked, projects, stage):
    """Record physical containment once per pair. A blocked ancestor breaks the chain."""
    boundaries = set(roots) | blocked
    contained = set()
    for checkout, child in roots.items():
        parent = locate(str(Path(checkout).parent), boundaries)
        if parent not in roots or roots[parent] == child:
            continue
        contained.add((roots[parent], child))
    for parent, child in sorted(contained):
        container, item = projects[parent], projects[child]
        container.setdefault("children", []).append(child)
        item.setdefault("parents", []).append(parent)
        stage.add(
            "index",
            container["key"],
            container["key"],
            "contains checkout of",
            item["key"],
            basis="nested repositories",
            at=1000 * min(container.get("checked", 0), item.get("checked", 0)),
        )


def exclusions_hash(patterns):
    return hashlib.sha256(
        json.dumps(patterns, ensure_ascii=False, separators=(",", ":")).encode()
    ).hexdigest()


def selection_hash(local):
    """Bind the viewer snapshot to the local selection, including skip rules."""
    files = (
        [HOME / "workspace.json"]
        if local
        else [
            BASE / name
            for name in ("grant.json", "portfolio.json", "portfolio-skip.json")
        ]
    )
    parts = [
        hashlib.sha256(f.read_bytes()).hexdigest() if f.is_file() else None
        for f in files
    ]
    return hashlib.sha256(json.dumps(parts, separators=(",", ":")).encode()).hexdigest()


def build(
    local_only=False,
    folders=None,
    directory=DEST,
    *,
    use_memory=True,
    exact=False,
    include_extra=True,
    include_installed=False,
    commit_activity=False,
    titles=False,
    link_history=False,
    parent_history=False,
    validation_history=False,
    viewer_port=None,
    file_map=False,
    include_local_maps=False,
    github_reviews=False,
    decision_notes=False,
    write=False,
    active=lambda: True,
):
    from affinity import impact_map
    from insights import citations, practice_coverage, recurring_pairs

    if include_local_maps and (local_only or not include_extra or not file_map):
        raise ValueError(
            "Additional maps require a portfolio with all indexed projects and file maps"
        )
    if decision_notes and not (titles and use_memory):
        raise ValueError("Decision notes require both local history and titles")
    if viewer_port is not None and (
        type(viewer_port) is not int or not 1 <= viewer_port <= 65535
    ):
        raise ValueError("Choose a local viewer port from 1 to 65535")
    routes = {} if viewer_port else None
    patterns = exclusions()
    lock_path = HOME / "personal.lock" if local_only else BASE / "lock"
    with lock_path.open("a") as lock, closing(read(HOME / "map.sqlite")) as c:
        fcntl.flock(lock, fcntl.LOCK_EX)
        c.execute("begin")
        selection = selection_hash(local_only)
        review_targets = {} if github_reviews else None
        rows, groups, blocked, total = inventory(
            c,
            patterns,
            local_only,
            folders,
            include_extra,
            exact=exact,
            review_targets=review_targets,
        )
        review_stats = None
        if github_reviews:
            from reviews import collect

            review_stats = collect(review_targets, rows, int(time.time() * 1000))
        projects = []
        map_budget = LOCAL_MAP_BYTES
        extra_maps = {}
        samples = []
        roots = {}
        skills = Counter()
        names = Counter(row["name"] for row in rows.values())
        for key, p in rows.items():
            if names[p["name"]] > 1 and p["scope"] == "checkout":
                p["name"] += " · " + hashlib.sha256(key.encode()).hexdigest()[:6]
            group = sorted(groups[key], reverse=True)
            p.update(
                key=identifier("project", key),
                copies=len(group),
                files=0,
                langs={},
                dirs=[],
                symbols=0,
                edges=0,
                observations=0,
                direct=0,
                sessions=0,
                recent=0,
                prior=0,
                evidence=[],
            )
            for _, _, r in group:
                roots[r] = len(projects)
            if group:
                selected = group[0][-1]
                if (local_only or (viewer_port and p["scope"] == "local")) and (
                    refs := checkout_refs([root for _, _, root in group])
                ):
                    p["checkoutRefs"] = refs
                # The worker resolves the selection from a reviewed snapshot.
                # The browser never chooses a directory or a runtime path.
                if local_only and link_history and use_memory and len(group) == 1:
                    p["previewCheckout"] = identifier("preview/" + selection, selected)
                prefix = selected + "/"
                nested = tuple(
                    r[len(prefix) :] + "/"
                    for (r,) in c.execute("select root from projects")
                    if r.startswith(prefix)
                )
                p["nested"] = len(nested)
                describe(c, selected, p, nested, patterns=patterns)
                if (
                    local_only
                    and len(group) == 1
                    and (
                        notes := reviewed_lessons(
                            c, selected, nested=nested, patterns=patterns
                        )
                    )
                ):
                    p["reviewedLessons"] = notes
                if include_local_maps and p["scope"] == "checkout":
                    extra_maps[len(projects)] = nested
                    view = impact_map(
                        c,
                        selected,
                        extra_map_scope(selected, nested, patterns),
                        now=int(time.time()),
                        check_listing=True,
                    )
                    map_budget = admit_map(p, view, map_budget)
                elif file_map and (local_only or p["scope"] == "local"):
                    p["map"] = impact_map(
                        c,
                        selected,
                        lambda path, nested=nested, selected=selected: (
                            not path.startswith(nested)
                            and (
                                not patterns
                                or not denied(Path(selected, path), patterns)
                            )
                        ),
                        now=int(time.time()),
                        learned=link_history,
                    )
                if commit_activity:
                    samples.append(
                        (
                            p,
                            selected,
                            c.execute(
                                "select head from projects where root=?", (selected,)
                            ).fetchone()[0],
                        )
                    )
            elif p["scope"] == "remote":
                path = BASE / (key + ".sqlite")
                if path.exists() and not path.is_symlink():
                    with closing(read(path)) as remote:
                        describe(remote, p["name"], p, patterns=patterns)
                        if file_map:
                            p["map"] = impact_map(
                                remote,
                                p["name"],
                                lambda path, name=p["name"]: (
                                    not patterns
                                    or not denied(Path(name, path), patterns)
                                ),
                                now=int(time.time()),
                                remote=True,
                            )
                        if commit_activity:
                            row = remote.execute(
                                "select head from projects where root=?", (p["name"],)
                            ).fetchone()
                            if row:
                                samples.append((p, None, row[0]))
            projects.append(p)
        for root, data in c.execute("select root,skills from events"):
            if use_memory and root in roots:
                for name, n in json.loads(data or "{}").items():
                    if safe(name) and re.fullmatch(r"[\w.:-]+", name):
                        skills[name] += n
        aliases = (
            {}
            if folders is not None or not use_memory or not include_extra
            else registered(
                c,
                roots,
                blocked,
                lambda path: denied(path, patterns) or SENSITIVE.search(path),
            )
        )
        shared = {} if use_memory else None
        links = connect(projects, shared)
        with database(directory) as graph:
            import activity

            activity_stats = (
                activity.enrich(graph, samples, api_state) if commit_activity else {}
            )
            if not commit_activity:
                graph.execute("delete from metadata where key like 'sample/%'")
            if commit_activity and file_map:
                activity_stats["pairs"] = activity.attach_pairs(
                    graph, samples, int(time.time())
                )
                map_budget = LOCAL_MAP_BYTES
                for i in extra_maps:
                    project = projects[i]
                    map_budget = admit_map(project, project["map"], map_budget)
            else:
                graph.execute("delete from metadata where key like 'pair/%'")
            stage = Staging(graph)
            inventory_edges(stage, projects)
            relate_checkouts(roots, blocked, projects, stage)
            if github_reviews:
                from reviews import link

                link(stage, projects)
            catalog = (
                installed(Path.home(), safe, patterns) if include_installed else {}
            )
            for category, values in catalog.items():
                for label in values:
                    stage.add(
                        "installed",
                        identifier(category, label),
                        "self",
                        "installed " + category,
                        label,
                        basis="registry",
                    )
            for name in skills:
                stage.add(
                    "skill",
                    identifier("skill", name),
                    "self",
                    "invoked",
                    name,
                    basis="sampled transcripts",
                )
            snapshot_at = int(time.time() * 1000)
            representatives = {
                i: max(groups[k])[2] for i, k in enumerate(rows) if groups[k]
            }
            stats = empty_history()
            status = "off"
            if use_memory:
                try:
                    with closing(memory()) as m:
                        m.execute("begin")
                        scoped = folders is not None or not include_extra
                        stats = gather(
                            m,
                            projects,
                            roots,
                            blocked,
                            patterns,
                            aliases,
                            stage,
                            scoped,
                            titles,
                            shared,
                            routes=routes,
                            decision_notes=decision_notes,
                            representatives=representatives,
                        )
                        if (
                            local_only
                            and folders
                            and (link_history or parent_history or validation_history)
                        ):
                            stats["fileHistory"] = workspace_history(
                                c,
                                m,
                                stage,
                                roots,
                                projects,
                                patterns,
                                parents=parent_history,
                                checks=validation_history,
                                representatives=representatives,
                            )
                        stats["available"] = (
                            {
                                t: m.execute("select count(*) from " + t).fetchone()[0]
                                for t in SOURCES
                            }
                            if not scoped
                            else {}
                        )
                        status = "scoped" if scoped else "all"
                except sqlite3.OperationalError as error:
                    # An absent DB is normal at first install. Do not publish a partial
                    # evidence graph on a schema, permissions or lock failure.
                    if "unable to open database file" not in str(error):
                        raise
                    status = "unavailable"
                if local_only and link_history:
                    # The first index can precede creation of the memory DB.
                    # A permission choice still exists when no records do.
                    stats["parentHistory"] = parent_history
            if (
                not active()
                or patterns != exclusions()
                or selection != selection_hash(local_only)
            ):
                raise ValueError("Scope changed during refresh")
            if titles:
                for i, p in enumerate(projects):
                    if i not in representatives:
                        continue
                    for items in p.get("claims", {}).values():
                        for claim in items:
                            exists = c.execute(
                                "select 1 from files where root=? and path=?",
                                (representatives[i], claim[2]),
                            ).fetchone()
                            claim.append(bool(exists))
                from decisions import check_locations

                decisions = stats.get("decisionHistory", {}).get("items", [])
                for item in decisions:
                    check_locations(c, item, representatives.get(item["project"]))
                if extra_maps and decisions:
                    pending = {
                        i: nested
                        for i, nested in extra_maps.items()
                        if projects[i]["map"]["state"] in ("large", "budget", "refresh")
                    }
                    decision_maps(
                        c,
                        stage,
                        projects,
                        decisions,
                        representatives,
                        pending,
                        patterns,
                    )
            stats["reviewScope"] = review_scope(graph)
            stats["recordChoices"] = {
                str(ref): {"action": state, "at": at}
                for (ref, at), state in stage.choices.items()
            }
            stats["asOf"] = snapshot_at
            stats["graph"] = stage.finish(
                snapshot_at, include_options=local_only and link_history and use_memory
            )
            stats["practicePairs"] = recurring_pairs(graph, snapshot_at)
            stats["practiceCoverage"] = practice_coverage(graph, projects, snapshot_at)
            stats["citations"] = citations(graph, projects, stats, routes)
            if routes and any("viewer" in item for item in stats["citations"].values()):
                stats["viewerPort"] = viewer_port
            stats["profileBytes"] = (directory / "profile.sqlite").stat().st_size
            stats["history"] = status
        data = dict(
            created=int(time.time()),
            projects=projects,
            links=links,
            visible=total,
            viewerEnabled=viewer_port is not None,
            selectionHash=selection,
            exclusionsHash=exclusions_hash(patterns),
            skills=skills,
            installed=catalog,
            activitySamples=activity_stats,
            reviewSamples=review_stats,
            titles=titles,
            localOnly=local_only,
            includeLocalMaps=include_local_maps,
            **stats,
        )
        if write:
            publish(data, directory)
        return data


def write_private(path, content):
    with tempfile.NamedTemporaryFile(
        mode="w", dir=path.parent, delete=False, encoding="utf-8"
    ) as f:
        try:
            f.write(content)
            f.flush()
            os.replace(f.name, path)
        finally:
            Path(f.name).unlink(missing_ok=True)


def publish(data, directory=DEST):
    """Use a data-only local worker snapshot and a portable copy of the same UI."""
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    if (
        directory.is_symlink()
        or directory.stat().st_uid != os.getuid()
        or directory.stat().st_mode & 0o077
    ):
        raise ValueError("Choose a private profile directory")
    script = Path(__file__).with_name("profile-view.js").read_text()
    value = json.dumps(data, separators=(",", ":")).replace("<", r"\u003c")
    viewer = directory / "viewer.json"
    if data.get("localOnly") or data.get("viewerEnabled"):
        write_private(viewer, '{"version":1,"profile":' + value + "}")
    else:
        viewer.unlink(missing_ok=True)
    # Only the native viewer can navigate between authorized snapshots.
    # Omit the local identity hints from the portable copy.
    if any("checkoutRefs" in p for p in data.get("projects", ())):
        portable = [
            {k: v for k, v in p.items() if k != "checkoutRefs"}
            for p in data["projects"]
        ]
        value = json.dumps(
            dict(data, projects=portable), separators=(",", ":")
        ).replace("<", r"\u003c")
    html = (
        """<!doctype html>
<html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">
<title>What Claude-Mem Knows About Me</title>
<div id="profile"></div>
<script type="application/json" id="snapshot">"""
        + value
        + """</script>
<script type="module">"""
        + script
        + """
mountProfile(document.getElementById("profile"),JSON.parse(document.getElementById("snapshot").textContent));
</script></html>"""
    )
    path = directory / "index.html"
    write_private(path, html)
    return path


def main(args=()):
    import argparse

    from workspace import settings

    parser = argparse.ArgumentParser(prog="deepwiki dashboard")
    parser.add_argument(
        "--workspace",
        action="store_true",
        help="Use only enrolled local folders, without GitHub",
    )
    parser.add_argument(
        "--commit-activity",
        action="store_true",
        help="Aggregate contributor counts from the last 50 commits per indexed project, using one GitHub request per changed remote revision",
    )
    parser.add_argument(
        "--titles",
        action="store_true",
        help="Embed a filtered sample of local observation titles and file references in this private HTML",
    )
    parser.add_argument(
        "--decision-notes",
        action="store_true",
        help="With --titles and --include-history, add local decision history and selected filtered reasons from observation subtitles or facts to this private HTML",
    )
    parser.add_argument(
        "--github-reviews",
        action="store_true",
        help="Also use a matching, signed-in GitHub CLI to sample PR and review metadata on approved personal projects. Never requests titles or bodies.",
    )
    parser.add_argument(
        "--file-map",
        action="store_true",
        help="Include searchable relative source paths, import links and available change history for selected projects in this private export",
    )
    parser.add_argument(
        "--include-local-maps",
        action="store_true",
        help="With --all-indexed --file-map, also export eligible relative source paths from additional local projects outside the GitHub selection",
    )
    parser.add_argument(
        "--viewer-port",
        type=int,
        metavar="PORT",
        help="Include local session links for eligible citations. Opening a link loads the full session in the viewer at 127.0.0.1",
    )
    parser.add_argument(
        "--installed",
        action="store_true",
        help="Include local skill directory names and registered Claude plugin names",
    )
    parser.add_argument(
        "--include-history",
        action="store_true",
        help="Analyze local Claude-Mem history for this profile",
    )
    parser.add_argument(
        "--all-indexed",
        action="store_true",
        help="Include other already indexed local projects and unassigned history in a GitHub profile",
    )
    parser.add_argument(
        "--forget",
        action="store_true",
        help="Clear this generated dashboard, graph and reviews, keeping source memories",
    )
    a = parser.parse_args(args)
    os.umask(0o077)
    local = a.workspace or not (BASE / "grant.json").is_file()
    cfg = settings()
    folders = cfg.get("folders")
    if a.forget:
        from profile_graph import forget

        directory = DEST / "workspace" if local else DEST
        if directory.is_dir():
            lock_file = HOME / "personal.lock" if local else BASE / "lock"
            with lock_file.open("a") as lock:
                fcntl.flock(lock, fcntl.LOCK_EX)
                forget(directory, reviews=True)
        return
    if a.decision_notes and not (a.titles and a.include_history):
        parser.error("--decision-notes requires --titles and --include-history")
    if local and a.github_reviews:
        parser.error(
            "--github-reviews requires a reviewed GitHub portfolio and matching local gh login"
        )
    if local and a.all_indexed:
        parser.error(
            "--all-indexed needs a reviewed portfolio. Local profiles are scoped to enrolled folders"
        )
    if a.include_local_maps and not (a.all_indexed and a.file_map):
        parser.error("--include-local-maps requires --all-indexed and --file-map")
    if local and not folders:
        parser.error("Run deepwiki setup to enroll local folders first")
    if not (HOME / "map.sqlite").is_file():
        parser.error("Wait for the first local index")
    directory = DEST / "workspace" if local else DEST
    if local:
        from workspace import prepare_dashboard

        prepare_dashboard(cfg)
    data = build(
        local,
        folders if local else None,
        directory,
        use_memory=a.include_history
        or (local and (cfg.get("memory", False) or cfg.get("profile_history", False))),
        include_extra=a.all_indexed,
        exact=local and cfg.get("exact", False),
        include_installed=a.installed,
        commit_activity=a.commit_activity,
        titles=a.titles,
        viewer_port=a.viewer_port,
        file_map=a.file_map or (local and cfg.get("file_map") is True),
        include_local_maps=a.include_local_maps,
        github_reviews=a.github_reviews,
        decision_notes=a.decision_notes,
        link_history=local and cfg.get("ranking") == "continuity",
        parent_history=local and cfg.get("parent_history", False),
        validation_history=local and cfg.get("validation_history", False),
        write=True,
        active=lambda: not local or cfg == settings(),
    )
    print(directory / "index.html")
    print(
        len(data["projects"]),
        "repositories,",
        data["observations"],
        "observations,",
        data["links"],
        "pairs",
        *(
            [data["fileHistory"]["records"], "file-linked records in the last 180 days"]
            if data.get("fileHistory")
            else []
        ),
    )


if __name__ == "__main__":
    main()
