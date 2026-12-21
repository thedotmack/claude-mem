"""Session-level evidence for the private report. No free-form profile is generated."""

import json
import re
from bisect import bisect_right
from collections import Counter, defaultdict
from itertools import combinations

from episodes import anchors
from lessons import FAILURE, FIX, PASS
from practice import PRIVATE, request_detail
from profile_graph import DAY, date, identifier, preference_summary

GOAL = re.compile(
    r"(?i)\b(?:my (?:main |top )?(?:goal|priority)|our (?:main |top )?(?:goal|priority)|"
    r"the (?:main |top )?priority|north star|i want to (?:focus on|prioritize))\b"
)
NEGATIVE = re.compile(
    r"(?i)\b(?:no|not|never|don['’]t|didn['’]t|without|unsolved|unresolved|revert|avoid|still|pending|plan|try)\b|\?"
)
# A long project brief is a source of goal wording only. Never let embedded
# examples, requirements or quoted preferences cast votes for a practice.
GOAL_TOPICS = {
    "Continuity across sessions": r"\b(?:continuity|long.term memory|(?:new|fresh|every|across) sessions?)\b",
    "Working preferences": r"\b(?:preferences?|personalization|personali[sz]ed)\b",
    "Earlier decisions": r"\b(?:decisions?|past attempts?|prior work)\b",
    "System architecture": r"\b(?:architecture|dependencies|codebase)\b",
    "Reliability": r"\b(?:reliability|outages?|uptime|data loss|robustness)\b",
    "Performance": r"\b(?:latency|performance|speed|throughput)\b",
    "Costs": r"\b(?:costs?|expenses?|spend|tokens?)\b",
    "Privacy": r"\b(?:privacy|consent|data retention)\b",
    "New users": r"\b(?:installation|onboarding|new users?)\b",
    "Verification": r"\b(?:testing|validation|benchmarks?|regressions?)\b",
}


def goal_terms(text):
    if (
        not isinstance(text, str)
        or not 600 < len(text) <= 4000
        or PRIVATE.search(text)
        or re.search(r"(?i)AGENTS\.md|<[/a-z]|\x60\x60\x60|\x00", text)
    ):
        return []
    marker = GOAL.search(text)
    if not marker or NEGATIVE.search(
        text[max(0, marker.start() - 48) : marker.start()]
    ):
        return []
    passage = text[marker.end() :].lstrip(" :.–—-\r\n\t")[:440]
    passage = re.split(r"\n\s*\n", passage, maxsplit=1)[0]
    if NEGATIVE.search(passage):
        return []
    return [
        label
        for label, pattern in GOAL_TOPICS.items()
        if re.search(pattern, passage, re.IGNORECASE)
    ]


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

# Keep the viewer bounded. An incomplete combination would suggest a different
# relationship, so skip wide turns as a whole.
MAX_TURN_PROJECTS = 6
MAX_MULTI_TURNS = 512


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
        self.practice_sessions = defaultdict(set)
        self.practice_votes = defaultdict(lambda: defaultdict(dict))
        self.topics = defaultdict(lambda: defaultdict(set))
        self.goals = []
        self.briefs = []

    def observe(
        self, sid, turn, at, oid, projects, kind, *, example=None, checkout=None
    ):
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
                    self.results[i, sid, checkout, path].append(
                        (at, oid, outcome, title)
                    )

    def practice(self, sid, at, pid, signs):
        """Record a session once per period, before lifetime wording deduplication."""
        if not sid or not at or at > self.now:
            return
        bucket = period(self.now, at)
        if not bucket:
            return
        self.practice_sessions[bucket].add(sid)
        for label, sign in signs.items():
            votes = self.practice_votes[bucket][label]
            # A contrary request takes priority within this period only. For
            # ties use the most recent example regardless of input order.
            prior = votes.get(sid)
            if prior is None or (-sign, at, pid) > (-prior[0], prior[1], prior[2]):
                votes[sid] = (sign, at, pid)

    def practice_periods(self):
        result = {
            "overlap": len(
                self.practice_sessions["prior"] & self.practice_sessions["recent"]
            )
        }
        for bucket in ("prior", "recent"):
            rows = {}
            for label, votes in self.practice_votes[bucket].items():
                row = {"examples": []}
                for sign, field in ((1, "positive"), (-1, "contrary")):
                    matches = sorted(
                        ((at, ref) for s, at, ref in votes.values() if s == sign),
                        reverse=True,
                    )
                    row[field] = len(matches)
                    row["examples"].extend([ref, at, sign] for at, ref in matches[:2])
                rows[label] = row
            result[bucket] = {
                "sessions": len(self.practice_sessions[bucket]),
                "votes": rows,
            }
        return result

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

    def turn_projects(self, sid, num, stamp, bounds):
        times = bounds.get(sid, [])
        offset = bisect_right(times, stamp)
        if (
            not offset
            or times[offset - 1] != stamp
            or (offset > 1 and times[offset - 2] == stamp)
        ):
            return {}
        stop = min(
            stamp + 3600000, times[offset] if offset < len(times) else self.now + 1
        )
        observed = [r for r in self.by_turn.get((sid, num), ()) if stamp < r[0] < stop]
        earliest = {}
        for t, oid, refs in observed:
            for i in refs:
                earliest[i] = min((t, oid), earliest.get(i, (t, oid)))
        return earliest

    def brief(self, sid, turn, at, pid, text):
        if at and 0 < at <= self.now and (topics := goal_terms(text)):
            self.briefs.append((at, pid, sid, turn, topics))

    def attach_briefs(self, projects, stage, bounds):
        summaries = []
        for at, pid, sid, num, topics in sorted(self.briefs, reverse=True):
            matches = self.turn_projects(sid, num, at, bounds) if num else {}
            if len(matches) > 4:
                matches = {}
            task = identifier("task", pid)
            if stage:
                for topic in topics:
                    stage.add(
                        "prompt",
                        pid,
                        task,
                        "brief mentions",
                        topic,
                        sid,
                        at,
                        basis="goal wording",
                    )
                for i, (ts, oid) in matches.items():
                    stage.add(
                        "observation",
                        oid,
                        task,
                        "file evidence in",
                        projects[i]["key"],
                        sid,
                        ts,
                        basis="same turn",
                    )
            if len(summaries) < 8:
                summaries.append(
                    [
                        pid,
                        date(at),
                        topics,
                        [[i, oid] for i, (_, oid) in sorted(matches.items())],
                    ]
                )
        return summaries

    def attach_turns(self, projects, stage, bounds):
        linked = 0
        multi = []
        wider = 0
        distinct = defaultdict(set)
        windows = defaultdict(lambda: defaultdict(set))
        for (sid, num), requests in self.requests.items():
            if len(requests) != 1 or (sid, num) not in self.by_turn:
                continue
            stamp, pid, topics = requests[0]
            matches = self.turn_projects(sid, num, stamp, bounds)
            if len(matches) > MAX_TURN_PROJECTS:
                wider += 1
                continue
            if len(matches) > 1:
                # Preserve ambiguity. These records can explain activity across
                # projects but cannot supply a project, preference or goal vote.
                task = identifier("task", pid)
                if stage:
                    stage.add(
                        "prompt",
                        pid,
                        "session/" + str(sid),
                        "multi-project activity",
                        task,
                        sid,
                        stamp,
                        basis="short prompt",
                    )
                    for i, (at, oid) in matches.items():
                        stage.add(
                            "observation",
                            oid,
                            task,
                            "project referenced",
                            projects[i]["key"],
                            sid,
                            at,
                            basis="same turn",
                        )
                multi.append((stamp, pid, sid, matches))
                continue
            if len(matches) != 1:
                continue
            i, (at, oid) = next(iter(matches.items()))
            p = projects[i]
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
            # A session may belong to a large parent folder. Keep the newest
            # unambiguous request and its file evidence separate from raw
            # observation recency, including requests with no topic labels.
            if (stamp, pid) > tuple(p.get("lastRequest", (0, 0))[:2]):
                p["lastRequest"] = [stamp, pid, at, oid]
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
        # Temporary ordinals allow distinct-session counts after a local hide.
        # They do not carry session IDs or identify a session in another export.
        sessions = {}
        turns = []
        for stamp, pid, sid, matches in sorted(multi, reverse=True)[:MAX_MULTI_TURNS]:
            turns.append(
                [
                    pid,
                    stamp,
                    sessions.setdefault(sid, len(sessions)),
                    [[i, oid] for i, (_, oid) in sorted(matches.items())],
                ]
            )
        return linked, {
            "turns": turns,
            "older": len(multi) - len(turns),
            "wider": wider,
        }

    def sequences(self, projects, stage):
        count = 0
        for (i, sid, _, path), events in self.results.items():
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
                        basis="same session, checkout, path and terms",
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
        linked, multi = self.attach_turns(projects, stage, bounds)
        return {
            "requests": linked,
            "multiProject": multi,
            "sequences": self.sequences(projects, stage),
            "windows": {k: len(self.historical[k]) for k in ("recent", "prior")},
            "practicePeriods": self.practice_periods(),
            "topics": {
                topic: {k: len(items[k]) for k in ("recent", "prior")}
                for topic, items in self.topics.items()
            },
            "briefs": self.attach_briefs(projects, stage, bounds),
            "priority": [
                [pid, date(at), list(topics)]
                for at, pid, sid, topics in sorted(self.goals, reverse=True)[:6]
            ],
        }


def file_returns(visits, roots, projects):
    """Compare sessions per checkout and path. One burst is never a return."""
    repeated = separated = changed = changed_again = 0
    examples = []
    for (root, path), events in visits.items():
        sessions = len({row[1] for row in events})
        if sessions < 2:
            continue
        repeated += 1
        work = {sid for _, sid, _, role, _ in events if role in ("edit", "decision")}
        changed += bool(work)
        changed_again += len(work) >= 2
        first, last = min(events), max(events)
        if first[1] == last[1]:
            # A long session can bracket every other visit. Choose the most
            # widely separated pair that actually came from different sessions.
            other = [row for row in events if row[1] != first[1]]
            first, last = max(
                [(first, max(other)), (min(other), last)],
                key=lambda pair: pair[1][0] - pair[0][0],
            )
        if last[0] - first[0] < DAY:
            continue
        separated += 1
        i = roots[root]
        if projects[i].get("copies", 1) != 1:
            continue  # A project name cannot identify which copy to open.
        examples.append(
            {
                "project": i,
                "path": path,
                "sessions": sessions,
                "pair": [
                    [oid, at, role, via] for at, _, oid, role, via in (first, last)
                ],
            }
        )
    # Give each project a chance before showing a second file from one group.
    examples.sort(
        key=lambda e: (-e["sessions"], -e["pair"][1][1], e["project"], e["path"])
    )
    seen = set()
    lead, extra = [], []
    for row in examples:
        (extra if row["project"] in seen else lead).append(row)
        seen.add(row["project"])
    return {
        "paths": len(visits),
        "repeated": repeated,
        "separated": separated,
        "changed": changed,
        "changedAgain": changed_again,
        "examples": (lead + extra)[:6],
    }


def citations(c, projects, stats, routes=None):
    """Build receipts for displayed samples only, without copying arbitrary source text.

    Observation and prompt IDs come from different sequences. Only displayed
    project IDs, typed relations and controlled labels can enter the output.
    Parent-folder events have a one-way session fingerprint, never a viewer link.
    """
    refs = {"p": set(), "o": set()}
    result = {}
    positions = {p["key"]: i for i, p in enumerate(projects)}

    def entry(kind, ref):
        refs[kind].add(str(ref))
        return result.setdefault(kind + str(ref), {})

    def connect(key, field, value):
        links = key.setdefault(field, [])
        if value not in links:
            links.append(value)

    def pair(k, a, b):
        right = "o" + str(b)
        left = k + str(a)
        connect(entry(k, a), "next", right)
        connect(entry("o", b), "previous", left)

    for i, p in enumerate(projects):
        for rows in (
            p["evidence"],
            p.get("decisions", []),
            p.get("work", {}).get("examples", []),
        ):
            for ref, *_ in rows:
                entry("o", ref)
        for rows in p.get("claims", {}).values():
            for ref, _, file, *_ in rows:
                entry("o", ref)["file"] = file
        for ref, _, path, role, via, at in p.get("matchedFiles", []):
            item = entry("o", ref)
            item.update(file=path, role=role, via=via, at=at, editable=True)
            if ref in p.get("pendingFiles", ()):
                item["pending"] = True
            connect(item, "projects", i)
        for _, _, _, ref, *_ in p.get("sharedHistory", []):
            entry("o", ref)
        for pid, oid, *_ in p.get("workExamples", []):
            pair("p", pid, oid)
        if "lastRequest" in p:
            _, pid, _, oid = p["lastRequest"]
            pair("p", pid, oid)
        for before, _, _, after, *_ in p.get("followups", []):
            pair("o", before, after)

    for sample in stats.get("fileHistory", {}).get("returns", {}).get("examples", []):
        for ref, at, role, via in sample["pair"]:
            receipt = entry("o", ref)
            # An observation can mention more than one file. Keep the original
            # pin target and give additional supporting records inspection only.
            if "via" not in receipt and "returnSource" not in receipt:
                receipt.update(at=at, role=role, returnSource=via, editable=True)
                receipt.setdefault("file", sample["path"])
            connect(receipt, "projects", sample["project"])

    for item in stats.get("decisionHistory", {}).get("items", []):
        observed = entry("o", item["ref"])
        observed["file"] = item["paths"][0]
        if "later" in item:
            later = item["later"]
            entry("o", later["ref"]).setdefault("file", later["path"])
            connect(observed, "later", "o" + str(later["ref"]))
    for label, group in stats["topics"].items():
        for ref, day, kind in group["ids"]:
            item = entry("o", ref)
            item.update(day=day, kind=kind)
            connect(item, "topics", label)
        for ref in group["examples"]:
            entry("p", ref)
    for group in stats.get("practicePairs", []):
        for _, a, b in group["examples"]:
            entry("p", a)
            entry("p", b)
    for item in stats.get("practiceCoverage", {}).values():
        for cue in item.get("wording", {}).get("cues", []):
            entry("p", cue["example"])
        for group in item["examples"]:
            for key in ("support", "opposition"):
                if proof := group.get(key):
                    _, pid, oid = proof
                    pair("p", pid, oid)
    for ref, _, topics, matches in stats.get("insights", {}).get("briefs", []):
        item = entry("p", ref)
        item.update(brief=True, topics=topics)
        for idx, oid in matches:
            connect(item, "projects", idx)
            pair("p", ref, oid)
    # Keep this relationship separate from next/previous on a single-project
    # task. A single observation can cite files from multiple projects.
    for pid, _, _, matches in (
        stats.get("insights", {}).get("multiProject", {}).get("turns", [])
    ):
        prompt = entry("p", pid)
        for i, oid in matches:
            connect(prompt, "multiProject", [i, oid])
            entry("o", oid)
    for ref, *_ in stats.get("insights", {}).get("priority", []):
        entry("p", ref)
    # Identical wording can recur across periods in one session. Its earlier
    # receipt stays inspectable without granting a second lifetime vote.
    windows = stats.get("insights", {}).get("practicePeriods", {})
    for bucket in ("prior", "recent"):
        for label, votes in windows.get(bucket, {}).get("votes", {}).items():
            for ref, at, sign in votes["examples"]:
                item = entry("p", ref)
                item["at"] = at
                connect(item, "signals", [label, sign])
    for group in ("preferences", "preferenceOptions"):
        for v in stats["graph"].get(group, {}).values():
            for ref in v["examples"] + v["conflicts"]:
                entry("p", ref)

    # Never join a citation to the file map by relative name alone. Rebuild
    # positions from stable keys so reordering a map cannot redirect a link.
    file_positions = {}
    for kind, source in (("o", "observation"), ("p", "prompt")):
        # Range lookups on the evidence primary key avoid a query per source row.
        for ref, subject, relation, target, sid, at, sign, basis in c.execute(
            """select ref,subject,relation,object,session,at,sign,basis from evidence
               where source=? and ref in (select value from json_each(?))
               order by ref,subject,relation,object""",
            (source, json.dumps(sorted(refs[kind]))),
        ):
            item = result[kind + ref]
            if at:
                item["at"] = at
            if relation == "recorded" and subject in positions:
                item.update(kind=target, basis=basis, editable=True)
                connect(item, "projects", positions[subject])
            elif relation == "file in selected checkout" and subject in positions:
                index = positions[subject]
                project = projects[index]
                if index not in file_positions:
                    view = project.get("map", {})
                    file_positions[index] = {
                        identifier("file", subject + "/" + name): j
                        for j, name in enumerate(view.get("files", ()))
                        if view.get("state") == "ready"
                        and project.get("scope") != "remote"
                    }
                offset = file_positions[index].get(target)
                if offset is not None:
                    connect(item, "locations", [index, offset])
            elif relation == "requested":
                connect(item, "signals", [target, sign])
                if detail := request_detail(target, sign, basis):
                    item.setdefault("wording", {})[target] = detail
            elif relation in ("about", "priority wording near"):
                connect(item, "topics", target)
            if routes and sid in routes and item.get("via") != "parent":
                item["viewer"] = routes[sid]
    return result


def request_votes(c, now, details=None):
    votes = defaultdict(lambda: defaultdict(list))
    for label, sid, at, ref, sign, basis in c.execute(
        """
        select object,session,at,ref,sign,basis from evidence
        where source='prompt' and relation='requested' and subject='self' and at>0 and at<=? order by at,ref""",
        (now,),
    ):
        if sid:
            votes[label][sid].append((sign, at, ref))
            if details is not None:
                details[label, ref] = request_detail(label, sign, basis)
    return votes


def request_wording(label, sessions, details, now):
    """Explain lifetime supporting votes, including single-cue sessions."""
    matches = defaultdict(dict)
    alone = Counter()
    main = legacy = 0
    attributed = []
    for sid, votes in sessions.items():
        if any(sign < 0 for sign, _, _ in votes):
            # Keep every veto, including legacy ones. Removing both signs
            # could make a preference look stronger by losing its conflicts.
            attributed.extend(
                (sid, at, ref, sign) for sign, at, ref in votes if sign < 0
            )
            continue
        cues = set()
        recorded = False
        for _, at, ref in votes:
            detail = details.get((label, ref))
            if not detail:
                # A partial breakdown can make mixed evidence look exclusive.
                return None
            source, names = detail
            recorded |= source == "main"
            if source == "main":
                attributed.append((sid, at, ref, 1))
            for name in names:
                cues.add(name)
                matches[name][sid] = (at, int(ref))
        if recorded:
            main += 1
        else:
            legacy += 1
        if len(cues) == 1:
            alone.update(cues)
    if not matches:
        return None
    conservative = preference_summary({label: attributed}, {}, now).get(label, {})
    return {
        "main": main,
        "legacyOnly": legacy,
        "mainSupported": conservative.get("supported", False),
        "cues": [
            {
                "name": name,
                "sessions": len(rows),
                "alone": alone[name],
                "example": max(rows.values())[1],
            }
            for name, rows in sorted(matches.items(), key=lambda x: (-len(x[1]), x[0]))
        ],
    }


def practice_coverage(c, projects, now):
    """How much request evidence is grounded in work on specific projects?"""
    positions = {p["key"]: i for i, p in enumerate(projects)}
    matches = defaultdict(list)
    # attach_turns already requires an unambiguous prompt, one project and
    # a file event before the next turn. Verify the original file association
    # is still in this revision rather than joining on session or folder alone.
    for sid, pid, at, oid, key in c.execute(
        """select p.session,p.ref,p.at,f.ref,f.object from evidence p
        join evidence f on f.subject=p.object and f.relation='file evidence in'
          and f.source='observation' and f.session=p.session and f.basis='same turn'
        join evidence o on o.source='observation' and o.ref=f.ref and o.subject=f.object
          and o.relation='recorded' and o.basis='file' and o.session=f.session and o.at=f.at
        where p.source='prompt' and p.relation='requested task' and p.at>0
          and f.at>p.at and f.at<p.at+3600000 and f.at<=?""",
        (now,),
    ):
        matches[sid, pid, at].append((positions.get(key), oid))

    result = {}
    details = {}
    for label, sessions in request_votes(c, now, details).items():
        support, opposition = defaultdict(dict), defaultdict(dict)
        links = Counter()
        contrary = set()
        for sid, votes in sessions.items():
            sign = min(v[0] for v in votes)
            groups = support if sign > 0 else opposition
            for direction, at, pid in votes:
                files = matches.get((sid, pid, at), ())
                if direction != sign or len(files) != 1:
                    continue
                project, oid = files[0]
                if project is not None:
                    # Votes arrive in timestamp order. Keep the newest proof.
                    groups[project][sid] = (at, int(pid), int(oid))
                    if sign < 0:
                        contrary.add(sid)
        for group in support.values():
            links.update(group.keys())
        private = [
            i
            for i in support
            if projects[i].get("private") and projects[i].get("scope") == "local"
        ]
        ordered = sorted(
            support.keys() | opposition.keys(),
            key=lambda i: (-len(opposition.get(i, ())), -len(support.get(i, ())), i),
        )
        examples = []
        for project in ordered[:20]:
            row = {"project": project}
            for field, groups in (("support", support), ("opposition", opposition)):
                if group_votes := groups.get(project):
                    _, pid, oid = max(group_votes.values())
                    row[field] = [len(group_votes), pid, oid]
            examples.append(row)
        result[label] = {
            "sessions": len(links),
            "multiple": sum(n > 1 for n in links.values()),
            "contrary": len(contrary),
            "projects": len(support),
            "repeated": sum(len(v) > 1 for v in support.values()),
            "private": len(private),
            "privateRepeated": sum(len(support[i]) > 1 for i in private),
            "examples": examples,
            "omitted": len(ordered) - len(examples),
        }
        if wording := request_wording(label, sessions, details, now):
            result[label]["wording"] = wording
    return result


def recurring_pairs(c, now):
    """Show coexistence, not causation. Exclude mixed sessions for either label."""
    votes = request_votes(c, now)
    positive = {
        label: {
            sid: rows
            for sid, rows in sessions.items()
            if all(sign > 0 for sign, _, _ in rows)
        }
        for label, sessions in votes.items()
    }
    result = []
    for a, b in combinations(sorted(positive), 2):
        left, right = positive[a], positive[b]
        common = left.keys() & right.keys()
        if len(common) < 3:
            continue
        ab = ba = 0
        shared = []
        separate = []
        for sid in common:
            _, ta, ra = left[sid][0]
            _, tb, rb = right[sid][0]
            ab += ta < right[sid][-1][1]
            ba += tb < left[sid][-1][1]
            # A single prompt has the same source ID and timestamp on both
            # edges. Equal timestamps alone do not identify one request.
            together = set(left[sid]).intersection(right[sid])
            if together:
                _, at, ref = max(together)
                shared.append((at, ref, ref))
            else:
                separate.append((max(ta, tb), ra, rb))
        # Keep an inspectable example for both categories when both exist.
        shared.sort(reverse=True)
        separate.sort(reverse=True)
        examples = shared[:1] + separate[:1]
        examples += sorted(shared[1:] + separate[1:], reverse=True)[: 4 - len(examples)]
        result.append(
            {
                "a": a,
                "b": b,
                "count": len(common),
                "sameRequest": len(shared),
                "ab": ab,
                "ba": ba,
                "examples": [
                    [date(at), x, y] for at, x, y in sorted(examples, reverse=True)
                ],
            }
        )
    return sorted(result, key=lambda p: -p["count"])
