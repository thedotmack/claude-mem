"""Private evidence links between existing source rows and reviewable claims.

A refresh reconciles one closed snapshot. Current observations are links, not copies
of their text. Only additions, changes and removals touch persistent evidence rows.
User overrides are independent of the inferred rows and survive a refresh.
"""

import hashlib
import json
import os
import sqlite3
import time
from contextlib import closing, contextmanager
from datetime import UTC, datetime
from pathlib import Path

from practice import PRACTICES

REVIEW = ("confirm", "suppress", "reset")
DAY = 86400000


def identifier(namespace, value):
    return hashlib.sha256((namespace + "\0" + str(value)).encode()).hexdigest()[:32]


def date(at):
    return datetime.fromtimestamp(at / 1000, UTC).date().isoformat() if at else None


def initialize(c):
    c.executescript("""
    pragma secure_delete=ON;
    create table if not exists evidence(
      source text, ref text, subject text, relation text, object text,
      session text, at integer, sign integer, basis text,
      primary key(source,ref,subject,relation,object)) without rowid;
    create index if not exists by_subject on evidence(subject,relation,at);
    create index if not exists by_object on evidence(object,relation,at);
    create table if not exists preferences(
      label text primary key, accepted integer not null, at integer not null);
    create table if not exists metadata(key text primary key, value text);
    """)


def review(c, label, action, now=None):
    if label not in PRACTICES or action not in REVIEW:
        raise ValueError("Unknown preference or action")
    if action == "reset":
        c.execute("delete from preferences where label=?", (label,))
    else:
        c.execute(
            "insert or replace into preferences values(?,?,?)",
            (label, int(action == "confirm"), now or int(time.time() * 1000)),
        )


def apply(c, data):
    """Only an enumerated local choice can cross the offline dashboard boundary."""
    if (
        not isinstance(data, dict)
        or set(data) != {"version", "choices"}
        or type(data["version"]) is not int
        or data["version"] != 1
        or not isinstance(data["choices"], dict)
    ):
        raise ValueError("Expected a Claude-Mem preference review")
    with c:
        for label, action in data["choices"].items():
            review(c, label, action)


def controls(c):
    return {
        k: {"confirmed": bool(v), "at": t}
        for k, v, t in c.execute("select label,accepted,at from preferences")
        if k in PRACTICES
    }


def preference_summary(rows, reviewed, now):
    """One vote per session. Mixed evidence in a session counts against generalizing."""
    result = {}
    for label, spec in PRACTICES.items():
        votes = {}
        for sid, at, ref, sign in rows.get(label, ()):
            if not sid or not at or at > now:
                continue
            before = votes.get(sid)
            if not before or (
                sign < before[0] or (sign == before[0] and at > before[1])
            ):
                votes[sid] = (sign, at, ref)
        pos = sorted(
            [(at, ref) for sign, at, ref in votes.values() if sign == 1], reverse=True
        )
        neg = sorted(
            [(at, ref) for sign, at, ref in votes.values() if sign == -1], reverse=True
        )
        if not pos and label not in reviewed:
            continue
        latest = pos[0][0] if pos else 0
        counter = neg[0][0] if neg else 0
        days = len({date(t) for t, _ in pos})
        recent = sum(0 <= now - t < 14 * DAY for t, _ in pos)
        prior = sum(14 * DAY <= now - t < 28 * DAY for t, _ in pos)
        # An ordinal evidence grade, not a probability of a person's preference.
        current = bool(pos and latest > counter and now - latest <= 60 * DAY)
        strong = current and len(pos) >= 5 and days >= 3 and 4 * len(neg) < len(pos)
        choice = reviewed.get(label)
        result[label] = {
            "first": date(pos[-1][0]) if pos else None,
            "last": date(latest),
            "frequency": len(pos),
            "days": days,
            "counter": len(neg),
            "negative": date(counter),
            "examples": [ref for _, ref in pos[:8]],
            "conflicts": [ref for _, ref in neg[:5]],
            "recent": recent,
            "prior": prior,
            "suggestion": spec.suggestion,
            "review": choice,
            "supported": strong,
            "current": current,
        }
    return result


def summary(c, now):
    rows = {}
    for label, sid, at, ref, sign in c.execute(
        "select object,session,at,ref,sign from evidence where subject='self' and relation='requested'"
    ):
        rows.setdefault(label, []).append((sid, at, ref, sign))
    return preference_summary(rows, controls(c), now)


class Staging:
    def __init__(self, c):
        self.c = c
        c.execute("drop table if exists temp.incoming")
        c.execute("create temp table incoming as select * from evidence where 0")
        c.execute(
            "create unique index temp.incoming_pk on incoming(source,ref,subject,relation,object)"
        )
        self.rows = []

    def add(
        self,
        source,
        ref,
        subject,
        relation,
        obj,
        sid="",
        at=0,
        sign=1,
        basis="observed",
    ):
        self.rows.append(
            (
                source,
                str(ref),
                subject,
                relation,
                obj,
                str(sid),
                int(at or 0),
                sign,
                basis,
            )
        )
        if len(self.rows) >= 2048:
            self.flush()

    def flush(self):
        if self.rows:
            self.c.executemany(
                "insert or replace into incoming values(?,?,?,?,?,?,?,?,?)", self.rows
            )
            self.rows.clear()

    def finish(self, now):
        self.flush()
        c = self.c
        with c:
            removed = c.execute("""delete from evidence where not exists (
              select 1 from incoming i where i.source=evidence.source and i.ref=evidence.ref
               and i.subject=evidence.subject and i.relation=evidence.relation and i.object=evidence.object)""").rowcount
            updated = c.execute("""insert into evidence select * from incoming where 1
              on conflict(source,ref,subject,relation,object) do update set
                session=excluded.session,at=excluded.at,sign=excluded.sign,basis=excluded.basis
              where evidence.session<>excluded.session or evidence.at<>excluded.at
                or evidence.sign<>excluded.sign or evidence.basis<>excluded.basis""").rowcount
            total = c.execute("select count(*) from evidence").fetchone()[0]
            c.execute("insert or replace into metadata values('refresh',?)", (now,))
            result = summary(c, now)
        return {
            "links": total,
            "updated": updated,
            "removed": removed,
            "preferences": result,
        }


@contextmanager
def database(directory):
    directory = Path(directory)
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    path = directory / "profile.sqlite"
    if (
        directory.is_symlink()
        or path.is_symlink()
        or directory.stat().st_uid != os.getuid()
        or directory.stat().st_mode & 0o077
    ):
        raise ValueError("Choose a private profile directory")
    fd = os.open(path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    try:
        st = os.fstat(fd)
        if st.st_uid != os.getuid() or st.st_mode & 0o077 or st.st_nlink != 1:
            raise ValueError("Expected private profile database")
    finally:
        os.close(fd)
    with closing(sqlite3.connect(path, timeout=3)) as c:
        c.execute("pragma temp_store=MEMORY")
        initialize(c)
        yield c


def command(directory, args):
    import argparse

    parser = argparse.ArgumentParser(prog="deepwiki preferences")
    parser.add_argument("action", choices=["list", "import", *REVIEW])
    parser.add_argument("target", nargs="?")
    parser.add_argument(
        "--workspace",
        action="store_true",
        help="Apply only to the enrolled local profile",
    )
    a = parser.parse_args(args)
    if a.workspace:
        directory = directory / "workspace"
    with database(directory) as c:
        if a.action == "import":
            if (
                not a.target
                or not Path(a.target).is_file()
                or Path(a.target).stat().st_size > 8192
            ):
                parser.error("Choose a review JSON file below 8 KB")
            apply(c, json.loads(Path(a.target).read_text()))
        elif a.action != "list":
            with c:
                review(c, a.target, a.action)
        print(json.dumps(controls(c), indent=2))


def forget(directory, *, reviews=False):
    """Invalidate generated evidence and exports, preserving original sources."""
    directory = Path(directory)
    if not directory.exists():
        return
    if directory.is_symlink() or directory.stat().st_uid != os.getuid():
        raise ValueError("Expected private profile folder")
    for name in ("index.html", "snapshot.json", "preview.png", "small.png"):
        (directory / name).unlink(missing_ok=True)
    (directory / "offers.sqlite").unlink(missing_ok=True)
    if (directory / "profile.sqlite").is_file():
        with database(directory) as c, c:
            c.execute("delete from evidence")
            c.execute("delete from metadata")
            if reviews:
                c.execute("delete from preferences")
