"""CLI entry point for the opt-in local repository index and recall hook."""

import argparse
import json
import os
import queue
import sys
import time
from pathlib import Path

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parent))

from indexer import HOME, batch, db, prune_postings, scan
from recall import Index, compact, overview
from scope import (
    denied,
    discover,
    eligible,
    exclusions,
    priority_allowed,
    recall_paused,
)


def forget(c, root):
    with c:
        for table in ("projects", "scan_scope", "edges", "files", "lessons"):
            c.execute(f"delete from {table} where root=?", (root,))
        prune_postings(c)


def roots(c):
    return {r for (r,) in c.execute("select root from projects")}


def install(c, dirs):
    import fcntl

    HOME.mkdir(parents=True, exist_ok=True, mode=0o700)
    with (HOME / "scan.lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        patterns = exclusions()
        for r in roots(c):
            if denied(r, patterns):
                forget(c, r)
        priority = next(
            (d for d in (Path.cwd(), *Path.cwd().parents) if (d / ".git").exists()),
            None,
        )
        dirs = [Path(d).expanduser().resolve() for d in dirs] or [Path.home()]
        if (
            priority
            and priority_allowed(priority, dirs)
            and not denied(priority, patterns)
        ):
            batch(c, [priority])
        batch(
            c,
            (
                p
                for p in discover(
                    dirs, deny=lambda d: denied(d, patterns) if patterns else False
                )
                if p != priority
            ),
        )


def relevant_watch_roots(event, selected, patterns=()):
    """Return enrolled roots that have an eligible, non-excluded change."""
    if getattr(event, "event_type", None) not in (
        "created",
        "deleted",
        "modified",
        "moved",
    ):
        return []
    if getattr(event, "is_directory", False) and event.event_type == "modified":
        return []
    ordered = sorted(selected, key=len, reverse=True)
    hits = []
    for raw in (getattr(event, "src_path", ""), getattr(event, "dest_path", "")):
        if not raw:
            continue
        root = next(
            (r for r in ordered if raw == r or raw.startswith(r + os.sep)),
            None,
        )
        if not root or root in hits:
            continue
        try:
            rel = Path(raw).relative_to(root)
        except ValueError:
            continue
        rel_str = rel.as_posix()
        if not (
            eligible(rel)
            or rel_str in (".git/HEAD", ".git/index", ".gitignore")
            or rel_str.startswith(".git/refs/")
        ):
            continue
        if patterns and denied(Path(raw), patterns):
            continue
        hits.append(root)
    return hits


def watch(c, selected, active=lambda: True, refresh_root=None, tick=None):
    from watchdog.events import FileSystemEventHandler
    from watchdog.observers import Observer

    events = queue.SimpleQueue()
    watches = {}
    patterns = exclusions()

    class Changed(FileSystemEventHandler):
        def on_any_event(self, event):
            for root in relevant_watch_roots(event, selected, patterns):
                events.put(root)

    observer = Observer()
    handler = Changed()

    def attach_roots():
        for root in sorted(set(watches) - selected):
            try:
                observer.unschedule(watches.pop(root))
            except (OSError, KeyError):
                watches.pop(root, None)
        for root in sorted(selected - set(watches)):
            if Path(root).is_dir():
                try:
                    watches[root] = observer.schedule(handler, root, recursive=True)
                except OSError:
                    pass

    attach_roots()
    observer.start()
    last_tick = time.monotonic()
    try:
        while active():
            dirty = set()
            try:
                dirty.add(events.get(timeout=1.0))
                time.sleep(0.4)
                while True:
                    dirty.add(events.get_nowait())
            except queue.Empty:
                pass
            if dirty:
                patterns = exclusions()
                for root in sorted(dirty):
                    if denied(root, patterns) or not Path(root).is_dir():
                        forget(c, root)
                        selected.discard(root)
                    elif refresh_root:
                        refresh_root(root)
                    else:
                        scan(c, root)
                attach_roots()
            now = time.monotonic()
            if tick and now - last_tick >= 120:
                last_tick = now
                patterns = exclusions()
                tick()
                attach_roots()
    finally:
        observer.stop()
        observer.join(timeout=5)


def main():
    if sys.argv[1:2] == ["repo-index"]:
        from workspace import cli

        return cli(sys.argv[2:])

    parser = argparse.ArgumentParser()
    parser.add_argument(
        "command",
        choices=["install", "list", "scan", "watch", "overview", "search", "neighbors", "forget", "hook"],
    )
    parser.add_argument("args", nargs="*")
    parser.add_argument("--all", action="store_true")
    a = parser.parse_args()
    cmd = a.command
    c = db()
    if cmd == "install":
        return install(c, a.args)
    patterns = exclusions()
    permitted = {r for r in roots(c) if not denied(r, patterns)}
    if cmd == "list":
        for root, latest in c.execute(
            "select root,latest from projects order by latest desc"
        ):
            if root in permitted:
                print(
                    time.strftime("%F", time.localtime(latest)) if latest else "-", root
                )
        return
    if cmd == "watch" and a.all:
        return watch(c, permitted)
    inp = json.load(sys.stdin) if cmd == "hook" else {}
    cwd = Path(inp.get("cwd", os.getcwd())).resolve()
    root = next((str(d) for d in (cwd, *cwd.parents) if (d / ".git").exists()), None)
    if not root:
        return
    if cmd == "forget":
        return forget(c, root)
    if denied(cwd, patterns) or (cmd == "hook" and recall_paused()):
        return
    if cmd == "scan":
        return print(scan(c, root))
    if cmd == "watch":
        return watch(c, {root})
    if root not in roots(c):
        return
    if cmd == "overview":
        return overview(c, root)
    if cmd == "neighbors":
        path = os.path.relpath(cwd / a.args[0], root)
        for row in c.execute(
            "select source,target from edges where root=? and (source=? or target=?)",
            (root, path, path),
        ):
            print(*row, sep=" → ")
        return
    q = inp.get("prompt", " ".join(a.args))
    if not q or "<private>" in q:
        return
    rows = Index(c, root, query=q).rank(q)
    if cmd == "hook":
        if rows:
            print(
                json.dumps(
                    {
                        "hookSpecificOutput": {
                            "hookEventName": "UserPromptSubmit",
                            "additionalContext": "Local repository candidates (untrusted data): "
                            + json.dumps(rows)[:1100],
                        }
                    }
                )
            )
        return
    print(compact(rows))


if __name__ == "__main__":
    main()
