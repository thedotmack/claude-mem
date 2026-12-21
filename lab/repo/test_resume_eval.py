"""Chronological and scope checks for the unpinned diagnostic."""

import json
import sqlite3
import unittest
from unittest.mock import patch

from profile_graph import DAY
from resume_eval import HOUR, Event, Thread, load, replay, report, suggestions
from session_cases import Scope

NOW = 1800000000000
ROOT = "/sample/project"


def event(uid, ref, offset, path, role="edit", delayed=None):
    at = NOW + offset
    return Event(uid, ref, at, delayed or at, ((path, role),))


def thread(uid, hours, root=ROOT):
    start = NOW + hours * HOUR
    return Thread(uid, start, root, "group", True, start + 1, True)


class Unpinned(unittest.TestCase):
    def test_replay_uses_only_earlier_available_history_in_exact_checkout(self):
        threads = {
            "a": thread("a", -2),
            "b": thread("b", -1),
            "c": thread("c", 0),
            "sibling": thread("sibling", -1, "/sample/sibling"),
            "end": thread("end", 1),
            "old": thread("old", -24 * 15),
        }
        history = {
            ROOT: [
                event("a", 1, -7000000, "src/a.py"),
                event("b", 2, -106, "src/a.py", "decision"),
                event("a", 3, -81, "later.py", delayed=NOW),
                event("b", 4, 1, "concurrent.py"),
                event("sibling", 5, -3, "sibling.py"),
                event("c", 6, 5, "src/b.py"),
                event("c", 7, HOUR - 1, "src/a.py"),
                event("c", 8, HOUR, "too_late.py"),
                event("end", 9, HOUR + 1, "incomplete.py"),
                event("old", 10, -15 * DAY + 1, "old.py"),
            ]
        }
        rows = replay(threads, history, NOW + 2 * HOUR)
        self.assertNotIn("end", {r["thread"].uid for r in rows})
        hit = next(r for r in rows if r["thread"].uid == "c")
        self.assertTrue(hit["resume"])
        self.assertEqual(hit["prior"], 2)
        for result in hit["scores"][0].values():
            self.assertFalse(result["offer"])
        for result in hit["scores"][10].values():
            self.assertEqual(
                result,
                {
                    "offer": 1,
                    "first_file": 0,
                    "first_directory": 1,
                    "first_hour": 1,
                    "edit": 1,
                },
            )
        payload = json.dumps(report(rows))
        self.assertNotIn(ROOT, payload)
        self.assertNotIn("src/a.py", payload)
        self.assertNotIn('"group"', payload)

    def test_recurrence_needs_different_streams_and_an_untied_leader(self):
        rows = [event("a", n, n, "tracked.py") for n in range(10)]
        self.assertIsNone(suggestions(rows, 10)["recurring"])
        rows.extend([event("b", 20, 20, "tracked.py"), event("b", 21, 21, "other.py")])
        self.assertIsNone(suggestions(rows, 1)["recurring"])
        self.assertEqual(suggestions(rows, 2)["recurring"], "tracked.py")
        rows.append(event("c", 22, 22, "other.py"))
        self.assertIsNone(suggestions(rows, 10)["recurring"])
        rows.append(event("c", 23, 23, "seen.py", "reference"))
        self.assertEqual(suggestions(rows, 10)["recent"], "seen.py")
        self.assertEqual(suggestions(rows, 10)["last_edit"], "other.py")

    def test_actual_joins_respect_mixed_records_submissions_and_true_openings(self):
        m = sqlite3.connect(":memory:")
        self.addCleanup(m.close)
        with (
            patch(
                "session_cases.inventory",
                return_value=(
                    {"k": {"private": True}},
                    {"k": [(0, 1, ROOT)]},
                    {ROOT + "/skip"},
                    1,
                ),
            ),
            patch("session_cases.registered", return_value={}),
        ):
            scope = Scope(m, [])
        m.executescript("""
        create table sdk_sessions(id,memory_session_id,content_session_id,cwd,project,platform_source,started_at_epoch);
        create table user_prompts(id,session_db_id,created_at_epoch,submitted_by_agent_id,prompt_text,synced_at);
        create table observations(id,memory_session_id,project,type,title,created_at_epoch,files_read,files_modified,synced_at,agent_id,occurrence_count);
        """)
        for i in range(1, 9):
            m.execute(
                "insert into sdk_sessions values(?,?,?,?,?,?,?)",
                (i, "m" + str(i), "s" + str(i), ROOT, "sample", "claude", NOW),
            )
            m.execute(
                "insert into user_prompts values(?,?,?,?,?,?)",
                (i, i, NOW + 1, "child" if i == 4 else None, "Continue", None),
            )
            m.execute(
                "insert into user_prompts values(?,?,?,?,?,?)",
                (i + 8, i, NOW + 2, None, "Continue", None),
            )
            m.execute(
                "insert into observations values(?,?,?,?,?,?,?,?,?,?,?)",
                (
                    i,
                    "m" + str(i),
                    "sample",
                    "decision",
                    "Store design",
                    NOW + 3,
                    "[]",
                    json.dumps(["src/main.py"] + (["skip/item.py"] if i == 2 else [])),
                    NOW + 3 * HOUR if i == 3 else None,
                    "a" if i == 5 else None,
                    2 if i == 6 else 1,
                ),
            )
        m.execute("update sdk_sessions set content_session_id='dup' where id>=7")
        cutoff = NOW + 2 * HOUR
        # The repeated, excluded, mixed, delayed and agent-associated sources
        # must never reach the prompt classifier. Do not substitute the second
        # message in the one otherwise eligible thread that starts with an agent.
        with patch("resume_eval.short_request", return_value=True) as classify:
            threads, history = load(m, scope, cutoff)
        classify.assert_called_once_with("Continue")
        result = report(replay(threads, history, cutoff))
        self.assertEqual(result["all"]["threads"], 2)
        self.assertEqual(result["all"]["with_edit"], 2)
        self.assertEqual(result["generic_continue"]["threads"], 1)
        self.assertEqual(result["unique_first_set"]["threads"], 1)
        self.assertEqual(result["other_projects"]["threads"], 0)
        m.execute(
            "create table private_prompt_turns(session_db_id,prompt_number,created_at_epoch)"
        )
        m.execute("insert into private_prompt_turns values(1,1,?)", (NOW / 1000,))
        with patch("resume_eval.short_request") as classify:
            load(m, scope, cutoff)
        classify.assert_not_called()
        m.execute("delete from private_prompt_turns")
        m.execute("alter table user_prompts add column prompt_number integer default 2")
        with patch("resume_eval.short_request") as classify:
            load(m, scope, cutoff)
        classify.assert_not_called()
