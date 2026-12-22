"""Checkout-scoped reviewed decisions and notes tied to indexed file fingerprints."""

import re
import time
from datetime import UTC, datetime
from pathlib import Path

from context import usable

PRIVATE = re.compile(
    r"(?i)https?://|@|(?:/Users/|/home/)|[<>]|\b(?:credential|secret|authorization|password|private key|bearer|api.?key|token)\b|[\w-]{32,}|\b[0-9a-f]{10,}\b"
)

DECISION_PRIORITY = (
    "Current user-reviewed checkout decision; supersedes earlier conflicting notes"
)


def eligible(text):
    return (
        isinstance(text, str)
        and 8 <= len(text) <= 220
        and text.isprintable()
        and usable(text)
        and not PRIVATE.search(text)
    )


def format_date(ms):
    if not isinstance(ms, int) or ms <= 0:
        return None
    return datetime.fromtimestamp(ms / 1000, tz=UTC).strftime("%Y-%m-%d")


def record(c, root, path, kind, entry, share=False, *, at=None):
    """Record a checkout-scoped decision or note pinned to the current file digest."""
    from recall import Index

    if kind not in ("decision", "success", "failure") or not isinstance(entry, dict):
        raise ValueError("Choose decision, success or failure and supply JSON")
    fields = [entry.get(k) for k in ("approach", "reason", "evidence")]
    if not all(eligible(v) for v in fields) or not eligible(" | ".join(fields)):
        raise ValueError(
            "Supply non-private approach, reason and evidence (8+ characters each, 220 total including separators)"
        )
    if not Index(c, root, query="").valid(path):
        raise ValueError("Choose a current indexed file")
    row = c.execute(
        "select digest,head from files join projects using(root) where root=? and path=?",
        (root, path),
    ).fetchone()
    if not row or not row[0]:
        raise ValueError("Refresh the workspace index to fingerprint this file first")
    digest, head = row
    recorded_at = int(time.time() * 1000) if at is None else int(at)
    cols = {r[1] for r in c.execute("pragma table_info(lessons)")}
    with c:
        if "at" not in cols:
            c.execute("alter table lessons add column at integer")
        return c.execute(
            """insert into lessons(root,path,digest,revision,kind,approach,reason,evidence,share,at)
                            values (?,?,?,?,?,?,?,?,?,?)""",
            (root, path, digest, head, kind, *fields, int(share), recorded_at),
        ).lastrowid


def entries(c, root, path=None):
    """List lessons for a checkout with live disk-verified status: current, superseded, changed, or removed."""
    from recall import current_file

    cols = {r[1] for r in c.execute("pragma table_info(lessons)")}
    at_expr = "l.at" if "at" in cols else "null"
    rows = c.execute(
        f"""select l.id,l.path,l.revision,l.kind,l.approach,l.reason,l.evidence,l.share,{at_expr},
        case when f.path is null then 'removed' when f.digest is not l.digest then 'changed'
        when exists(select 1 from lessons n where n.root=l.root and n.path=l.path and n.id>l.id
            and (n.approach=l.approach or (n.kind='decision' and l.kind='decision'))) then 'superseded'
        else 'current' end,
        f.stamp
        from lessons l left join files f on f.root=l.root and f.path=l.path
        where l.root=? and (? is null or l.path=?) order by l.id desc""",
        (root, path, path),
    )
    keys = [
        "id",
        "path",
        "revision",
        "kind",
        "approach",
        "reason",
        "evidence",
        "share",
        "at",
        "status",
    ]
    for row in rows:
        item = dict(zip(keys, row[:10], strict=True))
        stamp = row[10]
        if item["status"] == "current":
            target = Path(root) / item["path"]
            if not target.exists():
                item["status"] = "removed"
            elif not stamp or not current_file(root, item["path"], stamp):
                item["status"] = "changed"
        yield item
