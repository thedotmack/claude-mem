import argparse, os, json, sys, time, queue, fnmatch, subprocess
from pathlib import Path
if __name__=="__main__":
    sys.path.insert(0,str(Path(__file__).resolve().parent))
from indexer import HOME, db, scan, batch
from scope import discover, eligible
from signals import skill_graph, locate, profile, memory, attach, refresh
from recall import Index, compact, overview, terms


def exclusions():
    cfg = Path.home() / ".claude-mem/settings.json"
    settings = json.loads(cfg.read_text()) if cfg.exists() else {}
    patterns = os.getenv(
        "CLAUDE_MEM_EXCLUDED_PROJECTS", settings.get("CLAUDE_MEM_EXCLUDED_PROJECTS", "")
    )
    return [
        os.path.expanduser(x.strip()).removesuffix("/**").rstrip("/")
        for x in patterns.split(",")
        if x.strip()
    ]


def denied(root, patterns):
    return any(
        fnmatch.fnmatch(str(p).lower(), pat.lower())
        or fnmatch.fnmatch(p.name.lower(), pat.lower())
        for p in (Path(root), *Path(root).parents)
        for pat in patterns
    )


def forget(c, r):
    with c:
        for table in (
            "projects",
            "edges",
            "files",
            "events",
            "memories",
            "experience",
            "decisions",
            "lessons",
            "lesson_history",
            "lesson_checks",
            "session_checks",
            "check_sources",
            "architecture",
            "episodes",
            "episode_paths",
            "episode_terms",
            "history_head",
            "together",
        ):
            c.execute(f"delete from {table} where root=?", (r,))
        c.execute("delete from names where path not in (select path from files)")
        c.execute("delete from pathterms where ident not in (select rowid from names)")
        c.execute(
            "delete from facts where digest not in (select digest from files where digest is not null)"
        )

        c.execute("delete from symterms where ident not in (select rowid from facts)")


def roots(c):
    return {r for (r,) in c.execute("select root from projects")}


def install(c, dirs, signals):
    import fcntl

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
            and any(priority.is_relative_to(d) for d in dirs)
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
        if signals:
            refresh(c, roots(c), Path.home() / ".claude/projects")
            attach(c, memory(), roots(c))


def watch(c, selected, active=lambda: True, renew=False, refresh_root=None, tick=None):
    from watchdog.events import FileSystemEventHandler
    from watchdog.observers import Observer

    events = queue.SimpleQueue()

    class Changed(FileSystemEventHandler):
        def on_any_event(self, e):
            if e.is_directory or e.event_type not in (
                "created",
                "deleted",
                "modified",
                "moved",
            ):
                return
            for s in (e.src_path, e.dest_path):
                if not s:
                    continue
                root = locate(s, selected)
                if not root:
                    continue
                rel = Path(s).relative_to(root)
                if (
                    eligible(rel)
                    or str(rel) in (".git/HEAD", ".git/index", ".gitignore")
                    or str(rel).startswith(".git/refs/")
                ):
                    events.put(root)

    observer = Observer()
    handler = Changed()
    for root in sorted(selected, key=len):
        if Path(root).is_dir() and not any(
            str(p) in selected for p in Path(root).parents
        ):
            observer.schedule(handler, root, recursive=True)
    observer.start()
    try:
        deadline = time.monotonic() + 1800
        pending = set() if renew else set(selected)
        check_at = time.monotonic() + 120
        while active():
            if not pending:
                try:
                    pending.add(events.get(timeout=2))
                except queue.Empty:
                    pass
            if not events.empty():
                time.sleep(0.4)
            while not events.empty():
                pending.add(events.get())
            if tick and time.monotonic() >= check_at:
                tick()
                check_at = time.monotonic() + 120
            if time.monotonic() > deadline:
                if renew:
                    return
                pending.update(selected)
                deadline = time.monotonic() + 1800
            if pending:
                r = pending.pop()
                if not denied(r, exclusions()):
                    if refresh_root:
                        refresh_root(r)
                    else:
                        batch(c, [r])
    finally:
        observer.stop()
        observer.join()


def prior_paths(c, root, q, project):
    query = " ".join(dict.fromkeys(terms(q)))[:120]
    if not query:
        return []
    script = Path(__file__).with_name("baseline.ts")
    if not script.is_file():
        return []
    payload = {
        "mode": "memory",
        "cases": [dict(project=project, q=query, end=int(time.time() * 1000))],
    }
    try:
        # Pass queries on stdin rather than exposing prompts in process listings.
        hits = json.loads(
            subprocess.check_output(
                ["bun", "--no-env-file", str(script)],
                input=json.dumps(payload).encode(),
                timeout=2,
                stderr=subprocess.DEVNULL,
            )
        )[0]
    except (subprocess.SubprocessError, OSError, ValueError):
        return []
    return list(
        dict.fromkeys(
            p
            for h in hits
            for (p,) in c.execute(
                "select path from memories where root=? and obs=? order by path",
                (root, h["id"]),
            )
        )
    )


def main():
    args = sys.argv[2:] if sys.argv[1:2] == ["deepwiki"] else sys.argv[1:]
    if args[:1]==["evidence"]:
        from profile_graph import record_command
        return record_command(HOME / "personal",args[1:])
    if args[:1] == ["preferences"]:
        from profile_graph import command

        return command(HOME / "personal", args[1:])
    if args[:1] == ["dashboard"]:
        from personal import main as dashboard

        return dashboard(args[1:])
    if sys.argv[1:2] == ["deepwiki"]:
        from workspace import cli

        return cli(sys.argv[2:])
    if sys.argv[1:2] == ["github"]:
        from gh_cli import cli

        return cli(db(), lambda name: denied(name, exclusions()))

    parser = argparse.ArgumentParser()
    parser.add_argument(
        "command",
        choices="install list scan skills watch profile overview search neighbors forget hook".split(),
    )
    parser.add_argument("args", nargs="*")
    parser.add_argument(
        "--signals",
        action="store_true",
        help="include local Claude session tool counts and observation links",
    )
    parser.add_argument("--all", action="store_true")
    parser.add_argument(
        "--memory-project", help="also rank with local Claude-Mem SessionSearch"
    )
    a = parser.parse_args()
    cmd = a.command
    c = db()
    if cmd == "install":
        return install(
            c, a.args, a.signals or os.getenv("CLAUDE_MEM_REPO_SIGNALS") == "1"
        )
    patterns = exclusions()
    permitted = {r for r in roots(c) if not denied(r, patterns)}
    if cmd == "skills":
        graph = skill_graph(c, permitted)
        if a.args:
            print(json.dumps(graph.get(a.args[0], {}), indent=2))
        else:
            for k, v in graph.items():
                print(
                    k,
                    "declared in",
                    len(v["declared"]),
                    "checkouts, invoked",
                    sum(v["invoked"].values()),
                    "times",
                )
        return
    if cmd == "list":
        for root, latest in c.execute(
            "select root,latest from projects order by latest desc"
        ):
            if root in permitted:
                print(
                    time.strftime("%F", time.localtime(latest)) if latest else "-", root
                )
        return
    if cmd == "profile" and a.all:
        return print(json.dumps(profile(c, allowed=permitted), indent=2))
    if cmd == "watch" and a.all:
        return watch(c, permitted)
    inp = json.load(sys.stdin) if cmd == "hook" else {}
    cwd = Path(inp.get("cwd", os.getcwd())).resolve()
    root = next((str(d) for d in (cwd, *cwd.parents) if (d / ".git").exists()), None)
    if not root:
        return
    if cmd == "forget":
        return forget(c, root)
    if denied(root, exclusions()):
        return
    if cmd == "scan":
        return print(scan(c, root))
    if cmd == "watch":
        return watch(c, {root})
    if root not in roots(c):
        return
    if cmd == "profile":
        return print(json.dumps(profile(c, root), indent=2))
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
    prior = prior_paths(c, root, q, a.memory_project) if a.memory_project else []
    rows = Index(c, root, query=q).rank(q, prior)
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
    for p, _ in rows:
        ids = [
            i
            for (i,) in c.execute(
                "select obs from memories where root=? and path=? order by obs desc limit 3",
                (root, p),
            )
        ]
        if ids:
            print(p, "related observation IDs", ids)


if __name__ == "__main__":
    main()
