"""Synthetic checkout metadata only. The fixture has no messages or tool data."""

import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from studyctl import coverage

DAY = 86_400_000
END = 1_800_000_000_000


class StudyCoverage(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name).resolve()
        self.root = self.home / "first"
        self.second = self.home / "another"
        for path in (self.root, self.second, self.root / "nested"):
            (path / ".git").mkdir(parents=True)
        (self.root / "alias").symlink_to(self.second, target_is_directory=True)
        self.enabled = self.home / "enabled.json"
        self.enabled.write_text(json.dumps({"roots": [str(self.root)]}))
        self.db = self.home / "claude-mem.db"
        env = patch.dict(
            os.environ,
            {
                "HOME": str(self.home),
                "CLAUDE_MEM_DATA_DIR": str(self.home),
                "CLAUDE_MEM_DISABLED": "false",
                "CLAUDE_MEM_REPO_RECALL_PAUSED": "false",
                "CLAUDE_MEM_EXCLUDED_PROJECTS": "skip,excluded-label",
            },
        )
        env.start()
        self.addCleanup(env.stop)
        with closing(sqlite3.connect(self.db)) as c, c:
            c.execute("""create table sdk_sessions(
                cwd,project,platform_source,content_session_id,started_at_epoch)""")
            for index, (cwd, label, client, age) in enumerate(
                [
                    (self.root, "example", "claude", 14 * DAY),
                    (self.root / "src", "example", "claude", DAY),
                    (self.root / "src", "example", "codex", 1),
                    (self.root, "example", "other-client", 1),
                    (self.root, "example", "claude", 14 * DAY + 1),
                    (self.root, "example", "claude", 0),
                    (self.root / "nested", "example", "claude", DAY),
                    (self.root / "skip", "example", "claude", DAY),
                    (self.root / "alias", "example", "claude", DAY),
                    (self.root, "excluded-label", "claude", DAY),
                    (self.root, "cmem-bench", "claude", DAY),
                    (self.second, "example", "codex", DAY),
                ]
            ):
                c.execute(
                    "insert into sdk_sessions values(?,?,?,?,?)",
                    (str(cwd), label, client, str(index), END - age),
                )
            c.executemany(
                "insert into sdk_sessions values(?,?,?,?,?)",
                [
                    (str(self.root), "example", "claude", uid, END - 1)
                    for uid in ("duplicate", "duplicate", None, "")
                ],
            )

    def test_counts_recorded_starts_without_prompts_or_identifiers(self):
        result = coverage([], base=self.home, until=END)
        self.assertEqual(
            result["recorded_starts"], {"claude": 2, "codex": 1, "other": 1}
        )
        self.assertEqual(result["active_roots"], {"claude": 1, "codex": 1, "other": 1})
        self.assertEqual(result["since_ms"], END - 14 * DAY)
        for value in (str(self.home), "example", "other-client", "duplicate"):
            self.assertNotIn(value, json.dumps(result))
        roots = [str(self.root), str(self.second), str(self.second)]
        result = coverage(roots, base=self.home, until=END)
        self.assertEqual(result["roots"], 2)
        self.assertEqual(result["active_roots"]["codex"], 2)

    def test_an_unavailable_saved_checkout_does_not_hide_other_activity(self):
        absent = self.home / "removed"
        former = self.root / "nested"
        (former / ".git").rmdir()
        roots = [
            str(p)
            for p in (absent, self.root, self.second, self.root / "alias", former)
        ]
        self.enabled.write_text(json.dumps({"roots": roots}))
        before = self.enabled.read_bytes()
        with patch.dict(
            os.environ, {"CLAUDE_MEM_EXCLUDED_PROJECTS": "another,skip,excluded-label"}
        ):
            result = coverage([], base=self.home, until=END)
        self.assertEqual(result["roots"], 1)
        self.assertEqual(result["unavailable_roots"], 4)
        self.assertEqual(
            result["recorded_starts"], {"claude": 2, "codex": 1, "other": 1}
        )
        self.assertNotIn("removed", json.dumps(result))
        self.assertEqual(self.enabled.read_bytes(), before)
        self.assertFalse(absent.exists())
        with self.assertRaises(ValueError):
            coverage([str(absent)], base=self.home)
        self.enabled.write_text(json.dumps({"roots": [str(absent)]}))
        with self.assertRaises(ValueError):
            coverage([], base=self.home, until=END)

    def test_legacy_seconds_share_the_window_and_duplicate_check(self):
        end = END + 500
        start = end - 14 * DAY
        cases = [
            ("before", start // 1000, "claude"),
            ("at_start", start / 1000, "claude"),
            ("inside", start // 1000 + 1, None),
            ("last_second", end // 1000, "claude"),
            ("at_end", end / 1000, "claude"),
            ("after", end // 1000 + 1, "claude"),
            ("both_units", END, "claude"),
            ("both_units", END // 1000, "claude"),
        ]
        with closing(sqlite3.connect(self.db)) as c, c:
            c.executemany(
                "insert into sdk_sessions values(?,?,?,?,?)",
                [
                    (str(self.second), "example", client, uid, at)
                    for uid, at, client in cases
                ],
            )
        result = coverage([str(self.second)], until=end)
        self.assertEqual(
            result["recorded_starts"], {"claude": 3, "codex": 1, "other": 0}
        )

    def test_requires_explicit_permitted_roots_or_enabled_trial(self):
        self.enabled.unlink()
        for roots in ([], [""], [str(self.home)], [str(self.root / "alias")]):
            with self.assertRaises(ValueError):
                coverage(roots, base=self.home)
        for key, value in (
            ("CLAUDE_MEM_REPO_RECALL_PAUSED", "1"),
            ("CLAUDE_MEM_EXCLUDED_PROJECTS", "first"),
        ):
            with patch.dict(os.environ, {key: value}), self.assertRaises(ValueError):
                coverage([str(self.root)], base=self.home)

    def test_rejects_changed_enrollment_before_returning_counts(self):
        def changed():
            self.enabled.write_text(json.dumps({"roots": [str(self.second)]}))
            return sqlite3.connect(self.db.as_uri() + "?mode=ro", uri=True)

        with patch("signals.memory", changed), self.assertRaises(ValueError):
            coverage([], base=self.home, until=END)

    def test_cli_reads_without_enrolling_or_disabling(self):
        files = {self.db, self.enabled}
        before = {p: p.read_bytes() for p in files}
        cli = Path(__file__).with_name("studyctl.py")
        data = subprocess.check_output(
            [sys.executable, str(cli), "coverage", str(self.root)], text=True
        )
        self.assertEqual(json.loads(data)["roots"], 1)
        self.assertEqual({p: p.read_bytes() for p in files}, before)
        self.assertFalse((self.home / ".claude" / "settings.json").exists())
        self.assertFalse((self.home / ".claude-mem-lab" / "study100").exists())
        active = self.home / ".claude-mem-lab" / "study100"
        active.mkdir(parents=True)
        self.enabled.rename(active / "enabled.json")
        data = subprocess.check_output(
            [sys.executable, str(cli), "coverage"], text=True
        )
        self.assertEqual(json.loads(data)["roots"], 1)
        self.assertEqual((active / "enabled.json").read_bytes(), before[self.enabled])
        self.assertEqual(list(active.iterdir()), [active / "enabled.json"])
