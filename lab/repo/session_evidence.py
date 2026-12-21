"""Read top-level validation events. Only fixed check labels and outcomes leave the parser."""

import hashlib
import json
import os
import re
import shlex
import sqlite3
from contextlib import closing
from pathlib import Path

from scope import eligible, recorded_path

RUNNERS = {
    "pytest": "Python tests",
    "unittest": "Python tests",
    "jest": "Jest tests",
    "vitest": "Vitest tests",
    "tsc": "TypeScript compilation",
    "ruff": "Python lint",
    "eslint": "JavaScript lint",
}


def command(text):
    if not isinstance(text, str) or len(text) > 1500 or re.search(r"[;&|<>\n`$]", text):
        return
    try:
        argv = shlex.split(text)
    except ValueError:
        return
    if not argv or any(v.startswith(("/", "../")) or "/../" in v for v in argv[1:]):
        return
    exe = Path(argv[0]).name
    if exe in ("python", "python3") and len(argv) > 2 and argv[1] == "-m":
        exe = argv[2]
    elif exe in ("npx", "bunx") and len(argv) > 1:
        exe = argv[1]
    elif exe in ("npm", "pnpm", "yarn", "bun", "cargo", "go", "swift"):
        sub = argv[2:3] if argv[1:2] == ["run"] else argv[1:2]
        if sub and sub[0] in ("test", "build", "typecheck", "lint"):
            return f"{exe} {sub[0]} validation", tuple(argv)
    if exe == "ruff" and argv[1:2] != ["check"]:
        return
    if exe in RUNNERS:
        return RUNNERS[exe], tuple(argv)


def relative(root, cwd, value):
    full = recorded_path(cwd, value)
    if not full:
        return
    path = Path(full)
    if path.is_relative_to(root) and eligible(path.relative_to(root)):
        return str(path.relative_to(root))


def records(stream):
    for raw in stream:
        if len(raw) > 4_000_000:
            yield {}
            continue
        try:
            row = json.loads(raw)
        except (ValueError, UnicodeError):
            yield {}
            continue
        if not isinstance(row, dict):
            yield {}
        elif not row.get("isSidechain"):
            yield row


def claude(stream, root):
    active = False
    pending = {}
    for row in records(stream):
        if row and row.get("type") not in ("user", "assistant"):
            continue
        msg = row.get("message")
        cwd = row.get("cwd")
        if (
            not isinstance(cwd, str)
            or not Path(os.path.normpath(cwd)).is_relative_to(root)
            or not isinstance(msg, dict)
        ):
            pending.clear()
            active = False
            yield None
            continue
        blocks = msg.get("content")
        if (
            row["type"] == "user"
            and isinstance(blocks, list)
            and not all(
                isinstance(b, dict) and b.get("type") == "tool_result" for b in blocks
            )
        ):
            active = False
            pending.clear()
            yield None
            continue
        if row["type"] == "user" and isinstance(blocks, str):
            pending.clear()
            active = not row.get("isMeta") and "<private" not in blocks.lower()
            yield None
            continue
        if not active or not isinstance(blocks, list):
            continue
        for b in blocks:
            if not isinstance(b, dict):
                continue
            if row["type"] == "assistant" and b.get("type") == "tool_use":
                args = b.get("input")
                key = b.get("id")
                if not isinstance(args, dict) or not isinstance(key, str):
                    continue
                if b.get("name") in ("Edit", "Write", "MultiEdit"):
                    path = relative(root, cwd, args.get("file_path"))
                    if path:
                        pending[key] = ("edit", path)
                elif b.get("name") == "Bash":
                    check = command(args.get("command"))
                    if check:
                        pending[key] = ("check", (cwd, *check))
            elif row["type"] == "user" and b.get("type") == "tool_result":
                key = b.get("tool_use_id")
                action = pending.pop(key, None) if isinstance(key, str) else None
                if action:
                    if b.get("is_error") and re.search(
                        r"(?i)permission denied|user rejected|not allowed|cancelled|interrupted",
                        str(b.get("content", ""))[:250],
                    ):
                        continue
                    yield (*action, not b.get("is_error"))


def patch_results(output, requested, root, cwd):
    """Match successful Codex results to the paths in their own patch request."""
    if not isinstance(output, str):
        return set()
    if output.lstrip().startswith("{"):
        try:
            wrapper = json.loads(output)
        except ValueError:
            return set()
        if not isinstance(wrapper, dict) or not isinstance(
            wrapper.get("metadata"), dict
        ):
            return set()
        code = wrapper["metadata"].get("exit_code")
        output = wrapper.get("output")
        if type(code) is not int or code != 0 or not isinstance(output, str):
            return set()
    lines = output.splitlines()
    if not lines:
        return set()
    if lines[0].rstrip(".") == "Successfully applied patch":
        return requested
    if lines[0] != "Success. Updated the following files:":
        return set()
    changed = {
        relative(root, cwd, line[2:])
        for line in lines[1:]
        if line.startswith(("A ", "M "))
    }
    return requested.intersection(changed)


def codex(stream, root):
    """Require an explicit checkout workdir and a terminal exit code."""
    pending = {}
    active = False
    # codex_files requires an exact match on the thread's initial cwd.
    folder = root
    for row in records(stream):
        event = row.get("payload")
        if not row:
            active = False
            pending.clear()
            yield None
        if not isinstance(event, dict):
            continue
        if row.get("type") in ("session_meta", "turn_context") and "cwd" in event:
            folder = recorded_path(None, event["cwd"])
            if not folder or not Path(folder).is_relative_to(root):
                folder = None
        if row.get("type") == "event_msg" and event.get("type") == "user_message":
            active = "<private" not in str(event.get("message", "")).lower()
            pending.clear()
            yield None
        if not active or row.get("type") != "response_item":
            continue
        key = event.get("call_id")
        if not isinstance(key, str):
            continue
        if (
            event.get("type") == "custom_tool_call"
            and event.get("name") == "apply_patch"
        ):
            patch = event.get("input")
            if isinstance(patch, str) and folder:
                paths = {
                    relative(root, folder, p)
                    for p in re.findall(
                        r"(?m)^\*\*\* (?:(?:Update|Add) File|Move to): (.+)$", patch
                    )
                }
                pending[key] = ("patch", paths - {None}, folder)
        if event.get("type") == "custom_tool_call_output" and key in pending:
            action = pending.pop(key)
            if action[0] == "patch":
                for p in sorted(
                    patch_results(event.get("output"), action[1], root, action[2])
                ):
                    yield "edit", p, True
        if event.get("type") == "function_call" and event.get("name") == "exec_command":
            try:
                args = json.loads(event.get("arguments") or "{}")
            except (ValueError, TypeError):
                continue
            if not isinstance(args, dict):
                continue
            cwd = args.get("workdir")
            if not isinstance(cwd, str) or not Path(
                os.path.normpath(cwd)
            ).is_relative_to(root):
                continue
            check = command(args.get("cmd"))
            if check:
                pending[key] = (cwd, *check)
        if event.get("type") == "function_call_output" and key in pending:
            action = pending.pop(key)
            output = event.get("output")
            status = (
                re.search(
                    r"(?m)^Process exited with code (\d+)\s*$",
                    output[:400].split("Output:", 1)[0],
                )
                if isinstance(output, str)
                else None
            )
            if status and len(action) == 3 and action[0] != "patch":
                yield "check", action, status[1] == "0"


def outcomes(events, root, paths):
    """A failure stays counted if the exact command later passes in the same turn."""
    edited = set()
    failed = {}
    facts = {}
    for event in events:
        if event is None:
            edited.clear()
            failed.clear()
            continue
        kind, value, ok = event
        if kind == "edit":
            if ok and value in paths:
                edited.add(value)
                for (_, label, _), involved in failed.items():
                    if not involved:
                        involved.add(value)
                        facts[value, label] = "fail"
            continue
        cwd, label, argv = value
        direct = {relative(root, cwd, x) for x in argv[1:]} & paths
        relevant = direct or edited
        if not ok:
            failed[value] = set(relevant)
        for path in relevant | failed.get(value, set()):
            key = path, label
            prev = facts.get(key, "pass")
            if not ok:
                facts[key] = "fail"
            elif path in failed.get(value, set()):
                facts[key] = "recovered"
            else:
                facts[key] = prev
        if ok:
            failed.pop(value, None)
    return facts


def session_key(sid):
    return hashlib.sha256(sid.encode()).hexdigest()


def source_stamp(path, parser, paths):
    if path.resolve() != path or not path.is_file() or path.stat().st_nlink != 1:
        return None
    st = path.stat()
    raw = (
        "local-checks-v2",
        parser.__name__,
        str(path),
        st.st_dev,
        st.st_ino,
        st.st_size,
        st.st_mtime_ns,
        st.st_ctime_ns,
        paths,
    )
    return hashlib.sha256(repr(raw).encode()).hexdigest()


def reconcile(c, selected, base, linked=(), *, active=lambda: True):
    """Only parse changed transcripts. A file deletion or scope change withdraws its evidence."""
    prior = {
        (root, sid): stamp
        for root, sid, stamp in c.execute(
            "select root,session,stamp from check_sources"
        )
    }
    removed = set(prior) | set(
        c.execute("select distinct root,session from session_checks")
    )
    rows = set()
    changed = []
    duplicates = set()
    for root in sorted(selected):
        paths = {
            p for (p,) in c.execute("select path from files where root=?", (root,))
        }
        token = hashlib.sha256(json.dumps(sorted(paths)).encode()).hexdigest()
        folder = base / re.sub("[^a-zA-Z0-9]", "-", root)
        sources = (
            []
            if folder.is_symlink() or base.is_symlink()
            else [(p, p.stem, claude) for p in folder.glob("*.jsonl")]
        )
        sources.extend((p, sid, codex) for r, p, sid in linked if r == root)
        seen = set()
        for p, sid, parser in sources:
            key = (root, session_key(sid))
            if key in seen:
                duplicates.add(key)
                continue
            seen.add(key)
            try:
                stamp = source_stamp(p, parser, token)
                if not stamp:
                    continue
                if prior.get(key) == stamp:
                    removed.discard(key)
                    continue
                with p.open("rb") as stream:
                    facts = outcomes(parser(stream, root), root, paths)
                if source_stamp(p, parser, token) != stamp:
                    continue
            except (OSError, ValueError, RuntimeError):
                continue
            changed.append((*key, stamp))
            rows.update(
                (*key, path, label, status) for (path, label), status in facts.items()
            )
    if not active():
        return
    with c:
        for table in ("session_checks", "check_sources"):
            c.executemany(
                f"delete from {table} where root=? and session=?", removed | duplicates
            )
        c.executemany(
            "insert into check_sources values(?,?,?)",
            (r for r in changed if r[:2] not in duplicates),
        )
        c.executemany(
            "insert or ignore into session_checks values(?,?,?,?,?)",
            (r for r in sorted(rows) if r[:2] not in duplicates),
        )
    return {
        "refreshed": len(changed),
        "withdrawn_or_replaced": len(removed | duplicates),
    }


def guidance(c, root, path, session):
    """A process result can support a validation choice. It cannot prove task success."""
    if not session:
        return
    row = c.execute(
        """
        select label,count(*) as n,sum(status='pass'),sum(status='recovered'),sum(status='fail')
        from session_checks join check_sources using(root,session)
        where root=? and path=? and session<>? group by label
        having n>=2 order by sum(status='recovered') desc,n desc,label limit 1
        """,
        (root, path, session_key(session)),
    ).fetchone()
    if row:
        label, n, clean, recovered, failed = row
        return {
            "path": path,
            "check": label,
            "sessions": n,
            "passed": clean,
            "failed then passed": recovered,
            "failure recorded": failed,
        }


def codex_files(selected, home):
    """Only enroll threads explicitly started in a selected checkout."""
    state = home / "state_5.sqlite"
    if not state.is_file() or state.is_symlink():
        return []
    results = []
    try:
        with closing(
            sqlite3.connect(
                state.resolve().as_uri() + "?mode=ro", uri=True, timeout=0.1
            )
        ) as db:
            for root in selected:
                for sid, raw in db.execute(
                    "select id,rollout_path from threads where cwd=?", (root,)
                ):
                    if not isinstance(raw, str) or not isinstance(sid, str):
                        continue
                    path = Path(raw)
                    if (
                        path.is_absolute()
                        and path.resolve() == path
                        and path.is_relative_to(home / "sessions")
                        and path.suffix == ".jsonl"
                    ):
                        results.append((root, path, sid))
    except (OSError, sqlite3.Error):
        return []
    return results


def attempts_for(c, root, paths, session):

    attempts = []
    current = session_key(session) if isinstance(session, str) else None
    for path in paths:
        for sid, label, status in c.execute(
            "select session,label,status from session_checks where root=? and path=?",
            (root, path),
        ):
            if sid != current:
                attempts.append((sid, sid, {label: status == "pass"}))
        for key, sid, raw in c.execute(
            "select task,session,checks from lesson_checks where root=? and path=?",
            (root, path),
        ):
            if sid != session:
                attempts.append((key, session_key(sid), json.loads(raw)))
    return attempts


def matched(c, root, paths, session, task, *, selective_query=None):
    from extraction import prompt, reminders

    attempts = attempts_for(c, root, paths, session)
    current = session_key(session) if isinstance(session, str) else None
    if selective_query is not None:
        from extraction import selective_prompt

        return selective_prompt(attempts, selective_query, task, current)
    return prompt(reminders(attempts, task, current))


def summary(c, root):
    return [
        {
            "path": path,
            "check": check,
            "sessions": n,
            "failures": failures,
            "recovered": recovered,
        }
        for path, check, n, failures, recovered in c.execute(
            """
            select path,label,count(*),sum(status!='pass'),sum(status='recovered')
            from session_checks where root=? group by path,label order by 4 desc,1,2""",
            (root,),
        )
    ]
