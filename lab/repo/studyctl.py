"""Freeze the trusted study runner and register only its three user-level hooks."""

import argparse, json, os, shlex, shutil, sqlite3, tempfile, venv
from pathlib import Path
from contextlib import closing
from study import BASE, EVENTS, checkout, ledger, now, paused

SETTINGS = Path.home() / ".claude/settings.json"


def replace(path, value):
    with tempfile.NamedTemporaryFile("w", dir=path.parent, delete=False) as f:
        json.dump(value, f, indent=2)
        f.write("\n")
    os.replace(f.name, path)


def command(base):
    return shlex.join(
        [str(base / "env/bin/python"), "-I", str(base / "runner/study.py"), "hook"]
    )


def coverage(roots, *, base=BASE, until=None):
    """Check where sessions started. No prompt reads, trial writes or hook changes."""
    from attribution import evaluation
    from scope import denied, exclusions, recall_paused, recorded_path
    from signals import checkout_boundary, locate, memory

    enabled = None
    if not roots:
        enabled = base / "enabled.json"
        if enabled.resolve() != enabled or not enabled.is_file():
            raise ValueError("Supply checkout roots or an enabled study")
        selection = enabled.read_bytes()
        roots = json.loads(selection)["roots"]
    if recall_paused() or not isinstance(roots, list) or not roots:
        raise ValueError("Expected active recall and permitted checkouts")
    patterns = exclusions()
    selected = set()
    unavailable = set()
    for value in roots:
        if not isinstance(value, str) or not value.strip():
            raise ValueError("Missing checkout root")
        if enabled and recorded_path(None, value) != value:
            raise ValueError("Invalid saved checkout root")
        path = Path(value).absolute()
        try:
            permitted = (
                path != Path.home()
                and path.resolve(strict=True) == path
                and checkout(path, {str(path)}) == str(path)
            )
        except (OSError, RuntimeError):
            permitted = False
        if not permitted:
            if enabled:
                unavailable.add(str(path))
                continue
            raise ValueError("Expected permitted checkout roots")
        selected.add(str(path))
    if not selected:
        raise ValueError("No permitted checkout is available")
    # A removed nested checkout must still shield its historical sessions
    # from attribution to an enrolled parent.
    known = selected | unavailable
    end = now() if until is None else until
    start = end - 14 * 86_400_000
    nested = checkout_boundary()
    totals = {"claude": 0, "codex": 0, "other": 0}
    active = {key: set() for key in totals}
    with closing(memory()) as c:
        # Match the viewer's legacy seconds and default Claude source. Use
        # two indexable ranges and preserve fractions at both window edges.
        for cwd, project, client, copies in c.execute(
            """select cwd,project,coalesce(platform_source,'claude'),
                      count(*) over (partition by content_session_id)
               from sdk_sessions
               where ((started_at_epoch>=? and started_at_epoch<?)
                   or (started_at_epoch>=? and started_at_epoch<?))
               and coalesce(content_session_id,'')<>''""",
            (start, end, start / 1000, end / 1000),
        ):
            cwd = recorded_path(None, cwd)
            root = locate(cwd, known)
            if (
                copies != 1
                or root not in selected
                or denied(cwd, patterns)
                or denied(project or "", patterns)
                or evaluation(project, cwd)
                or nested(root, cwd)
            ):
                continue
            key = client if client in totals else "other"
            totals[key] += 1
            active[key].add(root)
    if (
        recall_paused()
        or exclusions() != patterns
        or (
            enabled
            and (enabled.resolve() != enabled or enabled.read_bytes() != selection)
        )
    ):
        raise ValueError("Selection changed during check")
    return {
        "since_ms": start,
        "until_ms": end,
        "roots": len(selected),
        "unavailable_roots": len(unavailable),
        "recorded_starts": totals,
        "active_roots": {k: len(v) for k, v in active.items()},
        "note": "Only interactive Claude Code starts can enroll. Counts can include automation.",
    }


def hooks(settings, base, on):
    groups = settings.setdefault("hooks", {})
    for event in EVENTS:
        spec = {"hooks": [{"type": "command", "command": command(base), "timeout": 8}]}
        entries = groups.get(event, [])
        entries = [e for e in entries if e != spec]
        if on:
            entries.append(spec)
        if entries:
            groups[event] = entries
        else:
            groups.pop(event, None)
    return settings


def freeze(base):
    # A user hook must never execute evolving code in the source checkout.
    import tree_sitter, tree_sitter_python, tree_sitter_javascript, tree_sitter_typescript

    venv.EnvBuilder(with_pip=False, symlinks=True).create(base / "env")
    runner = base / "runner"
    runner.mkdir()
    for mod in (
        tree_sitter,
        tree_sitter_python,
        tree_sitter_javascript,
        tree_sitter_typescript,
    ):
        shutil.copytree(
            Path(mod.__file__).parent,
            runner / mod.__name__,
            ignore=shutil.ignore_patterns("__pycache__"),
        )
    for name in "study studyctl prospective policy main indexer knowledge context postings recall signals scope affinity episodes practice attribution profile_graph".split():
        shutil.copyfile(Path(__file__).with_name(name + ".py"), runner / (name + ".py"))


def configure(on, roots, base=BASE, settings=SETTINGS):
    if settings.is_symlink():
        raise ValueError("Expected a regular settings file")
    raw = settings.read_bytes() if settings.exists() else b"{}"
    cfg = json.loads(raw)
    if on:
        if cfg.get("disableAllHooks") or paused():
            raise ValueError(
                "Hooks disabled, recall paused or another recall experiment active"
            )
        selected = sorted({str(Path(p).resolve(strict=True)) for p in roots})
        if not selected or any(
            checkout(p, selected) != p or Path(p) == Path.home() for p in selected
        ):
            raise ValueError("Expected explicit permitted checkout roots")
        base.mkdir(mode=0o700, parents=True, exist_ok=True)
        if base.resolve() != base or base.stat().st_mode & 0o077:
            raise ValueError("Expected private study directory")
        if not (base / "runner").exists():
            freeze(base)
        with closing(sqlite3.connect(base / "study.sqlite")) as c:
            ledger(c)
        cfgfile = base / "scope.json"
        if cfgfile.exists() and json.loads(cfgfile.read_text())["roots"] != selected:
            raise ValueError("Existing study scope differs")
        replace(cfgfile, dict(roots=selected))
    (base / "enabled.json").unlink(missing_ok=True)
    updated = hooks(cfg, base, on)
    if on:
        # Keep local commands usable even if the source checkout is removed.
        launch = base / "study"
        launch.write_text(
            "#!/bin/sh\nexec "
            + shlex.join(
                [str(base / "env/bin/python"), "-I", str(base / "runner/study.py")]
            )
            + ' "$@"\n'
        )
        launch.chmod(0o700)
    if settings.exists() and settings.read_bytes() != raw:
        raise ValueError("Settings changed. Retry.")
    replace(settings, updated)
    if on:
        replace(base / "enabled.json", dict(roots=selected))


if __name__ == "__main__":
    os.umask(0o077)
    p = argparse.ArgumentParser()
    p.add_argument("action", choices=["enable", "disable", "coverage"])
    p.add_argument("roots", nargs="*")
    args = p.parse_args()
    if args.action == "coverage":
        try:
            print(json.dumps(coverage(args.roots), indent=2))
        except (KeyError, OSError, RuntimeError, TypeError, ValueError, sqlite3.Error):
            p.error("Check selected roots, local history and recall settings")
    else:
        configure(args.action == "enable", args.roots)
