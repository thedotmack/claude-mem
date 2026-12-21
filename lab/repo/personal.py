"""Build a private, offline portfolio snapshot from reviewed indexes and local history."""

import fcntl
import hashlib
import json
import os
import re
import sqlite3
import statistics
import tempfile
import time
from collections import Counter, defaultdict
from contextlib import closing
from datetime import UTC, datetime
from itertools import combinations
from pathlib import Path

from gh_index import origins
from indexer import HOME
from main import denied, exclusions
from portfolio import BASE, PLAN, api_state, reason
from signals import RULES, locate, memory

DEST = HOME / "personal"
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
REQUESTS = {
    "Local implementation": r"\b(locally|local build|local version|on my (?:mac|machine))\b",
    "Empirical validation": r"\b(benchmarks?|benchmarking|run (?:the |an? )?experiment|measure (?:the|how)|compare against)\b",
    "Visual review": r"\b(screenshots?|visuali[sz](?:e|ations?)|mockups?|show me (?:a |the )?(?:preview|design)|what (?:it|this) looks like)\b",
    "Continuing independently": r"\b(go ahead|keep going|continue working|without (?:asking|stopping)|persistent mode)\b",
    "Pull request follow-through": r"\b(?:update|open|create|submit|prepare|push|make|raise|merge)\b.{0,38}\b(?:pr|pull request)\b",
    "Review before changing": r"\b(think through|before (?:we|you) (?:build|implement|change)|walk me through|let.s explore)\b",
}


def short_request(text):
    return bool(
        text
        and len(text) <= 600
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


def inventory(c, patterns):
    api, state, login = api_state()
    cat = api.catalog()
    plan = json.loads(PLAN.read_text())
    approved = {}
    for k, v in plan.items():
        r = cat.get(k)
        if (
            v["scope"] not in ("local", "remote")
            or not r
            or r["full_name"] != v["name"]
            or r["owner"]["login"] != login
            or reason(r, patterns)
            or r.get("disabled")
        ):
            continue
        if v["scope"] == "remote" and (
            k not in state["downloads"]
            or k not in state["ids"]
            or state.get("portfolio", {}).get(k) != v["name"]
        ):
            continue
        if not k.isdecimal() or not safe(v["name"]):
            continue
        approved[k] = {
            "name": v["name"],
            "private": r["private"],
            "scope": v["scope"],
            "pushed": (r.get("pushed_at") or "")[:10],
        }
    urls = {root: name for name, roots in origins(c).items() for root in roots}
    matched = {
        v["name"].lower(): k for k, v in approved.items() if v["scope"] == "local"
    }
    groups = defaultdict(list)
    blocked = set()
    known = {r["full_name"].lower() for r in cat.values()}
    for root, family, latest, checked in c.execute(
        "select root,family,latest,checked from projects"
    ):
        path = Path(root)
        url = urls.get(root, "")
        key = matched.get(url)
        if (
            not path.joinpath(".git").exists()
            or path.resolve() != path
            or denied(root, patterns)
            or SENSITIVE.search(root)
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


def describe(c, root, p, nested=()):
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
    count = 0
    symbols = 0
    for path, lang, digest, n in c.execute(
        "select path,lang,files.digest,json_array_length(symbols) from files left join facts on files.digest=facts.digest where root=?",
        (root,),
    ):
        if nested and path.startswith(nested):
            continue
        count += 1
        if lang in LANG:
            langs[LANG[lang]] += 1
        part = path.split("/")[0] if "/" in path else "(root)"
        if safe(part):
            dirs[part] += 1
        symbols += n or 0
        if digest and n and n >= 3 and safe(path):
            digests.setdefault(digest, path)
    p.update(
        files=count,
        langs=dict(langs.most_common()),
        dirs=dirs.most_common(6),
        symbols=symbols,
        digests=digests,
        edges=c.execute("select count(*) from edges where root=?", (root,)).fetchone()[
            0
        ],
    )


def connect(projects):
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


def gather(m, projects, roots, blocked, patterns):
    from functools import lru_cache

    allowed = set(roots) | blocked

    @lru_cache(maxsize=30000)
    def match(path):
        r = locate(path, allowed)
        return (
            -1
            if r in blocked or (path and patterns and denied(path, patterns))
            else roots.get(r)
        )

    def excluded(project):
        return bool(
            SENSITIVE.search(project or "")
            or (patterns and denied(project or "", patterns))
        )

    client = {}
    sessions = {}
    skipped = set()
    sources = Counter()
    days = Counter()
    places = Counter()
    for sid, mid, proj, cwd, source, ts in m.execute(
        "select id,memory_session_id,project,cwd,platform_source,started_at_epoch from sdk_sessions"
    ):
        i = match(cwd)
        if i == -1 or excluded(proj) or SENSITIVE.search(cwd or ""):
            skipped.add(mid)
            continue
        sessions[sid] = (i, mid, cwd)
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
    files = defaultdict(set)
    omit = set()
    for oid, path, mid in m.execute(
        "select f.observation_id,f.path,o.memory_session_id from observation_files f join observations o on f.observation_id=o.id"
    ):
        cwd = mids.get(mid, (None, None))[1]
        if path and not os.path.isabs(path) and cwd:
            path = os.path.normpath(os.path.join(cwd, path))
        if not path:
            continue
        if SENSITIVE.search(path) or match(path) == -1:
            omit.add(oid)
        elif os.path.isabs(path) and (i := match(path)) is not None:
            files[oid].add(i)
    topics = {k: {"hits": 0, "ids": [], "weeks": Counter()} for k in TOPICS}
    rules = [(re.compile(v, re.IGNORECASE), topics[k]) for k, v in TOPICS.items()]
    types = Counter()
    linked = 0
    attributed = 0
    timeline = Counter()
    now = int(time.time() * 1000)
    for oid, mid, proj, kind, title, ts in m.execute(
        "select id,memory_session_id,project,type,title,created_at_epoch from observations order by created_at_epoch desc"
    ):
        if (
            oid in omit
            or (mid and mid in skipped)
            or excluded(proj)
            or kind in ("sensitive", "security_note")
            or not ts
        ):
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
        if targets:
            linked += 1
        else:
            i = mids.get(mid, (None, None))[0]
            if i is not None:
                targets = {i}
        if targets:
            attributed += 1
        for i in targets:
            p = projects[i]
            p["observations"] += 1
            if oid in files:
                p["direct"] += 1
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
    seen = set()
    matches = defaultdict(dict)
    request_sessions = set()
    for topic in topics.values():
        topic.update(requests=0, summary=0, examples=[])
    for sid, pid, text in m.execute(
        "select session_db_id,id,substr(prompt_text,1,601) from user_prompts where submitted_by_agent_id is null order by id desc"
    ):
        if sid not in sessions or not short_request(text):
            continue
        normalized = " ".join(text.casefold().split())
        if (sid, normalized) in seen:
            continue
        seen.add((sid, normalized))
        request_sessions.add(sid)
        for label, rx in REQUESTS.items():
            if re.search(rx, normalized):
                matches[label].setdefault(sid, pid)
        prompts += 1
        for rule, t in rules:
            if rule.search(text):
                t["requests"] += 1
                if len(t["examples"]) < 5:
                    t["examples"].append(pid)
    for mid, proj, request in m.execute(
        "select memory_session_id,project,substr(request,1,800) from session_summaries"
    ):
        if (mid and mid in skipped) or excluded(proj):
            continue
        summaries += 1
        for rule, t in rules:
            if rule.search(request or ""):
                t["summary"] += 1
    tools = Counter()
    calls = Counter()
    actions = defaultdict(dict)
    for sid, name, cmd, cwd, ts in m.execute(
        """select session_db_id,tool_name,case when json_valid(tool_input) then substr(json_extract(tool_input,'$.command'),1,1024) end,cwd,created_at_epoch from tool_uses order by created_at_epoch"""
    ):
        if sid not in sessions or match(cwd) == -1 or SENSITIVE.search(cwd or ""):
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
            for label, regex in RULES.items():
                if re.search(regex, cmd):
                    actions[sid].setdefault(label, ts)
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
    requests = {
        k: [len(d), list(d.values())[:8]]
        for k, d in sorted(matches.items(), key=lambda x: -len(x[1]))
    }
    return {
        "requests": requests,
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


def build():
    patterns = exclusions()
    with (BASE / "lock").open("a") as lock, closing(read(HOME / "map.sqlite")) as c:
        fcntl.flock(lock, fcntl.LOCK_EX)
        c.execute("begin")
        rows, groups, blocked, total = inventory(c, patterns)
        projects = []
        roots = {}
        skills = Counter()
        names = Counter(row["name"] for row in rows.values())
        for key, p in rows.items():
            if names[p["name"]] > 1 and p["scope"] == "checkout":
                p["name"] += " · " + hashlib.sha256(key.encode()).hexdigest()[:6]
            group = sorted(groups[key], reverse=True)
            p.update(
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
                prefix = selected + "/"
                nested = tuple(
                    r[len(prefix) :] + "/"
                    for (r,) in c.execute("select root from projects")
                    if r.startswith(prefix)
                )
                p["nested"] = len(nested)
                describe(c, selected, p, nested)
            elif p["scope"] == "remote":
                path = BASE / (key + ".sqlite")
                if path.exists() and not path.is_symlink():
                    with closing(read(path)) as remote:
                        describe(remote, p["name"], p)
            projects.append(p)
        for root, data in c.execute("select root,skills from events"):
            if root in roots:
                for name, n in json.loads(data or "{}").items():
                    if safe(name) and re.fullmatch(r"[\w.:-]+", name):
                        skills[name] += n
    links = connect(projects)
    with closing(memory()) as m:
        m.execute("begin")
        stats = gather(m, projects, roots, blocked, patterns)
        stats["available"] = {
            t: m.execute("select count(*) from " + t).fetchone()[0]
            for t in (
                "sdk_sessions",
                "observations",
                "tool_uses",
                "session_summaries",
                "user_prompts",
            )
        }
    return dict(
        created=int(time.time()),
        projects=projects,
        links=links,
        visible=total,
        skills=skills,
        **stats,
    )


def publish(data, directory=DEST):
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    template = Path(__file__).with_name("personal.html").read_text()
    value = json.dumps(data, separators=(",", ":")).replace("<", r"\u003c")
    with tempfile.NamedTemporaryFile(
        mode="w", dir=directory, delete=False, encoding="utf-8"
    ) as f:
        f.write(template.replace("__PERSONAL_SNAPSHOT__", value))
    path = directory / "index.html"
    os.replace(f.name, path)
    return path


def main():
    os.umask(0o077)
    if not PLAN.is_file() or not (BASE / "grant.json").is_file():
        raise SystemExit("A reviewed GitHub portfolio and active grant are required.")
    data = build()
    print(publish(data))
    print(
        len(data["projects"]),
        "repositories,",
        data["observations"],
        "observations,",
        data["links"],
        "pairs",
    )


if __name__ == "__main__":
    main()
