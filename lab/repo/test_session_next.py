"""Synthetic action sequences. No private data, model calls or network."""

import unittest
from dataclasses import replace
from unittest.mock import patch

from session_next import HOUR, cases, previous_search, repeated_peers, summary
from session_replay import Prior


class Actions(unittest.TestCase):
    def setUp(self):
        self.at = 1800000000000
        self.a = Prior(
            1,
            self.at,
            "a",
            "project",
            (("start.py", "reference"),),
            "change",
            "Title",
            self.at,
            "label",
        )
        self.b = replace(
            self.a,
            at=self.at + 1,
            ref=2,
            available=self.at + 1,
            files=(("next.py", "edit"),),
        )
        self.case = cases([self.a, self.b], {"a": self.at}, set(), self.at + HOUR * 2)[
            0
        ]

    def test_cutoff_and_dedup(self):
        a, b = self.a, self.b
        self.assertEqual(self.case.targets, {"next.py"})
        self.assertEqual(self.case.edits, {"next.py"})
        self.assertFalse(cases([a, b], {"a": self.at}, set(), self.at + HOUR))
        for row in [
            replace(b, session="else"),
            replace(b, project="else"),
            replace(b, at=self.at + HOUR),
            replace(b, available=self.at + HOUR * 3),
            replace(b, at=self.at),
        ]:
            self.assertFalse(cases([a, row], {"a": self.at}, set(), self.at + HOUR * 2))
        rows = cases(
            [a, b, replace(a, session="b"), replace(b, session="b")],
            {"a": self.at, "b": self.at},
            {"a"},
            self.at + HOUR * 2,
        )
        self.assertEqual(len(rows), 1)
        self.assertTrue(rows[0].prompted)
        self.assertEqual(summary([])["tasks"], 0)

    def test_previous_sessions_must_be_earlier(self):
        before = self.at - 2 * HOUR

        def seq(uid):
            return [
                replace(self.a, session=uid, at=before, available=before),
                replace(self.b, session=uid, at=before + 1, available=before + 1),
            ]

        first = seq("1")
        second = seq("2")
        self.assertIsNone(repeated_peers(self.case, first + first + seq("a"))[1])
        self.assertIsNone(
            repeated_peers(
                self.case, first + [second[0], replace(second[1], available=self.at)]
            )[1]
        )
        stages, peer, n = repeated_peers(self.case, first + second + seq("a"))
        self.assertIsNone(stages[0])
        self.assertEqual((stages[10], peer, n), ("next.py", "next.py", 2))
        conflict = [
            replace(x, files=(("peer.py", "edit"),)) for x in [first[1], second[1]]
        ]
        self.assertIsNone(repeated_peers(self.case, first + second + conflict)[1])

    def test_control_does_not_use_future_files(self):
        old = replace(self.b, session="past", at=self.at - 100, available=self.at - 50)
        with patch("session_next.time_scoped_search", return_value={"0": [2]}):
            self.assertIsNone(previous_search([self.case], [self.b])[0])
            self.assertIsNone(
                previous_search([self.case], [replace(old, available=self.at)])[0]
            )
            self.assertEqual(previous_search([self.case], [old])[0], "next.py")
