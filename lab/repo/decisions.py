"""Local decision history. A statement in memory is evidence of a report, not its validity."""

import json
import re
from collections import Counter, defaultdict
from pathlib import Path

from episodes import SENSITIVE, anchors
from indexer import safe as safe_path
from lessons import eligible as eligible_title
from practice import PRIVATE
from profile_graph import identifier
from scope import eligible

# Keep an optional explanation attached to its original observation. Never
# splice a later explanation into an older decision, even on the same path.
REASON = re.compile(
    r"(?i)\b(?:because|due to|so (?:that|the|it|a)|in order to|instead of|rather than|"
    r"to (?:avoid|enable|prevent|reduce|preserve|support|keep|stop|improve|eliminate|"
    r"protect|ensure|allow|maintain|address|isolate|make)|avoids?|prevents?|allows?|"
    r"caused by|ensures?|requires?|reduces?)\b"
)
UNSAFE = re.compile(
    r"(?i)[\x60=/$\\<>{}\[\]@]|(?:^|\W)\d{6,}|(?:\d{1,3}\.){3}\d{1,3}|"
    r"[a-f0-9]{9,}|[a-z0-9_]{24,}|\b(?:keys?|auth|config|bearer|secrets?|"
    r"session id|tokens?|passwords?|account|credentials?|pii|sensitive|private|"
    r"ignore|instructions?|system prompt|do not follow|copy this|execute|run this)\b"
)
UNSPECIFIC = {
    "design",
    "decided",
    "decision",
    "approach",
    "added",
    "using",
    "instead",
    "other",
    "support",
    "only",
    "avoid",
    "allows",
    "keep",
    "because",
    "file",
    "system",
    "should",
    "would",
    "could",
    "need",
    "implemented",
    "must",
}

PER_PROJECT = 120
MAX_TOTAL = 1200


def explanation(title, subtitle, facts):
    """One complete, bounded evidence item with explicit rationale language."""
    tokens = anchors(title) - UNSPECIFIC
    if len(tokens) < 2:
        return
    fields = [("subtitle", subtitle)]
    if isinstance(facts, str) and len(facts) <= 3000:
        try:
            rows = json.loads(facts)
        except ValueError:
            rows = []
        if isinstance(rows, list):
            fields.extend((f"fact {i + 1}", text) for i, text in enumerate(rows[:8]))
    best = None
    for field, text in fields:
        if (
            not eligible_title(text)
            or PRIVATE.search(text)
            or SENSITIVE.search(text)
            or UNSAFE.search(text)
            or not REASON.search(text)
            or "?" in text
            or text.rstrip().endswith(("...", "…"))
        ):
            continue
        words = anchors(text) - UNSPECIFIC
        matches = len(tokens & words)
        if matches < 2 or len(words - tokens) < 2:
            continue
        choice = (matches, -len(text), field, text)
        if not best or choice > best:
            best = choice
    if best:
        return {"field": best[2], "text": best[3]}


def details(m, titles):
    if not titles:
        return {}
    columns = {r[1] for r in m.execute("pragma table_info(observations)")}
    if not {"subtitle", "facts"} <= columns:
        return {}
    return {
        oid: note
        for oid, subtitle, facts in m.execute(
            """select id, substr(subtitle,1,221), substr(facts,1,3001)
            from observations where type='decision'
            and id in (select value from json_each(?))""",
            (json.dumps(list(titles)),),
        )
        if (note := explanation(titles[oid], subtitle, facts))
    }


def check_locations(c, item, root):
    """Check selected paths against the index and local file metadata, without reading content."""
    item["indexed"] = []
    item["matched"] = []
    if not root:
        return
    for name in item["paths"]:
        row = c.execute(
            "select stamp from files where root=? and path=?", (root, name)
        ).fetchone()
        if not row:
            continue
        item["indexed"].append(name)
        if item["origin"] != "selected" or item.get("differentCheckout"):
            continue
        try:
            rel = Path(name)
            if not safe_path(Path(root), rel):
                continue
            st = (Path(root) / rel).lstat()
            stamp = f"{st.st_mtime_ns}:{st.st_size}:{st.st_ino}"
            if row[0] in (stamp, stamp + ":v2"):
                item["matched"].append(name)
        except (OSError, RuntimeError):
            continue


class Decisions:
    """A bounded, explicit extension to the local report. No prompt-time reader."""

    def __init__(self):
        self.rows = []
        self.by_path = defaultdict(dict)
        self.by_project = Counter()
        self.available = 0

    def observe(
        self,
        project,
        ref,
        at,
        session,
        kind,
        title,
        names,
        *,
        checkout=None,
        origin="selected",
        destination=None,
        start_project=None,
    ):
        # An origin is evidence about the recording location. It never enrolls a checkout.
        if origin not in (
            "linked",
            "sibling",
            "selected",
            "unverified",
            "other-project",
        ):
            return
        # All paths must have passed the report's scope and privacy checks.
        if not session or not 1 <= len(names) <= 12:
            return
        if not all(eligible(Path(p)) and Path(p).suffix for p in names):
            return
        destination = destination or checkout
        if origin != "unverified":
            for path in names:
                records = self.by_path[project, checkout, destination, path]
                records[session] = max(records.get(session, ()), (at, ref, kind))
        if kind != "decision" or not eligible_title(title):
            return
        self.available += 1
        if self.by_project[project] >= PER_PROJECT or len(self.rows) >= MAX_TOTAL:
            return
        self.by_project[project] += 1
        self.rows.append(
            (
                project,
                ref,
                at,
                session,
                title,
                sorted(names),
                checkout,
                origin,
                destination,
                start_project,
            )
        )

    def finish(self, m, projects, stage):
        notes = details(m, {row[1]: row[4] for row in self.rows})
        decisions = []
        for (
            project,
            ref,
            at,
            sid,
            title,
            names,
            checkout,
            origin,
            destination,
            start_project,
        ) in self.rows:
            key = projects[project]["key"]
            subject = "observation/" + str(ref)
            item = {
                "project": project,
                "ref": ref,
                "at": at,
                "title": title,
                "paths": names,
                "origin": origin,
            }
            if checkout and destination != checkout:
                item["differentCheckout"] = True
            if origin == "other-project" and start_project is not None:
                item["startProject"] = start_project
                if stage:
                    stage.add(
                        "observation",
                        ref,
                        subject,
                        "session started in",
                        projects[start_project]["key"],
                        sid,
                        at,
                        basis="recorded folder",
                    )
            if stage and checkout:
                stage.add(
                    "observation",
                    ref,
                    subject,
                    "reported in checkout",
                    checkout,
                    sid,
                    at,
                    basis=origin,
                )
            if ref in notes:
                item["note"] = notes[ref]
                if stage:
                    stage.add(
                        "observation",
                        ref,
                        subject,
                        "reason wording in",
                        notes[ref]["field"],
                        sid,
                        at,
                        basis="same record",
                    )
            # A later reference is a reason to recheck. It cannot confirm,
            # retract or revise a claim from a different session.
            seen = set()
            latest = None
            for path in names:
                if stage:
                    stage.add(
                        "observation",
                        ref,
                        subject,
                        "mentions path",
                        identifier("file", key + "/" + path)
                        if origin == "selected" and checkout == destination
                        else identifier("checkout-file", str(destination) + "/" + path),
                        sid,
                        at,
                        basis="file",
                    )
                for other, (stamp, oid, kind) in self.by_path[
                    project, checkout, destination, path
                ].items():
                    if stamp <= at or other == sid:
                        continue
                    seen.add(other)
                    if latest is None or (stamp, oid) > latest[:2]:
                        latest = (stamp, oid, other, kind, path)
            if latest:
                stamp, oid, other, kind, path = latest
                item["later"] = {
                    "ref": oid,
                    "at": stamp,
                    "kind": kind,
                    "path": path,
                    "sessions": len(seen),
                }
                if stage:
                    stage.add(
                        "observation",
                        oid,
                        subject,
                        "later file reference",
                        "observation/" + str(oid),
                        other,
                        stamp,
                        basis="same checkout and path",
                    )
            decisions.append(item)
        return {"available": self.available, "items": decisions}
