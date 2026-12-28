"""Read-only snapshot of the claude-mem SQLite database (plan Phase 1.3).

The live DB runs in WAL mode (src/services/sqlite/connection.ts:53-55), so a plain file copy
is wrong; the sqlite3 backup API is used instead. The live connection is opened with
`mode=ro` and closed right after the backup. Nothing here ever writes to the live DB.
"""
import json
import os
import sqlite3
from pathlib import Path

DB_FILE = "claude-mem.db"
SNAPSHOT_FILE = "snapshot.db"


def data_dir(env=None):
    """Match src/shared/data-dir.ts: environment, home settings redirect, then ~/.claude-mem."""
    env = os.environ if env is None else env
    home = os.path.expanduser("~")
    directory = env.get("CLAUDE_MEM_DATA_DIR")
    if not directory:
        default = Path(home, ".claude-mem")
        try:
            settings = json.loads((default / "settings.json").read_text(encoding="utf-8-sig"))
        except (OSError, ValueError):
            return str(default)
        if not isinstance(settings, dict):
            return str(default)
        nested = settings.get("env")
        if isinstance(nested, dict) and any(key.startswith("CLAUDE_MEM_") for key in nested):
            settings = nested
        directory = settings.get("CLAUDE_MEM_DATA_DIR")
        if not isinstance(directory, str) or not directory:
            return str(default)
    if directory == "~":
        return home
    if directory.startswith("~/") or (os.name == "nt" and directory.startswith("~\\")):
        return os.path.join(home, directory[2:])
    return directory


def db_path(env=None):
    return os.path.join(data_dir(env), DB_FILE)


def snapshot(outdir, live=None):
    """Copy the live DB into <outdir>/snapshot.db via the backup API; return the snapshot path."""
    live = live or db_path()
    if not os.path.exists(live):
        raise FileNotFoundError(f"claude-mem database not found at {live} "
                                f"(set CLAUDE_MEM_DATA_DIR if it lives elsewhere)")
    os.makedirs(outdir, exist_ok=True)
    snap = os.path.join(outdir, SNAPSHOT_FILE)
    stale = [snap + ext for ext in ("", "-wal", "-shm", "-journal") if os.path.exists(snap + ext)]
    # A previous snapshot can itself be the input to an offline report.
    if any(os.path.samefile(live, path) for path in stale):
        raise ValueError("Snapshot output would overwrite the source database. Choose a different output directory.")
    for path in stale:
        os.remove(path)
    # copied from /workspace/weekly-cost-workflow/weekly_report.py:17
    # src = sqlite3.connect(f"file:{LIVE}?mode=ro", uri=True); dst = sqlite3.connect(SNAP); src.backup(dst); dst.close(); src.close()
    src = sqlite3.connect(Path(live).absolute().as_uri() + "?mode=ro", uri=True)
    try:
        dst = sqlite3.connect(snap)
        try:
            src.backup(dst)
        finally:
            dst.close()
    finally:
        src.close()
    return snap


def open_snapshot(snap):
    """Open a snapshot for querying (row_factory=Row, as weekly_report.py:18)."""
    db = sqlite3.connect(snap)
    db.row_factory = sqlite3.Row
    return db
