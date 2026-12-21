"""Disposable checkouts and user homes. No installed settings, observer or model."""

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

import handoff_review
import handoff_starts as starts


class HandoffStarts(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name).resolve()
        self.base = self.home / ".claude-mem-lab" / "handoff-starts"
        self.origin = self.home / "work"
        self.target = self.origin / "repo"
        self.other = self.home / "second"
        env = patch.dict(
            os.environ,
            {
                "HOME": str(self.home),
                "CLAUDE_MEM_DATA_DIR": str(self.home / "history"),
                "CLAUDE_MEM_DISABLED": "0",
                "CLAUDE_MEM_REPO_RECALL_PAUSED": "0",
                "CLAUDE_MEM_EXCLUDED_PROJECTS": "",
                "CLAUDE_CODE_ENTRYPOINT": "cli",
            },
        )
        env.start()
        self.addCleanup(env.stop)
        for p in (self.origin, self.target, self.other):
            p.mkdir(parents=True)
            self.git(p, "init", "-q")
            if p == self.origin:
                continue
            (p / "source.py").write_text("value = 1\n")
            self.git(p, "add", "source.py")
            self.git(p, "commit", "-qm", "Example")
        (self.other / "local.txt").write_text("unrelated")
        self.head = self.git(self.target, "rev-parse", "HEAD").strip()
        starts.prepare(self.base, str(self.origin), [str(self.target), str(self.other)])
        self.event = {
            "hook_event_name": "SessionStart",
            "source": "startup",
            "session_id": "session-marker-232",
            "cwd": str(self.origin),
            "prompt": "do not save this",
            "session_title": "do not save this",
        }

    def git(self, p, *args):
        return subprocess.check_output(
            [
                "git",
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.invalid",
                "-c",
                "commit.gpgsign=false",
                "-C",
                str(p),
                *args,
            ],
            text=True,
        )

    def rows(self):
        with closing(sqlite3.connect(self.base / starts.LEDGER)) as c:
            return list(c.execute("select * from starts order by rowid"))

    def run_cli(self, *args, event=None, home=None):
        return subprocess.run(
            [sys.executable, "-I", "-B", str(self.base / "handoff_starts.py"), *args],
            env={**os.environ, "HOME": str(home or self.home)},
            capture_output=True,
            check=True,
            input=json.dumps(event).encode(),
            timeout=4,
        )

    def test_no_changes_before_enable_and_silent_frozen_hooks(self):
        self.assertFalse(starts.report(self.base)["enabled"])
        self.run_cli("hook", "codex", event=self.event)
        self.assertFalse(self.rows())
        self.run_cli("enable")
        for client in starts.CLIENTS:
            for _ in range(2):
                result = self.run_cli("hook", client, event=self.event)
                self.assertEqual((result.stdout, result.stderr), (b"", b""))
        self.assertEqual(len(self.rows()), 2)
        self.assertNotEqual(self.rows()[0][0], self.rows()[1][0])
        for key, client, origin, beg, end, entries in self.rows():
            self.assertEqual(origin, 0)
            self.assertLessEqual(beg, end)
            self.assertEqual(json.loads(entries), [self.head, None])
        persisted = (self.base / starts.LEDGER).read_bytes()
        for value in (
            "do not save this",
            "session-marker-232",
            str(self.target),
            "source.py",
            "local.txt",
        ):
            self.assertNotIn(value.encode(), persisted)
        self.assertFalse((self.home / ".codex" / "hooks.json").exists())
        self.assertFalse((self.home / ".claude" / "settings.json").exists())
        self.run_cli("disable")
        self.run_cli("hook", "claude", event={**self.event, "session_id": "new"})
        self.assertEqual(len(self.rows()), 2)

    def test_only_fresh_local_interactive_launch_in_permitted_scope(self):
        starts.enable(self.base)
        for update in (
            {"source": "fork"},
            {"source": "resume"},
            {"source": "clear"},
            {"source": "compact"},
            {"hook_event_name": "UserPromptSubmit"},
            {"agent_id": "child"},
            {"review_only": True},
            {"tool_target_is_remote": True},
            {"cwd": str(self.home)},
            {"cwd": ""},
            {"session_id": ""},
        ):
            starts.record(self.base, "codex", {**self.event, **update})
        with patch.dict(os.environ, {"CLAUDE_CODE_ENTRYPOINT": "sdk-py"}):
            starts.record(self.base, "claude", self.event)
        alias = self.origin / "alias"
        alias.symlink_to(self.target)
        nested = self.target / "nested"
        (nested / ".git").mkdir(parents=True)
        for p in (nested, alias):
            starts.record(self.base, "codex", {**self.event, "cwd": str(p)})
        with patch.dict(os.environ, {"CLAUDE_MEM_REPO_RECALL_PAUSED": "true"}):
            self.run_cli("hook", "codex", event=self.event)
        with patch.dict(os.environ, {"CLAUDE_MEM_EXCLUDED_PROJECTS": "work"}):
            starts.record(self.base, "claude", self.event)
        self.assertFalse(self.rows())

    def test_unselected_folder_in_workspace_and_changed_worktree_marker(self):
        starts.enable(self.base)
        unrelated = self.origin / "unrelated"
        unrelated.mkdir()
        starts.record(self.base, "codex", {**self.event, "cwd": str(unrelated)})
        self.assertFalse(self.rows())
        pointer = unrelated / ".git"
        pointer.write_text("gitdir: one")
        saved = starts.identity(str(unrelated))
        pointer.write_text("gitdir: two")
        self.assertFalse(starts.same(saved))

    def test_direct_start_only_snapshots_target_and_no_fallback_on_change(self):
        starts.enable(self.base)
        (self.other / "local.txt").unlink()
        starts.record(self.base, "codex", {**self.event, "cwd": str(self.target)})
        self.assertEqual(self.rows()[0][2], 1)
        self.assertEqual(json.loads(self.rows()[0][5]), [self.head, None])
        self.target.rename(self.origin / "moved")
        self.target.mkdir()
        self.git(self.target, "init", "-q")
        starts.record(self.base, "claude", {**self.event, "cwd": str(self.target)})
        self.assertEqual(len(self.rows()), 1)
        self.assertEqual(starts.report(self.base)["clients"]["codex"]["starts"], 0)

    def test_dirty_unborn_timeout_and_selection_withdrawal(self):
        starts.enable(self.base)
        (self.target / "source.py").write_text("value = 2\n")
        starts.record(self.base, "codex", self.event)
        self.assertEqual(json.loads(self.rows()[0][5]), [None, None])
        plan, _ = starts.selection(self.base)
        self.assertIsNone(starts.baseline(plan["paths"][0], float("inf")))
        with patch("handoff_starts.SECONDS", 0):
            self.assertEqual(starts.snapshot(plan, 0), [None, None])

        def withdraw(*args):
            (self.base / "enabled.json").unlink()
            return [self.head, None]

        with patch("handoff_starts.snapshot", withdraw):
            starts.record(self.base, "claude", self.event)
        self.assertEqual(len(self.rows()), 1)

    def history_fixture(self):
        starts.enable(self.base)
        starts.record(self.base, "codex", self.event)
        _, _, _, opened, captured, _ = self.rows()[0]
        self.when = captured + 1500
        store = starts.data_directory()
        store.mkdir()
        self.history = sqlite3.connect(store / "claude-mem.db")
        self.addCleanup(self.history.close)
        self.history.executescript("""
          create table sdk_sessions(id,content_session_id,memory_session_id,cwd,project,platform_source,started_at_epoch);
          create table user_prompts(id,session_db_id,prompt_number,created_at_epoch,submitted_by_agent_id);
          create table private_prompt_turns(session_db_id,prompt_number,created_at_epoch);
          create table observations(id,memory_session_id,project,prompt_number,created_at_epoch,agent_id,occurrence_count);
          create table observation_files(observation_id,path);
          create table tool_uses(session_db_id,created_at_epoch);
        """)
        with self.history as c:
            c.execute(
                "insert into sdk_sessions values(1,?,'memory',?,'example','codex',?)",
                (self.event["session_id"], str(self.origin), opened / 1000),
            )
            c.execute(
                "insert into user_prompts values(1,1,1,?,'')", (self.when / 1000,)
            )
            c.execute(
                "insert into user_prompts values(2,1,2,?,null)", (self.when + 5000,)
            )
            c.execute(
                "insert into observations values(1,'memory','example',1,?,'',1)",
                (self.when + 300,),
            )
            c.execute(
                "insert into observation_files values(1,?)",
                (str(self.target / "source.py"),),
            )
            c.execute(
                "insert into observations values(2,'memory','example',2,?,null,1)",
                (self.when + 7000,),
            )
            c.execute(
                "insert into observation_files values(2,?)",
                (str(self.other / "next.py"),),
            )

    def review(self):
        with patch("handoff_starts.now", return_value=self.when + 10_000):
            return handoff_review.inspect(self.base)

    def test_independent_checkout_label_needs_a_pre_prompt_revision(self):
        self.history_fixture()
        before = self.rows()
        # Later edits to the live checkout must not change the earlier receipt.
        (self.target / "source.py").write_text("value = 9\n")
        result = self.review()
        self.assertEqual(
            result["codex"],
            {
                "starts": 1,
                "matched_sessions": 1,
                "first_requests": 1,
                "one_target": 1,
                "with_base": 1,
                "relative_one_target": 0,
                "relative_with_base": 0,
            },
        )
        self.assertEqual(sum(result["claude"].values()), 0)
        self.assertNotIn(self.head, json.dumps(result))
        self.assertEqual(before, self.rows())
        with self.history as c:
            c.execute(
                "update observation_files set path=? where observation_id=1",
                (str(self.other / "changed.py"),),
            )
        result = self.review()["codex"]
        self.assertEqual(result["one_target"], 1)
        self.assertEqual(result["with_base"], 0)

    def test_rejects_foreign_mixed_late_and_hidden_records(self):
        self.history_fixture()
        with patch.dict(os.environ, {"CLAUDE_MEM_EXCLUDED_PROJECTS": "repo"}):
            self.assertEqual(self.review()["codex"]["one_target"], 0)
        for path in (
            self.other / "another.py",
            self.home / "foreign.py",
            self.target / ".env",
            Path("source.py"),
        ):
            with self.history as c:
                c.execute("insert into observation_files values(1,?)", (str(path),))
            self.assertEqual(self.review()["codex"]["one_target"], 0)
            with self.history as c:
                c.execute("delete from observation_files where path=?", (str(path),))
        with self.history as c:
            c.execute(
                "update observations set created_at_epoch=? where id=1",
                (self.when + 5000,),
            )
        self.assertEqual(self.review()["codex"]["one_target"], 0)

    def test_rejects_late_start_prior_tools_child_and_duplicate_identity(self):
        self.history_fixture()
        with self.history as c:
            c.execute(
                "update user_prompts set created_at_epoch=? where id=1",
                (self.when - 1700,),
            )
        self.assertEqual(self.review()["codex"]["first_requests"], 0)
        with self.history as c:
            c.execute(
                "update user_prompts set created_at_epoch=?,submitted_by_agent_id='sub' where id=1",
                (self.when,),
            )
        self.assertEqual(self.review()["codex"]["first_requests"], 0)
        with self.history as c:
            c.execute("update user_prompts set submitted_by_agent_id=null where id=1")
            c.execute("insert into tool_uses values(1,?)", (self.when - 1,))
        self.assertEqual(self.review()["codex"]["first_requests"], 0)
        with self.history as c:
            c.execute("insert into sdk_sessions select * from sdk_sessions")
        self.assertEqual(self.review()["codex"]["matched_sessions"], 0)

    def relative_fixture(self):
        self.history_fixture()
        with self.history as c:
            c.execute(
                "update observation_files set path='repo/source.py' where observation_id=1"
            )
            for column in (
                "observation_id",
                "cwd",
                "prompt_number",
                "agent_id",
                "content_session_id",
                "memory_session_id",
                "project",
                "platform_source",
            ):
                c.execute(f"alter table tool_uses add column {column}")
            c.execute(
                """insert into tool_uses values(1,?,1,?,1,null,?,'memory','example','codex')""",
                (self.when + 100, str(self.origin), self.event["session_id"]),
            )

    def test_relative_paths_separate_and_require_earlier_file(self):
        self.relative_fixture()
        result = self.review()["codex"]
        self.assertEqual((result["one_target"], result["with_base"]), (0, 0))
        self.assertEqual(
            (result["relative_one_target"], result["relative_with_base"]), (1, 1)
        )
        (self.target / "added.py").write_text("later")
        with self.history as c:
            c.execute(
                "update observation_files set path='repo/added.py' where observation_id=1"
            )
        result = self.review()["codex"]
        self.assertEqual(
            (result["relative_one_target"], result["relative_with_base"]), (1, 0)
        )
        self.assertNotIn("added.py", json.dumps(result))
        self.assertNotIn(self.head, json.dumps(result))
        self.assertFalse(
            handoff_review.corroborated(str(self.target), self.head, {"*.py"})
        )

    def test_relative_paths_reject_conflicting_or_absent_tool_provenance(self):
        self.relative_fixture()
        for column, value in (
            ("cwd", str(self.target)),
            ("session_db_id", 3),
            ("agent_id", "sub"),
            ("project", "other"),
            ("platform_source", "claude"),
            ("created_at_epoch", self.when + 5000),
            ("prompt_number", 2),
            ("content_session_id", "other"),
            ("memory_session_id", "other"),
            ("cwd", None),
        ):
            with self.subTest(column=column), self.history as c:
                c.execute("insert into tool_uses select * from tool_uses")
                c.execute(f"update tool_uses set {column}=? where rowid=2", (value,))
                c.commit()  # The reviewer opens a separate read-only connection.
                self.assertEqual(self.review()["codex"]["relative_one_target"], 0)
                c.execute("delete from tool_uses where rowid=2")
        with self.history as c:
            c.execute(
                "insert into observations values(3,'memory','example',1,?,null,1)",
                (self.when + 400,),
            )
            c.execute("insert into observation_files values(3,'repo/source.py')")
        self.assertEqual(self.review()["codex"]["relative_one_target"], 0)
        with self.history as c:
            c.execute("delete from observation_files where observation_id=3")
            c.execute("delete from tool_uses")
        self.assertEqual(self.review()["codex"]["relative_one_target"], 0)

    def test_relative_paths_reject_mixed_unsafe_and_unreviewed_destinations(self):
        self.relative_fixture()
        (self.target / "link.py").symlink_to(self.target / "source.py")
        (self.target / ".env").write_text("fixture")
        nested = self.target / "nested"
        (nested / ".git").mkdir(parents=True)
        (nested / "source.py").touch()
        for path in (
            str(self.target / "source.py"),
            "source.py",
            "repo/other.py",
            "../repo/source.py",
            "repo//source.py",
            "./repo/source.py",
            "repo/link.py",
            "repo/nested/source.py",
            "repo/.env",
            "$HOME/repo/source.py",
            "repo/../repo/source.py",
        ):
            with self.subTest(path=path), self.history as c:
                c.execute("insert into observation_files values(1,?)", (path,))
                c.commit()
                r = self.review()["codex"]
                self.assertEqual((r["one_target"], r["relative_one_target"]), (0, 0))
                c.execute(
                    "delete from observation_files where observation_id=1 and path=?",
                    (path,),
                )
        with patch.dict(os.environ, {"CLAUDE_MEM_EXCLUDED_PROJECTS": "repo"}):
            self.assertEqual(self.review()["codex"]["relative_one_target"], 0)

    def test_rejects_nonfirst_request_and_equal_receipt_time(self):
        self.history_fixture()
        with self.history as c:
            c.execute("update user_prompts set prompt_number=4 where id=1")
        self.assertEqual(self.review()["codex"]["first_requests"], 0)
        with self.history as c:
            c.execute(
                "update user_prompts set prompt_number=1, created_at_epoch=? where id=1",
                (self.when - 1500,),
            )
        self.assertEqual(self.review()["codex"]["first_requests"], 0)

    def test_private_opening_or_conflicting_anchor_is_never_a_fresh_request(self):
        self.history_fixture()
        for number, at in (
            (1, self.when - 500),
            (1, self.when + 1),
            (2, self.when),
            (3, self.when - 1),
        ):
            with self.history as c:
                c.execute("delete from private_prompt_turns")
                c.execute(
                    "insert into private_prompt_turns values(1,?,?)",
                    (number, at / 1000),
                )
            self.assertEqual(self.review()["codex"]["first_requests"], 0)
        with self.history as c:
            c.execute("update user_prompts set prompt_number=2 where id=1")
            c.execute("delete from user_prompts where id=2")
            c.execute("update private_prompt_turns set prompt_number=1")
        self.assertEqual(self.review()["codex"]["first_requests"], 0)

    def test_private_next_turn_closes_the_window_for_both_path_formats(self):
        self.history_fixture()
        with self.history as c:
            c.execute(
                "insert into private_prompt_turns values(42,1,?)", (self.when - 50,)
            )
            c.execute(
                "insert into private_prompt_turns values(1,2,?)",
                ((self.when + 400) / 1000,),
            )
        self.assertEqual(self.review()["codex"]["with_base"], 1)
        with self.history as c:
            c.execute(
                "update private_prompt_turns set created_at_epoch=? where session_db_id=1",
                (self.when + 300,),
            )
        r = self.review()["codex"]
        self.assertEqual(
            (r["first_requests"], r["one_target"], r["with_base"]), (1, 0, 0)
        )
        with self.history as c:
            c.execute(
                "update observation_files set path='repo/source.py' where observation_id=1"
            )
        self.assertEqual(self.review()["codex"]["relative_one_target"], 0)

    def test_receipt_limit_expiry_and_changed_selection(self):
        starts.enable(self.base)
        with patch(
            "handoff_starts.now", return_value=starts.now() + starts.DURATION + 100
        ):
            starts.record(self.base, "codex", self.event)
        self.assertFalse(self.rows())
        with patch("handoff_starts.snapshot", return_value=[self.head, None]):
            for i in range(starts.LIMIT + 2):
                starts.record(self.base, "codex", {**self.event, "session_id": str(i)})
        self.assertEqual(len(self.rows()), starts.LIMIT)
        self.assertFalse(starts.report(self.base)["enabled"])
        plan = self.base / "selection.json"
        plan.write_text(plan.read_text() + " ")
        self.assertIsNone(starts.active(self.base))
