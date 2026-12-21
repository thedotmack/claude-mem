"""Private report derivations use distinct sessions, scoped evidence and no inferred permissions."""

import json
import sqlite3
import unittest

import profile_graph
from insights import DAY, Evidence, citations, file_returns, period, practice_coverage
from practice import request_basis, request_detail, signals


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

    def test_preference_history_uses_each_period_own_sessions_and_conflicts(self):
        label = "Local implementation"
        boundary = self.now - 14 * DAY
        self.e.practice(1, boundary, 10, {label: 1})
        self.e.practice(1, boundary + 1, 11, {label: 1})
        self.e.practice(1, self.at, 12, {label: -1})
        self.e.practice(1, self.now, 13, {label: 1})
        # A session with no match is still part of the denominator.
        self.e.practice(2, self.at, 14, {})
        self.e.practice(3, self.at, 15, {label: 1})
        self.e.practice(3, self.now, 16, {label: 1})
        self.e.practice(4, self.now - 28 * DAY, 17, {label: 1})
        self.e.practice(5, self.now + 1, 18, {label: 1})
        self.e.practice(6, None, 19, {label: -1})
        report = self.finish()
        before, after = (report["practicePeriods"][k] for k in ("prior", "recent"))
        self.assertEqual((before["sessions"], after["sessions"]), (1, 3))
        self.assertEqual(before["votes"][label]["positive"], 1)
        self.assertEqual(after["votes"][label]["positive"], 1)
        self.assertEqual(after["votes"][label]["contrary"], 1)
        self.assertEqual(report["practicePeriods"]["overlap"], 1)
        receipts = citations(
            self.c, [], {"topics": {}, "graph": {"preferences": {}}, "insights": report}
        )
        self.assertEqual(set(receipts), {"p10", "p12", "p16"})
        self.assertEqual(receipts["p10"]["at"], boundary)
        self.assertEqual(receipts["p12"]["signals"], [[label, -1]])
        self.assertEqual(profile_graph.summary(self.c, self.now), {})

    def test_preference_history_limits_examples_without_losing_session_counts(self):
        for i in range(1, 30):
            self.e.practice(i, self.now - i, i, {"Visual review": 1 if i % 2 else -1})
        periods = self.finish()["practicePeriods"]
        self.assertEqual(periods["prior"]["sessions"], 0)
        row = periods["recent"]["votes"]["Visual review"]
        self.assertEqual((row["positive"], row["contrary"]), (15, 14))
        self.assertEqual({x[0] for x in row["examples"]}, {1, 2, 3, 4})

    def test_wording_groups_distinct_sessions_and_honors_contrary_requests(self):
        label = "Continuing independently"

        def add(sid, ref, text, legacy=False):
            sign = signals(text)[label]
            self.stage.add(
                "prompt",
                ref,
                "self",
                "requested",
                label,
                sid,
                self.at + ref,
                sign,
                request_basis(label, sign, text, legacy),
            )

        add(1, 1, "Go ahead with the change", True)
        add(1, 2, "Go ahead with the next step", True)
        add(2, 3, "Go ahead and keep going")
        add(2, 4, "Keep going", True)
        add(3, 5, "Persistent mode")
        add(3, 6, "Ask me first")
        self.finish()
        coverage = practice_coverage(self.c, self.ps, self.now)
        wording = coverage[label]["wording"]
        self.assertEqual((wording["main"], wording["legacyOnly"]), (1, 1))
        self.assertEqual(
            wording["cues"],
            [
                {"name": "Go ahead", "sessions": 2, "alone": 1, "example": 3},
                {
                    "name": "Keep going or continue working",
                    "sessions": 1,
                    "alone": 0,
                    "example": 4,
                },
            ],
        )
        lookup = citations(
            self.c,
            [],
            {
                "graph": {"preferences": {}},
                "topics": {},
                "practiceCoverage": coverage,
            },
        )
        self.assertEqual(
            lookup["p3"]["wording"][label],
            ["main", ["Keep going or continue working", "Go ahead"]],
        )
        self.assertEqual(lookup["p4"]["wording"][label][0], "legacy")
        self.assertNotIn("p5", lookup)
        self.c.execute("update evidence set basis='wording' where ref='4'")
        self.assertNotIn("wording", practice_coverage(self.c, self.ps, self.now)[label])

    def test_wording_never_copies_intervening_text_or_unknown_rules(self):
        label = "Pull request follow-through"
        text = "Open a review for PRIVATE_TEXT in a PR"
        self.assertEqual(signals(text), {label: 1})
        basis = request_basis(label, 1, text, False)
        self.assertNotIn("PRIVATE_TEXT", basis)
        self.assertEqual(
            request_detail(label, 1, basis),
            ["main", ["Prepare or open a pull request"]],
        )
        self.assertIsNone(request_detail(label, 1, "wording/main/PRIVATE_TEXT"))
        self.assertIsNone(request_detail(label, 1, "wording/main/continue_work"))
        self.assertIsNone(request_detail(label, 1, "wording/other/prepare"))
        self.assertIsNone(request_detail(label, -1, basis))
        self.assertIsNone(request_detail(label, 1, "wording"))
        # A direct veto in the same prompt can override an earlier match.
        self.assertEqual(
            signals("Go ahead. Do not keep going"), {"Continuing independently": -1}
        )
        self.assertEqual(
            signals("Take a screenshot. Don't include screenshots"),
            {"Visual review": -1},
        )
        self.assertEqual(
            signals("Run a benchmark. Do not edit the benchmark report"),
            {"Empirical validation": 1},
        )

    def test_attribution_check_keeps_older_disagreement_and_respects_days(self):
        label = "Visual review"
        for i in range(1, 12):
            contrary = i > 9
            text = "skip screenshots" if contrary else "show screenshots"
            sign = signals(text)[label]
            self.stage.add(
                "prompt",
                i,
                "self",
                "requested",
                label,
                i,
                self.now - i * DAY,
                sign,
                request_basis(label, sign, text, i > 5),
            )
        self.finish()

        def attributed():
            return practice_coverage(self.c, self.ps, self.now)[label]["wording"]

        self.assertTrue(profile_graph.summary(self.c, self.now)[label]["supported"])
        self.assertEqual(attributed()["main"], 5)
        self.assertEqual(attributed()["legacyOnly"], 4)
        self.assertFalse(attributed()["mainSupported"])
        self.c.execute("delete from evidence where ref='11'")
        self.assertTrue(attributed()["mainSupported"])
        self.c.execute(
            "update evidence set at=? where basis like 'wording/main/%'", (self.now,)
        )
        self.assertFalse(attributed()["mainSupported"])

    def test_project_evidence_is_per_turn_and_one_vote_per_session(self):
        label = "Visual review"
        self.ps[0].update(private=True, scope="local", evidence=[])
        self.ps[1].update(scope="checkout", evidence=[])
        bounds = {}

        def add(sid, pid, project, *, sign=1, source="file", recorded=True):
            stamp, oid = self.at + pid * 10, pid + 100
            bounds.setdefault(sid, []).append(stamp)
            self.e.request(sid, pid, stamp, pid, [], "Test the layout")
            self.stage.add("prompt", pid, "self", "requested", label, sid, stamp, sign)
            if project is None:
                return
            self.e.observe(sid, pid, stamp + 1, oid, {project}, "change")
            if recorded:
                self.stage.add(
                    "observation",
                    oid,
                    self.ps[project]["key"],
                    "recorded",
                    "change",
                    sid,
                    stamp + 1,
                    basis=source,
                )

        add(1, 1, 0)
        add(1, 2, 0)
        add(1, 3, 1)
        add(2, 4, 0)
        add(3, 5, 1)
        add(3, 6, 0, sign=-1)
        add(4, 7, 1, source="session")
        add(5, 8, 1, recorded=False)
        add(6, 9, None)
        result = self.finish(bounds)
        coverage = practice_coverage(self.c, self.ps, self.now)
        item = coverage[label]
        self.assertEqual(
            (item["sessions"], item["multiple"], item["contrary"]), (2, 1, 1)
        )
        self.assertEqual((item["projects"], item["repeated"]), (2, 1))
        self.assertEqual((item["private"], item["privateRepeated"]), (1, 1))
        self.assertEqual(item["examples"][0]["support"], [2, 4, 104])
        self.assertEqual(item["examples"][0]["opposition"], [1, 6, 106])
        self.assertEqual(item["examples"][1]["support"], [1, 3, 103])
        receipts = citations(
            self.c,
            self.ps,
            {
                "topics": {},
                "graph": {"preferences": {}},
                "insights": result,
                "practiceCoverage": coverage,
            },
        )
        self.assertEqual(receipts["p4"]["next"], ["o104"])
        self.assertEqual(receipts["p6"]["signals"], [[label, -1]])
        # Once the file evidence disappears, a shared session is insufficient.
        self.c.execute("delete from evidence where relation='recorded'")
        self.assertEqual(
            practice_coverage(self.c, self.ps, self.now)[label]["sessions"], 0
        )

    def test_returning_files_require_distinct_sessions_in_the_same_checkout(self):
        def event(sid, hours, oid):
            return (self.now + hours * 3600000, sid, oid, "reference", "parent")

        open_work = [event("long", 0, 1), event("long", 40, 2)]
        brief = open_work + [event("other", 20, 3)]
        sustained = open_work + [event("other", 15, 4)]
        visits = {
            ("a", "file.py"): open_work,
            ("b", "file.py"): [event("different", 72, 8)],
            ("a", "short.py"): brief,
            ("a", "repeat.py"): sustained,
            ("b", "twice.py"): [event("first", 1, 9), event("second", 25, 10)],
        }
        stats = file_returns(visits, {"a": 0, "b": 1}, self.ps)
        self.assertEqual(
            [stats[k] for k in ("paths", "repeated", "separated")], [5, 3, 2]
        )
        self.assertEqual(stats["changed"], 0)
        self.assertEqual(stats["changedAgain"], 0)
        self.assertNotIn("long", json.dumps(stats))
        examples = stats["examples"]
        self.assertEqual([r["path"] for r in examples], ["repeat.py", "twice.py"])
        self.assertEqual([r[0] for r in examples[0]["pair"]], [4, 2])
        self.assertEqual(examples[0]["sessions"], 2)
        for project in self.ps:
            project["evidence"] = []
        self.ps[0]["matchedFiles"] = [
            [2, "day", "file.py", "reference", "parent", open_work[1][0]]
        ]
        evidence = citations(
            self.c,
            self.ps,
            {
                "topics": {},
                "graph": {"preferences": {}},
                "fileHistory": {"returns": stats},
            },
        )
        self.assertEqual(evidence["o2"]["file"], "file.py")
        self.assertEqual(evidence["o4"]["returnSource"], "parent")
        self.assertNotIn("via", evidence["o4"])
        self.assertNotIn("viewer", evidence["o4"])
        self.ps[0]["copies"] = 2
        revised = file_returns(visits, {"a": 0, "b": 1}, self.ps)
        self.assertEqual(revised["separated"], 2)
        self.assertEqual(len(revised["examples"]), 1)
        self.assertEqual(revised["examples"][0]["project"], 1)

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

    def test_latest_request_follows_a_unique_project_even_without_a_topic(self):
        t = self.at
        for num in (2, 1, 3, 4):
            self.e.request(1, num, t + num * 10, num, [], "No topic here")
            self.e.observe(1, num, t + num * 10 + 1, num + 10, {0}, "change")
        self.e.observe(1, 3, t + 33, 13, {1}, "change")
        self.e.observe(1, 4, t + 45, 14, {1}, "change")
        # A later standalone file event cannot advance the last-request time.
        self.e.observe(1, 5, t + 80, 16, {0}, "change")
        result = self.finish({1: [t + x for x in (10, 20, 30, 40)]})
        self.assertEqual(result["requests"], 2)
        self.assertEqual(self.ps[0]["lastRequest"], [t + 20, 2, t + 21, 12])
        self.assertNotIn("workExamples", self.ps[0])
        self.assertNotIn("lastRequest", self.ps[1])
        for p in self.ps:
            p["evidence"] = []
        stats = {"topics": {}, "graph": {"preferences": {}}, "insights": result}
        receipts = citations(self.c, self.ps, stats)
        self.assertEqual(receipts["p2"]["next"], ["o12"])
        self.assertEqual(receipts["o12"]["previous"], ["p2"])
        for prompt in ("p3", "p4"):
            self.assertNotIn("next", receipts[prompt])
            self.assertNotIn("projects", receipts[prompt])
            self.assertEqual(len(receipts[prompt]["multiProject"]), 2)
        self.assertEqual(receipts["p2"]["at"], t + 20)
        self.assertEqual(receipts["o12"]["at"], t + 21)

    def test_multiple_projects_are_grouped_without_casting_a_project_vote(self):
        t = self.at
        bounds = {}
        for sid, num, pid in [(82171, 1, 41), (82171, 2, 42), (33317, 1, 43)]:
            stamp = t + pid * 10
            bounds.setdefault(sid, []).append(stamp)
            self.e.request(sid, num, stamp, pid, ["Testing"], "Private fixture text")
            # The earliest link per project wins. A shared record may support both.
            self.e.observe(sid, num, stamp + 4, pid + 10, {0, 1}, "change")
            if pid != 43:
                self.e.observe(sid, num, stamp + 2, pid + 5, {1}, "decision")
        result = self.finish(bounds)
        multi = result["multiProject"]
        self.assertEqual(result["requests"], 0)
        self.assertEqual([t[0] for t in multi["turns"]], [43, 42, 41])
        self.assertEqual([t[2] for t in multi["turns"]], [0, 1, 1])
        self.assertEqual(multi["turns"][0][3], [[0, 53], [1, 53]])
        self.assertEqual(multi["turns"][1][3], [[0, 52], [1, 47]])
        self.assertNotIn("82171", json.dumps(multi))
        self.assertNotIn("Private fixture text", json.dumps(result))
        self.assertNotIn("Private fixture text", "".join(self.c.iterdump()))
        for p in self.ps:
            self.assertNotIn("requestCount", p)
            self.assertNotIn("lastRequest", p)
            p["evidence"] = []
        counts = dict(
            self.c.execute("select relation,count(*) from evidence group by relation")
        )
        self.assertEqual(counts["multi-project activity"], 3)
        self.assertEqual(counts["project referenced"], 6)
        self.assertNotIn("requested task", counts)
        self.assertNotIn("file evidence in", counts)
        receipts = citations(
            self.c,
            self.ps,
            {
                "topics": {},
                "graph": {"preferences": {}},
                "insights": result,
            },
        )
        self.assertEqual(receipts["p43"]["multiProject"], [[0, 53], [1, 53]])
        self.assertEqual(receipts["p43"]["at"], t + 430)
        self.assertEqual(receipts["o53"]["at"], t + 434)
        self.assertNotIn("next", receipts["p43"])
        self.assertNotIn("previous", receipts["o53"])
        self.assertEqual(profile_graph.Staging(self.c).finish(self.now + 1)["links"], 0)

    def test_multiple_project_limits_exclude_whole_turns_and_later_traffic(self):
        from unittest.mock import patch

        self.ps.extend({"key": str(i)} for i in range(2, 7))
        times = [self.at + 10 * n for n in range(1, 6)]
        for i, at in enumerate(times, 1):
            self.e.request(99, i, at, i, [], "Review the change")
            self.e.observe(
                99, i, at + 2, 100 + i, set(range(7 if i == 3 else 2)), "change"
            )
        self.e.observe(99, 4, times[4], 200, {2}, "change")
        self.e.request(99, 5, times[4], 6, [], "Same turn number")
        with patch("insights.MAX_MULTI_TURNS", 2):
            result = self.finish({99: times})
        multi = result["multiProject"]
        self.assertEqual([r[0] for r in multi["turns"]], [4, 2])
        self.assertEqual(multi["turns"][0][3], [[0, 104], [1, 104]])
        self.assertEqual((multi["older"], multi["wider"]), (1, 1))
        self.assertEqual(result["requests"], 0)
        self.assertEqual(
            {
                r
                for (r,) in self.c.execute(
                    "select ref from evidence where relation='multi-project activity'"
                )
            },
            {"1", "2", "4"},
        )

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

    def test_reported_fix_requires_the_same_checkout(self):
        self.e.observe(
            1,
            1,
            self.at,
            1,
            {0},
            "change",
            example=("app.py", "Cursor pagination tests failed"),
            checkout="first",
        )
        self.e.observe(
            1,
            1,
            self.at + 1,
            2,
            {0},
            "change",
            example=("app.py", "Cursor pagination tests passed"),
            checkout="second",
        )
        self.assertEqual(self.finish()["sequences"], 0)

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

    def test_long_brief_has_only_controlled_topics_and_a_verified_turn(self):
        from insights import goal_terms

        text = "My top priority is improving onboarding and reliability.\n\n" + (
            "unrelated sensitive example " * 30
        )
        self.e.brief(1, 1, self.at, 22, text)
        self.e.observe(1, 1, self.at + 1, 27, {0}, "change")
        result = self.finish({1: [self.at]})
        self.assertEqual(
            result["briefs"],
            [
                [
                    22,
                    profile_graph.date(self.at),
                    ["Reliability", "New users"],
                    [[0, 27]],
                ]
            ],
        )
        self.assertFalse(result["requests"])
        self.assertNotIn("unrelated", json.dumps(result) + "".join(self.c.iterdump()))
        self.assertNotIn("requested", "".join(self.c.iterdump()))
        self.assertFalse(goal_terms("Not " + text))
        self.assertFalse(goal_terms(text + " private key"))
        self.assertFalse(goal_terms(text + "<private>"))
        self.assertFalse(goal_terms(text + "a" * 5000))

    def test_keep_competing_candidates_for_mixed_goal_turn(self):
        self.e.brief(
            1,
            1,
            self.at,
            22,
            "Our goal is better testing.\n\n" + "Further context " * 45,
        )
        for i in (0, 1):
            self.e.observe(1, 1, self.at + i + 1, i + 1, {i}, "change")
        self.assertEqual(self.finish({1: [self.at]})["briefs"][0][-1], [[0, 1], [1, 2]])

    def test_pair_counts_include_both_orders_but_drop_mixed_votes(self):
        from insights import recurring_pairs

        for sid in range(1, 5):
            for k, kind in enumerate(("ABA", "BA", "AB", "BAA")[sid - 1]):
                self.stage.add(
                    "prompt",
                    10 * sid + k,
                    "self",
                    "requested",
                    kind,
                    sid,
                    self.at + k,
                    -1 if (sid, k) == (4, 2) else 1,
                )
        self.stage.add("prompt", 70, "self", "requested", "B", 2, self.now + 1, -1)
        self.finish()
        [pair] = recurring_pairs(self.c, self.now)
        self.assertEqual(
            [pair[k] for k in ("a", "b", "count", "ab", "ba")], ["A", "B", 3, 2, 2]
        )
        self.assertEqual({r[1] for r in pair["examples"]}, {"10", "21", "30"})
        self.assertEqual(pair["sameRequest"], 0)

    def test_one_message_overlap_is_distinct_from_a_shared_session(self):
        from insights import recurring_pairs

        for sid in range(1, 9):
            for label, ref in (("A", sid * 10), ("B", sid * 10 + 1)):
                self.stage.add(
                    "prompt", ref, "self", "requested", label, sid, self.at + sid
                )
            if sid in (1, 2):
                # Several later joint matches still count only once.
                for pid in (sid * 10 + 2, sid * 10 + 3):
                    for label in ("A", "B"):
                        self.stage.add(
                            "prompt",
                            pid,
                            "self",
                            "requested",
                            label,
                            sid,
                            self.at + sid + pid - sid * 10,
                        )
        self.stage.add("prompt", 24, "self", "requested", "B", 2, self.at + 8, -1)
        self.stage.add("prompt", 90, "self", "requested", "A", 8, self.now + 1)
        self.stage.add("prompt", 90, "self", "requested", "B", 8, self.now + 1)
        self.finish()
        [pair] = recurring_pairs(self.c, self.now)
        self.assertEqual((pair["count"], pair["sameRequest"]), (7, 1))
        self.assertEqual(len(pair["examples"]), 4)
        self.assertEqual([r[1] for r in pair["examples"] if r[1] == r[2]], ["13"])
        self.assertNotIn("23", [r[1] for r in pair["examples"]])

    def test_checkout_relationships_stop_at_the_nearest_boundary(self):
        from personal import relate_checkouts

        projects = self.ps + [{"key": "blocked parent"}, {"key": "indirect"}]
        roots = {
            "/root": 0,
            "/root/child": 1,
            "/root/copy": 1,
            "/root/excluded/nested": 2,
            "/root/child/descendant": 3,
        }
        relate_checkouts(roots, {"/root/excluded"}, projects, self.stage)
        self.assertEqual(projects[0]["children"], [1])
        self.assertEqual(projects[1]["children"], [3])
        self.assertEqual(projects[3]["parents"], [1])
        self.assertNotIn("parents", projects[2])
        self.finish()
        self.assertEqual(
            self.c.execute(
                "select count(*) from evidence where relation='contains checkout of'"
            ).fetchone()[0],
            2,
        )
