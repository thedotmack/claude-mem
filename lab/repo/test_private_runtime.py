import json
import os
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import Mock

import activity
import runtime
from preference_eval import available, evaluate, reevaluate
from profile_graph import DAY, initialize


class PrivateRuntime(unittest.TestCase):
    def test_published_files_and_opt_in(self):
        source = Path(__file__).resolve().parent
        manifest = json.loads((source.parent.parent / "package.json").read_text())
        shipped = [f for f in manifest["files"] if f.startswith("lab/repo/")]
        self.assertEqual(shipped, ["lab/repo/" + f for f in runtime.FILES])
        with tempfile.TemporaryDirectory() as d:
            base = Path(d).resolve() / "runtime"
            self.assertFalse(runtime.prepare(source, base, consent=lambda: False))
            self.assertFalse(base.exists())

            def install(dest, deps):
                self.assertIn("watchdog==7.1.1", deps)
                self.assertFalse(any(d.startswith("tiktoken") for d in deps))
                python = dest / ".venv/bin/python"
                python.parent.mkdir(parents=True)
                python.touch()

            path = runtime.prepare(source, base, install=install, consent=lambda: True)
            self.assertTrue(os.access(path, os.X_OK))
            self.assertEqual(runtime.prepare(source, base), path)
            self.assertFalse((path.parent / "companion_trial.py").exists())

    def test_aggregate_and_cache(self):
        api = Mock()
        sha = "a" * 40
        api.get.return_value = [
            {
                "sha": sha,
                "commit": {"committer": {"date": "2026-01-03T12:00:00Z"}},
                "author": x,
            }
            for x in ({"id": 123, "login": "unpublished"}, None, {"id": 123})
        ]
        with closing(sqlite3.connect(":memory:")) as c:
            initialize(c)

            def load():
                p = {"scope": "remote", "key": "id", "name": "owner/project"}
                result = activity.enrich(
                    c, [(p, None, sha)], lambda: (api, {"uid": 123}, "owner")
                )
                return p["activity"], result

            record, _ = load()
            self.assertEqual(record["account"], 2)
            self.assertEqual((record["sample"], record["contributors"]), (3, 1))
            self.assertNotIn("unpublished", "\n".join(c.iterdump()))
            self.assertNotIn("owner/project", "\n".join(c.iterdump()))
            self.assertEqual(load()[1]["reused"], 1)
            self.assertEqual(api.get.call_count, 1)
            activity.enrich(c, [], lambda: None)
            self.assertFalse(c.execute("select * from metadata").fetchone())

    def test_no_future_preference_label(self):
        session = [
            (DAY, 1, "design the page", {}),
            (2 * DAY, 2, "add screenshots", {"Visual review": 1}),
        ]
        self.assertEqual(available([session], 2 * DAY, 1), {})
        self.assertEqual(available([session], 3 * DAY, 1, {2: 3 * DAY}), {})
        self.assertEqual(available([session], 3 * DAY, 0), {})
        self.assertEqual(reevaluate(session, {"Visual review"}), {"Visual review"})
        self.assertFalse(reevaluate(list(reversed(session)), {"Visual review"}))
        self.assertFalse(reevaluate(session[:1], {"Visual review"}))

    def test_topic_only_control_includes_the_cost_of_broad_suggestions(self):
        rows = [
            [
                (DAY, 1, "design the page", {}),
                (2 * DAY, 2, "show screenshots", {"Visual review": 1}),
            ],
            [(3 * DAY, 3, "design another screen", {})],
        ]
        scores = evaluate(rows)
        for result in scores.values():
            self.assertEqual(result["topic_only_positive"], 1)
            self.assertEqual(result["all_topic_opening_offers"], 2)
            self.assertEqual(result["all_topic_anytime_offers"], 2)
            self.assertEqual(result["topic_only_candidates"], 1)
            self.assertEqual(result["topic_opening_with_followup"], 1)
            self.assertFalse(result["candidate_anytime"])

    def test_cleanup_only_new_temporary_install(self):
        source = Path(__file__).resolve().parent
        with tempfile.TemporaryDirectory() as d:
            base = Path(d).resolve() / "runtime"
            base.mkdir(mode=0o700)
            (base / "previous").touch()
            with self.assertRaises(ValueError):
                runtime.prepare(
                    source,
                    base,
                    install=Mock(side_effect=ValueError("fake")),
                    consent=lambda: True,
                )
            self.assertTrue((base / "previous").exists())
            self.assertFalse((base / runtime.identity(source)).exists())
