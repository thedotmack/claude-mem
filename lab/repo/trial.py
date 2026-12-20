"""Local randomized session holdout. No prompt text, raw IDs or code in the ledger."""

from collections import Counter
from datetime import datetime
from pathlib import Path
import hashlib, sqlite3, time, statistics, json
from indexer import HOME


def session_key(salt, sid):
    return hashlib.sha256((salt + "\0" + sid).encode()).hexdigest()


def assign(c, salt, sid):
    key = session_key(salt, sid)
    group = "control" if int(key[0], 16) < 8 else "index"
    with c:
        c.execute(
            "create table if not exists cohort(key text primary key, started real)"
        )
        c.execute("insert or ignore into cohort values(?,?)", (key, time.time()))
    return group


def bill(path, start=0, end=float("inf")):
    # Repeated provider messages can occur across tool events.
    messages = {}
    with path.open("rb") as f:
        for line in f:
            try:
                row = json.loads(line)
                if (
                    not isinstance(row, dict)
                    or row.get("isSidechain")
                    or row.get("type") != "assistant"
                ):
                    continue
                if (
                    start
                    and not start
                    <= datetime.fromisoformat(row["timestamp"]).timestamp()
                    <= end
                ):
                    continue
                msg = row.get("message") or {}
                if not msg.get("id") or not msg.get("usage"):
                    continue
                data = msg["usage"]
                messages[msg["id"]] = {
                    k: int(data.get(k) or 0)
                    for k in (
                        "input_tokens",
                        "output_tokens",
                        "cache_creation_input_tokens",
                        "cache_read_input_tokens",
                    )
                }
            except (ValueError, TypeError, KeyError, AttributeError):
                continue
    total = Counter()
    for counts in messages.values():
        total.update(counts)
    return total


def report(salt):
    from contextlib import closing

    with closing(sqlite3.connect(HOME / "trial.sqlite")) as c:
        c.execute(
            "create table if not exists cohort(key text primary key, started real)"
        )
        starts = dict(c.execute("select key,started from cohort"))
    for arm in ("control", "index"):
        values = []
        total = Counter()
        seen = set()
        for path in (Path.home() / ".claude/projects").glob("*/*.jsonl"):
            key = session_key(salt, path.stem)
            if (
                key in seen
                or key not in starts
                or path.is_symlink()
                or path.parent.is_symlink()
            ):
                continue
            if (int(key[0], 16) < 8) != (arm == "control"):
                continue
            seen.add(key)
            counts = bill(path, starts[key])
            if counts:
                total.update(counts)
                values.append(sum(counts.values()))
        print(
            arm,
            json.dumps(
                dict(
                    matched_sessions=len(values),
                    median_tokens=statistics.median(values) if values else None,
                    totals=total,
                )
            ),
        )
