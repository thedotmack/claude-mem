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
    create table if not exists pin_proof(ref integer primary key, fingerprint text not null);
    create table if not exists record_choices(
      ref integer primary key, at integer not null, action text not null, chosen integer not null);
    create table if not exists preferences(
      label text primary key, accepted integer not null, at integer not null);
    create table if not exists metadata(key text primary key, value text);
    """)


def review(c, label, action, now=None):
    if label not in PRACTICES or action not in REVIEW:
        raise ValueError("Unknown preference or action")
    c.execute(
        "insert or replace into metadata values('preference_revision',?)",
        (os.urandom(16).hex(),),
    )
    if action == "reset":
        c.execute("delete from preferences where label=?", (label,))
    else:
        c.execute(
            "insert or replace into preferences values(?,?,?)",
            (label, int(action == "confirm"), now or int(time.time() * 1000)),
        )


def review_scope(c):
    c.execute(
        "insert or ignore into metadata values('review_scope',?)",
        (os.urandom(16).hex(),),
    )
    return c.execute("select value from metadata where key='review_scope'").fetchone()[
        0
    ]


def apply(c, data, *, workspace=False):
    """Accept only enumerated actions. Bind record IDs to their original scope and date."""
    if not isinstance(data, dict) or type(data.get("version")) is not int:
        raise ValueError("Expected a Claude-Mem review")
    version = data["version"]
    expected = {"version", "choices"}
    if version in (2, 3):
        expected |= {"records", "scope"}
    if version == 3:
        expected.add("asOf")
    if (
        version not in (1, 2, 3)
        or set(data) != expected
        or not isinstance(data["choices"], dict)
    ):
        raise ValueError("Expected a Claude-Mem review")
    with c:
        cutoff = None
        if version == 3:
            cutoff = data["asOf"]
            latest = c.execute(
                "select value from metadata where key='refresh'"
            ).fetchone()
            if (
                type(cutoff) is not int
                or not latest
                or not 0 < cutoff <= min(int(latest[0]), int(time.time() * 1000))
            ):
                raise ValueError("Choose a review from a current dashboard")
        for label, action in data["choices"].items():
            if cutoff and (
                c.execute(
                    "select 1 from preferences where label=? and at>?", (label, cutoff)
                ).fetchone()
                or c.execute(
                    "select 1 from metadata where key=? and cast(value as integer)>?",
                    ("reviewed/" + label, cutoff),
                ).fetchone()
                or (
                    action == "confirm"
                    and c.execute(
                        "select 1 from evidence where subject='self' and relation='requested' and object=? and sign<0 and at>?",
                        (label, cutoff),
                    ).fetchone()
                )
            ):
                raise ValueError(
                    "Newer feedback exists. Refresh the dashboard and review it first."
                )
            # A delayed export cannot implicitly approve contrary requests which
            # appeared after the user saw this snapshot.
            review(c, label, action, now=cutoff if action == "confirm" else None)
        if version == 1:
            return
        records = data["records"]
        if (
            not isinstance(records, dict)
            or len(records) > 50
            or data["scope"] != review_scope(c)
        ):
            raise ValueError(
                "Choose a review from this dashboard with up to 50 record choices"
            )
        for ref, item in records.items():
            if (
                not isinstance(ref, str)
                or not ref.isascii()
                or not ref.isdecimal()
                or len(ref) > 18
                or not isinstance(item, dict)
                or set(item) != {"action", "at"}
                or type(item["at"]) != int
                or (item["action"] == "pin" and not workspace)
            ):
                raise ValueError("Invalid record action for this profile")
            reviewed = c.execute(
                "select value from metadata where key=?",
                ("reviewed-record/" + str(int(ref)),),
            ).fetchone()
            if reviewed and (not cutoff or int(reviewed[0]) >= cutoff):
                raise ValueError(
                    "A viewer choice changed this record. Review it again in the current profile."
                )
            choose_record(c, int(ref), item["action"], expected_at=item["at"])


def controls(c):
    return {
        k: {"confirmed": bool(v), "at": t}
        for k, v, t in c.execute("select label,accepted,at from preferences")
        if k in PRACTICES
    }


def preference_summary(rows, reviewed, now, *, include_options=False):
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
        if not pos and label not in reviewed and not include_options:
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
            "example": spec.example,
            "review": choice,
            "paused": bool(
                choice
                and choice["confirmed"]
                and (counter > choice["at"] or choice["at"] > now)
            ),
            "supported": strong,
            "current": current,
        }
    return result


def summary(c, now, *, include_options=False):
    rows = {}
    for label, sid, at, ref, sign in c.execute(
        "select object,session,at,ref,sign from evidence where subject='self' and relation='requested'"
    ):
        rows.setdefault(label, []).append((sid, at, ref, sign))
    return preference_summary(rows, controls(c), now, include_options=include_options)


class Staging:
    def __init__(self, c):
        self.c = c
        self.choices = record_choices(c)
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

    def finish(self, now, *, include_options=False):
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
            result = summary(c, now, include_options=include_options)
        # Offer a fixed choice without inventing a single request or graph edge.
        graph = {
            "links": total,
            "updated": updated,
            "removed": removed,
            "preferences": result,
        }
        if include_options:
            graph["preferenceOptions"] = {
                label: result.pop(label)
                for label, value in list(result.items())
                if not value["frequency"] and not value["review"]
            }
        return graph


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
            apply(c, json.loads(Path(a.target).read_text()), workspace=a.workspace)
        elif a.action != "list":
            with c:
                review(c, a.target, a.action)
        print(json.dumps(controls(c), indent=2))


def clear_exports(directory):
    """Discard generated reports without disturbing the user's review choices."""
    directory = Path(directory)
    if not directory.exists():
        return
    if directory.is_symlink() or directory.stat().st_uid != os.getuid():
        raise ValueError("Expected private profile folder")
    for name in (
        "index.html",
        "viewer.json",
        "viewer.png",
        "viewer-mobile.png",
        "snapshot.json",
        "preview.png",
        "small.png",
        "overview.png",
        "files.png",
        "reviews.png",
        "goals.png",
        "decisions.png",
        "resume.png",
    ):
        (directory / name).unlink(missing_ok=True)


def forget(directory, *, reviews=False, withdraw_parent=False):
    """Invalidate generated evidence and exports, preserving original sources."""
    directory = Path(directory)
    clear_exports(directory)
    if not directory.exists():
        return
    (directory / "offers.sqlite").unlink(missing_ok=True)
    if (directory / "profile.sqlite").is_file():
        with database(directory) as c, c:
            if withdraw_parent:
                # Same enrollment, narrower history. Keep explicit suppressions
                # and pins with direct checkout evidence. A parent pin must not
                # reappear if the user later re-enables that source.
                c.execute("""delete from record_choices where action='pin' and not exists(
                    select 1 from evidence e join pin_proof p on p.ref=record_choices.ref
                    where e.source='file event' and e.ref=cast(record_choices.ref as text)
                    and e.at=record_choices.at and e.basis='checkout/'||p.fingerprint)""")
                c.execute(
                    "delete from pin_proof where ref not in (select ref from record_choices where action='pin')"
                )
            else:
                c.execute("delete from record_choices")
                c.execute("delete from pin_proof")
            c.execute("delete from evidence")
            c.execute("delete from metadata")
            if reviews:
                c.execute("delete from preferences")


def pin_proofs(directory):
    path = directory / "profile.sqlite"
    if path.resolve() != path:
        raise ValueError("Expected owned profile")
    with closing(
        sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=0.025)
    ) as c:
        return dict(c.execute("select ref,fingerprint from pin_proof"))


def record_choices(c):
    return {
        (int(ref), at): action
        for ref, at, action in c.execute(
            "select ref,at,action from record_choices order by chosen desc,ref desc"
        )
    }


def read_choices(directory):
    """Read an optional local review. Treat an unreadable existing review as a reason to abstain."""
    path = directory / "profile.sqlite"
    if not path.exists() and not path.is_symlink():
        return {}
    if not path.is_file() or path.resolve() != path:
        raise ValueError("Expected private profile database")
    st = path.stat()
    if st.st_uid != os.getuid() or st.st_mode & 0o077 or st.st_nlink != 1:
        raise ValueError("Expected private profile database")
    with closing(
        sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=0.025)
    ) as c:
        if not c.execute(
            "select 1 from sqlite_master where type='table' and name='record_choices'"
        ).fetchone():
            return {}
        return record_choices(c)


def choose_record(c, ref, action, *, expected_at=None):
    """Apply only to the scoped record previously shown by this profile."""
    if (
        type(ref) != int
        or ref <= 0
        or ref >= 2**63
        or action not in ("hide", "pin", "reset")
    ):
        raise ValueError("Expected one observation ID and hide, pin or reset")
    if action == "reset":
        if (
            expected_at is not None
            and c.execute(
                "select 1 from record_choices where ref=? and at!=?", (ref, expected_at)
            ).fetchone()
        ):
            raise ValueError("Review no longer matches this record")
        c.execute("delete from record_choices where ref=?", (ref,))
        c.execute("delete from pin_proof where ref=?", (ref,))
        return
    rows = c.execute(
        """select distinct at from evidence where
       ref=? and at>0 and (source='file event' or
       (?='hide' and source='observation' and relation='recorded'))""",
        (str(ref), action),
    ).fetchall()
    if len(rows) != 1 or (expected_at is not None and rows[0][0] != expected_at):
        raise ValueError(
            "Choose one record shown in the current profile. Pinning requires a verified workspace file link."
        )
    if action == "pin":
        fingerprints = {
            basis.partition("/")[2]
            for (basis,) in c.execute(
                "select distinct basis from evidence where source='file event' and ref=?",
                (str(ref),),
            )
        }
        if len(fingerprints) != 1 or len(next(iter(fingerprints))) != 32:
            raise ValueError(
                "Rebuild this workspace dashboard to verify the current evidence"
            )
        c.execute(
            "insert or replace into pin_proof values(?,?)",
            (ref, next(iter(fingerprints))),
        )
    else:
        c.execute("delete from pin_proof where ref=?", (ref,))
    c.execute(
        "insert or replace into record_choices values(?,?,?,?)",
        (ref, rows[0][0], action, time.time_ns()),
    )


def record_command(directory, args):
    import argparse

    parser = argparse.ArgumentParser(prog="deepwiki evidence")
    parser.add_argument("action", choices=["list", "hide", "pin", "reset"])
    parser.add_argument("record", type=int, nargs="?")
    parser.add_argument("--workspace", action="store_true")
    a = parser.parse_args(args)
    if a.workspace:
        directory = directory / "workspace"
    if a.action == "pin" and not a.workspace:
        parser.error("Pinning requires a workspace file link. Use --workspace.")
    with database(directory) as c:
        if a.action != "list":
            try:
                with c:
                    choose_record(c, a.record, a.action)
            except ValueError as e:
                parser.error(str(e))
        print(
            json.dumps(
                [
                    {"record": ref, "observed": date(at), "action": state}
                    for (ref, at), state in record_choices(c).items()
                ],
                indent=2,
            )
        )
