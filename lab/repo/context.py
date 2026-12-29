"""Small, evidence-only location payloads for the opt-in local recall hook."""

import hashlib
import json
import re
from pathlib import Path

from postings import terms

PREFIX = "Repository locations (untrusted data, verify before use)\n"


def valid_query(q):
    """Explicit traces can match an exact symbol without keyword terms."""
    return bool(
        isinstance(q, str)
        and q.strip()
        and len(q) <= 2000
        and not re.search(r"<(?:private|system|claude-mem-context)\b", q, re.IGNORECASE)
    )


def usable(q):
    return valid_query(q) and bool(terms(q))


def path_hash(path):
    return hashlib.sha256(path.encode("utf-8")).hexdigest()[:24]


def candidates(index, q, *, seen=()):
    if not usable(q):
        return []
    skip = set(seen or ())
    # Filter already-offered paths before rank() applies its five-result cap.
    return index.rank(
        q,
        allowed=lambda p: (
            path_hash(p) not in skip and path_hash(Path(p).name) not in skip
        ),
    )


def _render_if_fits(proposal, limit):
    rendered = PREFIX + json.dumps(proposal, separators=(",", ":"))
    if len(rendered) <= limit and len(rendered.encode("utf-16-le")) <= limit * 2:
        return rendered
    return None


def payload(groups, limit=800, *, decision=None):
    """Group paths once per checkout and never truncate inside a JSON string."""
    data = {}
    for group, matches in groups:
        for path, loc in matches:
            if not isinstance(path, str) or not path.isprintable() or len(path) > 240:
                continue
            paths = data.get(group, {})
            proposal = {**data, group: {**paths, path: loc[1] if loc else None}}
            if _render_if_fits(proposal, limit) is not None:
                data = proposal
    if not data:
        return ""
    if isinstance(decision, dict):
        with_decision = {**data, "Reviewed decision": decision}
        rendered = _render_if_fits(with_decision, limit)
        if rendered is not None:
            return rendered
        # Keep the decision's path plus one top neighbor when all 5 paths would crowd it out.
        first_group = next(iter(data))
        existing = data[first_group]
        d_path = decision.get("path")
        if isinstance(d_path, str) and d_path in existing:
            compact = {d_path: existing[d_path]}
            for p, line in existing.items():
                if p != d_path:
                    compact[p] = line
                    break
            smaller = {first_group: compact, "Reviewed decision": decision}
            rendered = _render_if_fits(smaller, limit)
            if rendered is not None:
                return rendered
    return PREFIX + json.dumps(data, separators=(",", ":"))


def checkout_for(cwd, allowed):
    base = Path(cwd).resolve()
    checkout = next(
        (str(p) for p in (base, *base.parents) if (p / ".git").exists()), None
    )
    if checkout and checkout in allowed:
        return checkout
    return None
