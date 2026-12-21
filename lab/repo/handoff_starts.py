"""Optional, silent start receipts for the separate ten-start rehearsal.

A receipt is local metadata for reconstructing a base revision. It never
supplies memory, reads a transcript, starts inference or enrolls a task.
"""

import argparse
import hashlib
import hmac
import json
import os
import re
import secrets
import shutil
import sqlite3
import stat
import subprocess
import sys
import time
from contextlib import closing
from pathlib import Path

if __name__ == "__main__":
    # A reviewed copy runs with python -I -B, alongside its own scope module.
    sys.path.insert(0, str(Path(__file__).resolve().parent))

from scope import data_directory, denied, exclusions, recall_paused, recorded_path

BASE = Path.home() / ".claude-mem-lab" / "handoff-starts"
CLIENTS = ("claude", "codex")
LIMIT = 10
DURATION = 14 * 86400000
MAX_TARGETS = 8
SECONDS = 0.8
OID = re.compile(rb"(?:[0-9a-f]{40}|[0-9a-f]{64})")
LEDGER = "receipts.sqlite"


def now():
    return time.time_ns() // 1_000_000


def identity(value):
    """Consent follows a specific real checkout, never a replacement at that path."""
    if recorded_path(None, value) != value or not value:
        raise ValueError("Expected an absolute checkout")
    root = Path(value)
    marker = root / ".git"
    if (
        root == Path.home()
        or root.resolve(strict=True) != root
        or marker.is_symlink()
        or denied(root, exclusions())
    ):
        raise ValueError("Expected a permitted checkout")
    folder, git = root.stat(), marker.stat()
    if not stat.S_ISDIR(folder.st_mode) or not (
        stat.S_ISDIR(git.st_mode) or stat.S_ISREG(git.st_mode)
    ):
        raise ValueError("Missing Git checkout")
    stamp = [value, folder.st_dev, folder.st_ino, git.st_dev, git.st_ino]
    if stat.S_ISREG(git.st_mode):
        # A linked checkout can be redirected by rewriting its pointer in place.
        if not 0 < git.st_size <= 4096:
            raise ValueError("Invalid worktree marker")
        stamp.append(hashlib.sha256(marker.read_bytes()).hexdigest())
    return stamp


def same(saved):
    try:
        return identity(saved[0]) == saved
    except (OSError, RuntimeError, ValueError):
        return False


def private(path, folder=False):
    meta = path.stat()
    return (
        path.resolve(strict=True) == path
        and meta.st_uid == os.getuid()
        and not (meta.st_mode & 0o077)
        and (
            stat.S_ISDIR(meta.st_mode)
            if folder
            else stat.S_ISREG(meta.st_mode) and meta.st_nlink == 1
        )
    )


def prepare(base, workspace, targets):
    if (
        recall_paused()
        or not 1 <= len(targets) <= MAX_TARGETS
        or len(set(targets)) != len(targets)
    ):
        raise ValueError("Review one workspace and up to eight different checkouts")
    paths = [identity(p) for p in [workspace, *targets]]
    if base.exists() or base.resolve() != base:
        raise ValueError("Choose a new private study directory")
    base.mkdir(parents=True, mode=0o700)
    if not private(base, True):
        raise ValueError("Private study directory required")
    for file in (Path(__file__), Path(__file__).with_name("scope.py")):
        shutil.copyfile(file, base / file.name)
        (base / file.name).chmod(0o600)
    db = base / LEDGER
    db.touch(mode=0o600, exist_ok=False)
    with closing(sqlite3.connect(db)) as c, c:
        c.execute(
            "create table starts(id text primary key, client text, origin integer, started integer, captured integer, revisions text)"
        )
    plan = {
        "paths": paths,
        "source": str(data_directory()),
        "salt": secrets.token_hex(32),
    }
    dest = base / "selection.json"
    dest.touch(mode=0o600, exist_ok=False)
    dest.write_text(json.dumps(plan))


def selection(base):
    file = base / "selection.json"
    if not private(base, True) or not private(file) or not private(base / LEDGER):
        raise ValueError("Study files must be private")
    data = file.read_bytes()
    plan = json.loads(data)
    if (
        recall_paused()
        or plan["source"] != str(data_directory())
        or not 2 <= len(plan["paths"]) <= MAX_TARGETS + 1
    ):
        raise ValueError("Study unavailable")
    return plan, hashlib.sha256(data).hexdigest()


def enable(base):
    plan, version = selection(base)
    if not all(same(p) for p in plan["paths"]):
        raise ValueError("Selection changed")
    file = base / "enabled.json"
    file.touch(mode=0o600, exist_ok=False)
    file.write_text(json.dumps({"version": version, "until": now() + DURATION}))


def active(base):
    flag = base / "enabled.json"
    if not flag.is_file() or not private(flag):
        return
    plan, version = selection(base)
    data = json.loads(flag.read_bytes())
    if data["version"] == version and now() < data["until"]:
        return plan


def root_index(plan, cwd):
    path = recorded_path(None, cwd)
    if not path or denied(path, exclusions()):
        return
    here = Path(path)
    if here.resolve(strict=True) != here or not here.is_dir():
        return
    # Stop at the first stored or existing boundary, even after deletion.
    for folder in (here, *here.parents):
        for i, saved in enumerate(plan["paths"]):
            if str(folder) == saved[0]:
                if i == 0 and folder != here:
                    return
                return i if same(saved) else None
        if os.path.lexists(folder / ".git"):
            return


def git(root, deadline, *args):
    remaining = min(0.22, deadline - time.monotonic())
    if remaining <= 0:
        return
    try:
        return subprocess.check_output(
            [
                "git",
                "--no-optional-locks",
                "-c",
                "core.fsmonitor=false",
                "-c",
                "core.hooksPath=/dev/null",
                "-C",
                root,
                *args,
            ],
            env={
                "PATH": os.defpath,
                "HOME": str(Path.home()),
                "GIT_NO_LAZY_FETCH": "1",
                "GIT_ALLOW_PROTOCOL": "",
                "GIT_TERMINAL_PROMPT": "0",
                "GIT_NO_REPLACE_OBJECTS": "1",
                "LC_ALL": "C",
            },
            stdin=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=remaining,
        )
    except (OSError, subprocess.SubprocessError):
        return


def baseline(saved, deadline):
    """A clean Git report is necessary but cannot certify the entire environment."""
    if not same(saved):
        return
    raw = git(
        saved[0],
        deadline,
        "status",
        "--porcelain=v2",
        "-z",
        "--branch",
        "--no-ahead-behind",
        "--no-renames",
        "--untracked-files=normal",
        "--ignore-submodules=none",
    )
    if not raw or not raw.endswith(b"\0"):
        return
    lines = raw[:-1].split(b"\0")
    if any(not line.startswith(b"# ") for line in lines):
        return
    heads = [line[13:] for line in lines if line.startswith(b"# branch.oid ")]
    if len(heads) != 1 or not OID.fullmatch(heads[0]):
        return
    current = git(saved[0], deadline, "rev-parse", "--verify", "HEAD^{commit}")
    if current == heads[0] + b"\n" and same(saved):
        return heads[0].decode("ascii")


def snapshot(plan, origin):
    deadline = time.monotonic() + SECONDS
    return [
        baseline(p, deadline) if origin in (0, i) else None
        for i, p in enumerate(plan["paths"][1:], 1)
    ]


def key(plan, client, sid):
    return hmac.digest(
        bytes.fromhex(plan["salt"]), (client + "\0" + sid).encode(), "sha256"
    ).hex()


def record(base, client, event):
    if (
        client not in CLIENTS
        or not isinstance(event, dict)
        or event.get("hook_event_name") != "SessionStart"
        or event.get("source") != "startup"
        or event.get("agent_id")
        or event.get("review_only")
        or event.get("tool_target_is_remote")
        or client == "claude"
        and os.environ.get("CLAUDE_CODE_ENTRYPOINT") != "cli"
    ):
        return
    sid = event.get("session_id")
    if not isinstance(sid, str) or not re.fullmatch("[a-zA-Z0-9_-]{1,128}", sid):
        return
    start = now()
    plan = active(base)
    if not plan:
        return
    origin = root_index(plan, event.get("cwd"))
    if origin is None:
        return
    ticket = key(plan, client, sid)
    with (
        closing(
            sqlite3.connect(
                (base / LEDGER).as_uri() + "?mode=rw", uri=True, timeout=0.02
            )
        ) as c,
        c,
    ):
        c.execute("begin immediate")
        if (
            c.execute("select 1 from starts where id=?", (ticket,)).fetchone()
            or c.execute("select count(*)from starts").fetchone()[0] >= LIMIT
        ):
            return
        revisions = snapshot(plan, origin)
        if active(base) != plan or root_index(plan, event.get("cwd")) != origin:
            return
        for i, version in enumerate(revisions):
            if version and not same(plan["paths"][i + 1]):
                return
        c.execute(
            "insert into starts values(?,?,?,?,?,?)",
            (ticket, client, origin, start, now(), json.dumps(revisions)),
        )


def report(base):
    plan, _ = selection(base)
    stats = {client: {"starts": 0, "with_clean_candidate": 0} for client in CLIENTS}
    checks = [same(p) for p in plan["paths"]]
    with closing(sqlite3.connect((base / LEDGER).as_uri() + "?mode=ro", uri=True)) as c:
        for client, origin, raw in c.execute(
            "select client,origin,revisions from starts"
        ):
            if not checks[origin]:
                continue
            stats[client]["starts"] += 1
            stats[client]["with_clean_candidate"] += int(
                any(v and ok for v, ok in zip(json.loads(raw), checks[1:]))
            )
        count = c.execute("select count(*) from starts").fetchone()[0]
    return {
        "enabled": bool(active(base)) and count < LIMIT,
        "remaining_starts": LIMIT - count,
        "available_targets": sum(checks[1:]),
        "clients": stats,
        "note": "Local enablement does not establish host trust. A start may have no corresponding task.",
    }


def main():
    os.umask(0o077)
    p = argparse.ArgumentParser(description=__doc__)
    commands = p.add_subparsers(dest="action", required=True)
    init = commands.add_parser("prepare")
    init.add_argument("workspace")
    init.add_argument("targets", nargs="+")
    for name in ("enable", "disable", "status", "check"):
        commands.add_parser(name)
    hook = commands.add_parser("hook")
    hook.add_argument("client", choices=CLIENTS)
    args = p.parse_args()
    if args.action == "hook":
        try:
            if (BASE / "enabled.json").is_file():
                raw = sys.stdin.buffer.read(65537)
                if len(raw) <= 65536:
                    record(BASE, args.client, json.loads(raw))
        except (
            AttributeError,
            IndexError,
            KeyError,
            OSError,
            RuntimeError,
            TypeError,
            ValueError,
            sqlite3.Error,
        ):
            # Do not expose the payload or affect a live session on failure.
            return
        return
    try:
        if args.action == "prepare":
            prepare(BASE, args.workspace, args.targets)
        elif args.action == "disable":
            if not private(BASE, True):
                raise ValueError("Expected a private directory")
            (BASE / "enabled.json").unlink(missing_ok=True)
            return
        elif args.action == "enable":
            enable(BASE)
        elif args.action == "check":
            plan, _ = selection(BASE)
            start = time.monotonic()
            revisions = snapshot(plan, 0)
            print(
                json.dumps(
                    {
                        "targets": len(revisions),
                        "clean": sum(map(bool, revisions)),
                        "elapsed_ms": round(1000 * (time.monotonic() - start)),
                    }
                )
            )
            return
        print(json.dumps(report(BASE), indent=2))
    except (KeyError, TypeError, OSError, RuntimeError, ValueError, sqlite3.Error):
        p.error(
            "Check private study files, selected checkout roots and recall settings."
        )


if __name__ == "__main__":
    main()
