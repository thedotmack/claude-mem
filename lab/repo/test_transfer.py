import json
import os
import sqlite3
import unittest
from types import SimpleNamespace
from unittest.mock import patch

import test_workspace
from transfer import Portfolio, activity, linked_activity, local_graph, select
from workspace import context


class Transfer(unittest.TestCase):
    def test_dedup(self):
        graph = Portfolio()
        for _ in range(3):
            graph.add("one", "archive/historyPanel.ts", "abc")
        graph.add("two", "historyList.ts")
        self.assertEqual(graph.evidence("historyPanel.swift", "abc"), (1, 1, 2))
        self.assertEqual(graph.evidence("index.ts", None), (0, 0, 0))
        self.assertEqual(
            activity([("a", "s", False), ("a", "s", True), ("a", "t", False)])["a"], 4
        )

    def test_literal_preserved(self):
        rows = [("a", ("getData", 2)), ("b", None)]
        self.assertEqual(select(None, "getData", rows, None, {"b": 99}), rows)
        self.assertEqual(select(None, "data", rows, None, {"b": 99}), rows[::-1])
        methods = [("a", ("Record.getData", 2)), ("b", None)]
        for query in ("getData", "Record.getData"):
            self.assertEqual(select(None, query, methods, None, {"b": 99}), methods)

    def setUp(self):
        test_workspace.Workspace.setUp(self)
        self.cfg.update(ranking="portfolio", share=[str(self.a), str(self.b)])
        self.idx = SimpleNamespace(root=str(self.a))
        self.rows = [("first.ts", None)]

    def test_filter(self):
        graph = local_graph(
            self.c, {str(self.b)}, self.idx, self.rows + [("second.ts", None)]
        )
        digest = self.c.execute(
            "select digest from files where root=?", (str(self.a),)
        ).fetchone()[0]
        self.assertEqual(graph.evidence("second.ts", digest), (1, 0, 1))
        self.assertIn("first.ts", context(self.c, self.cfg, self.req))
        self.assertNotIn("second.ts", context(self.c, self.cfg, self.req))
        with (
            patch.dict(os.environ, CLAUDE_MEM_EXCLUDED_PROJECTS="second"),
            patch("transfer.local_graph", wraps=local_graph) as g,
        ):
            context(self.c, self.cfg, self.req)
            self.assertFalse(g.call_args.args[1])
        with patch("transfer.local_graph") as g:
            context(self.c, self.cfg | {"share": [str(self.b)]}, self.req)
            g.assert_not_called()

    def test_local_history(self):
        m = sqlite3.connect(":memory:")
        self.addCleanup(m.close)
        m.execute("create table observations(id,memory_session_id,files_modified)")
        m.executemany(
            "insert into observations values(?,?,?)",
            [
                (1, "s", "[]"),
                (2, "s", json.dumps([str(self.a / "first.ts")])),
                (3, "t", "malformed"),
            ],
        )
        self.c.executemany(
            "insert into memories values(?,?,?)",
            [(str(self.a), "first.ts", i) for i in (1, 2, 3)],
        )
        self.assertEqual(
            linked_activity(self.c, m, str(self.a), self.rows), {"first.ts": 4}
        )
        self.assertFalse(linked_activity(self.c, m, str(self.b), self.rows))

    def test_memory_requires_permission(self):
        with patch("workspace.memory") as m:
            context(self.c, self.cfg | {"ranking": "personal"}, self.req)
            m.assert_not_called()

    def test_related(self):
        from indexer import scan
        from transfer import related

        for repo in [self.a, self.b]:
            skill = repo / "skills" / "example"
            skill.mkdir(parents=True)
            (skill / "SKILL.md").write_text("Instructions")
            scan(self.c, repo)
        self.assertFalse(related(self.c, str(self.a), {str(self.b)}))
        rows = related(self.c, str(self.a), {str(self.a), str(self.b)})
        self.assertEqual(rows[0]["shared_skill_folders"], ["example"])
        self.assertIn(("first.ts", "second.ts"), rows[0]["examples"])
