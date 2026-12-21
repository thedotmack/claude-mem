"""No external data. Verify that ground truth cannot become pre-request evidence."""

import json
import sqlite3
import unittest
from dataclasses import replace
from unittest.mock import patch

from open_companions import connection, static_neighbor
from session_cases import Scope, Turn, cmem_turns, independent
from session_replay import (
    Prior,
    chronological_control,
    metrics,
    prior_candidates,
    revision_at,
    vote_paths,
)


class ImportEvidence(unittest.TestCase):
    def test_only_directed_paths_within_four_edges_count(self):
        edges = [(0, 1), (1, 2), (2, 3), (3, 4), (4, 5), (1, 0)]
        self.assertEqual(connection(edges, 1, 0), "direct")
        self.assertEqual(connection(edges, 4, 0), "path")
        self.assertEqual(connection(edges, 0, 5), "unresolved")
        self.assertEqual(connection([(0, 1), (2, 1), (2, 3)], 0, 3), "unresolved")

    def test_common_file_direction_and_priority(self):
        edges = [(0, 1), (2, 1), (3, 2), (3, 0)]
        self.assertEqual(connection(edges[2:], 0, 2), "importer")
        self.assertEqual(connection(edges, 0, 2), "dependency")
        self.assertEqual(connection(edges + [(0, 4), (4, 2)], 0, 2), "path")


class Replay(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        self.root = "/sample/project"
        with (
            patch(
                "session_cases.inventory",
                return_value=(
                    {"one": {"private": True}},
                    {"one": [(5, 1, self.root)]},
                    {self.root + "/disabled"},
                    1,
                ),
            ),
            patch("session_cases.registered", return_value={}),
        ):
            self.scope = Scope(self.db, [])
        self.turn = Turn(
            "a",
            "scope",
            self.root,
            "Review cursor pagination",
            1800000000000,
            (("one", "src/store/paging.py", "edit"),),
            True,
            "memory",
        )
        self.prior = Prior(
            1,
            self.turn.start - 3600,
            "older",
            "one",
            (("src/store/paging.py", "decision"),),
            "decision",
            "cursor pagination",
            self.turn.start - 60,
            "scope",
        )

    def test_scope(self):
        self.assertEqual(
            self.scope.location(self.root, "src/x.py"), ("one", "src/x.py")
        )
        self.assertFalse(self.scope.location(self.root, "disabled/a.py"))
        self.assertFalse(self.scope.location(self.root, "../project/src/x.py"))
        self.assertFalse(self.scope.location(self.root, ".env"))
        self.assertFalse(self.scope.location(self.root, "credential.json"))
        self.assertFalse(self.scope.location("/different", "src/x.py"))

    def test_prior_cutoff(self):
        t = self.turn
        p = self.prior
        self.assertFalse(
            prior_candidates(
                t,
                [
                    replace(p, available=t.start),
                    replace(p, session=t.session),
                    replace(p, at=t.start),
                ],
            )
        )
        self.assertFalse(prior_candidates(t, [p], 0))
        self.assertEqual(prior_candidates(t, [p], 1), [(2, p)])
        self.assertEqual(revision_at([(1, "ancestor"), (5, "held")], 5), "ancestor")
        self.assertIsNone(revision_at([(1, "ancestor")], 1))

    def test_outcome_and_denominator(self):
        t = self.turn
        direct = metrics(t, "one", [("one", "src/store/paging.py")])
        self.assertTrue(
            direct["project"]
            and direct["exact"]
            and direct["edit"]
            and direct["folder"]
        )
        peer = metrics(t, "one", [("one", "src/store/other.py")])
        self.assertTrue(peer["component"] and peer["folder"])
        self.assertFalse(peer["exact"])
        tool = replace(t, target=(("one", "src/store/paging.py", "tool target"),))
        self.assertIsNone(
            metrics(tool, "one", [("one", "src/store/paging.py")])["direct_file"]
        )
        self.assertTrue(direct["direct_file"])
        peer = metrics(t, "another", [("another", "src/store/paging.py")])
        self.assertTrue(peer["wrong"])
        self.assertFalse(peer["folder"])
        self.assertIsNone(
            metrics(replace(t, text="Look at paging.py"), "one", [])["exact"]
        )
        self.assertEqual(
            independent(
                [
                    replace(t, start=t.start + 1, text="different question"),
                    replace(t, session="b", start=t.start + 3),
                    t,
                ]
            ),
            [t],
        )

    def test_whole_session_control(self):
        p = self.prior
        with patch("session_replay.time_scoped_search", return_value={"0": [1]}) as f:
            result = chronological_control(
                [self.turn], [p, replace(p, ref=2, session="a")], {}
            )
            self.assertEqual([r["id"] for r in f.call_args.args[0]], [1])
            self.assertEqual(result[0], [p])

    def test_same_prompt_and_time_required(self):
        c = self.db
        c.executescript("""
            create table sdk_sessions(id,memory_session_id,content_session_id,project,cwd,platform_source);
            insert into sdk_sessions values(1,'m','u','scope','/sample/project','claude');
            create table observations(id,memory_session_id,created_at_epoch,prompt_number,files_read,files_modified,type,project);
            create table user_prompts(id,session_db_id,prompt_number,created_at_epoch,prompt_text,submitted_by_agent_id);
            create table tool_uses(session_db_id,prompt_number,created_at_epoch,cwd,tool_name,tool_input);
        """)
        t = self.turn.start
        c.executemany(
            "insert into user_prompts values(?,1,?,?,?,null)",
            [
                (1, 1, t, "Check the new paging code"),
                (2, 2, t + 200, "<private>hidden"),
            ],
        )
        for i, (when, number, name) in enumerate(
            [
                (t, 1, "old.py"),
                (t + 1, 1, "right.py"),
                (t + 2, 2, "elsewhere.py"),
                (t + 254, 1, "late.py"),
            ]
        ):
            c.execute(
                "insert into observations values(?,'m',?,?,null,?,'change','scope')",
                (i, when, number, json.dumps([name])),
            )
        result = cmem_turns(c, self.scope, t + 400)
        self.assertEqual(len(result), 1)
        self.assertEqual(result[0].edited, {("one", "right.py")})
        self.assertTrue(result[0].first)
        c.execute(
            "create table private_prompt_turns(session_db_id,prompt_number,created_at_epoch)"
        )
        c.execute("insert into private_prompt_turns values(1,2,?)", ((t + 1) / 1000,))
        self.assertEqual(cmem_turns(c, self.scope, t + 400), [])
        c.execute(
            "update private_prompt_turns set created_at_epoch=?,prompt_number=1",
            (t - 1,),
        )
        c.execute("update user_prompts set prompt_number=3 where id=1")
        c.execute("update observations set prompt_number=3 where prompt_number=1")
        after = cmem_turns(c, self.scope, t + 400)
        self.assertEqual(len(after), 1)
        self.assertFalse(after[0].first)

    def test_actual_policies(self):
        class Stub:
            def __init__(self):
                self.stamps = {"src/store/paging.py": ""}
                self.deps = {"store.py": {"database.py"}}

        self.assertEqual(vote_paths(self.turn, Stub(), [self.prior])[0].obs, 1)
        self.assertFalse(
            vote_paths(
                self.turn,
                Stub(),
                [replace(self.prior, files=(("absent.py", "decision"),))],
            )
        )
        self.assertEqual(
            static_neighbor(
                Stub(), "store.py", {"unrelated.py", "database.py", "store.py"}
            ),
            "database.py",
        )
        self.assertIsNone(
            static_neighbor(Stub(), "store.py", {"unrelated.py", "store.py"})
        )
