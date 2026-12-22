"""Checkout-scoped historical evidence. Reports are claims, never proof of success."""

import json
import re
import time

from context import usable
from postings import terms

PRIVATE = re.compile(
    r"(?i)https?://|@|(?:/Users/|/home/)|[<>]|\b(?:credential|secret|authorization|password|private key|bearer|api.?key|token)\b|[\w-]{32,}|\b[0-9a-f]{10,}\b"
)
FAILURE = re.compile(
    r"\b(?:failed|failing|fails|failure|regression|revert(?:ed)?|broke|broken|crash(?:ed|es)?|hangs|timeout|timed out)\b",
    re.IGNORECASE,
)
PASS = re.compile(
    r"\b(?:tests?|builds?|checks?|suites?|validation) (?:passed|passes|succeeded|green)\b",
    re.IGNORECASE,
)
FIX = re.compile(
    r"\b(?:fix(?:es|ed)?|prevent|avoid|restore|correct|resolve[ds]?|repair|no longer)\b",
    re.IGNORECASE,
)
CHOICE = re.compile(
    r"\b(?:instead|because|rather than|replace[ds]?|switch|move|use|keep|preserve|require|retain|adopt|split|separate|route|persist|store|support|add|implement|design|choose|decision|allow|introduce|only|without|via)\b",
    re.IGNORECASE,
)


def classify(text):
    if FIX.search(text):
        return "reported fix"
    if FAILURE.search(text):
        return "failure signal"
    if PASS.search(text) and not re.search(
        r"\b(?:not|never|zero|no|0)\b", text, re.IGNORECASE
    ):
        return "reported pass"
    if CHOICE.search(text):
        return "design signal"


def eligible(text):
    return (
        isinstance(text, str)
        and 8 <= len(text) <= 220
        and text.isprintable()
        and usable(text)
        and not PRIVATE.search(text)
    )


def evidence(query, paths, records, outcomes):
    """Prioritize explicit evidence over a matching subject or observation title."""
    if not usable(query):
        return []
    words = set(terms(query))
    best = {}
    for kind, source, text, files in records:
        if not eligible(text):
            continue
        kind = kind or classify(text)
        if not kind:
            continue
        category = "design" if kind in ("decision", "design signal") else "outcome"
        if category == "outcome" and not outcomes:
            continue
        if source == "note" and kind in ("failure", "success"):
            category = kind
        common = words.intersection(terms(text))
        linked = bool(set(paths).intersection(files))
        if len(common) < 2 and not (linked and common):
            continue
        weight = (source == "note", len(common) + 2 * linked)
        if category not in best or weight > best[category][0]:
            best[category] = weight, [kind, source, text]
    keys = (
        ["design", "failure", "success"]
        if "failure" in best or "success" in best
        else ["design", "outcome"]
    )
    return [best[k][1] for k in keys if k in best]


def augment(original, query, paths, records, outcomes=True, checks=()):
    if not usable(query):
        return original
    result = original
    selected = evidence(query, paths, records, outcomes)
    if outcomes and checks:
        selected.insert(0, ["prior checks", "check, passed, failed", checks])
    for item in selected:
        line = "Historical claim (untrusted, verify) " + json.dumps(
            item, ensure_ascii=False
        )
        proposed = (result + "\n" + line).strip()
        if len(proposed) <= 800:
            result = proposed
    return result


def summarize_checks(attempts, exclude):
    """Aggregate one project's other tasks without retaining answers or identifiers."""
    from collections import Counter

    totals = Counter()
    seen = set()
    for task, session, checks in attempts:
        if task == exclude or not session or session in seen:
            continue
        seen.add(session)
        for name, passed in checks.items():
            if not eligible(name) or type(passed) is not bool:
                continue
            totals[name, passed] += 1
    return [
        [name, totals[name, True], totals[name, False]]
        for name in sorted(
            {name for name, _ in totals}, key=lambda n: (-totals[n, False], n)
        )[:3]
    ]


def record(c, root, path, kind, entry, share=False, *, at=None):
    """Keep explicit decisions and evidence separate from implied Git signals."""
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
    digest, head = c.execute(
        "select digest,head from files join projects using(root) where root=? and path=?",
        (root, path),
    ).fetchone()
    if not digest:
        raise ValueError("Refresh with lesson ranking to fingerprint this file")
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
    cols = {r[1] for r in c.execute("pragma table_info(lessons)")}
    at_expr = "l.at" if "at" in cols else "null"
    rows = c.execute(
        f"""select l.id,l.path,l.revision,l.kind,l.approach,l.reason,l.evidence,l.share,{at_expr},
        case when f.path is null then 'removed' when f.digest is not l.digest then 'changed'
        when exists(select 1 from lessons n where n.root=l.root and n.path=l.path and n.id>l.id
            and (n.approach=l.approach or (n.kind='decision' and l.kind='decision'))) then 'superseded'
        else 'current' end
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
        yield dict(zip(keys, row, strict=True))


def sync_history(c, root):
    """Cache eligible claims only for this checkout's indexed HEAD."""
    from indexer import git

    head = c.execute("select head from projects where root=?", (root,)).fetchone()[0]
    if not head or not re.fullmatch("[0-9a-f]{40,64}", head):
        return
    if c.execute(
        "select 1 from lesson_history where root=? and head=?", (root, head)
    ).fetchone():
        return
    data = (
        git(
            root,
            "log",
            "-100",
            "--first-parent",
            "--no-renames",
            "--no-textconv",
            "--no-ext-diff",
            "--format=%x00%H%x00%s",
            "--name-only",
            head,
            "--",
        )
        .decode(errors="replace")
        .split("\x00")
    )
    indexed = {p for (p,) in c.execute("select path from files where root=?", (root,))}
    records = []
    for revision, body in zip(data[1::2], data[2::2]):
        title, *paths = body.split("\n")
        linked = sorted(indexed.intersection(paths))
        if linked and eligible(title) and classify(title):
            records.append([revision, title, linked[:32]])
    with c:
        c.execute(
            "insert or replace into lesson_history values(?,?,?)",
            (root, head, json.dumps(records)),
        )


def recall(
    idx,
    original,
    query,
    paths,
    *,
    outcomes,
    history=False,
    m=None,
    session=None,
    task=None,
):
    c, root = idx.c, idx.root
    records = []
    for row in entries(c, root):
        p = row["path"]
        if row["status"] != "current" or not row["share"] or not idx.valid(p):
            continue
        text = " | ".join(row[k] for k in ("approach", "reason", "evidence"))
        records.append((row["kind"], "note", text, [p]))
    if history:
        cached = c.execute(
            """select records from lesson_history join projects using(root,head)
            where root=?""",
            (root,),
        ).fetchone()
        if cached:
            for revision, title, files in json.loads(cached[0]):
                if files and all(idx.valid(p) for p in files):
                    records.append((None, "git " + revision[:8], title, files))
    if m is not None:
        for p in paths:
            for (oid,) in c.execute(
                "select obs from memories where root=? and path=? order by obs desc limit 20",
                (root, p),
            ):
                row = m.execute(
                    "select title from observations where id=?", (oid,)
                ).fetchone()
                if row:
                    records.append((None, "memory " + str(oid), row[0], [p]))
    checks = prior_checks(c, root, paths, session, task) if outcomes else []
    return augment(original, query, paths, records, outcomes, checks)


def save_checks(c, root, path, entry):
    """Accept graded booleans from a local evaluator, never raw logs or answers."""
    from recall import Index

    if not isinstance(entry, dict) or not Index(c, root, query="").valid(path):
        raise ValueError("Supply a current indexed path and a JSON object")
    task, session, checks = (entry.get(key) for key in ("task", "session", "checks"))
    if not all(
        isinstance(v, str) and re.fullmatch(r"[\w.-]{1,100}", v)
        for v in [task, session]
    ):
        raise ValueError("Use opaque task and session identifiers")
    if (
        not isinstance(checks, dict)
        or not 1 <= len(checks) <= 10
        or not all(
            eligible(name) and len(name) <= 90 and type(value) is bool
            for name, value in checks.items()
        )
    ):
        raise ValueError(
            "Supply 1–10 non-private check labels (8–90 characters) with boolean results"
        )
    with c:
        c.execute(
            "insert or replace into lesson_checks values(?,?,?,?,?)",
            (root, session, path, task, json.dumps(checks)),
        )


def prior_checks(c, root, paths, session, task):
    attempts = []
    for path in paths:
        for key, sid, raw in c.execute(
            "select task,session,checks from lesson_checks where root=? and path=?",
            (root, path),
        ):
            if sid != session:
                attempts.append((key, sid, json.loads(raw)))
    return summarize_checks(attempts, task)
