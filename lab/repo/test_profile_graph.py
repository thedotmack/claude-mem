"""Synthetic boundary and consistency tests. No user history or network required."""

import io
import json
import sqlite3
import subprocess
import tempfile
import unittest
from contextlib import closing, redirect_stdout
from pathlib import Path
from unittest.mock import patch

import personal
import profile_graph as graph
from attribution import evaluation, registered, tool_locations
from indexer import db, scan
from practice import applicable, signals


class ProfileGraph(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name).resolve()
        self.directory = self.folder / "profile"

    def test_explicit_options_are_never_inferred_evidence(self):
        label = "Visual review"
        with graph.database(self.directory) as c:
            initial = graph.Staging(c).finish(100, include_options=True)
            self.assertEqual(initial["preferences"], {})
            self.assertEqual(initial["links"], 0)
            self.assertEqual(set(initial["preferenceOptions"]), set(graph.PRACTICES))
            self.assertEqual(graph.controls(c), {})
            graph.review(c, label, "confirm", now=110)
            chosen = graph.Staging(c).finish(120, include_options=True)
            self.assertNotIn(label, chosen["preferenceOptions"])
            value = chosen["preferences"][label]
            self.assertTrue(value["review"]["confirmed"])
            self.assertEqual(value["frequency"], 0)
            self.assertFalse(value["supported"])
            self.assertFalse(value["current"])
            self.assertEqual(chosen["links"], 0)
            stage = graph.Staging(c)
            stage.add("prompt", 5, "self", "requested", label, 2, 130, -1)
            after = stage.finish(140, include_options=True)
            self.assertTrue(after["preferences"][label]["paused"])
            graph.review(c, label, "reset", now=150)
            stage = graph.Staging(c)
            stage.add("prompt", 5, "self", "requested", label, 2, 130, -1)
            reset = stage.finish(160, include_options=True)
            self.assertEqual(reset["preferences"], {})
            self.assertEqual(reset["preferenceOptions"][label]["conflicts"], ["5"])
            self.assertNotIn("preferenceOptions", graph.Staging(c).finish(170))

    def test_atomic_reconcile_and_correction(self):
        with graph.database(self.directory) as c:

            def refresh(value):
                stage = graph.Staging(c)
                for x in value:
                    for _ in range(2):
                        stage.add(
                            "prompt",
                            x,
                            "self",
                            "requested",
                            "Visual review",
                            x,
                            graph.DAY * x,
                        )
                return stage.finish(7 * graph.DAY)

            self.assertEqual(refresh([1, 2])["links"], 2)
            self.assertEqual(refresh([1, 2])["updated"], 0)
            with self.assertRaises(ValueError):
                graph.apply(
                    c,
                    {
                        "version": 1,
                        "choices": {"Visual review": "confirm", "unknown": "confirm"},
                    },
                )
            self.assertEqual(graph.controls(c), {})
            graph.apply(c, {"version": 1, "choices": {"Visual review": "suppress"}})
            diff = refresh([2, 3])
            self.assertEqual((diff["updated"], diff["removed"]), (1, 1))
            self.assertFalse(
                diff["preferences"]["Visual review"]["review"]["confirmed"]
            )
            # Abandoned extraction never removes current evidence.
            graph.Staging(c).add(
                "prompt", 4, "self", "requested", "Visual review", 4, 5
            )
            self.assertEqual(
                c.execute("select count(*) from evidence").fetchone()[0], 2
            )
            graph.apply(c, {"version": 1, "choices": {"Visual review": "reset"}})
            self.assertFalse(refresh([])["preferences"])

    def test_viewer_reset_vetoes_a_delayed_export_from_an_older_snapshot(self):
        label = "Visual review"
        with graph.database(self.directory) as c:
            graph.Staging(c).finish(500)
            c.execute("insert into metadata values(?,?)", ("reviewed/" + label, "300"))
            c.commit()
            packet = {
                "version": 3,
                "scope": graph.review_scope(c),
                "choices": {label: "confirm"},
                "records": {},
                "asOf": 200,
            }
            c.commit()
            with self.assertRaises(ValueError):
                graph.apply(c, packet)
            self.assertEqual(graph.controls(c), {})
            graph.apply(c, packet | {"asOf": 500})
            self.assertTrue(graph.controls(c)[label]["confirmed"])

    def test_decision_correction_survives_stale_offline_review(self):
        with graph.database(self.directory) as c:
            stage = graph.Staging(c)
            stage.add("observation", 1, "sample", "recorded", "change", at=100)
            stage.finish(500)
            c.execute("insert into metadata values('reviewed-record/1','300')")
            packet = {
                "version": 3,
                "scope": graph.review_scope(c),
                "choices": {"Visual review": "confirm"},
                "records": {"1": {"at": 100, "action": "hide"}},
                "asOf": 300,
            }
            c.commit()
            with self.assertRaises(ValueError):
                graph.apply(c, packet)
            self.assertEqual(graph.controls(c), {})
            self.assertEqual(graph.record_choices(c), {})
            graph.apply(c, packet | {"asOf": 500})
            self.assertEqual(graph.record_choices(c), {(1, 100): "hide"})

    def test_one_vote_per_session_and_recent_conflict(self):
        day = graph.DAY
        rows = {"Visual review": [(x, x * day, x, 1) for x in range(1, 7)]}

        def result(n=10):
            return graph.preference_summary(rows, {}, day * n)["Visual review"]

        self.assertTrue(result()["supported"])
        self.assertFalse(result(100)["current"])
        rows["Visual review"].extend(
            [(6, day * 6, 7, -1), (6, day * 7, 8, 1), (7, day * 11, 9, 1)]
        )
        self.assertEqual((result()["counter"], result()["frequency"]), (1, 5))
        self.assertFalse(result()["current"])
        self.assertTrue(result(12)["current"])

    def test_dashboard_choice_pauses_after_conflict_and_requires_current_review(self):
        label = "Visual review"
        with graph.database(self.directory) as c:
            stage = graph.Staging(c)
            stage.add("prompt", 3, "self", "requested", label, 1, 100)
            stage.finish(200)
            packet = {
                "version": 3,
                "scope": graph.review_scope(c),
                "choices": {label: "confirm"},
                "records": {},
                "asOf": 200,
            }
            graph.apply(c, packet)
            self.assertFalse(graph.summary(c, 200)[label]["paused"])
            stage = graph.Staging(c)
            stage.add("prompt", 4, "self", "requested", label, 2, 300, -1)
            stage.add("prompt", 5, "self", "requested", label, 3, 400)
            paused = stage.finish(500)["preferences"][label]
            self.assertTrue(paused["current"])
            self.assertTrue(paused["paused"])
            for changes in (
                {},
                {"asOf": True},
                {"scope": "other", "asOf": 500},
                {"asOf": 501},
            ):
                with self.assertRaises(ValueError):
                    graph.apply(c, packet | changes)
            self.assertTrue(graph.summary(c, 500)[label]["paused"])
            graph.apply(c, packet | {"asOf": 500})
            self.assertFalse(graph.summary(c, 500)[label]["paused"])
            self.assertTrue(graph.controls(c)[label]["confirmed"])

    def test_withdrawing_parent_evidence_keeps_only_direct_pins_and_suppressions(self):
        with graph.database(self.directory) as c:
            stage = graph.Staging(c)
            for ref, source in [
                (1, "checkout"),
                (2, "parent"),
                (3, "checkout"),
                (4, "checkout"),
            ]:
                stage.add(
                    "file event",
                    ref,
                    "session",
                    "reference",
                    "file",
                    at=ref * 10,
                    basis=source + "/" + "a" * 32,
                )
            stage.finish(100)
            with c:
                for ref in (1, 2, 3, 4):
                    graph.choose_record(c, ref, "hide" if ref == 3 else "pin")
                c.execute("update pin_proof set fingerprint='stale' where ref=4")
        graph.forget(self.directory, withdraw_parent=True)
        self.assertEqual(graph.pin_proofs(self.directory), {1: "a" * 32})
        self.assertEqual(
            graph.read_choices(self.directory), {(1, 10): "pin", (3, 30): "hide"}
        )
        with graph.database(self.directory) as c:
            self.assertEqual(
                c.execute("select count(*) from evidence").fetchone()[0], 0
            )
        graph.forget(self.directory)
        self.assertFalse(graph.read_choices(self.directory))
        self.assertFalse(graph.pin_proofs(self.directory))

    def test_review_boundary(self):
        with graph.database(self.directory) as c:
            for item in (
                None,
                ["confirm"],
                {"version": True, "choices": {}},
                {"version": 1, "choices": {"Visual review": "arbitrary sentence"}},
                {"version": 1, "choices": {}, "note": "not imported"},
            ):
                with self.assertRaises(ValueError):
                    graph.apply(c, item)
        review = self.folder / "review.json"
        review.write_text(
            json.dumps({"version": 1, "choices": {"Visual review": "confirm"}})
        )
        with redirect_stdout(io.StringIO()):
            graph.command(self.directory, ["import", str(review), "--workspace"])
        with graph.database(self.directory) as c:
            self.assertFalse(graph.controls(c))
        workspace = self.directory / "workspace"
        with graph.database(workspace) as c:
            self.assertTrue(graph.controls(c)["Visual review"]["confirmed"])
        graph.forget(workspace, reviews=True)
        with graph.database(workspace) as c:
            self.assertFalse(graph.controls(c))
        self.assertTrue(review.exists())

    def test_private_path_checks(self):
        self.directory.mkdir(mode=0o700)
        target = self.folder / "source"
        target.write_text("original")
        (self.directory / "profile.sqlite").symlink_to(target)
        with self.assertRaises(ValueError), graph.database(self.directory):
            pass
        self.assertEqual(target.read_text(), "original")

    def test_patterns(self):
        self.assertEqual(signals("Do not make a screenshot"), {"Visual review": -1})
        self.assertFalse(signals("show me the preview <private>test"))
        self.assertFalse(signals("run benchmarks password=irrelevant"))
        self.assertTrue(applicable("Visual review", "Design this page"))
        self.assertFalse(
            applicable("Visual review", "Design this page, no screenshots")
        )
        self.assertFalse(applicable("Visual review", "Design and show me the preview"))
        self.assertTrue(evaluation("cmem-bench-obs/abc"))
        self.assertTrue(evaluation("paired-edit-0123456789"))
        self.assertFalse(evaluation("build-a-benchmark"))

    def test_tool_provenance(self):
        with closing(sqlite3.connect(":memory:")) as m:
            m.executescript("""
            create table tool_uses(observation_id,session_db_id,cwd);
            create table observations(id,memory_session_id);
            insert into observations values(1,'s'),(2,'s'),(3,'other'),(4,'s');
            insert into tool_uses values(1,1,'one'),(1,1,'two'),(2,1,'bad'),
            (3,1,'one'),(4,1,'outside');
            """)
            result, skip = tool_locations(
                m,
                {1: (0, "s", "")},
                {"one": 0, "two": 1, "bad": -1}.get,
                lambda x: False,
                scoped=True,
            )
            self.assertEqual(result, {1: {0, 1}})
            self.assertEqual(skip, {2, 4})

    def test_registered_worktrees_and_scope(self):
        repo = self.folder / "source"
        copy = self.folder / "other"
        storage = self.folder / "data"

        def git(*args):
            subprocess.run(
                ["git", *args], check=True, cwd=self.folder, capture_output=True
            )

        git("init", "-q", str(repo))
        (repo / "client.py").write_text("def sample(): pass")
        git("-C", str(repo), "add", "client.py")
        git(
            "-C",
            str(repo),
            "-c",
            "user.email=user@example.invalid",
            "-c",
            "user.name=Fixture",
            "-c",
            "commit.gpgsign=false",
            "commit",
            "-qm",
            "Example",
        )
        git("-C", str(repo), "worktree", "add", "--detach", str(copy), "HEAD")
        with closing(db(storage)) as c:
            scan(c, repo)
            self.assertEqual(
                registered(c, {str(repo): 2}, set(), lambda x: False), {str(copy): 2}
            )
            self.assertFalse(
                registered(c, {str(repo): 2}, {str(copy)}, lambda x: False)
            )
            self.assertFalse(registered(c, {str(repo): 2}, set(), lambda x: True))
            scan(c, copy)
        with (
            patch.object(personal, "HOME", storage),
            patch.object(personal, "memory", side_effect=AssertionError),
            patch.object(personal, "api_state", side_effect=AssertionError),
        ):
            snapshot = personal.build(
                True, [str(repo)], self.directory, use_memory=False
            )
            self.assertEqual(len(snapshot["projects"]), 1)
            self.assertEqual(snapshot["history"], "off")
            self.assertEqual(snapshot["projects"][0]["files"], 1)
            self.assertGreater(snapshot["graph"]["links"], 0)
            self.assertNotIn(str(copy), json.dumps(snapshot))


if __name__ == "__main__":
    unittest.main()
