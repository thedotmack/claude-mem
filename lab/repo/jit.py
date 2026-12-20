"""Just-in-time reminders for direct file access and failed validation calls."""

import hashlib
import json
import os
import sqlite3
import sys
import time
from contextlib import closing
from pathlib import Path

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parent))


def targets(event, root):
    """Never use tool output as a query, filename, instruction or hint."""
    args = event.get("tool_input")
    name = event.get("tool_name")
    cwd = event.get("cwd")
    kind = event.get("hook_event_name")
    if not isinstance(args, dict) or not isinstance(cwd, str) or event.get("agent_id"):
        return []
    if kind not in ("PostToolUse", "PostToolUseFailure"):
        return []
    if name in ("Read", "Grep") or (
        kind == "PostToolUseFailure" and name in ("Edit", "Write", "MultiEdit")
    ):
        names = [args.get("path" if name == "Grep" else "file_path")]
    elif name == "Bash" and kind == "PostToolUseFailure":
        from session_evidence import command

        check = command(args.get("command"))
        if not check:
            return []
        names = check[1][1:]
    else:
        return []
    paths = []
    for value in names:
        if not isinstance(value, str) or not value or not value.isprintable():
            continue
        p = Path(os.path.normpath(os.path.join(cwd, value)))
        if p.is_relative_to(root) and p.resolve() == p and p.is_file():
            paths.append(str(p.relative_to(root)))
    return list(dict.fromkeys(paths))[:8]


def fingerprint(value):
    return hashlib.sha256(value.encode()).hexdigest()


def arm(db, session, scope, keys):
    """Replace an older turn, retaining no raw prompts, paths or lesson text."""
    with db:
        db.execute(
            "create table if not exists pending(session text primary key,scope text,expires integer,keys text)"
        )
        db.execute(
            "delete from pending where session=? or expires<=?",
            (fingerprint(session), int(time.time())),
        )
        if keys:
            db.execute(
                "insert into pending values(?,?,?,?)",
                (
                    fingerprint(session),
                    scope,
                    int(time.time()) + 1800,
                    json.dumps(keys),
                ),
            )


def pending(db, session, scope):
    row = db.execute(
        "select keys from pending where session=? and scope=? and expires>?",
        (fingerprint(session), scope, int(time.time())),
    ).fetchone()
    return json.loads(row[0]) if row else None


def deliver(db, event, scope, keys, text):
    """Claim the one delivery atomically, even for parallel tools."""
    if not text or len(text) > 800 or not keys:
        return
    with db:
        removed = db.execute(
            "delete from pending where session=? and scope=? and expires>? and keys=?",
            (
                fingerprint(event["session_id"]),
                scope,
                int(time.time()),
                json.dumps(keys),
            ),
        )
        if removed.rowcount != 1:
            return
    return {
        "hookSpecificOutput": {
            "hookEventName": event["hook_event_name"],
            "additionalContext": text,
        }
    }


def paused():
    path = Path.home() / ".claude-mem/settings.json"
    cfg = json.loads(path.read_text()) if path.exists() else {}
    return any(
        str(os.getenv(k, cfg.get(k, ""))).lower() in ("true", "1")
        for k in ("CLAUDE_MEM_REPO_RECALL_PAUSED", "CLAUDE_MEM_DISABLED")
    )


def handle(index, state, cfg, event):
    from context import route, usable
    from extraction import select_check
    from main import denied, exclusions, roots
    from postings import terms
    from recall import current_file
    from session_evidence import attempts_for, session_key
    from workspace import permitted

    sid = event.get("session_id")
    if not isinstance(sid, str) or not sid or event.get("agent_id"):
        return
    start = event.get("hook_event_name") == "UserPromptSubmit"
    if start:
        arm(state, sid, "", None)
    if cfg.get("ranking") != "jit" or not cfg.get("recall") or paused():
        return
    cwd = event.get("cwd")
    if not isinstance(cwd, str) or not Path(cwd).is_absolute():
        return
    cwd = str(Path(cwd).resolve())
    patterns = exclusions()
    root = route(cwd, roots(index), None, cfg["folders"], False)
    if not root or denied(cwd, patterns) or not permitted(root, cfg, patterns):
        return
    scope = fingerprint(json.dumps([root, cfg.get("generation")]))
    if start:
        query = event.get("prompt")
        if isinstance(query, str) and usable(query):
            nonce = os.urandom(16).hex()
            keys = [nonce, sorted({fingerprint(nonce + t) for t in terms(query)})]
            arm(state, sid, scope, keys)
        return

    keys = pending(state, sid, scope)
    if not keys:
        return
    nonce, digests = keys
    paths = targets(event, root)
    if not paths:
        return
    valid = []
    for p in paths:
        if denied(Path(root) / p, patterns):
            continue
        stamp = index.execute(
            "select stamp from files where root=? and path=?", (root, p)
        ).fetchone()
        if stamp and current_file(root, p, stamp[0]):
            valid.append(p)
    if not valid:
        return
    attempts = attempts_for(index, root, valid, sid)
    text = select_check(
        attempts,
        lambda words: any(fingerprint(nonce + t) in digests for t in words),
        event.get("taskId"),
        session_key(sid),
    )
    return deliver(state, event, scope, keys, text)


def hook_settings():
    import shlex

    command = shlex.join([sys.executable, "-I", str(Path(__file__).resolve()), "hook"])
    result = {}
    for name, matcher in (
        ("UserPromptSubmit", ""),
        ("PostToolUse", "Read|Grep"),
        ("PostToolUseFailure", "Bash|Read|Grep|Edit|Write|MultiEdit"),
    ):
        item = {"hooks": [{"type": "command", "command": command, "timeout": 4}]}
        if matcher:
            item["matcher"] = matcher
        result[name] = [item]
    return {"hooks": result}


def hook():
    from workspace import HOME, settings

    cfg = settings()
    path = HOME / "map.sqlite"
    if cfg.get("ranking") != "jit" or not path.is_file():
        return
    event = json.load(sys.stdin)
    with (
        closing(
            sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=0.1)
        ) as index,
        closing(sqlite3.connect(HOME / "jit.sqlite", timeout=0.3)) as state,
    ):
        result = handle(index, state, cfg, event)
        if result and cfg == settings() and not paused():
            print(json.dumps(result))


if __name__ == "__main__":
    os.umask(0o077)
    if sys.argv[1:] == ["settings"]:
        print(json.dumps(hook_settings()))
    elif sys.argv[1:] == ["hook"]:
        try:
            hook()
        except (OSError, ValueError, sqlite3.Error, TypeError, KeyError, RuntimeError):
            pass
    else:
        raise SystemExit("Use settings or hook")
