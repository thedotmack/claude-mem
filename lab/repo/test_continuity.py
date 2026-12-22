"""Real Git and SQLite fixtures with isolated homes. No user data or model calls."""

import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

import affinity
import continuity
import episodes
import main
import personal
import profile_graph
import workspace
from context import candidates
from indexer import db, scan
from lessons import record
from recall import Index

DAY = profile_graph.DAY


def source(m, root, now):
    m.executescript("""
        create table sdk_sessions(id,memory_session_id,content_session_id,project,cwd,platform_source,started_at_epoch);
        create table observations(id,memory_session_id,project,type,title,created_at_epoch,files_read,files_modified);
        create table observation_files(path,observation_id);
        create table user_prompts(id,session_db_id,prompt_text,submitted_by_agent_id,created_at_epoch);
        create table session_summaries(memory_session_id,project,request);
        create table tool_uses(session_db_id,tool_name,tool_input,cwd,created_at_epoch,observation_id);
    """)
    for i in (1, 2, 3):
        ref = "m" + str(i)
        m.execute(
            "insert into sdk_sessions values(?,?,?,?,?,?,?)",
            (i, ref, "s" + str(i), "sample", root, "claude", now - i * DAY),
        )
        m.execute(
            "insert into user_prompts values(?,?,?,null,?)",
            (i, i, "show me the preview", now - i * DAY),
        )
        m.execute(
            "insert into observations values(?,?,?,?,?,?,?,?)",
            (
                i,
                ref,
                "sample",
                "decision" if i == 1 else "change",
                "Preserve cursor pagination after restart",
                now - i * DAY,
                "[]",
                '["adapter.py"]',
            ),
        )
        m.execute("insert into observation_files values(?,?)", ("adapter.py", i))
    m.commit()


class Continuity(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.home = Path(folder.name).resolve()
        self.repo = self.home / "demo"
        self.repo.mkdir()
        self.root = str(self.repo)
        self.directory = self.home / "profile"
        self.c = db(self.home / "db")
        self.addCleanup(self.c.close)
        self.m = sqlite3.connect(":memory:")
        self.addCleanup(self.m.close)
        self.now = int(time.time() * 1000)
        source(self.m, self.root, self.now)
        self.git("init", "-q")
        for i in range(3):
            (self.repo / "adapter.py").write_text(
                f"def renderDashboard(): return {i}\n"
            )
            (self.repo / "test_adapter.py").write_text(f"assert {i} == {i}\n")
            self.git("add", "adapter.py", "test_adapter.py")
            self.git("commit", "-qm", "Fixture")
        self.now = int(time.time() * 1000)
        scan(self.c, self.repo, fingerprints=True)
        affinity.refresh(self.c, self.root)
        self.cfg = {
            "folders": [self.root],
            "recall": True,
            "memory": True,
            "ranking": "continuity",
        }
        self.refresh()

    def git(self, *args):
        return subprocess.check_output(
            [
                "git",
                "-c",
                "commit.gpgsign=false",
                "-c",
                "user.name=Example",
                "-c",
                "user.email=fixture@example.invalid",
                "-c",
                "core.hooksPath=/dev/null",
                *args,
            ],
            cwd=self.repo,
            stderr=subprocess.PIPE,
        )

    def refresh(self):
        return episodes.reconcile(self.c, self.m, {self.root}, self.now)

    def packet(self, q="Why cursor pagination again?", session="fresh", seen=(), **cfg):
        idx = Index(self.c, self.root, query=q)
        text = continuity.packet(
            self.c,
            idx,
            candidates(idx, q, []),
            {"prompt": q, "sessionId": session, "seen": seen},
            self.cfg | cfg,
            self.directory,
            lambda p: True,
            self.m,
            now=self.now,
        )
        self.assertLessEqual(len(text), 800)
        if not text:
            return {}
        self.assertTrue(text.startswith(continuity.PREFIX))
        self.assertNotIn(self.root, text)
        return json.loads(text.splitlines()[1])

    def test_live_provenance(self):
        panel = self.packet()
        self.assertEqual(panel["Past work on this topic"]["record"], 1)
        self.assertEqual(panel["Past work on this topic"]["supporting sessions"], 3)
        self.assertNotIn("Preserve", json.dumps(panel))
        self.assertIn("Preserve", json.dumps(self.packet(lesson_titles=True)))
        self.assertEqual(
            self.packet(session="s1")["Past work on this topic"]["supporting sessions"],
            2,
        )
        self.assertNotIn("Preserve", "\n".join(self.c.iterdump()))
        self.assertFalse(self.packet("Please continue"))
        self.assertFalse(self.packet("cursor pagination <private>"))
        self.assertFalse(self.packet("Where is the password for cursor pagination?"))
        self.assertFalse(self.packet(memory=False))

    def test_same_onboarding_request_with_opposite_reviewed_decisions(self):
        # Hold the code and user request constant. A remembered file location
        # alone cannot convey which product rule applies.
        path = "onboarding.py"
        (self.repo / path).write_text(
            "def onboarding(profile_complete: bool, tutorial_complete: bool) -> bool:\n"
            '    """Return whether this user can finish onboarding."""\n'
            "    pass\n"
        )
        self.git("add", path)
        self.git("commit", "-qm", "Add onboarding entry point")
        scan(self.c, self.repo, fingerprints=True)
        self.m.execute("update observation_files set path=?", (path,))
        self.m.execute(
            "update user_prompts set prompt_text='Review the new onboarding flow'"
        )
        prompts = ("Finish onboarding.", "Finish the onboarding tutorial.")
        pointers = []
        for rule in ("optional", "mandatory"):
            note = {
                "approach": f"Keep the onboarding tutorial {rule}.",
                "reason": "Follow the reviewed onboarding policy.",
                "evidence": "Confirmed during the design review.",
            }
            self.m.execute(
                "update observations set files_modified=?,type='decision',title=?",
                (json.dumps([path]), note["approach"]),
            )
            self.m.commit()
            self.refresh()
            pointers.append([self.packet(q) for q in prompts])
            for result in pointers[-1]:
                self.assertIn(path, result["."])
                self.assertNotIn(rule, json.dumps(result))
            self.assertEqual(
                self.packet(prompts[0], lesson_titles=True), pointers[-1][0]
            )
            heading = self.packet(prompts[1], lesson_titles=True)
            self.assertEqual(
                heading["Past work on this topic"]["historical claim"], note["approach"]
            )
            record(self.c, self.root, path, "decision", note)
            self.assertEqual([self.packet(q) for q in prompts], pointers[-1])
            record(self.c, self.root, path, "decision", note, True)
            for q in prompts:
                shown = self.packet(q)
                decision = shown.pop("Reviewed decision")
                self.assertEqual(decision["path"], path)
                self.assertEqual(decision["rule"], " | ".join(note.values()))
                self.assertRegex(decision["date"], r"^\d{4}-\d{2}-\d{2}$")
                self.assertIn("supersedes earlier", decision["priority"])
                self.assertEqual(
                    shown,
                    self.packet(
                        q, seen=[continuity.receipt(" | ".join(note.values()))]
                    ),
                )
            self.assertFalse(self.packet("Continue."))
            self.assertFalse(self.packet("Update the invoice renderer."))
            # A newer local-only decision withdraws the previously shared text.
            record(self.c, self.root, path, "decision", note)
            self.assertEqual([self.packet(q) for q in prompts], pointers[-1])
        self.assertEqual(pointers[0], pointers[1])

    def test_withdraw_and_revise(self):
        self.assertEqual(self.refresh()["updated"], 0)
        self.m.execute("delete from observations where id=2")
        self.m.execute("update observations set title='unrelated topic' where id=1")
        self.m.execute(
            "update observations set created_at_epoch=? where id=3", (self.now + 1,)
        )
        self.assertFalse(self.packet())
        self.assertEqual(self.refresh(), {"rows": 1, "updated": 1, "pruned": 3})
        self.assertFalse(self.packet())
        self.assertFalse(episodes.reconcile(self.c, self.m, set(), self.now)["rows"])

    def test_exclusion_and_cross_checkout(self):
        self.m.execute(
            "update observations set files_modified=?",
            ('["adapter.py","../outside.py"]',),
        )
        self.assertFalse(self.packet())
        self.m.execute("update observations set files_modified=?", ('["adapter.py"]',))
        self.m.execute("update sdk_sessions set project='cmem-bench/fixture'")
        self.assertFalse(self.packet())
        self.assertFalse(self.refresh()["rows"])

    def test_sensitive_or_unrecognized_records_cannot_supply_profile_evidence(self):
        from personal import gather

        self.m.execute("update observations set type='security_alert' where id=1")
        self.m.execute("update observations set type='custom_private' where id=2")
        self.m.execute(
            "update observations set title='Check API key after build' where id=3"
        )
        self.m.execute(
            "insert into session_summaries values('m1','sample','<private>run benchmarks</private>')"
        )
        project = {
            "key": "test",
            "sessions": 0,
            "evidence": [],
            "observations": 0,
            "direct": 0,
            "recent": 0,
            "prior": 0,
        }
        stats = gather(self.m, [project], {self.root: 0}, set(), [], titles=True)
        self.assertEqual(stats["observations"], 0)
        self.assertEqual(stats["summaries"], 0)
        self.assertEqual(project["direct"], 0)
        self.assertNotIn("claims", project)

    def test_unplaced_reference_never_establishes_a_project(self):
        from personal import gather
        from scope import recorded_path
        from session_evidence import relative

        for ref in (
            "~/side/a.py",
            "$HOME/side.py",
            "file:///here.py",
            "C:\\code\\demo.py",
            "~other/app",
            "../demo/ok.py",
            "%HOME%/file",
            "draft/*",
        ):
            self.assertIsNone(recorded_path(self.root, ref))
            self.assertIsNone(relative(self.root, self.root, ref))
        self.assertEqual(
            recorded_path(self.root, "./demo/file.py"), self.root + "/demo/file.py"
        )
        self.assertIsNone(recorded_path(None, "file.py"))
        self.assertEqual(recorded_path(None, "/demo/file.py"), "/demo/file.py")
        self.m.execute(
            "update observations set files_modified=?",
            ('["adapter.py","~/notes.txt"]',),
        )
        self.assertFalse(self.packet())
        self.assertEqual(self.refresh()["rows"], 0)
        self.m.execute(
            "update observation_files set path='~/notes.txt' where observation_id=1"
        )
        self.m.execute("insert into observation_files values('~/outside.log',2)")
        self.m.execute("insert into observation_files values('~/.env',3)")
        for restrict, patterns, expected in [
            (False, [], 1),
            (True, [], 0),
            (False, ["*/ignored"], 0),
        ]:
            project = {
                "key": "test",
                "sessions": 0,
                "evidence": [],
                "observations": 0,
                "direct": 0,
                "recent": 0,
                "prior": 0,
            }
            stats = gather(
                self.m,
                [project],
                {self.root: 0},
                set(),
                patterns,
                scoped=restrict,
                titles=True,
            )
            self.assertEqual(project["direct"], expected)
            self.assertEqual(project["observations"], expected)
            self.assertNotIn("claims", project)
            self.assertEqual(stats["provenance"]["mixedPaths"], expected)
            self.assertEqual(stats["provenance"]["unplacedPaths"], 2 * expected)

    def test_excluded_sources_retire_and_can_be_restored_without_an_edit(self):
        rule = lambda path: path != str(self.repo / "adapter.py")
        for _ in range(2):
            self.assertFalse(
                episodes.reconcile(self.c, self.m, {self.root}, self.now, rule)["rows"]
            )
            self.assertFalse(self.c.execute("select 1 from episode_terms").fetchone())
            self.assertFalse(self.c.execute("select 1 from episode_paths").fetchone())
            self.assertEqual(self.refresh()["updated"], 3)
            self.assertEqual(self.refresh()["updated"], 0)
            self.assertEqual(
                self.c.execute("select count(*) from episode_paths").fetchone()[0], 3
            )

    def test_unenrolled_nested_git_cannot_supply_the_parent_prompt(self):
        child = self.repo / "nested"
        sub = child / "src"
        sub.mkdir(parents=True)

        def direct():
            return episodes.prompt_checkout(self.c, lambda path: True)(
                str(sub), "sample"
            )

        self.assertEqual(direct(), self.root)
        (child / ".git").write_text("gitdir: elsewhere")
        self.assertIsNone(direct())
        self.m.execute("update sdk_sessions set cwd=?", (str(sub),))
        self.assertEqual(self.refresh()["rows"], 0)

    def test_parent_history_requires_opt_in_and_unanimous_paths(self):
        self.m.execute("update sdk_sessions set cwd=?", (str(self.home),))
        self.m.execute(
            "update observations set files_modified=?", ('["demo/adapter.py"]',)
        )
        self.m.execute("update observation_files set path='demo/adapter.py'")
        self.assertEqual(self.refresh()["rows"], 0)
        self.assertFalse(self.packet())
        stats = episodes.reconcile(
            self.c, self.m, {self.root}, self.now, parent_history=True
        )
        self.assertEqual(stats["rows"], 3)
        self.assertFalse(self.packet())
        evidence = self.packet(parent_history=True, lesson_titles=True)
        self.assertEqual(evidence["Past work on this topic"]["supporting sessions"], 3)
        self.assertNotIn("Preserve cursor", json.dumps(evidence))
        from personal import workspace_history

        with profile_graph.database(self.directory) as g:
            stage = profile_graph.Staging(g)
            items = [{"key": "project"}]
            summary = workspace_history(
                self.c, self.m, stage, {self.root: 0}, items, [], parents=True
            )
            self.assertEqual(summary["records"], 3)
            self.assertEqual(summary["sessions"], 3)
            self.assertEqual(summary["parent"], 3)
            self.assertEqual(summary["roles"], {"decision": 1, "edit": 2})
            returns = summary["returns"]
            self.assertEqual(returns["paths"], 1)
            self.assertEqual(returns["repeated"], 1)
            self.assertEqual(returns["separated"], 1)
            self.assertEqual(returns["changed"], 1)
            self.assertEqual(returns["changedAgain"], 1)
            self.assertEqual(returns["examples"][0]["path"], "adapter.py")
            self.assertEqual([r[0] for r in returns["examples"][0]["pair"]], [3, 1])
            self.assertEqual(items[0]["linkedSessions"], 3)
            self.assertNotIn("Preserve cursor", json.dumps(items))
        self.m.execute("update observations set files_read=?", ('["outside.py"]',))
        self.assertFalse(self.packet(parent_history=True))
        self.assertEqual(
            episodes.reconcile(
                self.c, self.m, {self.root}, self.now, parent_history=True
            )["rows"],
            0,
        )

    def test_enrolled_parent_and_child_keep_separate_evidence(self):
        outer = str(self.home)
        self.c.execute("insert into projects(root) values(?)", (outer,))
        self.m.execute("update sdk_sessions set cwd=?", (outer,))
        self.m.execute(
            "update observations set files_modified=?", ('["demo/adapter.py"]',)
        )
        self.m.execute("update observation_files set path='demo/adapter.py'")
        episodes.reconcile(
            self.c, self.m, {outer, self.root}, self.now, parent_history=True
        )
        self.assertEqual(
            self.c.execute("select distinct root from episode_paths").fetchall(),
            [(self.root,)],
        )
        self.assertNotIn(
            "Preserve", json.dumps(self.packet(parent_history=True, lesson_titles=True))
        )
        self.m.execute(
            "insert into sdk_sessions select 8,memory_session_id,'other','bad','/unselected','claude',started_at_epoch from sdk_sessions where id=1"
        )
        self.assertNotEqual(
            self.packet(parent_history=True)["Past work on this topic"]["record"], 1
        )

    def test_exact_file_before_lexical_matches_or_history(self):
        # Even if the top five lexical hits miss the file, stay on the named
        # path. A suffix of a longer filename is a distinct companion.
        with patch.object(
            sys.modules[__name__], "candidates", return_value=[("adapter.py", None)]
        ):
            result = self.packet("Update `./test_adapter.py`")
            self.assertEqual(
                result["Changed together in sampled commits"][:2],
                ["test_adapter.py", "adapter.py"],
            )
            self.assertNotIn(".", result)
            (self.repo / "test_adapter.py").write_text("stale\n")
            self.assertEqual(self.packet("Update test_adapter.py"), {})

    def test_file_words_are_not_edit_intent(self):
        (self.repo / "test").mkdir()
        (self.repo / "test/adapter.py").write_text("pass\n")
        scan(self.c, self.repo, fingerprints=True)
        with patch.object(continuity, "related", return_value=[]) as related:
            self.packet("Explain test/adapter.py")
            related.assert_not_called()
            self.packet("Fix test/adapter.py:12")
            self.assertEqual(related.call_args.args[2], "test/adapter.py")

    def test_exact_paths_respect_current_folder_and_scope(self):
        idx = Index(self.c, self.root)
        idx.stamps.update({"ui/adapter.py": 1, "ui/change log.py": 1})
        names, intent = continuity.file_mentions(
            idx, 'Explain adapter.py and "change log.py".', self.repo / "ui"
        )
        self.assertEqual(names, ["ui/adapter.py", "ui/change log.py"])
        self.assertIsNone(continuity.MODIFY.search(intent))
        ignored, _ = continuity.file_mentions(
            idx,
            "../adapter.py https://example.invalid/adapter.py ~/adapter.py $HOME/adapter.py",
        )
        self.assertEqual(ignored, [])
        self.assertEqual(
            continuity.file_mentions(idx, "Update adapter.py, then adapter.py")[0],
            ["adapter.py"],
        )

    def test_activity_and_ordinary_change(self):
        data = self.packet("fix renderDashboard and identify affected tests")
        self.assertEqual(
            data["Changed together in sampled commits"][:4],
            ["adapter.py", "test_adapter.py", 3, 3],
        )
        self.assertFalse(affinity.refresh(self.c, self.root))
        (self.repo / "adapter.py").write_text("def renderDashboard(): return 4\n")
        self.assertFalse(self.packet())
        scan(self.c, self.repo, fingerprints=True)
        self.assertTrue(self.packet())
        self.assertIn(
            "Changed together in sampled commits", self.packet("fix renderDashboard")
        )
        self.git("commit", "-qam", "Ordinary edit")
        self.assertNotIn(
            "Changed together in sampled commits", self.packet("fix renderDashboard")
        )
        self.git("checkout", "-q", "--detach", "HEAD~3")
        scan(self.c, self.repo, fingerprints=True)
        self.assertNotIn(
            "Changed together in sampled commits", self.packet("fix renderDashboard")
        )
        self.assertTrue(affinity.refresh(self.c, self.root))
        self.assertFalse(self.c.execute("select count(*) from together").fetchone()[0])

    def test_validation_scope(self):
        from session_evidence import session_key

        key = "Prior check outcomes near this file"
        query = "test renderDashboard"
        for sid, status in (("s1", "pass"), ("s2", "recovered"), ("s3", "fail")):
            sid = session_key(sid)
            self.c.execute(
                "insert into check_sources values(?,?,?)", (self.root, sid, "stamp")
            )
            self.c.execute(
                "insert into session_checks values(?,?,?,?,?)",
                (self.root, sid, "adapter.py", "Python tests", status),
            )
        self.assertNotIn(key, self.packet(query))
        self.assertNotIn(
            key, self.packet("Where is renderDashboard?", validation_history=True)
        )
        item = self.packet(query, validation_history=True, session="s3")[key]
        self.assertEqual(item["sessions"], 2)
        self.assertEqual(item["passed"], 1)
        self.assertEqual(item["failed then passed"], 1)
        self.assertEqual(item["failure recorded"], 0)
        self.c.execute(
            "delete from check_sources where session=?", (session_key("s1"),)
        )
        self.assertNotIn(key, self.packet(query, validation_history=True, session="s3"))

    def test_pin_hide_and_source_recheck(self):
        q = "Continue where we left off."
        self.assertFalse(self.packet(q))
        with profile_graph.database(self.directory) as g:
            stage = profile_graph.Staging(g)
            observed = self.m.execute(
                "select created_at_epoch from observations where id=1"
            ).fetchone()[0]
            fp = self.c.execute(
                "select fingerprint from episodes where obs=1"
            ).fetchone()[0]
            stage.add(
                "file event",
                1,
                "session",
                "decision",
                "file",
                "session",
                observed,
                basis="checkout/" + fp,
            )
            scope = profile_graph.review_scope(g)
            stage.finish(self.now)
            review = {
                "version": 2,
                "choices": {},
                "scope": scope,
                "records": {"1": {"at": observed, "action": "pin"}},
            }
            with self.assertRaises(ValueError):
                profile_graph.apply(g, review)
            with self.assertRaises(ValueError):
                profile_graph.apply(g, review | {"scope": "other"}, workspace=True)
            with self.assertRaises(ValueError):
                profile_graph.apply(
                    g,
                    review
                    | {
                        "choices": {"Visual review": "confirm"},
                        "records": {"1": {"at": observed - 1, "action": "pin"}},
                    },
                    workspace=True,
                )
            self.assertFalse(profile_graph.controls(g))
            profile_graph.apply(g, review, workspace=True)
            found = self.packet(q)
            pin = found["User pinned for resuming in this checkout"]
            self.assertEqual(pin["path"], "adapter.py")
            self.assertNotIn("historical claim", pin)
            decision = {
                "approach": "Keep cursor state",
                "reason": "Resume after restart",
                "evidence": "Desktop tests passed",
            }
            record(self.c, self.root, "adapter.py", "decision", decision)
            self.assertNotIn("Reviewed decision", self.packet(q))
            record(self.c, self.root, "adapter.py", "decision", decision, True)
            self.assertIn("Reviewed decision", self.packet(q))
            self.assertNotIn(
                "Reviewed decision",
                self.packet(
                    q, seen=[continuity.receipt(" | ".join(decision.values()))]
                ),
            )
            record(self.c, self.root, "adapter.py", "decision", decision)
            self.assertNotIn("Reviewed decision", self.packet(q))
            self.assertFalse(self.packet(q, session="s1"))
            self.assertFalse(self.packet(q, seen=[continuity.receipt("adapter.py")]))
            self.assertFalse(self.packet("Please continue with something else"))
            with g:
                profile_graph.choose_record(g, 1, "hide")
            self.assertFalse(self.packet(q))
            self.assertNotEqual(self.packet()["Past work on this topic"]["record"], 1)
            with g:
                profile_graph.choose_record(g, 1, "reset")
            profile_graph.apply(g, review, workspace=True)
            self.assertTrue(self.packet(q))
            self.m.execute(
                "update observations set title='Superseding change for pagination' where id=1"
            )
            self.refresh()
            self.assertFalse(self.packet(q))
            self.m.execute("delete from observations where id=1")
            self.assertFalse(self.packet(q))

    def test_main_thread_marker_matches_prompt_storage(self):
        from personal import gather
        from preference_eval import episodes as openings

        self.m.execute("update user_prompts set submitted_by_agent_id='' where id=1")
        self.m.execute(
            "update user_prompts set submitted_by_agent_id='child' where id=3"
        )
        self.m.execute(
            "insert into user_prompts values(4,2,'skip screenshots','child',?)",
            (self.now - 100,),
        )
        sample = openings(self.m, [], {self.root}, {self.root}, self.now)
        self.assertEqual({pid for rows in sample for _, pid, _, _ in rows}, {1, 2})
        ps = [
            {
                "key": "test",
                "sessions": 0,
                "evidence": [],
                "observations": 0,
                "direct": 0,
                "recent": 0,
                "prior": 0,
            }
        ]
        with profile_graph.database(self.directory) as c:
            stage = profile_graph.Staging(c)
            data = gather(
                self.m, ps, {self.root: 0}, set(), [], stage=stage, scoped=True
            )
            self.assertEqual(data["prompts"], 2)
            self.assertEqual(data["promptCoverage"]["legacy"], 1)
            self.assertEqual(data["promptCoverage"]["main"], 1)
            observed = stage.finish(self.now)["preferences"]["Visual review"]
            self.assertEqual(observed["frequency"], 2)
            self.assertEqual(observed["counter"], 0)
            self.assertNotIn("skip screenshots", json.dumps(data))

    def test_pending_negative_veto_is_scoped_and_bounded(self):
        q = "Improve this dashboard design"
        key = "User-confirmed preference"
        with profile_graph.database(self.directory) as c, c:
            profile_graph.review(c, "Visual review", "confirm", self.now - 10)
        self.m.execute(
            "insert into sdk_sessions values(9,'out','unrelated','test','/other','claude',?)",
            (self.now - 20,),
        )
        self.m.executemany(
            "insert into user_prompts values(?,?,?,?,?)",
            [
                (4, 9, "skip screenshots", None, self.now - 8),
                (5, 1, "skip screenshots", "agent", self.now - 7),
                (6, 1, "skip screenshots", None, self.now + 1),
                (7, 1, "skip screenshots", None, self.now - 11),
            ],
        )
        self.assertIn(key, self.packet(q))
        self.m.execute(
            "insert into user_prompts values(8,1,'skip screenshots','',?)",
            (self.now - 4,),
        )
        self.assertNotIn(key, self.packet(q))
        self.m.execute("delete from user_prompts where id=8")
        self.m.executemany(
            "insert into user_prompts values(?,1,'other work',null,?)",
            [(i, self.now - 3) for i in range(10, 43)],
        )
        self.assertNotIn(key, self.packet(q))

    def test_pending_correction_from_same_checkout_subdirectory(self):
        with profile_graph.database(self.directory) as c, c:
            profile_graph.review(c, "Visual review", "confirm", self.now - 100)
        self.m.execute(
            "insert into sdk_sessions values(8,'other','s8','demo',?,'claude',?)",
            (str(self.repo / "src"), self.now - 80),
        )
        self.m.execute(
            "insert into user_prompts values(8,8,'skip screenshots','',?)",
            (self.now - 50,),
        )
        self.assertNotIn(
            "User-confirmed preference", self.packet("Improve the dashboard design")
        )

    def test_suggested_prompts_each_match_one_saved_preference(self):
        key = "User-confirmed preference"
        from practice import PRACTICES, requested_work

        for label, p in PRACTICES.items():
            with self.subTest(label=label):
                self.assertNotIn(key, self.packet(p.example))
                self.assertEqual(
                    [
                        name
                        for name in PRACTICES
                        if requested_work(
                            name, p.example, focused=bool(continuity.anchors(p.example))
                        )
                    ],
                    [label],
                )
                with profile_graph.database(self.directory) as c, c:
                    profile_graph.review(c, label, "confirm", self.now - 10)
                self.assertEqual(self.packet(p.example)[key], p.suggestion)
                with profile_graph.database(self.directory) as c, c:
                    profile_graph.review(c, label, "reset")

    def test_confirmed_preference_can_match_ambiguous_work_without_a_guessed_path(self):
        key = "User-confirmed preference"
        for label, request, lookup in (
            ("Continuing independently", "Finish the change", "When will this finish?"),
            (
                "Review before changing",
                "Which approach would work?",
                "Where is the approach documented?",
            ),
            ("Visual review", "Improve dashboard design", "Where is the dashboard?"),
            ("Concise explanations", "What is the status?", "Update the tests"),
        ):
            with self.subTest(label=label):
                self.assertNotIn(key, self.packet(request))
                with profile_graph.database(self.directory) as c, c:
                    profile_graph.review(c, label, "confirm", self.now - 10)
                result = self.packet(request)
                self.assertIn(key, result)
                if not continuity.anchors(request):
                    self.assertEqual(set(result), {key})
                self.assertNotIn(key, self.packet(lookup))
                self.assertNotIn(key, self.packet("Continue where we left off."))
                self.assertNotIn(
                    key, self.packet(request, seen=[continuity.receipt(result[key])])
                )
                with profile_graph.database(self.directory) as c, c:
                    profile_graph.review(c, label, "reset")
                self.assertNotIn(key, self.packet(request))

    def test_review_and_visibility(self):
        q = "Improve this dashboard design"
        with profile_graph.database(self.directory) as c, c:
            profile_graph.review(c, "Visual review", "confirm", self.now - 10)
        self.assertIn("User-confirmed preference", self.packet(q))
        self.assertNotIn(
            "User-confirmed preference", self.packet(q + ", skip screenshots")
        )
        with profile_graph.database(self.directory) as c:
            stage = profile_graph.Staging(c)
            stage.add(
                "prompt", 9, "self", "requested", "Visual review", 9, self.now - 2, -1
            )
            stage.finish(self.now)
        self.assertNotIn("User-confirmed preference", self.packet(q))
        with profile_graph.database(self.directory) as c, c:
            profile_graph.review(c, "Visual review", "suppress", self.now - 1)
        self.assertNotIn("User-confirmed preference", self.packet(q))
        self.assertFalse(
            self.packet("renderDashboard", seen=[continuity.receipt("adapter.py")])
        )
        entry = {
            "approach": "Reuse one renderer",
            "reason": "Preserve dashboard sizing",
            "evidence": "Tested with narrow layout",
        }
        record(self.c, self.root, "adapter.py", "decision", entry)
        self.assertNotIn("Reviewed decision", self.packet("Why renderDashboard?"))
        record(self.c, self.root, "adapter.py", "decision", entry, True, at=1_766_300_000_000)
        shown = self.packet("Why renderDashboard?")
        self.assertEqual(shown["Reviewed decision"]["path"], "adapter.py")
        self.assertEqual(shown["Reviewed decision"]["date"], "2025-12-21")
        self.assertIn("supersedes", shown["Reviewed decision"]["priority"])
        # Legacy rows without a recorded timestamp still emit precedence without crashing.
        self.c.execute("update lessons set at=null where root=?", (self.root,))
        self.c.commit()
        legacy = self.packet("Why renderDashboard?")
        self.assertNotIn("date", legacy["Reviewed decision"])
        self.assertIn("supersedes", legacy["Reviewed decision"]["priority"])

    def test_dedup(self):
        request = {"sessionId": "example"}
        send = lambda n: continuity.offer_once(
            self.directory, request, "example packet", now=n
        )
        self.assertTrue(send(1))
        self.assertFalse(send(3))
        self.assertTrue(send(86402))
        with closing(sqlite3.connect(self.directory / "offers.sqlite")) as c:
            self.assertNotIn("example", "\n".join(c.iterdump()))

    def test_local_setup_asks_separately_before_reading_parent_file_records(self):
        dest = self.home / ".claude-mem"
        dest.mkdir()
        with closing(sqlite3.connect(dest / "seed.db")) as other:
            self.m.backup(other)
            other.execute("update sdk_sessions set cwd=? where id>1", (str(self.home),))
            other.execute(
                "update observations set files_modified=? where id>1",
                ('["demo/adapter.py"]',),
            )
            other.execute(
                "update observations set files_read=? where id=3", ('["outside.py"]',)
            )
            other.execute(
                "update observation_files set path='demo/adapter.py' where observation_id>1"
            )
            other.commit()
        base = self.home / ".claude-mem-lab" / "ri"
        env = dict(os.environ, HOME=str(self.home), CMEM_REPO_HOME=str(base))
        lab = Path(__file__).resolve().parent
        view = base / "personal" / "workspace" / "viewer.json"

        def setup(include):
            answers = (["y"] if view.exists() else []) + [
                self.root,
                "n",
                "y",
                "y",
                include,
                "n",
            ]
            # Run the same one-shot indexing pass synchronously in an isolated
            # process. Never leave a watcher behind if a question changes.
            script = """
import sys
sys.path.insert(0, sys.argv[1])
import workspace
def finish():
    assert workspace.settings()["watch"] is False
    workspace.maintain()
workspace.launch = finish
workspace.cli(["setup"])
"""
            result = subprocess.check_output(
                [sys.executable, "-I", "-c", script, str(lab)],
                env=env,
                cwd=self.repo,
                input=("\n".join(answers) + "\n").encode(),
                timeout=15,
            )
            self.assertIn(b"parent folder", result)
            self.assertIn(b"stay in the local profile", result)
            cfg = json.loads((base / "workspace.json").read_bytes())
            self.assertTrue(cfg["profile_history"])
            self.assertFalse(cfg["recall"] or cfg["memory"] or cfg["watch"])
            self.assertEqual(cfg["parent_history"], include == "y")
            return json.loads(view.read_bytes())["profile"]

        fresh = setup("y")
        self.assertTrue(fresh["parentHistory"])
        self.assertEqual(fresh["history"], "unavailable")
        self.assertNotIn("fileHistory", fresh)
        self.assertEqual(len(fresh["projects"]), 1)
        (dest / "seed.db").rename(dest / "claude-mem.db")
        initial = setup("")
        self.assertFalse(initial["parentHistory"])
        self.assertEqual(initial["fileHistory"]["records"], 1)
        self.assertEqual(initial["fileHistory"]["parent"], 0)
        subprocess.check_output(
            [str(lab / "run"), "deepwiki", "evidence", "hide", "1", "--workspace"],
            env=env,
            cwd=self.repo,
            timeout=15,
        )
        expanded = setup("y")
        self.assertEqual(expanded["recordChoices"]["1"]["action"], "hide")
        self.assertTrue(expanded["parentHistory"])
        self.assertEqual(expanded["fileHistory"]["records"], 1)
        self.assertEqual(expanded["fileHistory"]["parent"], 1)
        self.assertEqual(expanded["citations"]["o2"]["via"], "parent")
        self.assertNotIn("o3", expanded["citations"])
        self.assertNotIn("viewer", expanded["citations"]["o2"])
        self.assertFalse((base / "trial.sqlite").exists())
        self.assertFalse((view.parent / "offers.sqlite").exists())

        subprocess.check_output(
            [str(lab / "run"), "deepwiki", "evidence", "pin", "2", "--workspace"],
            env=env,
            cwd=self.repo,
            timeout=15,
        )
        restricted = setup("")
        self.assertEqual(restricted["fileHistory"]["records"], 0)
        self.assertNotIn("o2", restricted["citations"])
        self.assertEqual(restricted["recordChoices"]["1"]["action"], "hide")
        self.assertNotIn("2", restricted["recordChoices"])
        self.assertFalse(profile_graph.pin_proofs(view.parent))

    def watcher(self, **options):
        base = self.home / "db"
        self.enterContext(
            patch.dict(os.environ, HOME=str(self.home), CLAUDE_MEM_EXCLUDED_PROJECTS="")
        )
        self.enterContext(patch.object(personal, "HOME", base))
        self.enterContext(
            patch.multiple(
                workspace,
                HOME=base,
                PROFILE=base / "personal/workspace",
                CONFIG=base / "workspace.json",
                STATE=base / "progress.json",
            )
        )
        source_db = self.home / ".claude-mem/claude-mem.db"
        source_db.parent.mkdir()
        self.writer = self.enterContext(closing(sqlite3.connect(source_db)))
        self.m.backup(self.writer)
        cfg = (
            dict(
                self.cfg,
                profile=True,
                profile_history=True,
                memory=False,
                recall=False,
                generation="watch",
                watch=True,
                exact=True,
            )
            | options
        )
        workspace.save(workspace.CONFIG, cfg)
        marker = workspace.memory_stamp() if cfg["ranking"] == "continuity" else None
        selected = workspace.cycle(self.c, cfg)
        with patch.object(main, "watch") as watch:
            workspace.watch_workspace(self.c, cfg, selected, [], marker)
        return watch.call_args.kwargs

    def test_watcher_republishes_matching_history_and_retries_failed_write(self):
        callbacks = self.watcher()
        tick = callbacks["tick"]
        view = workspace.PROFILE / "viewer.json"
        before = view.read_bytes()
        self.assertEqual(json.loads(before)["profile"]["fileHistory"]["records"], 3)
        with patch.object(workspace, "publish_profile", side_effect=OSError) as publish:
            tick()
            with self.writer:
                self.writer.execute("create table unrelated(id)")
            tick()
            publish.assert_not_called()
            with self.writer:
                self.writer.execute("delete from observations where id=1")
            tick()
            publish.assert_called_once()
        failed = json.loads(workspace.STATE.read_text())
        self.assertEqual(failed["errors"], 1)
        self.assertEqual(failed["generation"], "watch")
        self.assertEqual(view.read_bytes(), before)
        # The episode index already saw this deletion. Publication must retry.
        tick()
        updated = json.loads(view.read_text())["profile"]
        report = json.loads(workspace.STATE.read_text())
        self.assertEqual(updated["fileHistory"]["records"], 2)
        self.assertEqual(report["episodes"]["rows"], 2)
        self.assertEqual(report["profile"]["asOf"], updated["asOf"])
        self.assertNotIn("o1", updated["citations"])
        with self.writer:
            self.writer.execute(
                "update observations set title='New decision' where id=2"
            )
        with patch.dict(os.environ, CLAUDE_MEM_EXCLUDED_PROJECTS=self.root):
            self.assertFalse(callbacks["active"]())
            tick()
        self.assertEqual(json.loads(view.read_text())["profile"], updated)

    def test_watcher_rechecks_corrections_without_an_observation(self):
        tick = self.watcher(parent_history=True)["tick"]
        view = workspace.PROFILE / "viewer.json"
        before = json.loads(view.read_text())["profile"]
        stamp = before["asOf"]
        with profile_graph.database(workspace.PROFILE) as g, g:
            profile_graph.review(g, "Visual review", "confirm", stamp)
        # Parent history allows unambiguous file records only, never its prompts.
        with self.writer:
            self.writer.execute(
                "insert into sdk_sessions values(9,'parent','s9','demo',?,'claude',?)",
                (str(self.home), stamp),
            )
            self.writer.executemany(
                "insert into user_prompts values(?,?,?,?,?)",
                [
                    (4, 9, "skip screenshots", None, stamp),
                    (5, 1, "skip screenshots", "agent", stamp),
                ],
            )
        tick()
        self.assertEqual(json.loads(view.read_text())["profile"], before)
        time.sleep(0.005)
        with self.writer:
            self.writer.execute(
                "insert into user_prompts values(6,1,'skip screenshots','',?)",
                (stamp + 1,),
            )
        tick()
        updated = json.loads(view.read_text())["profile"]
        choice = updated["graph"]["preferences"]["Visual review"]
        self.assertTrue(choice["paused"])
        self.assertEqual(choice["conflicts"], ["6"])
        self.assertEqual(updated["fileHistory"], before["fileHistory"])
        self.assertNotIn("skip screenshots", workspace.STATE.read_text())
        with self.writer:
            self.writer.execute("delete from user_prompts where id=6")
        tick()
        reset = json.loads(view.read_text())["profile"]
        self.assertEqual(reset["graph"]["preferences"]["Visual review"]["counter"], 0)
        self.assertNotIn("p6", reset["citations"])

    def test_watcher_batches_edits_and_detects_cached_paths_deletions_and_commits(self):
        callbacks = self.watcher(ranking="paths", profile_history=False, file_map=True)
        path = self.repo / "copy.py"
        with (
            patch.object(workspace, "memory", side_effect=AssertionError),
            patch.object(
                workspace, "publish_profile", wraps=workspace.publish_profile
            ) as publish,
        ):

            def update():
                callbacks["refresh_root"](self.root)

            def check(published, files):
                callbacks["tick"]()
                self.assertEqual(publish.call_count, published)
                self.assertEqual(
                    json.loads(workspace.STATE.read_text())["files"], files
                )

            update()
            check(0, 2)
            for text in ("a=1", "a=2", "a=3"):
                path.write_text(text)
                update()
            publish.assert_not_called()
            check(1, 3)
            view = workspace.PROFILE / "viewer.json"

            def paths():
                return json.loads(view.read_text())["profile"]["projects"][0]["map"][
                    "files"
                ]

            self.assertIn("copy.py", paths())
            path.touch()
            update()
            check(1, 3)
            path.write_bytes((self.repo / "adapter.py").read_bytes())
            update()
            check(2, 3)
            path.unlink()
            update()
            check(3, 2)
            self.assertNotIn("copy.py", paths())
            self.git("commit", "--allow-empty", "-qm", "Fixture")
            update()
            check(4, 2)
            path.write_text("changed=True")
            update()
            workspace.CONFIG.unlink()
            self.assertFalse(callbacks["active"]())
            check(4, 2)

    def test_enrolled_file_map_survives_refresh_until_withdrawn(self):
        base = self.home / "pilot"
        env = dict(os.environ, HOME=str(self.home), CMEM_REPO_HOME=str(base))
        lab = str(Path(__file__).with_name("run").resolve())
        view = base / "personal/workspace/viewer.json"

        def run(*args):
            subprocess.check_output(
                [lab, "deepwiki", *args], env=env, cwd=self.repo, timeout=15
            )
            return json.loads(view.read_text())["profile"]["projects"][0]

        enroll = ["enable", self.root, "--profile", "--no-watch", "--foreground"]
        self.assertNotIn("map", run(*enroll))
        self.assertIn("adapter.py", run(*enroll, "--file-map")["map"]["files"])
        self.assertIn("adapter.py", run("dashboard", "--workspace")["map"]["files"])
        self.assertNotIn("map", run(*enroll))
        self.assertIn("map", run("dashboard", "--workspace", "--file-map"))
        self.assertNotIn("map", run("dashboard", "--workspace"))

    def test_local_profile_history_is_independent_of_recall(self):
        dest = self.home / ".claude-mem"
        dest.mkdir()
        with closing(sqlite3.connect(dest / "claude-mem.db")) as other:
            self.m.backup(other)
        base = self.home / ".claude-mem-lab" / "ri"
        env = dict(os.environ, HOME=str(self.home), CMEM_REPO_HOME=str(base))
        lab = str(Path(__file__).with_name("run").resolve())

        def run(*args, data=b""):
            return subprocess.check_output(
                [lab, "deepwiki", *args], env=env, cwd=self.repo, input=data, timeout=15
            )

        run(
            "enable",
            self.root,
            "--profile-history",
            "--no-watch",
            "--foreground",
            "--exact",
        )
        status = json.loads(run("status"))
        self.assertTrue(status["settings"]["profile_history"])
        self.assertFalse(status["settings"]["recall"])
        self.assertFalse(status["settings"]["memory"])
        self.assertEqual(status["last_scan"]["state"], "ready")
        run("dashboard", "--workspace")
        view = base / "personal" / "workspace" / "viewer.json"
        profile = json.loads(view.read_text())["profile"]
        self.assertEqual(status["last_scan"]["selectionHash"], profile["selectionHash"])
        self.assertEqual(
            status["last_scan"]["exclusionsHash"], profile["exclusionsHash"]
        )
        self.assertEqual(
            profile["graph"]["preferences"]["Visual review"]["frequency"], 3
        )
        self.assertEqual(
            run(
                "recall",
                data=json.dumps(
                    {
                        "cwd": self.root,
                        "sessionId": "new",
                        "prompt": "Improve this dashboard design",
                    }
                ).encode(),
            ),
            b"",
        )
        run(
            "enable",
            self.root,
            "--profile-history",
            "--ranking",
            "continuity",
            "--exact",
            "--foreground",
            "--no-watch",
        )
        status = json.loads(run("status"))
        self.assertFalse(status["settings"]["recall"])
        self.assertFalse(status["settings"]["memory"])
        self.assertEqual(status["last_scan"]["episodes"]["with_indexed_files"], 3)
        before = (base / "workspace.json").read_bytes()
        q = b"Continue where we left off."
        workspace = json.loads(view.read_text())["profile"]
        self.assertNotIn("previewCheckout", profile["projects"][0])
        self.assertNotIn(self.root, view.read_text())

        def preview(**changes):
            entry = {
                "checkout": workspace["projects"][0]["previewCheckout"],
                "selection": workspace["selectionHash"],
                "exclusions": workspace["exclusionsHash"],
                "prompt": q.decode(),
            }
            packet = run(
                "preview", "--viewer", data=json.dumps(entry | changes).encode()
            )
            return json.loads(packet)["packet"]

        self.assertEqual(preview(), "")
        for changed in [
            {"checkout": "f" * 32},
            {"selection": "mismatch"},
            {"exclusions": "different"},
            {"cwd": self.root},
            {"prompt": "@repo:other inspect this"},
            {"prompt": "t" * 2001},
        ]:
            with self.assertRaises(subprocess.CalledProcessError) as rejected:
                preview(**changed)
            self.assertEqual(rejected.exception.output, b"")
        self.assertIn(b"No additional context", run("preview", data=q))
        run("evidence", "pin", "1", "--workspace")
        for _ in range(2):
            result = run("preview", data=q)
            self.assertIn(b"Automatic recall is off", result)
            self.assertIn(b"adapter.py", result)
            self.assertNotIn(b"Preserve cursor", result)
            self.assertEqual(preview(), result.decode().split("\n", 1)[1].rstrip())
        self.assertEqual(preview(prompt="<private>continue</private>"), "")
        self.assertIn("adapter.py", preview(prompt="Where is adapter implemented?"))
        self.assertNotIn(
            b"adapter.py", run("preview", data=b"<private>continue</private>")
        )
        self.assertFalse(
            run(
                "recall",
                data=json.dumps(
                    {"cwd": self.root, "sessionId": "new2", "prompt": q.decode()}
                ).encode(),
            )
        )
        self.assertFalse((view.parent / "offers.sqlite").exists())
        self.assertFalse((base / "trial.sqlite").exists())
        self.assertEqual(before, (base / "workspace.json").read_bytes())
        run("evidence", "reset", "1", "--workspace")
        self.assertIn(b"No additional context", run("preview", data=q))
        run("enable", self.root, "--profile", "--no-watch", "--foreground", "--exact")
        restricted = json.loads(view.read_text())["profile"]
        self.assertNotIn("previewCheckout", restricted["projects"][0])
        with self.assertRaises(subprocess.CalledProcessError):
            preview()
        self.assertEqual(restricted["graph"]["preferences"], {})

    def test_cli(self):
        dest = self.home / ".claude-mem"
        dest.mkdir()
        with closing(sqlite3.connect(dest / "claude-mem.db")) as other:
            self.m.backup(other)
        env = {
            **os.environ,
            "HOME": str(self.home),
            "CMEM_REPO_HOME": str(self.home / ".claude-mem-lab" / "ri"),
        }

        def run(*args):
            return subprocess.check_output(
                [str(Path(__file__).with_name("run").resolve()), "deepwiki", *args],
                env=env,
                input=json.dumps(
                    {
                        "cwd": self.root,
                        "sessionId": "new",
                        "prompt": "why cursor pagination?",
                    }
                ).encode(),
                timeout=10,
            )

        run(
            "enable",
            self.root,
            "--recall",
            "--memory",
            "--ranking",
            "continuity",
            "--no-watch",
            "--foreground",
            "--exact",
        )
        self.addCleanup(run, "disable")
        state = json.loads(run("status"))
        self.assertFalse(state["running"])
        self.assertTrue(state["settings"]["exact"])
        status = state["last_scan"]
        self.assertEqual(status["generation"], state["settings"]["generation"])
        self.assertEqual(status["errors"], 0)
        self.assertEqual(status["episodes"]["rows"], 3)
        self.assertEqual(status["episodes"]["with_indexed_files"], 3)
        path = Path(status["profile"]["path"])
        self.assertIn("What Claude-Mem Knows About Me", path.read_text())
        self.assertNotIn("Preserve cursor", path.read_text())
        for _ in range(2):
            example = subprocess.check_output(
                [str(Path(__file__).with_name("run").resolve()), "deepwiki", "preview"],
                env=env,
                cwd=self.repo,
                input=b"Why cursor pagination again?",
            )
            self.assertIn(b"adapter.py", example)
        self.assertFalse((path.parent / "offers.sqlite").exists())
        self.assertIn(b"adapter.py", run("recall"))
        self.assertFalse(run("recall"))
        if shutil.which("bun"):
            out = subprocess.check_output(
                ["bun", str(Path(__file__).with_name("check_hook.ts"))],
                env={**env, "CLAUDE_MEM_INTERNAL": ""},
                timeout=22,
            )
            self.assertIn(b"hook checks passed", out)
        run("dashboard", "--workspace", "--forget")
        self.assertFalse(path.exists())
        run("dashboard", "--workspace")
        self.assertTrue(path.exists())
        run("disable", "--forget")
        self.assertFalse(path.exists())
        with closing(sqlite3.connect(Path(env["CMEM_REPO_HOME"]) / "map.sqlite")) as c:
            self.assertFalse(c.execute("select * from episodes").fetchall())
            self.assertFalse(c.execute("select * from together").fetchall())
            self.assertTrue(c.execute("select * from files").fetchall())
        with closing(sqlite3.connect(dest / "claude-mem.db")) as c:
            self.assertEqual(
                c.execute("select count(*) from observations").fetchone()[0], 3
            )

    def test_exact_selection_and_sensitive_files(self):
        import workspace
        from gh_index import remote_eligible
        from scope import eligible

        nested = self.repo / "nested"
        nested.mkdir()
        (nested / ".git").mkdir()
        self.assertEqual(set(workspace.enrolled(self.cfg, [])), {self.repo, nested})
        only = self.cfg | {"exact": True}
        self.assertEqual(list(workspace.enrolled(only, [])), [self.repo])
        self.assertFalse(workspace.permitted(nested, only, []))
        self.assertFalse(list(workspace.enrolled(only, [self.root])))
        for rel in (
            "keys/local.settings.json",
            ".claude/settings.json",
            ".codex/config.toml",
            "private/id_ed25519",
            "appsettings.Production.json",
            "api_keys.yaml",
            "credentials.json",
            "token.txt",
            "dev.tfvars",
            "key.pfx",
        ):
            self.assertFalse(eligible(Path(rel)), rel)
            self.assertFalse(remote_eligible(Path(rel)), rel)
        self.assertTrue(eligible(Path(".claude/skills/review/SKILL.md")))
        self.assertTrue(eligible(Path("src/settings.ts")))

    def test_shared_parent_start(self):
        from unittest.mock import patch

        import workspace

        query = "@repo:demo Why cursor pagination again?"
        cfg = self.cfg | {
            "exact": True,
            "share": [self.root],
            "from_folder": [str(self.home)],
            "lesson_titles": True,
        }
        request = {"sessionId": "new", "cwd": str(self.home), "prompt": query}
        dest = self.home / "copy.sqlite"
        with closing(sqlite3.connect(dest)) as m:
            self.m.backup(m)

        def check(q=query, **override):
            with (
                patch.object(workspace, "PROFILE", self.directory),
                patch.object(workspace, "memory", lambda: sqlite3.connect(dest)),
            ):
                return workspace.context(
                    self.c, cfg | override, dict(request, prompt=q)
                )

        self.assertFalse(check(share=[]))
        self.assertFalse(check(exact=False))
        self.assertFalse(check(from_folder=[]))
        self.assertFalse(check("why cursor pagination again?"))
        self.assertFalse(check("@repo:demo @repo:demo explain cursor pagination"))
        self.assertFalse(check("Do not use @repo:demo for cursor pagination"))
        self.assertFalse(check("<private> @repo:demo cursor pagination"))
        self.assertFalse(check("Continue"))
        with patch.dict(os.environ, CLAUDE_MEM_EXCLUDED_PROJECTS=self.root):
            self.assertFalse(check())
        output = check()
        self.assertLessEqual(len(output), 800)
        self.assertIn("adapter.py", output)
        self.assertNotIn("Preserve cursor", output)
        self.assertNotIn(str(self.home), output)
        self.assertEqual(
            json.loads(output.splitlines()[1])["Checkout relative to current folder"][
                0
            ],
            "demo",
        )
        with profile_graph.database(self.directory) as g:
            from personal import workspace_history

            stage = profile_graph.Staging(g)
            workspace_history(
                self.c, self.m, stage, {self.root: 0}, [{"key": "ok"}], []
            )
            stage.finish(self.now)
            with g:
                profile_graph.choose_record(g, 1, "pin")
            self.assertIn("only pinned checkout", check("Continue"))
            self.assertNotIn("Preserve cursor", check("Continue"))
            with g:
                profile_graph.choose_record(g, 1, "hide")
            self.assertFalse(check("Continue"))
        (self.home / ".git").mkdir()
        self.assertFalse(check())

    def test_named_selection_rejects_ambiguous_requests(self):
        from workspace import named_checkout

        roots = ["/work/testing-kit", "/work/other-kit", "/work/demo"]
        self.assertEqual(named_checkout("Check Testing-Kit.", roots), roots[0])
        self.assertIsNone(named_checkout("Check testing-kit and other-kit", roots))
        self.assertIsNone(
            named_checkout("Check testing-kit", roots + ["/work/sub/testing-kit"])
        )
        self.assertIsNone(named_checkout("Check testing-kit-2", roots))
        self.assertIsNone(named_checkout("Do a demo", roots))
        self.assertIsNone(named_checkout("Not testing-kit please", roots))
        self.assertEqual(named_checkout("Check @repo:demo", roots), roots[2])

    def test_impact_separates_import_directions_and_history(self):
        path = "adapter.py"
        for f, body in (
            ("client.py", "import adapter"),
            ("typesafe.py", "class Example: pass"),
            (path, "import typesafe"),
            ("extra.py", "import adapter"),
        ):
            (self.repo / f).write_text(body + "\n")
        self.git("add", ".")
        self.git("commit", "-qm", "Import evidence")
        scan(self.c, self.repo, fingerprints=True)
        focus = lambda: affinity.inspect_file(
            self.c,
            self.root,
            path,
            lambda f: f != "extra.py",
            now=int(time.time()),
            learned=True,
        )
        self.assertIsNone(focus()["sampled_commits"])
        affinity.refresh(self.c, self.root)
        row = focus()
        self.assertEqual(row["imports"], ["typesafe.py"])
        self.assertEqual(row["imported_by"], ["client.py"])
        self.assertEqual(row["changed_together"][0]["path"], "test_adapter.py")
        self.assertEqual(row["changed_together"][0]["together"], 3)
        self.assertEqual(row["changed_together"][0]["touches"], 4)
        self.assertNotIn("extra.py", json.dumps(row))
        self.assertNotIn(self.root, json.dumps(row))
        self.assertFalse(
            affinity.inspect_file(
                self.c, self.root, path, lambda f: True, now=int(time.time())
            )["changed_together"]
        )
        (self.repo / "client.py").write_text("import typesafe\n")
        (self.repo / "test_adapter.py").unlink()
        (self.repo / "test_adapter.py").symlink_to("adapter.py")
        self.assertFalse(focus()["imported_by"])
        self.assertFalse(focus()["changed_together"])
        self.git("commit", "--allow-empty", "-qm", "Change HEAD")
        with self.assertRaises(ValueError):
            focus()

    def test_impact_suppresses_non_source_and_unsafe_paths(self):
        now = int(time.time())
        allowed = lambda path: path != "test_adapter.py"
        for path in [
            "api_key.py",
            "private.env.py",
            "../outside.py",
            "sub/.env.python",
            "secrets.py",
        ]:
            self.c.execute(
                "insert into files values(?,?,?,?,?)",
                (self.root, path, "fake", "py", None),
            )
        view = affinity.impact_map(
            self.c, self.root, allowed, now=now, remote=True, learned=True
        )
        self.assertEqual(view["files"], ["adapter.py"])
        self.assertFalse(view["sample"])
        with self.assertRaises(ValueError):
            affinity.inspect_file(
                self.c, self.root, "test_adapter.py", allowed, now=now
            )

    def portfolio_maps(self, history=False):
        from unittest.mock import Mock

        api = Mock()
        api.catalog.return_value = {}
        path = self.home / "history.sqlite"
        if history:
            with closing(sqlite3.connect(path)) as m:
                self.m.backup(m)
        self.enterContext(
            patch.multiple(
                personal,
                HOME=self.home / "db",
                BASE=self.home,
                PLAN=self.home / "plan.json",
                memory=Mock(
                    side_effect=(lambda: personal.read(path))
                    if history
                    else AssertionError
                ),
                api_state=Mock(return_value=(api, {"ids": []}, "owner")),
            )
        )
        return {
            "directory": self.directory,
            "use_memory": history,
            "file_map": True,
            "viewer_port": 37701,
            "titles": history,
            "decision_notes": history,
        }

    def test_portfolio_local_maps_recheck_git_scope_and_never_enroll(self):
        for name in ("ignored.py", "outside.py", "new/other.py", "changed.py"):
            path = self.repo / name
            path.parent.mkdir(exist_ok=True)
            path.write_text("import adapter")
        scan(self.c, self.repo)
        (self.repo / ".gitignore").write_text("ignored.py\n")
        (self.repo / "changed.py").write_text("import math\n")
        self.git("init", "-q", "new")
        options = self.portfolio_maps()
        with patch.object(personal, "exclusions", return_value=["outside.py"]):
            base = personal.build(**options)
            self.assertNotIn("map", base["projects"][0])
            data = personal.build(**options, include_local_maps=True)
            (p,) = data["projects"]
            self.assertEqual(data["history"], "off")
            self.assertEqual(p["scope"], "checkout")
            self.assertEqual(p["map"]["files"], ["adapter.py", "test_adapter.py"])
            self.assertNotIn("previewCheckout", p)
            self.assertNotIn("checkoutRefs", p)
            with patch.object(affinity, "listed_paths", return_value=None):
                skipped = personal.build(**options, include_local_maps=True)
                self.assertEqual(skipped["projects"][0]["map"], {"state": "refresh"})
            self.git(
                "remote", "add", "origin", "https://github.com/owner/unselected.git"
            )
            data = personal.build(**options, include_local_maps=True)
            self.assertEqual(data["projects"], [])

    def test_decision_subset_preserves_verified_links_and_retracts_them(self):
        (self.repo / "client.py").write_text("import adapter")
        (self.repo / "adapter.py").write_text("import typesafe")
        (self.repo / "typesafe.py").write_text("import unrelated")
        (self.repo / "unrelated.py").write_text("pass")
        scan(self.c, self.repo)
        options = self.portfolio_maps(history=True)
        with patch.object(personal, "LOCAL_MAP_BYTES", 1):
            data = personal.build(**options, include_local_maps=True)
            view = data["projects"][0]["map"]
            self.assertEqual(view["partial"], "decisions")
            self.assertEqual(view["files"], ["adapter.py", "client.py", "typesafe.py"])
            self.assertEqual(view["imports"], [[0, 2], [1, 0]])
            self.assertEqual(data["citations"]["o1"]["locations"], [[0, 0]])
            self.assertIsNone(view["sample"])
            with patch.object(personal, "DECISION_MAP_BYTES", 1):
                data = personal.build(**options, include_local_maps=True)
                self.assertEqual(data["projects"][0]["map"], {"state": "budget"})
                self.assertNotIn("locations", data["citations"]["o1"])
            self.assertNotIn("map", personal.build(**options)["projects"][0])
            with profile_graph.database(self.directory) as c, c:
                profile_graph.choose_record(c, 1, "hide")
            data = personal.build(**options, include_local_maps=True)
            self.assertEqual(data["projects"][0]["map"], {"state": "budget"})
            self.assertNotIn("o1", data["citations"])

    def test_decision_subset_refuses_stale_or_disallowed_seeds(self):
        (self.repo / "client.py").write_text("import adapter")
        scan(self.c, self.repo)

        def view(permit, **kw):
            return affinity.impact_map(
                self.c,
                self.root,
                permit,
                now=int(time.time()),
                decisions=["adapter.py"],
                **kw,
            )

        self.assertEqual(view(lambda x: x != "adapter.py")["state"], "refresh")
        self.assertEqual(view(lambda x: x != "client.py")["files"], ["adapter.py"])
        self.assertEqual(view(lambda x: True, remote=True)["state"], "refresh")
        (self.repo / ".gitignore").write_text("client.py\n")
        self.assertEqual(view(lambda x: True)["files"], ["adapter.py"])
        with patch.object(affinity, "listed_paths", return_value=None):
            self.assertEqual(view(lambda x: True)["state"], "refresh")
        (self.repo / "adapter.py").write_text("pass")
        self.assertEqual(view(lambda x: True)["state"], "refresh")

    def test_partial_git_listing_is_bounded_and_literal(self):
        names = [f"data-{n}.py" for n in range(70)] + ["--older.py", "[ab].py"]
        for name in [*names, "a.py", "b.py"]:
            (self.repo / name).write_text("pass")
        self.assertEqual(affinity.listed_paths(self.root, names), set(names))
        with patch.object(affinity, "git", side_effect=OSError) as run:
            self.assertEqual(affinity.listed_paths(self.root, []), set())
            run.assert_not_called()
            self.assertIsNone(affinity.listed_paths(self.root, names))

    def test_initial_branch_requires_decision_scope_and_current_git_identity(self):
        self.git("switch", "--orphan", "prototype")
        (self.repo / "adapter.py").write_text("import widget\n")
        (self.repo / "widget.py").write_text("pass\n")
        scan(self.c, self.repo)
        options = self.portfolio_maps(history=True)

        def build(**kw):
            opts = options | kw
            return personal.build(**opts, include_local_maps=True)["projects"][0]["map"]

        self.assertEqual(build(decision_notes=False), {"state": "refresh"})
        subset = build()
        self.assertTrue(subset["uncommitted"])
        self.assertEqual(subset["partial"], "decisions")
        self.assertEqual(subset["imports"], [[0, 1]])
        self.assertFalse(subset["pairs"])
        self.assertEqual(
            affinity.impact_map(
                self.c, self.root, lambda _: True, now=int(time.time())
            )["state"],
            "refresh",
        )
        with patch.object(affinity, "unborn_branch", side_effect=["a", "a", "b"]):
            self.assertEqual(build(), {"state": "refresh"})
        self.git("add", "adapter.py")
        self.git("commit", "-qm", "First revision")
        self.assertEqual(build(), {"state": "refresh"})

    def test_activity_pair_cache_rechecks_scope_and_time(self):
        from unittest.mock import patch

        import activity

        view = affinity.impact_map(
            self.c, self.root, lambda p: True, now=int(time.time())
        )
        p = {"key": "workspace", "map": view}
        items = [(p, self.root, self.git("rev-parse", "HEAD").decode().strip())]
        now = int(time.time())
        with profile_graph.database(self.directory) as c:
            self.assertEqual(activity.attach_pairs(c, items, now)["computed"], 1)
            self.assertEqual(len(view["pairs"]), 2)
            self.assertNotIn("adapter.py", "".join(c.iterdump()))
            view.update(sample=None, pairs=[])
            with patch(
                "affinity.history",
                side_effect=AssertionError("unchanged source was rescanned"),
            ):
                self.assertEqual(
                    activity.attach_pairs(c, items, now + 366 * 86400)["reused"], 1
                )
            self.assertFalse(view["pairs"])
            view.update(files=["adapter.py"], sample=None)
            self.assertEqual(activity.attach_pairs(c, items, now)["computed"], 1)
            self.assertFalse(view["pairs"])
            activity.attach_pairs(c, [], now)
            self.assertFalse(
                c.execute("select 1 from metadata where key like 'pair/%'").fetchone()
            )

    def test_change_counts(self):
        changes = affinity.Changes()
        changes.observe(10, ["x.py", "x.py", "a.py"])
        changes.observe(9, ["x.py", "a.py"])
        changes.observe(8, ["x.py"])
        changes.observe(3, [str(i) for i in range(20)])
        self.assertIn(("x.py", "a.py", 2, 3, 9, 10), list(changes.rows()))
        self.assertFalse(affinity.rank([("a.py", 2, 3, 9, 10)], 8))
