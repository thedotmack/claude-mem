"""Session-level evidence for the private report. No free-form profile is generated."""

import re
from bisect import bisect_right
from collections import Counter, defaultdict

from episodes import anchors
from lessons import FAILURE, FIX, PASS
from profile_graph import DAY, date, identifier

GOAL = re.compile(
    r"(?i)\b(?:my (?:main |top )?(?:goal|priority)|our (?:main |top )?(?:goal|priority)|"
    r"the (?:main |top )?priority|north star|i want to (?:focus on|prioritize))\b"
)
NEGATIVE = re.compile(
    r"(?i)\b(?:no|not|never|don['’]t|didn['’]t|without|unsolved|unresolved|revert|avoid|still|pending|plan|try)\b|\?"
)
GENERIC = {
    "fixed",
    "failed",
    "failure",
    "passing",
    "passed",
    "passes",
    "reported",
    "failing",
    "error",
    "resolved",
    "reverted",
    "broke",
    "broken",
    "errors",
}


def period(now, at):
    if now - 14 * DAY < at <= now:
        return "recent"
    if now - 28 * DAY < at <= now - 14 * DAY:
        return "prior"


class Evidence:
    """All activity is observational. Only a user's own review can grant approval."""

    def __init__(self, now):
        self.now = now
        self.events = defaultdict(list)
        self.by_turn = defaultdict(list)
        self.results = defaultdict(list)
        self.requests = defaultdict(list)
        self.historical = defaultdict(set)
        self.topics = defaultdict(lambda: defaultdict(set))
        self.goals = []

    def observe(self, sid, turn, at, oid, projects, kind, *, example=None):
        if not sid or not at or at > self.now:
            return
        if turn:
            self.by_turn[sid, turn].append((at, oid, tuple(projects)))
        if len(projects) != 1:
            return
        i = next(iter(projects))
        self.events[i].append((at, oid, sid, kind))
        if example:
            # This branch receives bounded, pre-filtered local titles only when
            # the report's author explicitly selected title examples.
            path, title = example
            if not NEGATIVE.search(title):
                outcome = (
                    "failure"
                    if FAILURE.search(title)
                    else "reported pass"
                    if PASS.search(title)
                    else "reported fix"
                    if FIX.search(title)
                    else None
                )
                if outcome and not (outcome == "failure" and FIX.search(title)):
                    self.results[i, sid, path].append((at, oid, outcome, title))

    def request(self, sid, turn, at, pid, topics, text):
        if not at or at > self.now:
            return
        bucket = period(self.now, at)
        if bucket:
            self.historical[bucket].add(sid)
            for topic in topics:
                self.topics[topic][bucket].add(sid)
        if turn:
            self.requests[sid, turn].append((at, pid, tuple(topics)))
        # Keep a link to the wording for inspection. Topic co-occurrence does
        # not establish the subject of a priority, much less its validity.
        if GOAL.search(text) and not NEGATIVE.search(text) and topics:
            self.goals.append((at, pid, sid, tuple(topics)))

    def attach_turns(self, projects, stage, bounds):
        linked = 0
        distinct = defaultdict(set)
        windows = defaultdict(lambda: defaultdict(set))
        for (sid, num), requests in self.requests.items():
            if len(requests) != 1 or (sid, num) not in self.by_turn:
                continue
            stamp, pid, topics = requests[0]
            times = bounds.get(sid, [])
            offset = bisect_right(times, stamp)
            if (
                not offset
                or times[offset - 1] != stamp
                or (offset > 1 and times[offset - 2] == stamp)
            ):
                continue
            stop = min(
                stamp + 3600000, times[offset] if offset < len(times) else self.now + 1
            )
            observed = [r for r in self.by_turn[sid, num] if stamp < r[0] < stop]
            candidates = {i for _, _, refs in observed for i in refs}
            if len(candidates) != 1:
                continue
            i = next(iter(candidates))
            p = projects[i]
            at, oid, _ = min(observed)
            linked += 1
            distinct[i].add(sid)
            windows[i][period(self.now, stamp)].add(sid)
            task = identifier("task", pid)
            if stage:
                stage.add(
                    "prompt",
                    pid,
                    "session/" + str(sid),
                    "requested task",
                    task,
                    sid,
                    stamp,
                    basis="short prompt",
                )
                stage.add(
                    "observation",
                    oid,
                    task,
                    "file evidence in",
                    p["key"],
                    sid,
                    at,
                    basis="same turn",
                )
                for topic in topics:
                    stage.add(
                        "prompt", pid, task, "about", topic, sid, stamp, basis="wording"
                    )
            p["requestCount"] = p.get("requestCount", 0) + 1
            if topics:
                p.setdefault("workExamples", []).append(
                    [pid, oid, date(stamp), list(topics), at]
                )
        for i, v in distinct.items():
            projects[i]["requestSessions"] = len(v)
            projects[i]["recentRequestSessions"] = len(windows[i]["recent"])
            projects[i]["priorRequestSessions"] = len(windows[i]["prior"])
        for p in projects:
            if "workExamples" in p:
                p["workExamples"] = sorted(p["workExamples"], key=lambda row: -row[-1])[
                    :6
                ]
        return linked

    def sequences(self, projects, stage):
        count = 0
        for (i, sid, path), events in self.results.items():
            prior = None
            for at, ref, kind, title in sorted(events):
                if kind == "failure":
                    prior = (at, ref, title)
                    continue
                if not prior or not 0 < at - prior[0] <= 2 * 3600000:
                    continue
                t, old, problem = prior
                if len((anchors(problem) & anchors(title)) - GENERIC) < 2:
                    continue
                p = projects[i]
                p.setdefault("followups", []).append(
                    [old, t, problem, ref, at, title, path, kind]
                )
                if stage:
                    stage.add(
                        "observation",
                        ref,
                        "observation/" + str(old),
                        "followed by",
                        "observation/" + str(ref),
                        sid,
                        at,
                        basis="same session, path and terms",
                    )
                prior = None
                count += 1
        for p in projects:
            if p.get("followups"):
                p["followups"] = sorted(p["followups"], key=lambda r: -r[4])[:4]
        return count

    def finish(self, projects, stage, bounds):
        for i, rows in self.events.items():
            by_session = Counter()
            windows = defaultdict(set)
            examples = []
            dates = set()
            for at, oid, sid, kind in sorted(rows, reverse=True):
                if sid not in by_session and len(examples) < 4:
                    examples.append([oid, date(at), kind, at])
                by_session[sid] += 1
                dates.add(date(at))
                windows[period(self.now, at)].add(sid)
            projects[i]["work"] = {
                "sessions": len(by_session),
                "days": len(dates),
                "records": len(rows),
                "largest": max(by_session.values()),
                "recent": len(windows["recent"]),
                "prior": len(windows["prior"]),
                "examples": examples,
                "first": min(dates),
                "last": max(dates),
            }
        for at, pid, sid, topics in self.goals:
            if stage:
                for topic in topics:
                    stage.add(
                        "prompt",
                        pid,
                        "session/" + str(sid),
                        "priority wording near",
                        topic,
                        sid,
                        at,
                        basis="wording",
                    )
        return {
            "requests": self.attach_turns(projects, stage, bounds),
            "sequences": self.sequences(projects, stage),
            "windows": {k: len(self.historical[k]) for k in ("recent", "prior")},
            "topics": {
                topic: {k: len(items[k]) for k in ("recent", "prior")}
                for topic, items in self.topics.items()
            },
            "priority": [
                [pid, date(at), list(topics)]
                for at, pid, sid, topics in sorted(self.goals, reverse=True)[:6]
            ],
        }
