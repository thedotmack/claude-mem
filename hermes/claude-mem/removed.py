"""Suppress exact removed text in Hermes recall without deleting shared project data."""
import hashlib
import re
import sqlite3
from contextlib import closing

from .client import strip_tags


MAX_REMOVED_SIZES = 256


def _path():
    from hermes_constants import get_hermes_home
    return get_hermes_home() / "claude-mem" / "removed.sqlite3"


def _digest(text):
    return hashlib.sha256(text.encode("utf-8")).digest()


def suppress(previous):
    # A substring selector or a guessed title is never a removal identity.
    if not isinstance(previous, str):
        return
    text = strip_tags(previous).strip()
    if not text:
        return
    path = _path()
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with closing(sqlite3.connect(path, timeout=1)) as db, db:
        db.execute("CREATE TABLE IF NOT EXISTS removed (size INTEGER, digest BLOB PRIMARY KEY)")
        db.execute("INSERT OR REPLACE INTO removed (size, digest) VALUES (?,?)", (len(text), _digest(text)))
        # Keep only the newest MAX_REMOVED_SIZES distinct lengths so older
        # suppressions evict cleanly instead of disabling recall.
        db.execute(
            "DELETE FROM removed WHERE size NOT IN ("
            "SELECT size FROM removed GROUP BY size ORDER BY MAX(rowid) DESC LIMIT ?)",
            (MAX_REMOVED_SIZES,),
        )


def filter_context(context):
    if not context:
        return ""
    try:
        path = _path()
        if not path.exists():
            return context
        sizes = {}
        with closing(sqlite3.connect(path, timeout=1)) as db:
            for size, digest in db.execute("SELECT size,digest FROM removed ORDER BY rowid DESC"):
                if size not in sizes and len(sizes) >= MAX_REMOVED_SIZES:
                    continue
                sizes.setdefault(size, set()).add(digest)
    except ImportError:
        # Older standalone provider hosts have no Hermes profile API.
        return context
    except (OSError, sqlite3.Error):
        return ""
    # Recent context has numbered lines. Search results include both title and
    # body. Drop intersecting lines including their prefixes and date suffixes.
    if len(context) > 65536:
        return ""
    hidden = set()
    for match in re.finditer(r"(?<!\S)\S", context):
        start = match.start()
        for size, hashes in sizes.items():
            end = start + size
            if end > len(context) or (end < len(context) and not context[end].isspace()):
                continue
            if _digest(context[start:end]) in hashes:
                first = context.count("\n", 0, start)
                hidden.update(range(first, first + context.count("\n", start, end) + 1))
    return "\n".join(line for i, line in enumerate(context.split("\n")) if i not in hidden)
