import os
import shutil
import sqlite3
import tempfile
import unittest
from contextlib import closing
from unittest.mock import patch

import _paths  # noqa: F401
from acr import snapshot


class DbPath(unittest.TestCase):
    def test_env_override(self):
        self.assertEqual(snapshot.db_path({"CLAUDE_MEM_DATA_DIR": "/data/mem"}), os.path.join("/data/mem", "claude-mem.db"))

    def test_default_is_home_claude_mem(self):
        expected = os.path.join(os.path.expanduser("~"), ".claude-mem", "claude-mem.db")
        self.assertEqual(snapshot.db_path({}), expected)
        self.assertEqual(snapshot.db_path({"CLAUDE_MEM_DATA_DIR": ""}), expected)


class Backup(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="acr-snap-")
        self.live = os.path.join(self.tmp, "live", "claude-mem.db")
        os.makedirs(os.path.dirname(self.live))
        db = sqlite3.connect(self.live)
        db.execute("PRAGMA journal_mode=WAL")
        db.execute("CREATE TABLE sdk_sessions (content_session_id TEXT, project TEXT, started_at_epoch INTEGER)")
        db.executemany("INSERT INTO sdk_sessions VALUES (?,?,?)", [("s1", "p", 1), ("s2", "q", 2)])
        db.commit()
        db.close()
        self.writer = sqlite3.connect(self.live)
        self.writer.execute("PRAGMA wal_autocheckpoint=0")
        self.writer.execute("INSERT INTO sdk_sessions VALUES (?,?,?)", ("s3", "r", 3))
        self.writer.commit()

    def tearDown(self):
        self.writer.close()
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_snapshot_is_a_faithful_copy_and_live_is_untouched(self):
        before = os.stat(self.live)
        out = os.path.join(self.tmp, "out")
        snap = snapshot.snapshot(out, live=self.live)
        self.assertEqual(snap, os.path.join(out, "snapshot.db"))
        after = os.stat(self.live)
        self.assertEqual((before.st_mtime_ns, before.st_size), (after.st_mtime_ns, after.st_size))
        db = snapshot.open_snapshot(snap)
        rows = db.execute("SELECT content_session_id, project FROM sdk_sessions ORDER BY 1").fetchall()
        db.close()
        self.assertEqual([tuple(r) for r in rows], [("s1", "p"), ("s2", "q"), ("s3", "r")])
        # a second run replaces the stale snapshot
        snap2 = snapshot.snapshot(out, live=self.live)
        self.assertEqual(snap, snap2)

    def test_env_resolution_used_when_live_not_given(self):
        with patch.dict(os.environ, CLAUDE_MEM_DATA_DIR=os.path.dirname(self.live)):
            snap = snapshot.snapshot(os.path.join(self.tmp, "out2"))
        self.assertTrue(os.path.exists(snap))

    def test_missing_db_is_a_clear_error(self):
        with self.assertRaises(FileNotFoundError):
            snapshot.snapshot(os.path.join(self.tmp, "out3"), live=os.path.join(self.tmp, "nope.db"))

    def test_relative_database_path(self):
        cwd = os.getcwd()
        try:
            os.chdir(self.tmp)
            snap = snapshot.snapshot(os.path.join(self.tmp, "out-relative"), live=os.path.join("live", "claude-mem.db"))
        finally:
            os.chdir(cwd)
        with closing(snapshot.open_snapshot(snap)) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM sdk_sessions").fetchone()[0], 3)


class LiteralPaths(unittest.TestCase):
    def test_directory_names_are_not_sqlite_uri_syntax(self):
        names = ["memory#notes", "memory%25notes", "memory notes 研究"]
        if os.name != "nt": names.append("memory?notes")
        for name in names:
            with self.subTest(directory=name), tempfile.TemporaryDirectory(prefix="acr-snap-path-") as root:
                folder = os.path.join(root, name); os.mkdir(folder)
                live = os.path.join(folder, "claude-mem.db")
                with closing(sqlite3.connect(live)) as writer:
                    writer.execute("PRAGMA journal_mode=WAL")
                    writer.execute("PRAGMA wal_autocheckpoint=0")
                    writer.execute("CREATE TABLE marker (value TEXT)")
                    writer.execute("INSERT INTO marker VALUES ('literal source')")
                    writer.commit()
                    before = os.stat(live)
                    snap = snapshot.snapshot(os.path.join(root, "out"), live=live)
                    self.assertFalse(os.path.exists(os.path.join(root, "memory")), "snapshot created a different database from the URI prefix")
                    with closing(snapshot.open_snapshot(snap)) as db:
                        self.assertEqual(db.execute("SELECT value FROM marker").fetchone()[0], "literal source")
                    after = os.stat(live)
                    self.assertEqual((before.st_mtime_ns, before.st_size), (after.st_mtime_ns, after.st_size))


if __name__ == "__main__":
    unittest.main()
