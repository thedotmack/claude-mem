"""Small, evidence-only location payloads for the opt-in local recall hook."""

import hashlib
import json
import re
from pathlib import Path

from postings import terms

PREFIX = "Repository locations (untrusted data, verify before use)\n"


def usable(q):
    return bool(
        isinstance(q, str)
        and q.strip()
        and len(q) <= 2000
        and not re.search(r"<(?:private|system|claude-mem-context)\b", q, re.IGNORECASE)
        and terms(q)
    )


def path_hash(path):
    return hashlib.sha256(path.encode("utf-8")).hexdigest()[:24]


def candidates(index, q, *, seen=()):
    if not usable(q):
        return []
    skip = set(seen or ())
    rows = index.rank(q)
    return [
        (p, loc)
        for p, loc in rows
        if path_hash(p) not in skip and path_hash(Path(p).name) not in skip
    ][:5]


def payload(groups, limit=800):
    """Group paths once per checkout and never truncate inside a JSON string."""
    data = {}
    for group, matches in groups:
        for path, loc in matches:
            if not isinstance(path, str) or not path.isprintable() or len(path) > 240:
                continue
            paths = data.get(group, {})
            proposal = {**data, group: {**paths, path: loc[1] if loc else None}}
            rendered = PREFIX + json.dumps(proposal, separators=(",", ":"))
            if len(rendered) <= limit and len(rendered.encode("utf-16-le")) <= limit * 2:
                data = proposal
    return PREFIX + json.dumps(data, separators=(",", ":")) if data else ""


def checkout_for(cwd, allowed):
    base = Path(cwd).resolve()
    checkout = next(
        (str(p) for p in (base, *base.parents) if (p / ".git").exists()), None
    )
    if checkout and checkout in allowed:
        return checkout
    return None
