"""Checks for the anonymous, review-only history ablation."""

import json
import sqlite3
import unittest

from practice import signals
from preference_scope import (
    Stream,
    aggregate,
    evaluate_scope,
    policies,
    read_streams,
    report,
)
from profile_graph import DAY

NOW = 1_800_000_000_000
LABEL = "Empirical validation"


def item(n, t, text):
    return t, n, text, signals(text)


def earlier(group="alpha"):
    return [
        Stream(
            group, True, False, True, (item(i, NOW - i * DAY, f"run benchmark {i}"),)
        )
        for i in range(5, 0, -1)
    ]


def target(follow="please run a benchmark", group="beta"):
    return Stream(
        group,
        True,
        True,
        True,
        (item(20, NOW, "improve the latency"), item(21, NOW + 1, follow)),
    )


class HistoryScope(unittest.TestCase):
    def test_delivery_isolates_the_request_rule_and_counts_unresolved_lookups(self):
        def sample(opening, later):
            return Stream(
                "group",
                True,
                False,
                True,
                (item(1, NOW, opening), item(2, NOW + 1, later)),
            )

        rows = [
            sample("Which approach would work?", "Walk me through this"),
            sample("Where is the dashboard?", "Found it"),
            sample("Adjust the dashboard", "skip screenshots"),
            sample("Finish the change", "go ahead"),
            sample("Please continue", "Go ahead"),
            sample("Check this file", "Design the dashboard"),
        ]
        replay = report(rows, {})["hypothetical_preference_delivery"]
        self.assertEqual(replay["paired"], {"gained": 2, "lost": 0})
        self.assertEqual(replay["previous"]["unresolved"], 1)
        self.assertEqual(replay["intent"]["unresolved"], 0)
        self.assertEqual(replay["intent"]["contrary"], 1)
        self.assertEqual(replay["intent"]["offers"], 3)
        self.assertEqual(replay["intent"]["all_exposures"], 4)

    def test_the_other_project_can_add_a_match_only_if_already_received(self):
        prev = earlier()
        current = target()
        observed = report(prev + [current], {})
        stats = observed["private_openings"]
        self.assertEqual((stats["positive"], stats["sessions"]), (1, 1))
        policy = stats["stages"][100]
        self.assertEqual(policy["all"]["hits"], 1)
        self.assertEqual(policy["different_indexed"]["hits"], 1)
        self.assertEqual(policy["same"]["hits"], 0)
        self.assertEqual(policy["same"]["all_gains"], 1)
        self.assertEqual(dict(policies(prev, current, {1: NOW}, 100))["all"], set())
        self.assertEqual(dict(policies(prev, current, {}, 0))["same"], set())
        self.assertEqual(dict(policies(prev, current, {}, 4))["all"], set())
        self.assertEqual(dict(policies(prev, current, {}, 5))["all"], {LABEL})
        for term in ("alpha", "beta", "latency", "benchmark"):
            self.assertNotIn(term, json.dumps(observed))

    def test_other_evidence_can_invalidate_a_match_and_reject_unknowns(self):
        prev = earlier()
        prev.append(
            Stream(
                "other", False, False, True, (item(14, NOW - 50, "skip benchmarks"),)
            )
        )
        current = target(group="alpha")
        result = aggregate(evaluate_scope(prev + [current], {}))
        scores = result["stages"][100]
        self.assertEqual(scores["all"]["hits"], 0)
        self.assertEqual(scores["same"]["all_losses"], 1)
        self.assertEqual(scores["same"]["hits"], 1)
        for text, key in (
            ("skip benchmarks", "contrary"),
            ("I am still checking", "unresolved"),
        ):
            response = report(earlier() + [target(text)], {})["private_openings"]
            self.assertEqual(response["positive"], 0)
            self.assertEqual(response["stages"][100]["all"][key], 1)
        self.assertEqual(report([current, current], {})["all_openings"]["sessions"], 1)

    def test_opening_cannot_be_replaced_by_the_next_eligible_message(self):
        class Choice:
            private = frozenset({"one"})

            def allowed(self, cwd, name):
                return cwd != "/excluded"

            def checkout(self, cwd):
                return "one" if cwd == "/approved" else None

        m = sqlite3.connect(":memory:")
        self.addCleanup(m.close)
        m.executescript("""
        create table sdk_sessions(id,content_session_id,cwd,project,platform_source,started_at_epoch);
        create table user_prompts(id,session_db_id,created_at_epoch,submitted_by_agent_id,prompt_text,synced_at);
        """)
        for sid, path in enumerate(
            (
                "/approved",
                "/other",
                "/excluded",
                "/approved",
                "/approved",
                "/approved",
                "~/not-absolute",
            ),
            1,
        ):
            uid = "dup" if sid in (4, 5) else str(sid)
            m.execute(
                "insert into sdk_sessions values(?,?,?,?,?,?)",
                (sid, uid, path, "demo", "codex", NOW),
            )
            m.execute(
                "insert into user_prompts values(?,?,?,?,?,?)",
                (
                    sid,
                    sid,
                    NOW + 1,
                    "child" if sid == 1 else None,
                    "earlier",
                    NOW + 30 if sid == 6 else 0,
                ),
            )
            m.execute(
                "insert into user_prompts values(?,?,?,?,?,?)",
                (sid + 10, sid, NOW + 2, None, "followup " + str(sid), 0),
            )
        streams, delays = read_streams(m, Choice(), NOW + 30)
        self.assertEqual(len(streams), 3)
        self.assertEqual(sorted(delays), [2, 11, 12, 16])
        values = report(streams, delays)
        self.assertEqual(values["all_openings"]["sessions"], 1)
        self.assertEqual(values["private_openings"]["sessions"], 0)
        self.assertEqual(values["first_eligible"]["sessions"], 3)
        self.assertEqual(values["indexed_openings"]["stages"], {})
        m.execute(
            "create table private_prompt_turns(session_db_id,prompt_number,created_at_epoch)"
        )
        m.execute("insert into private_prompt_turns values(2,1,?)", (NOW / 1000,))
        streams, delays = read_streams(m, Choice(), NOW + 30)
        self.assertFalse(any(stream.opening for stream in streams))
        self.assertEqual(len(streams), 3)
        m.execute("delete from private_prompt_turns")
        m.execute("alter table user_prompts add column prompt_number integer default 2")
        streams, _ = read_streams(m, Choice(), NOW + 30)
        self.assertFalse(any(stream.opening for stream in streams))
