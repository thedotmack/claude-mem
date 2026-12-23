"""Optional private runtime for the POSIX CLI. Never installs into the source project."""

import fcntl
import hashlib
import os
import shutil
import signal
import subprocess
import sys
import venv
from pathlib import Path

FILES = (
    "context.py",
    "corpus.py",
    "graph_trace.py",
    "indexer.py",
    "lessons.py",
    "main.py",
    "postings.py",
    "recall.py",
    "scope.py",
    "THIRD-PARTY-LICENSE.txt",
    "workspace.py",
    "run",
    "requirements.txt",
    "runtime.py",
)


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
                    stdout=sys.stderr,
                    cwd=dest,
                )
                subprocess.run(
                    [str(runner), "repo-index", "--help"],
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


def stop_setup(_signum, _frame):
    """Stop pip with us, then let prepare() remove its half-built directory."""
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    os.killpg(os.getpgrp(), signal.SIGTERM)
    raise SystemExit("Local setup was stopped before it finished.")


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
        if (
            sys.argv[1:4] == ["repo-index", "enroll", "--json-request"]
            and os.getenv("CMEM_REPO_CONFIRM_RUNTIME_INSTALL") == "1"
        ):
            # The worker stops a setup that runs too long. Use our own process
            # group so stop_setup() reaches pip and never the worker.
            if os.getpgrp() != os.getpid():
                os.setpgrp()
            signal.signal(signal.SIGTERM, stop_setup)
            return True
        if sys.argv[1:3] != ["repo-index", "setup"] or not sys.stdin.isatty():
            raise SystemExit(
                "Run claude-mem repo-index setup interactively to prepare the optional local runtime."
            )
        print(
            "Local repository indexing can build a file and symbol index for Git folders you choose."
        )
        print(
            "Setup downloads Python wheels from PyPI to an isolated environment. No models run during indexing."
        )
        return (
            input("Prepare the optional local repository index and choose folders? [y/N] ")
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
