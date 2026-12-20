"""Offline trial ledger. No hooks, transcript discovery, network or automatic enrollment."""

import hmac, json, secrets, statistics
from contextlib import contextmanager
from collections import Counter

ARMS = ("current", "static", "learning")
COUNTS = (
    "input_tokens",
    "output_tokens",
    "cache_creation_input_tokens",
    "cache_read_input_tokens",
)
OUTCOMES = ("confirmed", "partial", "failed", "abandoned", "unknown")


class Trial:
    def __init__(self, c):
        self.c = c
        c.executescript("""
        CREATE TABLE IF NOT EXISTS design(id INTEGER PRIMARY KEY CHECK(id=1), salt BLOB, plan TEXT);
        CREATE TABLE IF NOT EXISTS sessions(
            position INTEGER PRIMARY KEY CHECK(position BETWEEN 1 AND 100),
            sid TEXT UNIQUE NOT NULL, project TEXT NOT NULL, arm TEXT NOT NULL,
            start INTEGER NOT NULL, stop INTEGER, delivered INTEGER,
            counts TEXT, calls INTEGER, passed INTEGER, outcome TEXT, reopened INTEGER);
        """)
        rng = secrets.SystemRandom()
        plan = []
        for _ in range(33):
            plan.extend(rng.sample(ARMS, 3))
        plan.append("learning")
        with c:
            c.execute(
                "INSERT OR IGNORE INTO design VALUES(1,?,?)",
                (secrets.token_bytes(32), json.dumps(plan)),
            )
        self.salt, p = c.execute("SELECT salt,plan FROM design").fetchone()
        self.plan = json.loads(p)

    def key(self, kind, label):
        if not isinstance(label, str) or not label.strip():
            raise ValueError("Empty identifier")
        return hmac.digest(self.salt, (kind + "\0" + label).encode(), "sha256").hex()

    @contextmanager
    def write(self):
        with self.c:
            self.c.execute("BEGIN IMMEDIATE")
            yield

    def enroll(self, sid, project, start, *, reserve=None):
        """Call once before prompt handling after the external eligibility check."""
        if type(start) != int or start < 0:
            raise ValueError("Expected epoch milliseconds")
        key = self.key("session", sid)
        repo = self.key("repo", project)
        with self.write():
            prev = self.c.execute(
                "SELECT arm,project FROM sessions WHERE sid=?", (key,)
            ).fetchone()
            if prev:
                if prev[1] != repo:
                    raise ValueError("Session already belongs to a different project")
                return prev[0]
            n = self.c.execute("SELECT count(*) FROM sessions").fetchone()[0]
            if n >= 100 or (reserve is not None and not reserve()):
                return None
            self.c.execute(
                "INSERT INTO sessions(position,sid,project,arm,start) VALUES(?,?,?,?,?)",
                (n + 1, key, repo, self.plan[n], start),
            )
            return self.plan[n]

    def close(
        self,
        sid,
        stop,
        delivered,
        counts=None,
        calls=None,
        passed=None,
        outcome="unknown",
    ):
        """Store the first accepted close. Return False on a duplicate close."""
        if outcome not in OUTCOMES or type(stop) != int or type(delivered) != bool:
            raise ValueError("Invalid close")
        if calls is not None and (type(calls) != int or calls < 0):
            raise ValueError("Invalid call count")
        if passed is not None and type(passed) != bool:
            raise ValueError("Invalid test status")
        if counts is not None:
            if (
                set(counts) != set(COUNTS)
                or any(type(n) != int or n < 0 for n in counts.values())
                or not sum(counts.values())
            ):
                raise ValueError("Pass None for missing usage")
            counts = json.dumps(counts)
        key = self.key("session", sid)
        with self.write():
            row = self.c.execute(
                "SELECT start,arm,stop FROM sessions WHERE sid=?", (key,)
            ).fetchone()
            if not row:
                raise KeyError("Unassigned session")
            if row[2] is not None:
                return False
            if stop < row[0] or (row[1] == "current" and delivered):
                raise ValueError("Invalid window or control exposure")
            self.c.execute(
                "UPDATE sessions SET stop=?,delivered=?,counts=?,calls=?,passed=?,outcome=? WHERE sid=?",
                (stop, delivered, counts, calls, passed, outcome, key),
            )
            return True

    def adjudicate(self, sid, now, outcome, reopened):
        self.review(self.key("session", sid), now, outcome, reopened)

    def review(self, key, now, outcome, reopened):
        if outcome not in OUTCOMES or type(reopened) != bool:
            raise ValueError("Invalid follow-up")
        with self.write():
            res = self.c.execute(
                "UPDATE sessions SET outcome=?,reopened=? WHERE sid=? AND stop<=? AND reopened IS NULL",
                (outcome, reopened, key, now - 86400000),
            )
            if not res.rowcount:
                raise ValueError("Needs one follow-up at least 24 hours after close")

    def summary(self):
        data = {}
        for arm in ARMS:
            rows = self.c.execute(
                "SELECT stop,delivered,counts,calls,passed,outcome,reopened FROM sessions WHERE arm=?",
                (arm,),
            ).fetchall()
            measured = [json.loads(r[2]) for r in rows if r[2] is not None]
            totals = [sum(x.values()) for x in measured]
            confirmed = sum(r[5] == "confirmed" and r[6] == 0 for r in rows)
            known = sum(r[6] is not None and r[5] != "unknown" for r in rows)
            data[arm] = dict(
                enrolled=len(rows),
                closed=sum(r[0] is not None for r in rows),
                delivered=sum(r[1] == 1 for r in rows),
                measured=len(totals),
                confirmed=confirmed,
                unverified=len(rows) - known,
                reopened=sum(r[6] == 1 for r in rows),
                test_passed=sum(r[4] == 1 for r in rows),
                calls_measured=sum(r[3] is not None for r in rows),
                calls=sum(r[3] or 0 for r in rows),
                outcomes=dict(Counter(r[5] or "open" for r in rows)),
                categories={k: sum(x[k] for x in measured) for k in COUNTS},
                median_tokens=statistics.median(totals) if totals else None,
                mean_tokens=statistics.mean(totals) if totals else None,
                tokens_per_confirmed=sum(totals) / confirmed
                if confirmed and len(totals) == len(rows) == known
                else None,
            )
        return data
