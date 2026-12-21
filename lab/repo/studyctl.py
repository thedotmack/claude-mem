"""Freeze the trusted study runner and register only its three user-level hooks."""

import argparse, json, os, shlex, shutil, sqlite3, tempfile, venv
from pathlib import Path
from contextlib import closing
from study import BASE, EVENTS, checkout, ledger, paused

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
    p.add_argument("action", choices=["enable", "disable"])
    p.add_argument("roots", nargs="*")
    args = p.parse_args()
    configure(args.action == "enable", args.roots)
