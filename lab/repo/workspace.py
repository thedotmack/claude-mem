"""Explicitly scoped workspace enrollment, maintenance and prompt-time retrieval."""

import argparse, fcntl, json, os, re, sqlite3, subprocess, sys, time, tempfile
from contextlib import closing
from pathlib import Path
from indexer import HOME, db, scan
from scope import discover
from recall import Index
from context import candidates, payload, usable, recent_edits, route
from signals import attach, memory
from main import denied, exclusions, prior_paths, roots

CONFIG = HOME / "workspace.json"
RUN = Path(__file__).resolve().with_name("run")
STATE = HOME / "progress.json"


def save(file, data):
    with tempfile.NamedTemporaryFile(mode="w", dir=HOME, delete=False) as f:
        json.dump(data, f)
    os.replace(f.name, file)


def settings():
    return json.loads(CONFIG.read_text()) if CONFIG.exists() else {}


def permitted(root, cfg, patterns):
    p = Path(root)
    return (
        p.resolve() == p
        and (p / ".git").exists()
        and not (p / ".git").is_symlink()
        and any(p.is_relative_to(d) for d in cfg.get("folders", []))
        and not denied(root, patterns)
    )


def context(c, cfg, request):
    q = request.get("prompt", "")
    if cfg.get("ranking") == "jit":
        return ""
    if not cfg.get("recall") or not usable(q) or not request.get("cwd"):
        return ""
    cwd = Path(request["cwd"]).resolve()
    patterns = exclusions()
    if denied(cwd, patterns) or not any(cwd.is_relative_to(d) for d in cfg["folders"]):
        return ""
    indexed = roots(c)
    previous, recent = None, []
    if cfg.get("memory") and request.get("sessionId"):
        try:
            with closing(memory()) as m:
                previous, recent = recent_edits(
                    m, request["sessionId"], int(time.time() * 1000), indexed
                )
        except sqlite3.Error:
            pass
    root = route(str(cwd), indexed, previous, cfg["folders"], cfg.get("follow"))
    if not root or not permitted(root, cfg, patterns):
        return ""
    # A named lookup requires both endpoints to be in the explicitly shared set.
    peers = cfg.get("share", [])
    target = root
    label = os.path.relpath(root, cwd) if Path(root).is_relative_to(cwd) else "."
    ref = re.search(r"(?<!\S)@repo:([\w.-]+)", q)
    if ref:
        matches = [r for r in peers if Path(r).name == ref[1]]
        if root not in peers or len(matches) != 1:
            return ""
        target = matches[0]
        if target not in indexed or not permitted(target, cfg, patterns):
            return ""
        label = ref[1]
        q = (q[: ref.start()] + q[ref.end() :]).strip()
        if not usable(q):
            return ""
    if cfg.get("trial"):
        from trial import assign

        if not request.get("sessionId"):
            return ""
        with closing(sqlite3.connect(HOME / "trial.sqlite", timeout=0.05)) as ledger:
            if assign(ledger, cfg["trial"], request["sessionId"]) == "control":
                return ""
    idx = Index(c, target, query=q)
    prior = []
    ranking = cfg.get("ranking")
    if ranking and target == root and not ref:
        from transfer import local_graph, linked_activity, render

        rows = candidates(idx, q, [])
        if ranking in ("automatic", "selective"):
            from session_evidence import matched

            paths = [p for p, _ in rows if idx.valid(p)]
            return matched(
                c,
                root,
                paths,
                request.get("sessionId"),
                request.get("taskId"),
                selective_query=q if ranking == "selective" else None,
            )
        graph = behavior = None
        if (
            ranking in ("portfolio", "personal", "decisions", "lessons")
            and root in peers
        ):
            allowed = {
                peer
                for peer in peers
                if peer != root and peer in indexed and permitted(peer, cfg, patterns)
            }
            graph = local_graph(c, allowed, idx, rows)
            if ranking == "personal" and cfg.get("memory"):
                try:
                    with closing(memory()) as m:
                        behavior = linked_activity(c, m, root, rows)
                except sqlite3.Error:
                    pass
        original = render(idx, label, q, rows, graph, behavior)
        if ranking not in ("decisions", "lessons"):
            return original
        from lessons import recall

        paths = list(json.loads(original.splitlines()[1])[label]) if original else []
        options = dict(
            outcomes=ranking == "lessons",
            history=cfg.get("git_subjects", False),
            session=request.get("sessionId"),
            task=request.get("taskId"),
        )
        try:
            if cfg.get("lesson_titles") and cfg.get("memory"):
                with closing(memory()) as m:
                    return recall(idx, original, q, paths, **options, m=m)
            return recall(idx, original, q, paths, **options)
        except sqlite3.Error:
            return original
    if target == root and cfg.get("memory") and request.get("project"):
        prior = prior_paths(c, target, q, request["project"])
    matches = candidates(
        idx, q, prior, recent if previous == target and target == root else []
    )
    if cfg.get("learn") and target == root:
        from knowledge import suggest, enrich, hints

        return hints(
            label,
            enrich(
                c,
                idx,
                q,
                matches,
                suggest(
                    c,
                    root,
                    q,
                    include_memory=cfg.get("memory", False),
                    include_citations=cfg.get("citations", False),
                ),
            ),
        )
    return payload([(label, matches)])


def running():
    with (HOME / "workspace.lock").open("a") as f:
        try:
            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return True
    return False


def launch():
    if running():
        return
    subprocess.Popen(
        [str(RUN), "deepwiki", "maintain"],
        cwd=HOME,
        start_new_session=True,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )


def refresh_checkout(c, root, cfg):
    from lessons import sync_history

    result = scan(c, root, fingerprints=cfg.get("ranking") in ("decisions", "lessons"))
    if cfg.get("git_subjects"):
        sync_history(c, str(root))
    else:
        with c:
            c.execute("delete from lesson_history where root=?", (str(root),))
    return result


def cycle(c, cfg):
    patterns = exclusions()
    count = errors = files = 0
    selected = set()
    save(STATE, dict(state="discovering"))
    for p in discover(cfg["folders"], deny=lambda d: denied(d, patterns)):
        if settings() != cfg:
            return
        try:
            n, _ = refresh_checkout(c, p, cfg)
            files += n
            count += 1
            selected.add(str(p))
        except (
            OSError,
            ValueError,
            subprocess.SubprocessError,
            sqlite3.Error,
            RuntimeError,
        ):
            errors += 1
        save(STATE, dict(state="indexing", projects=count, files=files, errors=errors))
    if cfg["memory"] and settings() == cfg:
        try:
            with closing(memory()) as m:
                attach(c, m, selected)
                if cfg.get("learn"):
                    from knowledge import absorb

                    absorb(c, m, selected)
        except sqlite3.Error:
            errors += 1
    if settings() == cfg:
        if cfg.get("ranking") in ("automatic", "selective", "jit"):
            from session_evidence import codex_files, reconcile

            linked = (
                codex_files(selected, Path.home() / ".codex")
                if cfg.get("codex_checks")
                else []
            )
            reconcile(c, selected, Path.home() / ".claude/projects", linked)
        else:
            with c:
                c.execute("delete from session_checks")
    if cfg.get("citations") and settings() == cfg:
        from citations import reconcile

        reconcile(c, selected, Path.home() / ".claude/projects")
    if cfg.get("github") and settings() == cfg:
        from gh_cli import run

        try:
            run(
                "sync",
                [],
                c,
                lambda name: denied(name, exclusions()),
                active=lambda: settings() == cfg,
            )
        except Exception:
            errors += 1
    save(
        STATE,
        dict(
            state="ready",
            projects=count,
            files=files,
            errors=errors,
            checked=int(time.time()),
        ),
    )
    return selected


def maintain():
    from main import watch

    with (HOME / "workspace.lock").open("a") as lock, closing(db()) as c:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        while cfg := settings():
            selected = cycle(c, cfg)
            if cfg != settings():
                continue
            if not cfg["watch"]:
                return

            def update(root):
                try:
                    if settings() == cfg and permitted(root, cfg, exclusions()):
                        refresh_checkout(c, root, cfg)
                except (
                    OSError,
                    ValueError,
                    subprocess.SubprocessError,
                    sqlite3.Error,
                    RuntimeError,
                ):
                    save(STATE, dict(state="refresh failed", checked=int(time.time())))

            watch(
                c,
                selected,
                active=lambda: settings() == cfg,
                renew=True,
                refresh_root=update,
            )


def cli(args):
    os.umask(0o077)
    HOME.mkdir(mode=0o700, parents=True, exist_ok=True)
    p = argparse.ArgumentParser(prog="deepwiki")
    p.add_argument(
        "action",
        choices=[
            "setup",
            "report",
            "explore",
            "document",
            "related",
            "decision",
            "extracted",
            "checks",
            "lesson",
            "lessons",
            "why",
            "enable",
            "status",
            "disable",
            "maintain",
            "recall",
            "refresh",
        ],
    )
    p.add_argument("folders", nargs="*")
    p.add_argument(
        "--recall",
        action="store_true",
        help="Allow matched file paths and line numbers in agent context, including your model provider",
    )
    p.add_argument(
        "--memory", action="store_true", help="Rank with local observation links"
    )
    p.add_argument(
        "--share",
        action="append",
        default=[],
        help="Explicit checkout allowed to participate in @repo:name requests",
    )
    p.add_argument("--no-watch", action="store_true")
    p.add_argument(
        "--github",
        action="store_true",
        help="Refresh an existing reviewed GitHub selection",
    )
    p.add_argument(
        "--follow",
        action="store_true",
        help="In an enrolled parent folder, follow the last edited checkout in this session",
    )
    p.add_argument(
        "--trial",
        action="store_true",
        help="Randomly withhold context in half of enrolled sessions to measure provider tokens",
    )
    p.add_argument(
        "--learn",
        action="store_true",
        help="Use checkout-specific evidence from prior work to rank paths and show matching declarations",
    )
    p.add_argument(
        "--citations",
        action="store_true",
        help="Learn from local top-level Claude transcripts in selected checkout folders",
    )
    p.add_argument(
        "--ranking",
        choices=[
            "static",
            "portfolio",
            "personal",
            "decisions",
            "lessons",
            "automatic",
            "selective",
            "jit",
        ],
        help="Experimental local path ranking. Portfolio and personal use only shared checkouts.",
    )
    p.add_argument("--kind", choices=["decision", "success", "failure"])
    p.add_argument(
        "--prompt-safe",
        action="store_true",
        help="Allow the new lesson text to enter model prompts",
    )
    p.add_argument(
        "--git-subjects",
        action="store_true",
        help="Cache and share filtered local Git subjects in model prompts",
    )
    p.add_argument(
        "--lesson-titles",
        action="store_true",
        help="Allow matched memory titles in model prompts",
    )
    p.add_argument(
        "--codex-checks",
        action="store_true",
        help="Also extract test outcomes from Codex threads started in enrolled checkouts",
    )
    a = p.parse_intermixed_args(args)
    cfg = settings()
    if a.action in (
        "explore",
        "document",
        "decision",
        "why",
        "related",
        "extracted",
        "checks",
        "lesson",
        "lessons",
    ):
        from knowledge import document, note, timeline
        from signals import locate
        from explorer import snapshot

        if not cfg:
            p.error("Enroll folders first")
        patterns = exclusions()
        with closing(db()) as c:
            selected = {r for r in roots(c) if permitted(r, cfg, patterns)}
            if a.action == "explore":
                if not selected:
                    p.error("Wait for indexing to complete")
                return print(snapshot(c, selected))
            root = locate(os.getcwd(), selected)
            if not root or denied(os.getcwd(), patterns):
                p.error("Run inside an enrolled checkout")
            if a.action == "extracted":
                from session_evidence import summary

                return print(json.dumps(summary(c, root), indent=2))
            if a.action == "related":
                from transfer import related

                shared = selected.intersection(cfg.get("share", []))
                if root not in shared:
                    p.error("Enroll this checkout with --share first")
                return print(json.dumps(related(c, root, shared), indent=2))
            if a.action == "document":
                return print(json.dumps(document(c, root), indent=2))
            if len(a.folders) != 1:
                p.error("Supply a single indexed path")
            path = os.path.relpath(Path(a.folders[0]).resolve(), root)
            if a.action == "checks":
                from lessons import save_checks

                if not a.prompt_safe:
                    p.error(
                        "Check labels can enter model prompts. Pass --prompt-safe to approve them"
                    )
                try:
                    save_checks(c, root, path, json.load(sys.stdin))
                    return print("Recorded graded checks")
                except ValueError as e:
                    p.error(str(e))
            if a.action in ("lesson", "lessons"):
                from lessons import entries, record

                if a.action == "lessons":
                    return print(json.dumps(list(entries(c, root, path)), indent=2))
                if not a.kind:
                    p.error("Choose --kind decision, success or failure")
                try:
                    entry = json.loads(sys.stdin.read(4096))
                    return print(
                        "Recorded lesson",
                        record(c, root, path, a.kind, entry, a.prompt_safe),
                    )
                except ValueError as e:
                    p.error(str(e))
            if a.action == "why":
                return print(
                    json.dumps(
                        [r for r in timeline(c, root) if r["path"] == path], indent=2
                    )
                )
            try:
                reason = (
                    input("Decision and rationale (stored locally): ")
                    if sys.stdin.isatty()
                    else sys.stdin.read(2001)
                )
                return print("Recorded decision", note(c, root, path, reason.strip()))
            except ValueError as e:
                p.error(str(e))
    if a.action == "report":
        from trial import report

        if not cfg.get("trial"):
            p.error("Enable --trial with --recall first")
        return report(cfg["trial"])
    if a.action == "maintain":
        return maintain()
    if a.action == "disable":
        CONFIG.unlink(missing_ok=True)
        print(
            "Disabled. Existing indexes retained. Maintenance exits after its current operation."
        )
        return
    if a.action == "status":
        print(
            json.dumps(
                dict(
                    enabled=bool(cfg),
                    running=running(),
                    settings={**cfg, "trial": bool(cfg.get("trial"))} if cfg else {},
                    last_scan=json.loads(STATE.read_text()) if STATE.exists() else None,
                    bytes=sum(p.stat().st_size for p in HOME.rglob("*.sqlite")),
                ),
                indent=2,
            )
        )
        return
    if a.action == "recall":
        if not cfg:
            return
        if cfg["watch"] and not running():
            launch()
        if not cfg["recall"] or not (HOME / "map.sqlite").exists():
            return
        with closing(
            sqlite3.connect(
                (HOME / "map.sqlite").resolve().as_uri() + "?mode=ro",
                uri=True,
                timeout=0.05,
            )
        ) as c:
            text = context(c, cfg, json.load(sys.stdin))
            if text and cfg == settings():
                print(text)
        return
    if a.action == "refresh":
        if not cfg:
            p.error("Run setup first")
        save(CONFIG, dict(cfg, generation=time.time_ns()))
        launch()
        return
    if a.action == "setup":
        if (
            cfg
            and input(
                "Replace the current workspace selection and options? [y/N] "
            ).lower()
            != "y"
        ):
            return
        print(
            "Learn my workspace • Git checkouts only. Paths, symbols and import links stay in a local index."
        )
        folder = input("Folder to index (blank skips setup): ").strip()
        if not folder:
            return
        a.folders = [folder]
        a.recall = (
            input(
                "Include matched file paths and line numbers in agent prompts sent to your model provider? [y/N] "
            ).lower()
            == "y"
        )
        a.memory = (
            a.recall
            and input("Use Claude-Mem history to rank locations? [y/N] ").lower() == "y"
        )
        a.learn = (
            a.recall
            and input(
                "Learn file associations and include matching symbol names in context? [y/N] "
            ).lower()
            == "y"
        )
        a.citations = (
            a.learn
            and input(
                "Learn from local Claude transcripts where a file was read and cited? [y/N] "
            ).lower()
            == "y"
        )
        a.follow = (
            a.memory
            and input(
                "When working in this parent folder, follow the last checkout edited in the same session? [y/N] "
            ).lower()
            == "y"
        )
        a.github = (HOME / "github/grant.json").exists() and input(
            "Refresh your selected GitHub snapshots in the background? [y/N] "
        ).lower() == "y"
        a.no_watch = (
            input("Maintain the index in the background? [Y/n] ").lower() == "n"
        )
    folders = [str(Path(f).expanduser().resolve()) for f in a.folders or [os.getcwd()]]
    if any(
        not Path(d).is_dir() or d == "/" or denied(d, exclusions()) for d in folders
    ):
        p.error("Choose an existing, non-excluded workspace folder")
    cfg = dict(
        runner=str(RUN),
        learn=a.learn,
        ranking=a.ranking,
        codex_checks=a.codex_checks,
        git_subjects=a.git_subjects,
        lesson_titles=a.lesson_titles,
        citations=a.citations,
        trial=(cfg.get("trial") or os.urandom(16).hex()) if a.trial else None,
        folders=folders,
        recall=a.recall,
        memory=a.memory,
        watch=not a.no_watch,
        github=a.github,
        follow=a.follow,
        share=sorted({str(Path(d).expanduser().resolve()) for d in a.share}),
        generation=time.time_ns(),
    )
    if a.ranking == "jit" and a.trial:
        p.error("The prompt-time trial cannot measure tool-time reminders")
    if a.codex_checks and a.ranking not in ("automatic", "selective", "jit"):
        p.error("--codex-checks requires --ranking automatic, selective or jit")
    if (a.git_subjects or a.lesson_titles) and a.ranking not in (
        "decisions",
        "lessons",
    ):
        p.error("Sharing historical text requires --ranking decisions or lessons")
    if a.lesson_titles and not a.memory:
        p.error("--lesson-titles requires --memory")
    if a.ranking and (not a.recall or a.learn or a.follow):
        p.error("--ranking requires --recall and replaces --learn and --follow")
    if a.ranking in ("portfolio", "personal") and len(cfg["share"]) < 2:
        p.error("Choose at least two distinct local checkouts with --share")
    if a.ranking == "personal" and not a.memory:
        p.error("Personal ranking requires --memory")
    if a.citations and not a.learn:
        p.error("--citations requires --learn")
    if a.trial and not a.recall:
        p.error("--trial requires --recall")
    if a.follow and not a.memory:
        p.error("--follow requires --memory")
    if any(not permitted(d, cfg, exclusions()) for d in cfg["share"]):
        p.error("Shared checkouts must be inside the selected folders")
    if a.github and not (HOME / "github/grant.json").exists():
        p.error("Connect GitHub and review the selection first")
    save(CONFIG, cfg)
    launch()
    print("Workspace enabled. Run deepwiki status to inspect progress.")
