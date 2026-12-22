"""Small evidence packets for a recorded user prompt, isolated by workspace."""

import hashlib
import json
import os
import re
import sqlite3
import time
from contextlib import closing
from pathlib import Path

from affinity import related
from context import PREFIX
from episodes import SENSITIVE, anchors, prompt_checkout, resume, retrieve
from lessons import eligible as eligible_title
from lessons import entries
from postings import terms
from practice import PRACTICES, PRIVATE, requested_work, signals
from profile_graph import controls, date, identifier, pin_proofs, read_choices
from scope import recorded_path

RESUME = re.compile(
    r"(?i)^\s*(?:please\s+)?(?:resume|continue|pick up)(?:\s+(?:our work|the last task|the previous task|where we (?:left off|stopped)|the pinned task|from last time))?[.!?]*\s*$"
)
ASK_HISTORY = re.compile(
    r"\b(why|decision|previous|before|again|earlier|remember|revisit|continue|regression|last time)\b",
    re.IGNORECASE,
)
MODIFY = re.compile(
    r"\b(fix|change|update|migrate|refactor|modify|implement|remove|adjust|replace|extend|regression|test|impact|related|affected|dependencies|also|together|break)\b",
    re.IGNORECASE,
)


def permitted_prompt(q):
    return bool(
        isinstance(q, str)
        and len(q) <= 2000
        and q.strip()
        and not PRIVATE.search(q)
        and not re.search(
            r"(?i)^\s*(?:[</#]|orx |system:|task:|automation:|agent message)", q
        )
    )


def pending_conflict(m, label, root, after, now, *, index, permitted):
    """Veto only. Never learn a new preference on a blocking prompt path.

    Inspect bounded recent requests from the active checkout while waiting for
    reconciliation. On an overflow, skip the suggestion until the next refresh.
    """
    if m is None:
        return True
    from personal import short_request

    # Start with the short time window. Never enumerate the entire checkout
    # history on the prompt path. Read text only for verified session folders.
    checkout = prompt_checkout(index, permitted)
    ids = []
    rows = m.execute(
        """select p.id,s.cwd,s.project from user_prompts p
            cross join sdk_sessions s on s.id=p.session_db_id
            where p.created_at_epoch>? and p.created_at_epoch<=?
            and coalesce(p.submitted_by_agent_id,'')=''
            and (s.cwd=? or (s.cwd>=? and s.cwd<?))
            order by p.created_at_epoch desc limit 65""",
        (after, now, root, root + "/", root + "0"),
    )
    for i, (pid, folder, project) in enumerate(rows):
        if checkout(folder, project) == root:
            ids.append(pid)
        if i == 64 or len(ids) > 32:
            return True
    if not ids:
        return False
    for (text,) in m.execute(
        "select substr(prompt_text,1,601) from user_prompts where id in (select value from json_each(?))",
        (json.dumps(ids),),
    ):
        if short_request(text) and signals(text).get(label) == -1:
            return True
    return False


def reviewed(directory, prompt, now, m, root, *, focused, index, permitted):
    """Only a user-reviewed, task-relevant workspace choice, never arbitrary prose."""
    path = directory / "profile.sqlite"
    if not path.is_file() or path.resolve() != path:
        return
    st = path.stat()
    if st.st_uid != os.getuid() or st.st_mode & 0o077 or st.st_nlink != 1:
        return
    try:
        with closing(
            sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=0.02)
        ) as c:
            for label, choice in sorted(
                controls(c).items(), key=lambda item: -item[1]["at"]
            ):
                if (
                    not choice["confirmed"]
                    or choice["at"] > now
                    or not requested_work(label, prompt, focused=focused)
                ):
                    continue
                if c.execute(
                    """select 1 from evidence where subject='self' and relation='requested'
                       and object=? and sign<0 and at>? and at<=? limit 1""",
                    (label, choice["at"], now),
                ).fetchone():
                    continue
                last = c.execute(
                    "select value from metadata where key='refresh'"
                ).fetchone()
                since = max(choice["at"], int(last[0]) if last else 0)
                if since > now or pending_conflict(
                    m, label, root, since, now, index=index, permitted=permitted
                ):
                    continue
                return label, PRACTICES[label].suggestion
    except (ValueError, sqlite3.Error):
        return


def receipt(text):
    return hashlib.sha256(text.encode()).hexdigest()[:24]


FILE_TOKEN = re.compile(
    r"""(?<!\w)(?:`[^`\r\n]+`|"[^"\r\n]+"|'[^'\r\n]+')|[^\s`"'<>,;]+"""
)


def file_mentions(idx, text, cwd=None):
    """Resolve explicit files against this checkout's index, without opening paths.

    Keep the action words separate from filenames such as test/ or update.ts.
    Candidate validation and exclusions are still enforced by select_paths.
    """
    folder = Path(idx.root)
    start = Path(cwd) if cwd else folder
    if not start.is_relative_to(folder):
        start = folder
    found = {}

    def resolve(match):
        token = match[0].rstrip(".,;:!?").strip("()")
        token = re.sub(r":\d+(?::\d+)?$", "", token).strip("`'\"")
        if "." not in token or len(token) > 240:
            return match[0]
        for base in (
            (start,) if start == folder or token.startswith("./") else (start, folder)
        ):
            raw = recorded_path(str(base), token)
            if raw and Path(raw).is_relative_to(folder):
                path = str(Path(raw).relative_to(folder))
                if path in idx.stamps:
                    found[path] = None
                    return " "
        return match[0]

    intent = FILE_TOKEN.sub(resolve, text)
    return list(found), intent


def select_paths(rows, q, safe, history, *, explicit=()):
    if explicit:
        paths = [p for p in explicit[:2] if safe(p)]
        prior = next((v for v in history if v.path in paths), None)
        return paths, {}, prior
    query_words = set(terms(q))
    focused = anchors(q)
    if not focused:
        return [], {}, None
    # A literal symbol or file takes precedence. Avoid guessing from words such as "continue".
    matched = {}
    for p, loc in rows:
        if not safe(p):
            continue
        words = set(terms(p)) | (set(terms(loc[0])) if loc else set())
        active = focused & words
        named = (
            p in q or Path(p).name in q or (loc and loc[0].casefold() in q.casefold())
        )
        if not named and (
            not active
            or (
                len(active) == 1
                and not loc
                and not active.intersection(terms(Path(p).stem))
            )
        ):
            continue
        score = (bool(named), len(active), len(query_words & words))
        matched[p] = (score, loc)
    ordered = sorted(matched, key=lambda p: matched[p][0], reverse=True)
    paths = ordered[:2]
    prior = next(
        (v for v in history if safe(v.path) and (v.score >= 1.2 or v.path in paths)),
        None,
    )
    if prior and prior.path not in paths:
        paths = (
            [prior.path] + paths
            if not paths or not matched[paths[0]][0][0]
            else [paths[0], prior.path]
        )[:2]
    return paths, matched, prior


def packet(
    c, idx, rows, request, cfg, directory, permitted, m=None, *, now=None, origin=None
):
    """Serialize complete records, with a reason for each. No guess for a weak match."""
    q = request["prompt"]
    if not permitted_prompt(q) or not cfg.get("recall") or not cfg.get("memory"):
        return ""
    now = int(time.time() * 1000) if now is None else now
    session = request.get("sessionId")
    seen = set(request.get("seen") or [])
    explicit, intent = file_mentions(idx, q, request.get("cwd"))
    focused = anchors(q)
    is_resume = bool(RESUME.fullmatch(q))
    try:
        choices = read_choices(directory)
    except (OSError, sqlite3.Error, ValueError):
        return ""

    def safe(path):
        return (
            isinstance(path, str)
            and path.isprintable()
            and len(path) <= 220
            and not SENSITIVE.search(path)
            and not PRIVATE.search(path)
            and permitted(os.path.join(idx.root, path))
            and idx.valid(path)
        )

    def add(key, data):
        candidate = {**output, key: data}
        value = PREFIX + json.dumps(candidate, separators=(",", ":"))
        if len(value) <= 800 and len(value.encode()) <= 3500:
            output[key] = data
            return True
        return False

    def reviewed_lesson(path, *, resuming=False):
        if origin:
            return False
        # A pin selects a specific file. It never grants permission to share text.
        for lesson in entries(c, idx.root, path):
            if lesson["status"] != "current" or not lesson["share"]:
                continue
            if resuming and lesson["kind"] != "decision":
                continue
            text = " | ".join(lesson[k] for k in ("approach", "reason", "evidence"))
            if not eligible_title(text) or receipt(text) in seen or text in q:
                continue
            if not (resuming or focused & anchors(text) or ASK_HISTORY.search(intent)):
                continue
            key = "Reviewed " + lesson["kind"]
            if lesson["kind"] == "decision":
                entry = {"path": path, "rule": text}
                if isinstance(lesson.get("at"), int) and lesson["at"] > 0:
                    entry["date"] = date(lesson["at"])
                entry["priority"] = (
                    "Current user-reviewed checkout decision; supersedes earlier conflicting notes"
                )
                if add(key, entry):
                    return True
                entry["priority"] = "Current checkout decision; supersedes earlier notes"
                if add(key, entry):
                    return True
                entry.pop("priority", None)
                return add(key, entry)
            entry = {"path": path, "note": text}
            if isinstance(lesson.get("at"), int) and lesson["at"] > 0:
                entry["date"] = date(lesson["at"])
            return add(key, entry)
        return False

    def finish():
        choice = (
            None
            if origin
            else reviewed(
                directory,
                intent,
                now,
                m,
                idx.root,
                focused=bool(anchors(intent)),
                index=c,
                permitted=permitted,
            )
        )
        if choice and receipt(choice[1]) not in seen:
            add("User-confirmed preference", choice[1])
        if not output:
            return ""
        return PREFIX + json.dumps(output, separators=(",", ":"))

    output = {}
    if origin and not add("Checkout relative to current folder", list(origin)):
        return ""
    if is_resume:
        if m is None or not choices:
            return ""
        try:
            pin = resume(
                c,
                m,
                idx,
                session,
                now,
                permitted,
                choices,
                pin_proofs(directory),
                parent_history=cfg.get("parent_history", False),
            )
        except (sqlite3.Error, ValueError, OSError):
            return ""
        if not pin or not safe(pin.path) or receipt(pin.path) in seen:
            return ""
        row = {
            "record": pin.obs,
            "date": date(pin.at),
            "path": pin.path,
            "basis": pin.role,
        }
        if (
            not origin
            and cfg.get("lesson_titles")
            and pin.title
            and eligible_title(pin.title)
            and receipt(pin.title) not in seen
        ):
            row["historical claim"] = pin.title
        if not add("User pinned for resuming in this checkout", row):
            return ""
        reviewed_lesson(pin.path, resuming=True)
        return PREFIX + json.dumps(output, separators=(",", ":"))
    if not focused and not origin and not explicit:
        # The requested kind of work can be clear even when its file is not.
        # Exact resume requests above still require a live, user-selected pin.
        return finish()
    history = []
    if m is not None:
        try:
            history = retrieve(
                c,
                m,
                idx,
                q,
                session,
                now,
                permitted,
                parent_history=cfg.get("parent_history", False),
                choices=choices,
            )
        except sqlite3.Error:
            pass
    paths, matched, prior = select_paths(rows, q, safe, history, explicit=explicit)
    shown = {}
    for path in paths:
        loc = matched.get(path, (None, None))[1]
        if receipt(path) in seen or path in explicit or path in q:
            continue
        why = (
            "prior work"
            if prior and path == prior.path
            else ("declaration" if loc else "path match")
        )
        item = [why, loc[1]] if loc else [why]
        if add(".", {**shown, path: item}):
            shown[path] = item

    for p in paths:
        if reviewed_lesson(p):
            break
    if prior and (
        ASK_HISTORY.search(intent) or prior.role == "decision" or prior.sessions > 1
    ):
        row = {
            "path": prior.path,
            "record": prior.obs,
            "date": date(prior.at),
            "basis": prior.role,
            "supporting sessions": prior.sessions,
        }
        if (
            not origin
            and cfg.get("lesson_titles")
            and eligible_title(prior.title)
            and receipt(prior.title) not in seen
        ):
            row["historical claim"] = prior.title
        if not add("Past work on this topic", row) and "historical claim" in row:
            row.pop("historical claim")
            add("Past work on this topic", row)
    if paths and MODIFY.search(intent):
        for score, peer, n, count, _, last in related(c, idx, paths[0], now // 1000):
            if score < 0.10:
                break
            if (
                peer in shown
                or peer in explicit
                or peer in intent
                or receipt(peer) in seen
                or not safe(peer)
            ):
                continue
            add(
                "Changed together in sampled commits",
                [paths[0], peer, n, count, date(last * 1000)],
            )
            break
    if (
        paths
        and not origin
        and cfg.get("validation_history")
        and re.search(
            r"(?i)\b(debug|test|tests|verify|validate|lint|regression|build|failing|failed|typecheck)\b",
            intent,
        )
    ):
        from session_evidence import guidance

        fact = guidance(c, idx.root, paths[0], session)
        if fact:
            add("Prior check outcomes near this file", fact)
    return finish()


def offer_once(directory, request, text, *, now=None):
    """Deduplicate identical packets for the same session, retaining no prompt or packet."""
    sid = request.get("sessionId")
    if not text or not sid:
        return text
    path = directory / "offers.sqlite"
    directory.mkdir(parents=True, mode=0o700, exist_ok=True)
    if (
        directory.resolve() != directory
        or directory.stat().st_mode & 0o077
        or path.is_symlink()
    ):
        return ""
    now = int(time.time()) if now is None else now
    try:
        with closing(sqlite3.connect(path, timeout=0.02)) as c, c:
            c.execute(
                "create table if not exists offered(session text, packet text, at integer, primary key(session,packet)) without rowid"
            )
            c.execute("delete from offered where at<?", (now - 86400,))
            inserted = c.execute(
                "insert or ignore into offered values(?,?,?)",
                (identifier("session", sid), identifier("offer", text), now),
            ).rowcount
            return text if inserted else ""
    except sqlite3.Error:
        return ""
