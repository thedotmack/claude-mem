"""Private report derivations use distinct sessions, scoped evidence and no inferred permissions."""

import json
import sqlite3
import unittest

import profile_graph
from insights import DAY, Evidence, period


class Insights(unittest.TestCase):
    def setUp(self):
        self.c = sqlite3.connect(":memory:")
        self.addCleanup(self.c.close)
        profile_graph.initialize(self.c)
        self.stage = profile_graph.Staging(self.c)
        self.ps = [{"key": "left"}, {"key": "right"}]
        self.now = 1800000000000
        self.at = self.now - 40000
        self.e = Evidence(self.now)

    def finish(self, bounds=None):
        result = self.e.finish(self.ps, self.stage, bounds or {})
        self.stage.finish(self.now)
        return result

    def test_same_turn_with_strict_boundaries(self):
        t = self.at
        self.e.observe(1, 1, t, 1, {0}, "change")
        self.e.observe(1, 1, t + 1, 2, {0}, "change")
        self.e.observe(1, 1, t + 10, 3, {1}, "decision")
        self.e.observe(1, 2, t + 20, 4, {0, 1}, "decision")
        self.e.observe(2, 1, t + 5, 5, {1}, "decision")
        self.e.request(1, 1, t, 21, ["Testing"], "My goal is better testing")
        self.e.request(1, 2, t + 10, 22, ["Testing"], "Other request")
        self.e.request(3, 1, t, 23, ["Testing"], "Not my goal")
        result = self.finish({1: [t, t + 10], 3: [t]})
        self.assertEqual(result["requests"], 1)
        self.assertEqual(result["priority"], [[21, profile_graph.date(t), ["Testing"]]])
        self.assertEqual(result["topics"]["Testing"]["recent"], 2)
        self.assertEqual(self.ps[0]["workExamples"][0][:2], [21, 2])
        self.assertEqual(self.ps[0]["recentRequestSessions"], 1)
        self.assertNotIn("requestCount", self.ps[1])
        self.assertNotIn("My goal", json.dumps([result, self.ps]))
        self.assertNotIn("My goal", "".join(self.c.iterdump()))
        self.assertEqual(
            self.c.execute(
                "select count(*) from evidence where relation='requested task'"
            ).fetchone()[0],
            1,
        )
        g = profile_graph.Staging(self.c).finish(self.now + 1)
        self.assertEqual(g["links"], 0)

    def test_strict_mismatches(self):
        for sid in range(1, 6):
            self.e.request(sid, 1, self.at, 100 + sid, ["A"], "Request")
        self.e.observe(1, 1, self.at, 1, {0}, "change")
        self.e.observe(2, 1, self.at + 1, 2, {0}, "change")
        self.e.observe(2, 1, self.at + 2, 3, {1}, "change")
        self.e.observe(3, 1, self.at + 1, 4, {1}, "change")
        self.e.observe(4, 1, self.now + 2, 5, {0}, "change")
        self.e.observe(5, 2, self.at + 1, 6, {0}, "change")
        self.assertEqual(
            self.finish(
                {
                    1: [self.at],
                    2: [self.at],
                    3: [self.at, self.at],
                    4: [self.at],
                    5: [self.at],
                }
            )["requests"],
            0,
        )

    def test_concentration_and_dates(self):
        for i in range(30):
            self.e.observe(1, 1, self.at + i, i, {0}, "feature")
        self.e.observe(2, 2, self.now - 15 * DAY, 32, {0}, "decision")
        self.e.observe(3, 1, self.now + 1, 33, {0}, "decision")
        self.finish()
        w = self.ps[0]["work"]
        self.assertEqual(
            (w["sessions"], w["days"], w["records"], w["largest"]), (2, 2, 31, 30)
        )
        self.assertEqual((w["prior"], w["recent"], len(w["examples"])), (1, 1, 2))
        self.assertEqual(period(self.now, self.now - 14 * DAY), "prior")
        self.assertIsNone(period(self.now, self.now - 28 * DAY))

    def test_followup_requires_bounded_repeated_topic(self):
        self.e.observe(
            1,
            1,
            self.at,
            1,
            {0},
            "change",
            example=("app.py", "Cursor pagination tests failed"),
        )
        self.e.observe(
            1,
            1,
            self.at + 1,
            2,
            {0},
            "change",
            example=("app.py", "Cursor pagination tests not passed"),
        )
        self.e.observe(
            1,
            1,
            self.at + 1,
            3,
            {0},
            "change",
            example=("app.py", "Different storage tests passed"),
        )
        self.e.observe(
            2,
            1,
            self.at + 1,
            4,
            {0},
            "change",
            example=("app.py", "Cursor pagination tests passed"),
        )
        self.e.observe(
            1,
            1,
            self.at + 2,
            5,
            {0},
            "change",
            example=("other.py", "Cursor pagination tests passed"),
        )
        self.e.observe(
            1,
            1,
            self.at + 4,
            6,
            {0},
            "change",
            example=("app.py", "Cursor pagination tests passed"),
        )
        self.assertEqual(self.finish()["sequences"], 1)
        self.assertEqual(self.ps[0]["followups"][0][3], 6)
        self.assertNotIn("Cursor pagination", "".join(self.c.iterdump()))

    def test_no_times_no_history(self):
        self.assertFalse(self.finish()["priority"])
        self.assertNotIn("work", self.ps[0])

    def test_citations_keep_namespaces_separate_and_filter_examples(self):
        from insights import citations

        self.stage.add(
            "observation", 7, "left", "recorded", "decision", 1, self.at, basis="file"
        )
        self.stage.add(
            "prompt", 7, "self", "requested", "Visual review", 1, self.at - 1, 1
        )
        self.stage.add(
            "prompt", 8, "self", "requested", "Visual review", 2, self.at, -1
        )
        self.stage.add(
            "observation", 9, "right", "recorded", "decision", 3, self.at, basis="file"
        )
        self.stage.add(
            "file event",
            11,
            "opaque",
            "edit",
            "fingerprint",
            "opaque",
            self.at,
            basis="parent/digest",
        )
        stats = {"graph": self.stage.finish(self.now), "topics": {}}
        self.ps[0].update(
            evidence=[[7, "today", "decision"]],
            workExamples=[[7, 7, "today", [], self.at]],
        )
        self.ps[1].update(
            evidence=[],
            matchedFiles=[[11, "today", "app.py", "edit", "parent", self.at]],
        )
        rows = citations(
            self.c,
            self.ps,
            stats,
            {"1": ["claude", "session"], "opaque": ["claude", "not-shared"]},
        )
        self.assertEqual(set(rows), {"o7", "p7", "p8", "o11"})
        self.assertEqual(rows["o7"]["projects"], [0])
        self.assertEqual(rows["o7"]["previous"], ["p7"])
        self.assertEqual(rows["p7"]["next"], ["o7"])
        self.assertIn("viewer", rows["p7"])
        self.assertNotIn("viewer", rows["o11"])
        self.assertEqual(rows["p8"]["signals"], [["Visual review", -1]])
        self.assertNotIn("fingerprint", json.dumps(rows))
        self.assertNotIn("session", json.dumps(citations(self.c, self.ps, stats)))
