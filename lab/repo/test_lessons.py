import subprocess
import unittest

import test_knowledge
from four_way import LESSON_ARMS, TOKENS, summarize
from indexer import scan
from lessons import augment, classify, entries, record, save_checks, summarize_checks
from main import forget
from workspace import context, refresh_checkout


class Lessons(unittest.TestCase):
    def setUp(self):
        test_knowledge.Knowledge.setUp(self)
        self.cfg = {"folders": [str(self.base)], "recall": True, "ranking": "lessons"}
        self.req = {"cwd": self.root, "prompt": "store job retry"}
        self.note = {
            "approach": "Store job retry state",
            "reason": "Concurrent consumers lost pending work",
            "evidence": "Queue test passed twice",
        }

    def add(self, kind, share=True, **values):
        return record(self.c, self.root, "jobs.ts", kind, self.note | values, share)

    def render(self, **cfg):
        return context(self.c, self.cfg | cfg, self.req)

    def test_private_and_modes(self):
        self.add("decision", False)
        self.assertNotIn("Concurrent", self.render())
        self.add("decision")
        self.add(
            "failure",
            approach="Retry jobs immediately",
            reason="Queue starved during store job retry",
        )
        self.add("success", approach="Store job retry with backoff")
        self.assertIn("Concurrent", self.render(ranking="decisions"))
        self.assertNotIn("starved", self.render(ranking="decisions"))
        self.assertNotIn("Concurrent", self.render(ranking="static"))
        self.assertIn("starved", self.render())
        self.assertIn("backoff", self.render())
        self.assertLessEqual(len(self.render()), 800)
        self.assertEqual(len(list(entries(self.c, self.root))), 4)

    def test_superseded_and_stale(self):
        self.add("failure")
        self.add("success", reason="Backoff restored pending work")
        self.assertNotIn("Concurrent", self.render())
        self.assertIn("Backoff", self.render())
        self.src.write_text("export function storeJob() {return false}")
        self.assertNotIn("Backoff", self.render())
        scan(self.c, self.path)
        self.assertEqual(next(entries(self.c, self.root))["status"], "changed")
        self.assertNotIn("Backoff", self.render())
        self.src.unlink()
        scan(self.c, self.path)
        self.assertEqual(next(entries(self.c, self.root))["status"], "removed")
        forget(self.c, self.root)
        self.assertFalse(list(entries(self.c, self.root)))

    def test_reject_private(self):
        for reason in [
            "<private>do not use",
            "http://example.test",
            "x\ny in multiple lines",
            "secret key string",
            "",
        ]:
            with self.assertRaises(ValueError):
                self.add("decision", reason=reason)
        self.assertFalse(
            augment("", "<private>retry", [], [], checks=[["Test outcome", 1, 0]])
        )

    def test_claims(self):
        self.assertIsNone(classify("Controller passes data to view"))
        self.assertEqual(classify("Build passed locally"), "reported pass")
        self.assertNotEqual(classify("No tests passed"), "reported pass")
        self.assertEqual(classify("Fix regression in queue"), "reported fix")
        self.assertEqual(classify("Build failed after retry"), "failure signal")

    def test_git_cache_scoped_and_gated(self):
        subprocess.run(["git", "-C", self.root, "add", "jobs.ts"], check=True)
        subprocess.run(
            [
                "git",
                "-C",
                self.root,
                "-c",
                "user.name=Tester",
                "-c",
                "user.email=test@example.invalid",
                "-c",
                "commit.gpgSign=false",
                "commit",
                "-qm",
                "Keep job retry isolated",
            ],
            check=True,
        )
        refresh_checkout(self.c, self.root, self.cfg | {"git_subjects": True})
        self.assertNotIn("isolated", self.render())
        self.assertIn("isolated", self.render(git_subjects=True))
        self.c.execute("update projects set head='changed'")
        self.assertNotIn("isolated", self.render(git_subjects=True))

    def test_checked_evidence(self):
        row = {"session": "alpha", "task": "first", "checks": {"queue retries": False}}
        save_checks(self.c, self.root, "jobs.ts", row)
        save_checks(self.c, self.root, "jobs.ts", row)
        self.assertIn('["queue retries", 0, 1]', self.render())
        self.assertNotIn("queue retries", self.render(ranking="decisions"))
        for key, value in (("taskId", "first"), ("sessionId", "alpha")):
            self.assertNotIn(
                "queue retries", context(self.c, self.cfg, self.req | {key: value})
            )
        with self.assertRaises(ValueError):
            save_checks(
                self.c, self.root, "jobs.ts", row | {"checks": {"queue retries": 1}}
            )
        self.assertEqual(
            summarize_checks(
                [("first", "a", row["checks"]), ("first", "a", row["checks"])], "other"
            ),
            [["queue retries", 0, 1]],
        )
        forget(self.c, self.root)
        self.assertFalse(self.c.execute("select * from lesson_checks").fetchall())

    def test_matching(self):
        r = [("decision", "note", "Keep retry work isolated", ["a"])]
        self.assertFalse(augment("", "retry", ["b"], r))
        self.assertIn("isolated", augment("", "retry", ["a"], r))
        self.assertFalse(augment("", "retry", [], r))
        self.assertEqual(augment("a" * 780, "retry", ["a"], r), "a" * 780)

    def test_comparison(self):
        rows = [
            dict(
                task="one",
                session=arm,
                method=arm,
                complete=1,
                tools=1,
                **dict.fromkeys(TOKENS, 1),
            )
            for arm in LESSON_ARMS
        ]
        self.assertIn("vs_decisions", summarize(rows, LESSON_ARMS)["lessons"])

    def test_memory_title_needs_consent_and_link(self):
        import sqlite3
        from unittest.mock import patch

        def memory():
            m = sqlite3.connect(":memory:")
            m.execute("create table observations(id integer primary key,title text)")
            m.execute(
                "insert into observations values(44, 'Job retry tests passed locally')"
            )
            return m

        with patch("workspace.memory", side_effect=memory) as connection:
            self.render(memory=True)
            self.render(lesson_titles=True)
            connection.assert_not_called()
            self.assertNotIn(
                "passed locally", self.render(memory=True, lesson_titles=True)
            )
            self.c.execute(
                "insert into memories values(?,?,?)", (self.root, "jobs.ts", 44)
            )
            self.assertIn(
                "passed locally", self.render(memory=True, lesson_titles=True)
            )
            self.assertNotIn(
                "passed locally",
                self.render(memory=True, lesson_titles=True, ranking="decisions"),
            )

    def test_unparsed_file_and_exclusion(self):
        import os
        from unittest.mock import patch

        swift = self.path / "Queue.swift"
        swift.write_text("struct Queue {}")
        refresh_checkout(self.c, self.root, self.cfg)
        record(self.c, self.root, swift.name, "success", self.note, True)
        self.assertIn("Concurrent", self.render())
        with patch.dict(os.environ, CLAUDE_MEM_EXCLUDED_PROJECTS=self.path.name):
            self.assertFalse(self.render())
        self.assertFalse(self.render(recall=False))
        self.assertNotIn(
            "Concurrent",
            context(self.c, self.cfg, self.req | {"prompt": "unrelated layout"}),
        )
