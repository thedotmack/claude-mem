"""Optional private runtime for the POSIX CLI. Never installs into the source project."""

import fcntl
import hashlib
import os
import shutil
import subprocess
import sys
import venv
from pathlib import Path

FILES = tuple(
    f"{name}.py"
    for name in [
        "activity",
        "affinity",
        "attribution",
        "citations",
        "context",
        "continuity",
        "corpus",
        "decisions",
        "episodes",
        "explorer",
        "extraction",
        "gh_access",
        "gh_cli",
        "gh_index",
        "graph_trace",
        "indexer",
        "insights",
        "knowledge",
        "lessons",
        "main",
        "personal",
        "portfolio",
        "portrait",
        "postings",
        "practice",
        "profile_graph",
        "recall",
        "reviews",
        "scope",
        "session_evidence",
        "signals",
        "transfer",
        "trial",
        "workspace",
    ]
) + ("profile-view.js", "explorer.html", "run", "requirements.txt", "runtime.py")


def identity(source):
    h = hashlib.sha256(str(sys.version_info[:2]).encode())
    for name in FILES:
        p = source / name
        if p.is_symlink() or not p.is_file():
            raise ValueError("Incomplete local repository runtime")
        h.update(name.encode() + b"\0" + hashlib.sha256(p.read_bytes()).digest())
    return h.hexdigest()[:24]


def prepare(source, base, *, install=None, consent=None):
    # Keep the executable path stable after an npx cache eviction. Never replace a
    # running interpreter. Each version gets its own directory and ready marker.
    version = identity(source)
    dest = base / version
    runner = dest / "lab/repo/run"

    def ready():
        return (
            base.resolve() == base
            and dest.resolve() == dest
            and runner.is_file()
            and base.stat().st_uid == os.getuid()
            and not (base.stat().st_mode & 0o077)
            and dest.stat().st_uid == os.getuid()
            and not (dest.stat().st_mode & 0o077)
            and not (dest / "ready").is_symlink()
            and runner.resolve() == runner
            and (dest / "ready").is_file()
            and (dest / ".venv/bin/python").is_file()
            and identity(runner.parent) == version
        )

    if ready():
        return runner
    if not consent or not consent():
        return None
    base.mkdir(parents=True, mode=0o700, exist_ok=True)
    if (
        base.resolve() != base
        or base.stat().st_uid != os.getuid()
        or base.stat().st_mode & 0o077
    ):
        raise ValueError("Choose an owner-only repository runtime directory")
    with (base / "lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if ready():
            return runner
        if dest.exists():
            raise ValueError(
                "Incomplete setup directory. Keep existing files and run setup in a fresh pilot home."
            )
        dest.mkdir(mode=0o700)
        try:
            runner.parent.mkdir(parents=True)
            for name in FILES:
                shutil.copyfile(source / name, runner.parent / name)
            runner.chmod(0o700)
            if identity(runner.parent) != version:
                raise ValueError("Runtime source changed during setup")
            deps = [
                line.strip()
                for line in (runner.parent / "requirements.txt")
                .read_text()
                .splitlines()
                if line.strip() and not line.startswith("tiktoken==")
            ]
            if install:
                install(dest, deps)
            else:
                venv.EnvBuilder(with_pip=True, symlinks=True).create(dest / ".venv")
                python = dest / ".venv/bin/python"
                subprocess.run(
                    [
                        str(python),
                        "-I",
                        "-m",
                        "pip",
                        "--isolated",
                        "--disable-pip-version-check",
                        "install",
                        "--only-binary=:all:",
                        *deps,
                    ],
                    check=True,
                    cwd=dest,
                )
                subprocess.run(
                    [str(runner), "deepwiki", "--help"],
                    check=True,
                    stdout=subprocess.DEVNULL,
                    cwd=dest,
                )
            (dest / "ready").touch(mode=0o600)
        except BaseException:
            # Only this invocation's own unpublished directory.
            shutil.rmtree(dest, ignore_errors=True)
            raise
    return runner


def main():
    if sys.version_info < (3, 12):
        raise SystemExit(
            "The optional repository dashboard requires Python 3.12 or later."
        )
    os.umask(0o077)
    home = Path(
        os.getenv("CMEM_REPO_HOME", str(Path.home() / ".claude-mem-lab/ri"))
    ).resolve()

    def consent():
        if sys.argv[1:3] != ["deepwiki", "setup"] or not sys.stdin.isatty():
            raise SystemExit(
                "Run claude-mem deepwiki setup interactively to prepare the optional local runtime."
            )
        print(
            "DeepWiki can index Git folders you choose and show a private Profile in the local Memory viewer."
        )
        print(
            "Setup downloads Python wheels from PyPI to an isolated environment. No models run during indexing."
        )
        return (
            input("Prepare the optional profile and choose folders? [y/N] ")
            .strip()
            .casefold()
            == "y"
        )

    try:
        runner = prepare(
            Path(__file__).resolve().parent, home / "runtime", consent=consent
        )
    except (ValueError, OSError, subprocess.SubprocessError) as e:
        raise SystemExit(
            "Local setup failed. Verify Python 3.12+, venv and compatible binary wheels. "
            + str(e)
        ) from None
    if runner:
        os.execv(str(runner), [str(runner), *sys.argv[1:]])


if __name__ == "__main__":
    main()
