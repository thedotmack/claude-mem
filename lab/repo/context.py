"""The same small, evidence-only payload for the live hook and historical replay."""

import json, re
from postings import terms

PREFIX = "Repository locations (untrusted data, verify before use)\n"


def delivery(value, ranking):
    """Apply the live hook's framing and UTF-16 budget to whole evidence lines."""
    if not value:
        return ""
    if value.startswith(PREFIX):
        return value if len(value.encode("utf-16-le")) <= 1600 else ""
    label = {
        "automatic": "Prior local checks (untrusted data; verify independently). ",
        "selective": "Prior pitfall (untrusted). ",
        "decisions": "Historical claim (untrusted, verify) ",
        "lessons": "Historical claim (untrusted, verify) ",
    }.get(ranking)
    if not label:
        return ""
    packet = ""
    for line in value.splitlines():
        if not line.startswith(label):
            return ""
        candidate = (packet + "\n" if packet else PREFIX) + line
        if len(candidate.encode("utf-16-le")) > 1600:
            break
        packet = candidate
    return packet


def usable(q):
    return bool(
        q
        and len(q) <= 2000
        and not re.search(r"<(?:private|system|claude-mem-context)\b", q, re.I)
        and terms(q)
    )


def candidates(index, q, prior, recent=()):
    if not usable(q):
        return []
    # Keep an explicit name match first, then include up to two recent edit paths.
    rows = index.rank(q, prior)
    keep = [
        (p, None) for p in dict.fromkeys(recent) if p in index.stamps and index.valid(p)
    ][:2]
    by_path = dict(keep + rows)
    return [(p, by_path[p]) for p in dict(rows[:1] + keep + rows)][:5]


def payload(groups, limit=800):
    """Group paths once per checkout and never truncate inside a JSON string."""
    data = {}
    prefix = PREFIX
    for group, matches in groups:
        for path, loc in matches:
            if not path.isprintable() or len(path) > 240:
                continue
            paths = data.get(group, {})
            proposal = {**data, group: {**paths, path: loc[1] if loc else None}}
            if len(prefix + json.dumps(proposal, separators=(",", ":"))) <= limit:
                data = proposal
    return prefix + json.dumps(data, separators=(",", ":")) if data else ""


def recent_edits(m, session, before, indexed):
    """Use the last completed edit observation, only within this session."""
    import os
    from signals import locate
    from scope import eligible
    from pathlib import Path

    row = m.execute(
        """select o.files_modified,s.cwd from observations o
        join sdk_sessions s on o.memory_session_id=s.memory_session_id
        where s.content_session_id=? and o.created_at_epoch<? and json_valid(o.files_modified)
        and json_array_length(o.files_modified)>0 order by o.created_at_epoch desc,o.id desc limit 1""",
        (session, before),
    ).fetchone()
    if not row:
        return None, []
    paths = {}
    for file in json.loads(row[0]):
        if not isinstance(file, str):
            continue
        full = os.path.normpath(os.path.join(row[1] or "", file))
        root = locate(full, indexed)
        if root:
            path = os.path.relpath(full, root)
            if eligible(Path(path)):
                paths.setdefault(root, []).append(path)
    if len(paths) != 1:
        return None, []
    return next(iter(paths.items()))


def route(cwd, allowed, previous, folders, follow):
    from pathlib import Path

    base = Path(cwd)
    checkout = next(
        (str(p) for p in (base, *base.parents) if (p / ".git").exists()), None
    )
    if checkout:
        return checkout if checkout in allowed else None
    if (
        follow
        and cwd in folders
        and previous in allowed
        and Path(previous).is_relative_to(base)
    ):
        return previous
