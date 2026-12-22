"""Explicitly scoped workspace enrollment, maintenance and prompt-time retrieval."""

import argparse, fcntl, json, os, re, sqlite3, subprocess, sys, time, tempfile
from contextlib import closing
from pathlib import Path
from indexer import HOME, db, scan
from scope import discover
from recall import Index
from context import candidates, delivery, payload, usable, recent_edits, route
from signals import attach, memory
from main import denied, exclusions, prior_paths, roots
from scope import data_directory, recall_paused

CONFIG = HOME / "workspace.json"
RUN = Path(__file__).resolve().with_name("run")
STATE = HOME / "progress.json"
PROFILE = HOME / "personal/workspace"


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
        and p != Path.home()
        and (p / ".git").exists()
        and not (p / ".git").is_symlink()
        and (
            str(p) in cfg.get("folders", [])
            if cfg.get("exact")
            else any(p.is_relative_to(d) for d in cfg.get("folders", []))
        )
        and not denied(root, patterns)
    )


def outside_checkout(folder):
    # Re-evaluate the boundary at request time. A new parent Git repository
    # must never silently turn the folder into a cross-project endpoint.
    return (
        folder.parent != folder
        and folder.is_dir()
        and not any(os.path.lexists(p / ".git") for p in (folder, *folder.parents))
    )


def named_checkout(query, children):
    """Use a unique, whole directory name. Never select by substring or recency."""
    explicit = re.findall(r"(?<!\S)@repo:([\w.-]+)(?=\s|$)", query)
    if "@repo:" in query and (len(explicit) != 1 or query.count("@repo:") != 1):
        return
    if re.search(
        r"(?i)\b(not|never|except|ignore|exclude|skip|avoid|without|instead of|don['’]t)\b",
        query,
    ):
        return
    words = {w.strip(".").casefold() for w in re.findall(r"[\w.-]+", query)}
    hits = []
    for root in set(children):
        name = Path(root).name
        if name.casefold() not in words:
            continue
        if not explicit and (
            len(name) < 4
            or name.casefold()
            in {
                "main",
                "test",
                "tests",
                "docs",
                "work",
                "code",
                "build",
                "project",
                "app",
                "data",
                "site",
                "demo",
                "client",
                "service",
                "server",
                "agent",
                "memory",
                "tools",
                "personal",
                "review",
                "workspace",
                "example",
            }
        ):
            continue
        hits.append(root)
    if len(hits) == 1 and (not explicit or Path(hits[0]).name == explicit[0]):
        return hits[0]


def starting_checkout(c, cfg, query, cwd, indexed, patterns):
    from continuity import RESUME, permitted_prompt
    from episodes import SENSITIVE
    from practice import PRIVATE
    from profile_graph import read_choices

    if (
        cfg.get("ranking") != "continuity"
        or not cfg.get("exact")
        or not cfg.get("memory")
        or not permitted_prompt(query)
        or not outside_checkout(cwd)
        or str(cwd) not in cfg.get("from_folder", [])
    ):
        return
    children = {root for root in cfg["folders"] if cwd in Path(root).parents}
    if RESUME.fullmatch(query):
        try:
            pins = [
                (ref, at)
                for (ref, at), a in read_choices(PROFILE).items()
                if a == "pin"
            ]
        except (ValueError, OSError, sqlite3.Error):
            return
        matches = {
            r
            for ref, at in pins
            for (r,) in c.execute(
                "select root from episodes where obs=? and at=?", (ref, at)
            )
            if r in children
        }
        if len(matches) != 1:
            return
        target = next(iter(matches))
        reason = "only pinned checkout"
    else:
        target = named_checkout(query, children)
        reason = "checkout named in prompt"
    if (
        not target
        or target not in cfg.get("share", [])
        or target not in indexed
        or not permitted(target, cfg, patterns)
    ):
        return
    relative = Path(target).relative_to(cwd)
    label = str(relative)
    if (
        len(label) > 150
        or not label.isprintable()
        or SENSITIVE.search(label)
        or PRIVATE.search(label)
        or any(part.startswith(".") for part in relative.parts)
    ):
        return
    return target, (label, reason)


def context(c, cfg, request):
    q = request.get("prompt", "")
    if cfg.get("ranking") == "jit":
        return ""
    if not cfg.get("recall") or not usable(q) or not request.get("cwd"):
        return ""
    cwd = Path(request["cwd"]).resolve()
    patterns = exclusions()
    if denied(cwd, patterns):
        return ""
    indexed = roots(c)
    origin = None
    if str(cwd) in cfg.get("from_folder", []):
        match = starting_checkout(c, cfg, q, cwd, indexed, patterns)
        if not match:
            return ""
        root, origin = match
        q = re.sub(r"(?<!\S)@repo:[\w.-]+(?=\s|$)", "", q).strip()
        if not usable(q):
            return ""
        request = dict(request, prompt=q)
    elif not any(cwd.is_relative_to(d) for d in cfg["folders"]):
        return ""
    previous, recent = None, []
    if (
        cfg.get("ranking") != "continuity"
        and cfg.get("memory")
        and request.get("sessionId")
    ):
        try:
            with closing(memory()) as m:
                previous, recent = recent_edits(
                    m, request["sessionId"], int(time.time() * 1000), indexed
                )
        except sqlite3.Error:
            pass
    if not origin:
        root = route(str(cwd), indexed, previous, cfg["folders"], cfg.get("follow"))
    if not root or not permitted(root, cfg, patterns):
        return ""
    # A named lookup requires both endpoints to be in the explicitly shared set.
    peers = cfg.get("share", [])
    target = root
    label = os.path.relpath(root, cwd)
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
    if ranking == "continuity" and target == root and not ref:
        from continuity import packet, permitted_prompt

        if (
            not permitted_prompt(q)
            or not request.get("sessionId")
            or not cfg.get("memory")
        ):
            return ""
        rows = candidates(idx, q, [])
        arguments = (
            c,
            idx,
            rows,
            request,
            cfg,
            PROFILE,
            lambda p: not denied(p, patterns),
        )
        try:
            with closing(memory()) as m:
                m.execute("begin")
                return packet(*arguments, m=m, origin=origin)
        except sqlite3.Error:
            return packet(*arguments, origin=origin)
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


def refresh_checkout(c, root, cfg, *, on_change=None):
    from lessons import sync_history

    result = scan(
        c,
        root,
        fingerprints=cfg.get("ranking") in ("decisions", "lessons", "continuity"),
        on_change=on_change,
    )
    if cfg.get("ranking") == "continuity":
        from affinity import refresh

        refresh(c, str(root))
    if cfg.get("git_subjects"):
        sync_history(c, str(root))
    else:
        with c:
            c.execute("delete from lesson_history where root=?", (str(root),))
    return result


def publish_profile(cfg, *, history=None):
    from personal import build

    data = build(
        True,
        cfg["folders"],
        PROFILE,
        use_memory=(
            bool(cfg.get("memory") or cfg.get("profile_history"))
            if history is None
            else history
        ),
        exact=cfg.get("exact", False),
        include_extra=False,
        include_installed=False,
        file_map=cfg.get("file_map") is True,
        link_history=cfg.get("ranking") == "continuity",
        parent_history=cfg.get("parent_history", False),
        validation_history=cfg.get("validation_history", False),
        write=True,
        active=lambda: cfg == settings(),
    )
    return {
        "projects": len(data["projects"]),
        "history": data["history"],
        "updated": data["created"],
        "asOf": data["asOf"],
        "evidence": data["graph"]["links"],
        "path": str(PROFILE / "index.html"),
    }


def preview_only(cfg):
    """Explicitly scoped private rehearsal. It never arms the prompt hook."""
    return (
        cfg.get("ranking") == "continuity"
        and cfg.get("profile_history") is True
        and cfg.get("profile") is True
        and cfg.get("recall") is False
        and cfg.get("memory") is False
    )


def refresh_personal(c, cfg, selected, patterns):
    from episodes import reconcile, request_revision
    from profile_graph import read_choices

    if cfg.get("ranking") != "continuity" or not (
        cfg.get("memory") or preview_only(cfg)
    ):
        return None
    try:
        with closing(memory()) as m:
            m.execute("begin")
            now = int(time.time() * 1000)
            result = reconcile(
                c,
                m,
                selected,
                now,
                lambda path: not denied(path, patterns),
                choices=read_choices(PROFILE),
                parent_history=cfg.get("parent_history", False),
                active=lambda: cfg == settings() and patterns == exclusions(),
            )
            if result is not None:
                if cfg.get("watch") and cfg.get("profile"):
                    result["request_revision"] = request_revision(
                        c, m, selected, lambda path: not denied(path, patterns), now
                    )
                result["with_indexed_files"] = c.execute("""select count(*) from (
                    select distinct e.root,e.obs from episode_paths e join files using(root,path))""").fetchone()[0]
            return result
    except sqlite3.OperationalError as e:
        if "unable to open database file" in str(e):
            return {"state": "awaiting first memory"}
        raise


def prepare_dashboard(cfg):
    """Catch up local history before an explicit rebuild when no watcher owns it."""
    if cfg.get("ranking") != "continuity" or not (
        preview_only(cfg) or (cfg.get("memory") and cfg.get("recall"))
    ):
        return
    with (HOME / "workspace.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return  # The profile will label any source still awaiting the watcher.
        if cfg != settings():
            raise ValueError("Workspace changed before profile refresh")
        patterns = exclusions()
        with closing(db()) as c:
            selected = {
                root
                for (root,) in c.execute("select root from projects")
                if permitted(root, cfg, patterns)
            }
            result = refresh_personal(c, cfg, selected, patterns)
        if result is not None and cfg == settings() and STATE.is_file():
            report = json.loads(STATE.read_text())
            if report.get("generation") == cfg.get("generation"):
                save(STATE, dict(report, episodes=result, learned=int(time.time())))


def prune_personal(c, selected):
    """The test and episode indexes are derived. Preserve explicit lessons and source indexes."""
    with c:
        for table in (
            "episodes",
            "episode_paths",
            "episode_terms",
            "history_head",
            "together",
        ):
            stale = [
                (r,)
                for (r,) in c.execute(f"select distinct root from {table}")
                if r not in selected
            ]
            c.executemany(f"delete from {table} where root=?", stale)


def clear_checks(c):
    with c:
        c.execute("delete from session_checks")
        c.execute("delete from check_sources")


def enrolled(cfg, patterns):
    if cfg.get("exact"):
        for root in dict.fromkeys(cfg["folders"]):
            if permitted(root, cfg, patterns):
                yield Path(root)
        return
    yield from discover(cfg["folders"], deny=lambda d: denied(d, patterns))


def cycle(c, cfg, *, observe=None):
    patterns = exclusions()
    count = errors = files = 0
    selected = set()
    profile = episodes = None
    started = time.monotonic()
    visible = {}
    if cfg.get("profile"):
        from personal import exclusions_hash, selection_hash

        visible = dict(
            selectionHash=selection_hash(True), exclusionsHash=exclusions_hash(patterns)
        )
    save(STATE, dict(state="discovering", **visible))
    for p in enrolled(cfg, patterns):
        if settings() != cfg or patterns != exclusions():
            return
        try:
            if observe:
                observe(str(p))
            n, _ = refresh_checkout(c, p, cfg)
            files += n
            count += 1
            selected.add(str(p))
            # Make the first successful checkout inspectable during discovery.
            if (
                cfg.get("profile")
                and count == 1
                and not (PROFILE / "index.html").exists()
            ):
                profile = publish_profile(cfg, history=False)
        except (
            OSError,
            ValueError,
            subprocess.SubprocessError,
            sqlite3.Error,
            RuntimeError,
        ):
            errors += 1
        save(
            STATE,
            dict(
                state="indexing",
                **visible,
                projects=count,
                files=files,
                errors=errors,
                profile=profile,
            ),
        )
    if settings() != cfg:
        return
    if patterns != exclusions():
        return set()
    prune_personal(c, selected if cfg.get("ranking") == "continuity" else set())
    if cfg.get("ranking") == "continuity":
        try:
            episodes = refresh_personal(c, cfg, selected, patterns)
        except (sqlite3.Error, OSError, ValueError):
            errors += 1
    elif cfg["memory"] and settings() == cfg:
        try:
            with closing(memory()) as m:
                attach(c, m, selected)
                if cfg.get("learn"):
                    from knowledge import absorb

                    absorb(c, m, selected)
        except sqlite3.Error:
            errors += 1
    if settings() == cfg:
        if cfg.get("ranking") in ("automatic", "selective", "jit") or cfg.get(
            "validation_history"
        ):
            from session_evidence import codex_files, reconcile

            linked = (
                codex_files(selected, Path.home() / ".codex")
                if cfg.get("codex_checks")
                else []
            )
            reconcile(
                c,
                selected,
                Path.home() / ".claude/projects",
                linked,
                active=lambda: cfg == settings() and patterns == exclusions(),
            )
        else:
            clear_checks(c)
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
    if settings() != cfg:
        return
    if cfg.get("profile"):
        try:
            profile = publish_profile(cfg)
        except (sqlite3.Error, OSError, ValueError):
            errors += 1
    save(
        STATE,
        dict(
            state="ready",
            **visible,
            generation=cfg.get("generation"),
            profile=profile,
            episodes=episodes,
            seconds=round(time.monotonic() - started, 3),
            projects=count,
            files=files,
            errors=errors,
            checked=int(time.time()),
        ),
    )
    return selected


def memory_stamp():
    """A cheap wake-up hint. Periodic reconciliation also covers a missed write."""
    base = data_directory()
    stamps = []
    for path in [base / "claude-mem.db", base / "claude-mem.db-wal"]:
        try:
            st = path.stat()
            stamps.append((st.st_ino, st.st_mtime_ns, st.st_size))
        except OSError:
            stamps.append(None)
    return stamps


def watch_workspace(c, cfg, selected, patterns, marker, *, prepare=None):
    from main import watch

    continuity = cfg.get("ranking") == "continuity"
    dirty = False

    def active():
        return settings() == cfg and patterns == exclusions()

    def changed():
        nonlocal dirty
        dirty = True

    def failure(reason):
        # Keep the last usable progress and its scope. A failed publication
        # stays dirty so the next tick retries even after episode reconciliation.
        if active():
            report = json.loads(STATE.read_text())
            report["errors"] = report.get("errors", 0) + 1
            save(STATE, dict(report, lastFailure=reason, checked=int(time.time())))

    def update(root):
        try:
            if root in selected and active() and permitted(root, cfg, patterns):
                refresh_checkout(c, root, cfg, on_change=changed)
        except (
            OSError,
            ValueError,
            subprocess.SubprocessError,
            sqlite3.Error,
            RuntimeError,
        ):
            failure("refresh failed")

    def tick():
        nonlocal dirty, marker
        stamp = memory_stamp() if continuity else None
        if (not dirty and marker == stamp) or not active():
            return
        try:
            report = json.loads(STATE.read_text())
            if report.get("generation") != cfg.get("generation"):
                return
            live = {r for r in selected if permitted(r, cfg, patterns)}
            if dirty:
                report["projects"] = len(live)
                report["files"] = sum(
                    c.execute(
                        "select count(*) from files where root=?", (r,)
                    ).fetchone()[0]
                    for r in live
                )
            if continuity:
                episodes = refresh_personal(c, cfg, live, patterns)
                if episodes is not None:
                    prior = report.get("episodes") or {}
                    if (
                        episodes.get("updated")
                        or episodes.get("pruned")
                        or episodes.get("request_revision")
                        != prior.get("request_revision")
                        or episodes.get("state") != prior.get("state")
                    ):
                        changed()
                    report.update(episodes=episodes, learned=int(time.time()))
            if dirty and active():
                if cfg.get("profile"):
                    report["profile"] = publish_profile(cfg)
                if active():
                    save(STATE, dict(report, checked=int(time.time())))
                    dirty = False
            marker = stamp
        except (
            sqlite3.Error,
            ValueError,
            OSError,
            RuntimeError,
            subprocess.SubprocessError,
        ):
            failure("background refresh failed")

    watch(
        c,
        selected,
        active=active,
        renew=True,
        refresh_root=update,
        tick=tick if continuity or cfg.get("profile") else None,
        prepare=prepare,
    )


def maintain():
    with (HOME / "workspace.lock").open("a") as lock, closing(db()) as c:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        while cfg := settings():
            # Writes during a long initial scan must wake the first tick too.
            patterns = exclusions()
            marker = memory_stamp() if cfg.get("ranking") == "continuity" else None
            if not cfg["watch"]:
                cycle(c, cfg)
                return
            watch_workspace(
                c,
                cfg,
                set(),
                patterns,
                marker,
                prepare=lambda observe: cycle(c, cfg, observe=observe),
            )


def can_preview(cfg):
    return preview_only(cfg) or (
        cfg.get("recall") is True
        and cfg.get("memory") is True
        and cfg.get("ranking") == "continuity"
    )


def preview_context(cfg, query, *, proof=None):
    """Rehearse a new session without starting a watcher, trial or duplicate filter."""
    path = HOME / "map.sqlite"
    patterns = exclusions()
    if not can_preview(cfg):
        raise ValueError("Preview unavailable")
    if proof is not None:
        from personal import exclusions_hash, selection_hash
        from profile_graph import identifier

        stat = path.stat()
        if (
            cfg.get("profile") is not True
            or proof.get("selection") != selection_hash(True)
            or proof.get("exclusions") != exclusions_hash(patterns)
            or not path.is_file()
            or path.resolve() != path
            or stat.st_uid != os.getuid()
            or stat.st_nlink != 1
            or stat.st_mode & 0o077
            or "@repo:" in query
        ):
            raise ValueError("Preview unavailable")
    with closing(
        sqlite3.connect(
            path.resolve().as_uri() + "?mode=ro",
            uri=True,
            timeout=0.05,
        )
    ) as c:
        if proof is None:
            cwd = os.getcwd()
        else:
            matches = [
                r
                for r in roots(c)
                if identifier("preview/" + proof["selection"], r)
                == proof.get("checkout")
            ]
            if len(matches) != 1 or not permitted(matches[0], cfg, patterns):
                raise ValueError("Checkout no longer available")
            cwd = matches[0]
            if cwd in cfg.get("from_folder", []):
                raise ValueError("Expected a checkout")
        sample = {
            "sessionId": "preview-" + os.urandom(16).hex(),
            "cwd": cwd,
            "prompt": query,
        }
        out = context(c, dict(cfg, trial=None, recall=True, memory=True), sample)
        if cfg != settings() or patterns != exclusions():
            raise ValueError("Workspace changed during preview")
        return out


def viewer_preview():
    # No shell arguments, logging, fallback to the current directory or
    # persistence of a test request. The worker verifies the revision too.
    try:
        request = json.loads(sys.stdin.buffer.read(32769))
        if not isinstance(request, dict) or set(request) != {
            "prompt",
            "selection",
            "exclusions",
            "checkout",
        }:
            raise ValueError()
        query = request.pop("prompt")
        if not isinstance(query, str) or not query.strip() or len(query) > 2000:
            raise ValueError()
        packet = preview_context(settings(), query, proof=request)
        print(json.dumps({"packet": packet}, ensure_ascii=False))
    except (ValueError, OSError, sqlite3.Error, TypeError, KeyError):
        raise SystemExit(1) from None


def viewer_decision():
    """Approve a checkout decision from the local Profile viewer over stdin."""
    from episodes import SENSITIVE
    from lessons import record
    from personal import exclusions_hash, reviewed_lessons, selection_hash
    from practice import PRIVATE
    from profile_graph import identifier
    from scope import private_config

    try:
        request = json.loads(sys.stdin.buffer.read(32769))
        if not isinstance(request, dict) or set(request) != {
            "checkout",
            "selection",
            "exclusions",
            "path",
            "approach",
            "reason",
            "evidence",
            "share",
        }:
            raise ValueError()
        if not all(
            isinstance(request[k], str)
            for k in (
                "checkout",
                "selection",
                "exclusions",
                "path",
                "approach",
                "reason",
                "evidence",
            )
        ) or not isinstance(request["share"], bool):
            raise ValueError()
        cfg = settings()
        patterns = exclusions()
        map_path = HOME / "map.sqlite"
        st = map_path.stat()
        if (
            cfg.get("profile") is not True
            or not can_preview(cfg)
            or request["selection"] != selection_hash(True)
            or request["exclusions"] != exclusions_hash(patterns)
            or not map_path.is_file()
            or map_path.resolve() != map_path
            or st.st_uid != os.getuid()
            or st.st_nlink != 1
            or st.st_mode & 0o077
        ):
            raise ValueError()
        rel = request["path"]
        rel_path = Path(rel)
        if (
            not rel
            or not rel.isprintable()
            or len(rel) > 220
            or rel.startswith("/")
            or ".." in rel_path.parts
            or rel_path.as_posix() != rel
            or private_config(rel_path)
            or SENSITIVE.search(rel)
            or PRIVATE.search(rel)
        ):
            print(json.dumps({"error": "file_not_indexed"}))
            raise SystemExit(2)
        with closing(db()) as c:
            all_roots = roots(c)
            matches = [
                r
                for r in all_roots
                if identifier("preview/" + request["selection"], r)
                == request["checkout"]
            ]
            if len(matches) != 1 or not permitted(matches[0], cfg, patterns):
                raise ValueError()
            root = matches[0]
            if root in cfg.get("from_folder", []):
                raise ValueError()
            prefix = root + "/"
            nested = tuple(
                r[len(prefix) :] + "/" for r in all_roots if r.startswith(prefix)
            )
            if rel.startswith(nested) or denied(Path(root, rel), patterns):
                print(json.dumps({"error": "file_not_indexed"}))
                raise SystemExit(2)
            if cfg != settings() or patterns != exclusions():
                raise ValueError()
            entry = {
                "approach": request["approach"].strip(),
                "reason": request["reason"].strip(),
                "evidence": request["evidence"].strip(),
            }
            try:
                row_id = record(
                    c, root, rel, "decision", entry, share=request["share"]
                )
            except ValueError as err:
                msg = str(err)
                code = (
                    "file_not_indexed"
                    if "indexed file" in msg or "fingerprint" in msg
                    else "invalid_decision_text"
                )
                print(json.dumps({"error": code}))
                raise SystemExit(2) from None
            notes = reviewed_lessons(c, root, nested=nested, patterns=patterns)
            print(json.dumps({"id": int(row_id), "lessons": notes}, ensure_ascii=False))
    except SystemExit:
        raise
    except (ValueError, OSError, sqlite3.Error, TypeError, KeyError):
        raise SystemExit(1) from None


def mcp_trace():
    """Run one-shot structural trace for the opt-in MCP tool over stdin JSON."""
    from graph_trace import format_trace_markdown, trace
    from signals import locate

    try:
        request = json.loads(sys.stdin.buffer.read(32769))
        if not isinstance(request, dict):
            raise ValueError()
        cwd = request.get("cwd")
        query = request.get("query")
        depth = request.get("depth", 2)
        include_code = request.get("include_code", True)
        if (
            not isinstance(cwd, str)
            or not cwd.strip()
            or not isinstance(query, str)
            or not query.strip()
            or len(query) > 2000
            or not isinstance(include_code, bool)
            or not isinstance(depth, int)
            or isinstance(depth, bool)
        ):
            raise ValueError()
        if re.search(r"<(?:private|system|claude-mem-context)\b", query, re.IGNORECASE):
            print(
                json.dumps(
                    {
                        "status": "not_enrolled",
                        "text": "Private or system-tagged queries are skipped by deepwiki_trace.",
                    }
                )
            )
            return
        cfg = settings()
        if not cfg or cfg.get("recall") is not True or recall_paused():
            print(
                json.dumps(
                    {
                        "status": "disabled",
                        "text": "DeepWiki trace is opt-in and currently disabled or paused. Use built-in Read/Grep/Glob tools.",
                    }
                )
            )
            return
        patterns = exclusions()
        resolved_cwd = str(Path(cwd).expanduser().resolve())
        if denied(resolved_cwd, patterns):
            print(
                json.dumps(
                    {
                        "status": "not_enrolled",
                        "text": "Current directory is excluded from DeepWiki indexing. Skip deepwiki_trace here and use built-in Read/Grep/Glob tools.",
                    }
                )
            )
            return
        map_path = HOME / "map.sqlite"
        if not map_path.is_file() or map_path.is_symlink():
            print(
                json.dumps(
                    {
                        "status": "not_enrolled",
                        "text": "No local DeepWiki index is built yet. Skip deepwiki_trace and use built-in Read/Grep/Glob tools.",
                    }
                )
            )
            return
        with closing(
            sqlite3.connect(
                map_path.resolve().as_uri() + "?mode=ro",
                uri=True,
                timeout=0.05,
            )
        ) as c:
            selected = {r for r in roots(c) if permitted(r, cfg, patterns)}
            root = locate(resolved_cwd, selected)
            if not root:
                print(
                    json.dumps(
                        {
                            "status": "not_enrolled",
                            "text": "Current directory is not in an enrolled DeepWiki checkout. Skip deepwiki_trace for this repo and use built-in Read/Grep/Glob tools.",
                        }
                    )
                )
                return
            result = trace(
                c,
                root,
                query.strip(),
                max_depth=max(1, min(3, depth)),
                include_code=include_code,
                patterns=patterns,
            )
        if not result["entry_points"] and not result["reviewed_decisions"]:
            print(
                json.dumps(
                    {
                        "status": "no_match",
                        "text": "No indexed symbols or paths matched that query in this checkout. Fall back to Read/Grep/Glob or try concrete symbol or file names.",
                    }
                )
            )
            return
        text = format_trace_markdown(result)
        if len(text) > 15000:
            text = text[:14970].rstrip() + "\n\n... (truncated)\n"
        print(json.dumps({"status": "ok", "text": text}, ensure_ascii=False))
    except (ValueError, OSError, sqlite3.Error, TypeError, KeyError):
        raise SystemExit(1) from None


def cli(args):
    os.umask(0o077)
    if args == ["preview", "--viewer"]:
        return viewer_preview()
    if args == ["decision", "--viewer"]:
        return viewer_decision()
    if args == ["trace", "--mcp"]:
        return mcp_trace()
    HOME.mkdir(mode=0o700, parents=True, exist_ok=True)
    p = argparse.ArgumentParser(prog="deepwiki")
    p.add_argument(
        "action",
        choices=[
            "setup",
            "census",
            "trace",
            "report",
            "explore",
            "document",
            "impact",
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
            "preview",
            "refresh",
        ],
    )
    p.add_argument("folders", nargs="*")
    p.add_argument(
        "--foreground",
        action="store_true",
        help="Wait for one scan to finish. Use with enable --no-watch.",
    )
    p.add_argument(
        "--exact",
        action="store_true",
        help="Enroll only the listed Git checkout roots. Skip nested repository discovery.",
    )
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
    p.add_argument(
        "--from-folder",
        action="append",
        default=[],
        help="Allow a named or pinned shared checkout from this exact non-Git parent folder. Continuity with --exact only.",
    )
    p.add_argument(
        "--validation-history",
        action="store_true",
        help="Continuity only. Learn fixed check outcomes from local Claude transcripts in enrolled checkouts.",
    )
    p.add_argument(
        "--forget",
        action="store_true",
        help="With disable, also remove derived continuity data, reviews and the workspace dashboard",
    )
    p.add_argument(
        "--parent-history",
        action="store_true",
        help="Match earlier parent-folder sessions only when every file reference resolves to one enrolled checkout. Parent titles stay private.",
    )
    p.add_argument("--no-watch", action="store_true")
    p.add_argument(
        "--profile-history",
        action="store_true",
        help="Include enrolled Claude-Mem history in the local profile without enabling prompt recall",
    )
    p.add_argument(
        "--profile",
        action="store_true",
        help="Maintain Memory → Profile on localhost and an offline copy",
    )
    p.add_argument(
        "--file-map",
        action="store_true",
        help="With Profile, maintain searchable relative paths and import links in both local views",
    )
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
            "continuity",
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
    p.add_argument(
        "--json",
        action="store_true",
        help="Emit structured JSON output for trace or census",
    )
    p.add_argument(
        "--depth",
        type=int,
        default=2,
        help="Maximum BFS graph depth for trace (1-3, default 2)",
    )
    a = p.parse_intermixed_args(args)
    if a.action == "census":
        from corpus import census_repo

        target = Path(a.folders[0] if a.folders else os.getcwd()).expanduser().resolve()
        patterns = exclusions()
        if not target.is_dir() or denied(target, patterns):
            p.error("Choose an existing, non-excluded directory")
        report = census_repo(target, patterns=patterns)
        return print(json.dumps(report, indent=2))
    if a.foreground and (a.action != "enable" or not a.no_watch or running()):
        p.error("Use enable --foreground --no-watch when no other scan is running")
    if a.forget and a.action != "disable":
        p.error("Use disable --forget or dashboard --forget")
    if a.file_map and a.action not in ("enable", "setup"):
        p.error("Use --file-map during enrollment or with dashboard for one export")
    cfg = settings()
    if a.action in (
        "explore",
        "trace",
        "document",
        "impact",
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
            if a.action == "trace":
                from graph_trace import format_trace_markdown, trace

                query = " ".join(a.folders).strip()
                if not query:
                    p.error("Supply a symbol or question to trace")
                depth = max(1, min(3, a.depth))
                result = trace(c, root, query, max_depth=depth, patterns=patterns)
                if a.json:
                    return print(json.dumps(result, indent=2))
                return print(format_trace_markdown(result), end="")
            if len(a.folders) != 1:
                p.error("Supply a single indexed path")
            if a.action == "impact":
                from affinity import inspect_file

                abs_path = Path(os.path.abspath(a.folders[0]))
                if (
                    abs_path.resolve() != abs_path
                    or not abs_path.is_relative_to(root)
                    or locate(str(abs_path), roots(c)) != root
                ):
                    p.error("Choose an indexed path in this checkout without symlinks")
                known_roots = roots(c)
                try:
                    view = inspect_file(
                        c,
                        root,
                        str(abs_path.relative_to(root)),
                        lambda rel: (
                            not denied(Path(root, rel), patterns)
                            and locate(str(Path(root, rel)), known_roots) == root
                        ),
                        now=int(time.time()),
                        learned=cfg.get("ranking") == "continuity",
                    )
                except ValueError as error:
                    p.error(str(error))
                return print(json.dumps(view, indent=2))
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
        if a.forget:
            from profile_graph import forget

            # Wait for the workspace writer to release its lock before erasing its products.
            with (HOME / "workspace.lock").open("a") as lock:
                fcntl.flock(lock, fcntl.LOCK_EX)
                if settings():
                    p.error("Workspace changed during cleanup. Check status.")
                if (HOME / "map.sqlite").is_file():
                    with closing(db()) as c:
                        prune_personal(c, set())
                        clear_checks(c)
                forget(PROFILE, reviews=True)
                STATE.unlink(missing_ok=True)
            print(
                "Disabled. Workspace dashboard, review decisions and derived continuity history removed. Source memories, explicit lessons and file indexes retained."
            )
            return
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
    if a.action == "preview":
        local = preview_only(cfg)
        if not can_preview(cfg):
            p.error(
                "Preview requires a continuity workspace. For a local trial use enable --profile-history --ranking continuity."
            )
        if not (HOME / "map.sqlite").exists():
            p.error("Wait for the first local scan")
        if a.folders:
            p.error("Enter a private prompt at the input prompt or on standard input")
        query = (
            input("Local prompt preview › ")
            if sys.stdin.isatty()
            else sys.stdin.read(2001)
        )
        try:
            out = preview_context(cfg, query)
        except ValueError:
            p.error("Workspace changed during preview")
        if not out:
            print(
                "No additional context. Check the enrolled checkout, current files, evidence and privacy settings."
            )
        else:
            print(
                "Local preview only. Automatic recall is off."
                if local
                else "Local preview only. The live hook can suppress duplicate or paused context."
            )
            print(out)
        return
    if a.action == "recall":
        if not cfg:
            return
        if cfg["watch"] and not running():
            launch()
        if not cfg["recall"] or recall_paused() or not (HOME / "map.sqlite").exists():
            return
        with closing(
            sqlite3.connect(
                (HOME / "map.sqlite").resolve().as_uri() + "?mode=ro",
                uri=True,
                timeout=0.05,
            )
        ) as c:
            request = json.load(sys.stdin)
            text = delivery(context(c, cfg, request), cfg.get("ranking"))
            if text and cfg == settings() and not recall_paused():
                if cfg.get("ranking") == "continuity":
                    from continuity import offer_once

                    text = offer_once(PROFILE, request, text)
                if text:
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
        a.profile = (
            input(
                "Show these folders in Memory → Profile on localhost and keep a private offline copy? [Y/n] "
            ).lower()
            != "n"
        )
        a.profile_history = (
            a.profile
            and not a.memory
            and input(
                "Include existing Claude-Mem history from these folders in Profile and preview relevant context locally? Automatic recall stays off. [y/N] "
                if not a.recall
                else "Include existing Claude-Mem history from these folders in Profile only? No extra history goes to a model. [y/N] "
            ).lower()
            == "y"
        )
        if a.profile_history and not a.recall:
            a.ranking = "continuity"
        if (
            a.profile
            and a.memory
            and input(
                "Offer matching past work, co-changed paths and confirmed preferences on relevant prompts? [y/N] "
            ).lower()
            == "y"
        ):
            a.ranking = "continuity"
        if a.ranking == "continuity" and a.profile:
            # Parent-folder attribution is a separate choice in both modes.
            # A local preview must never require consent to provider recall.
            a.parent_history = (
                input(
                    "Include file records from sessions started in a parent folder "
                    "when every path points to one selected checkout? "
                    + (
                        "They stay in the local profile and preview. "
                        if not a.recall
                        else "Matching file paths may reach your model provider. "
                    )
                    + "[y/N] "
                )
                .strip()
                .lower()
                == "y"
            )
        a.learn = (
            not a.ranking
            and a.recall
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
            not a.ranking
            and a.memory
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
        profile=a.profile or a.profile_history or a.ranking == "continuity",
        file_map=a.file_map,
        profile_history=a.profile_history,
        parent_history=a.parent_history,
        validation_history=a.validation_history,
        ranking=a.ranking,
        codex_checks=a.codex_checks,
        git_subjects=a.git_subjects,
        lesson_titles=a.lesson_titles,
        citations=a.citations,
        trial=(cfg.get("trial") or os.urandom(16).hex()) if a.trial else None,
        folders=folders,
        from_folder=sorted(
            {str(Path(d).expanduser().resolve()) for d in a.from_folder}
        ),
        exact=a.exact,
        recall=a.recall,
        memory=a.memory,
        watch=not a.no_watch,
        github=a.github,
        follow=a.follow,
        share=sorted({str(Path(d).expanduser().resolve()) for d in a.share}),
        generation=time.time_ns(),
    )
    if cfg["file_map"] and not cfg["profile"]:
        p.error("--file-map requires an enabled profile")
    if a.exact and any(not permitted(root, cfg, exclusions()) for root in folders):
        p.error("--exact requires existing Git checkout roots")
    if a.from_folder:
        if a.ranking != "continuity" or not a.exact or not a.share:
            p.error(
                "--from-folder requires --exact, --ranking continuity and an explicit --share checkout"
            )
        for folder in cfg["from_folder"]:
            if (
                not outside_checkout(Path(folder))
                or denied(folder, exclusions())
                or not any(Path(folder) in Path(r).parents for r in cfg["share"])
            ):
                p.error(
                    "Choose a non-excluded parent folder outside Git with a shared checkout below it"
                )
    if a.parent_history and a.ranking != "continuity":
        p.error("--parent-history requires --ranking continuity")
    if a.ranking == "jit" and a.trial:
        p.error("The prompt-time trial cannot measure tool-time reminders")
    if a.validation_history and a.ranking != "continuity":
        p.error("--validation-history requires --ranking continuity")
    if (
        a.codex_checks
        and not a.validation_history
        and a.ranking not in ("automatic", "selective", "jit")
    ):
        p.error(
            "--codex-checks requires --validation-history or --ranking automatic, selective or jit"
        )
    if a.lesson_titles and a.ranking == "continuity" and not a.git_subjects:
        pass
    elif (a.git_subjects or a.lesson_titles) and a.ranking not in (
        "decisions",
        "lessons",
    ):
        p.error("Sharing historical text requires --ranking decisions or lessons")
    if a.lesson_titles and not a.memory:
        p.error("--lesson-titles requires --memory")
    if a.ranking and ((not a.recall and not preview_only(cfg)) or a.learn or a.follow):
        p.error("--ranking requires --recall and replaces --learn and --follow")
    if a.ranking in ("portfolio", "personal") and len(cfg["share"]) < 2:
        p.error("Choose at least two distinct local checkouts with --share")
    if (
        a.ranking in ("personal", "continuity")
        and not a.memory
        and not preview_only(cfg)
    ):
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
    old = settings()
    save(CONFIG, cfg)
    if old:
        from profile_graph import forget

        if (
            old.get("folders") != cfg["folders"]
            or old.get("exact", False) != cfg["exact"]
            or old.get("memory") != cfg["memory"]
            or old.get("profile") != cfg["profile"]
            or old.get("profile_history", False) != cfg["profile_history"]
        ):
            forget(PROFILE)
        elif old.get("parent_history") and not cfg["parent_history"]:
            forget(PROFILE, withdraw_parent=True)
        elif old.get("file_map") and not cfg["file_map"]:
            from profile_graph import clear_exports

            clear_exports(PROFILE)
    if cfg.get("profile"):
        print(
            "Open Memory → Profile in your local Claude-Mem viewer after the first scan."
        )
    if preview_only(cfg):
        print(
            "Automatic recall is off. Try a request in Memory → Profile → Resume "
            "or run claude-mem deepwiki preview inside a selected checkout."
        )
    if a.foreground:
        maintain()
        report = json.loads(STATE.read_text()) if STATE.exists() else {}
        if report.get("generation") != cfg["generation"] or cfg != settings():
            p.error(
                "Workspace changed or a different scan started. Check deepwiki status."
            )
        if report.get("errors") or not report.get("projects"):
            p.error(
                "Workspace enabled but the scan was incomplete. Check deepwiki status."
            )
        return print("Workspace enabled. The initial scan is complete.")
    launch()
    print("Workspace enabled. Run deepwiki status to inspect progress.")
