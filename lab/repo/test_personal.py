import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import personal as p


class Profile(unittest.TestCase):
    def test_extra_maps_require_both_export_options_and_a_portfolio(self):
        for options in (
            {"local_only": True, "file_map": True},
            {"file_map": True, "include_extra": False},
            {},
        ):
            with self.assertRaises(ValueError):
                p.build(include_local_maps=True, **options)
        with (
            tempfile.TemporaryDirectory() as d,
            patch.object(p, "BASE", Path(d)),
            patch("workspace.settings", return_value={}),
            patch("sys.stderr"),
            patch.object(p, "build", side_effect=AssertionError),
        ):
            (Path(d) / "grant.json").write_text("{}")
            for options in (
                [],
                ["--all-indexed"],
                ["--file-map"],
                ["--all-indexed", "--file-map", "--workspace"],
            ):
                with self.assertRaises(SystemExit) as error:
                    p.main(["--include-local-maps", *options])
                self.assertEqual(error.exception.code, 2)

    def test_controls(self):
        self.assertFalse(p.short_request("<system>benchmark this"))
        self.assertFalse(p.short_request("x" * 601))
        self.assertFalse(p.safe("config/.env.production"))
        self.assertTrue(p.short_request("Please run a benchmark"))

    def test_grant(self):
        api = Mock()
        r = {
            "full_name": "owner/example",
            "name": "example",
            "private": True,
            "owner": {"login": "owner"},
            "id": 1,
            "size": 5,
        }
        r["node_id"] = "node"
        api.catalog.return_value = {"1": r}
        state = {
            "uid": 7,
            "ids": ["1"],
            "downloads": ["1"],
            "portfolio": {"1": "owner/example"},
        }
        c = sqlite3.connect(":memory:")
        c.execute("create table projects(root,family,latest,checked)")
        with (
            tempfile.TemporaryDirectory() as d,
            patch.object(p, "api_state", return_value=(api, state, "owner")),
            patch.object(p, "PLAN", Path(d) / "plan.json"),
            patch.object(p, "reason", return_value=None),
        ):
            p.PLAN.write_text(
                json.dumps({"1": {"scope": "remote", "name": "owner/example"}})
            )
            targets = {}
            self.assertIn("1", p.inventory(c, [], review_targets=targets)[0])
            self.assertEqual(targets, {"1": (7, "node")})
            state["downloads"] = []
            targets.clear()
            self.assertFalse(p.inventory(c, [], review_targets=targets)[0])
            self.assertFalse(targets)
            state["downloads"] = ["1"]
            r["full_name"] = "owner/renamed"
            self.assertFalse(p.inventory(c, [])[0])
            api.catalog.return_value = {}
            self.assertFalse(p.inventory(c, [])[0])
        c.close()

    def test_pairs(self):
        ps = [
            {"digests": {"too_common": "c", **({"x": "a"} if i < 2 else {})}}
            for i in range(9)
        ]
        matches = {}
        self.assertEqual(p.connect(ps, matches), 1)
        self.assertEqual(matches, {(0, "a"): [(1, "a")], (1, "a"): [(0, "a")]})
        self.assertEqual(ps[0]["links"], [[1, 1, [("a", "a")]]])
        self.assertEqual(ps[1]["links"][0][0], 0)
        self.assertTrue(all("digests" not in x for x in ps))

    def test_output(self):
        with tempfile.TemporaryDirectory() as d:
            f = p.publish({"test": "</script><script>bad()"}, Path(d))
            self.assertNotIn("</script><script>bad()", f.read_text())
            self.assertNotIn("__PERSONAL_SNAPSHOT__", f.read_text())
            self.assertEqual(f.stat().st_mode & 0o777, 0o600)

    def test_checkout_links_are_local_to_the_native_viewer(self):
        with tempfile.TemporaryDirectory() as d:
            home = Path(d).resolve()
            first = home / "work" / "sample"
            second = home / "other" / "sample"
            (first / ".git").mkdir(parents=True)
            second.mkdir(parents=True)
            (second / ".git").write_text("gitdir: test")
            refs = p.checkout_refs([first, second])
            self.assertEqual(len(refs), 2)
            self.assertEqual(refs, p.checkout_refs([second, first]))
            self.assertTrue(all(len(ref) == 32 for ref in refs))
            self.assertFalse(p.checkout_refs([first, first]))
            self.assertFalse(p.checkout_refs([home]))
            self.assertFalse(p.checkout_refs([first] * 129))
            saved = p.checkout_refs([first])
            (first / "example").write_text("change")
            self.assertEqual(saved, p.checkout_refs([first]))
            (first / ".git").rename(first / "old")
            (first / ".git").mkdir()
            self.assertNotEqual(saved, p.checkout_refs([first]))
            (second / ".git").unlink()
            (second / ".git").symlink_to(first / ".git")
            self.assertFalse(p.checkout_refs([second]))
            profile = {"localOnly": True, "projects": [{"checkoutRefs": refs}]}
            html = p.publish(profile, home).read_text()
            viewed = (home / "viewer.json").read_text()
            for token in refs:
                self.assertNotIn(token, html)
                self.assertIn(token, viewed)
            self.assertNotIn(str(first), viewed)

    def test_viewer_data_requires_workspace_or_explicit_portfolio_opt_in(self):
        with tempfile.TemporaryDirectory() as d:
            home = Path(d)
            viewer = home / "viewer.json"
            scope = {"localOnly": False, "viewerEnabled": False}
            p.publish(scope, home)
            self.assertFalse(viewer.exists())
            for local in (False, True):
                snapshot = {"localOnly": local, "viewerEnabled": not local}
                p.publish(snapshot, home)
                self.assertEqual(viewer.stat().st_mode & 0o777, 0o600)
                self.assertEqual(
                    json.loads(viewer.read_text()), {"version": 1, "profile": snapshot}
                )
                p.publish(scope, home)
                self.assertFalse(viewer.exists())

    def test_history(self):
        m = sqlite3.connect(":memory:")
        m.executescript("""
create table sdk_sessions(id,memory_session_id,project,cwd,platform_source,started_at_epoch);
insert into sdk_sessions values(1,'a','work','/code','claude',10000),(2,'b','hidden','/code/blocked','codex',10000);
create table observations(id,memory_session_id,project,type,title,created_at_epoch);
insert into observations values(1,'a','work','decision','benchmark PRIVATE_TEXT',20000),(2,'b','hidden','change','benchmark',20000),(3,'a','work','sensitive','benchmark',30000),(4,'a','work','change','release',30000),(5,'a','work','change','ignored',50000);
create table observation_files(observation_id,path);
insert into observation_files values(1,'child/code'),(1,'child/code'),(5,'blocked/data');
create table user_prompts(id,session_db_id,prompt_text,submitted_by_agent_id);
insert into user_prompts values(10,1,'benchmark PRIVATE_TEXT',null),(11,1,'Benchmark   PRIVATE_TEXT',null),(12,2,'run a benchmark',null),(13,1,'benchmark extra','agent');
create table session_summaries(memory_session_id,project,request);
insert into session_summaries values('b','hidden','benchmark');
create table tool_uses(session_db_id,tool_name,tool_input,cwd,created_at_epoch);
insert into tool_uses values(1,'Bash','{"command":"bun test PRIVATE_TEXT"}','/code',1200),(1,'Bash','{"command":"git commit"}','/code',1300),(2,'Bash','{}','/code/blocked',1400);
""")
        projects = [
            {
                "observations": 0,
                "sessions": 0,
                "evidence": [],
                "direct": 0,
                "prior": 0,
                "recent": 0,
            }
            for _ in range(2)
        ]
        d = p.gather(
            m,
            projects,
            {"/code": 0, "/code/child": 1},
            {"/code/blocked"},
            [],
            shared={(1, "code"): [(0, "peer.py")], (0, "data"): [(1, "private.py")]},
        )
        self.assertEqual(projects[0]["sharedHistoryCount"], 1)
        self.assertEqual(
            projects[0]["sharedHistory"][0][0:4], [1, "code", "peer.py", 1]
        )
        self.assertNotIn("sharedHistory", projects[1])
        self.assertEqual((d["observations"], d["attributed"], d["linked"]), (2, 2, 1))
        self.assertEqual(projects[0]["observations"], 1)
        self.assertEqual(projects[1]["direct"], 1)
        self.assertEqual((d["before"], d["calls"], d["summaries"]), (1, 2, 0))
        self.assertEqual(d["requests"]["Empirical validation"], [1, [11]])
        self.assertNotIn("PRIVATE_TEXT", json.dumps([projects, d]))
        # The two equivalent requests span adjacent periods. Keep one lifetime
        # vote but allow both periods to be reconstructed, with no child or
        # excluded-folder records entering the comparison.
        m.execute("alter table user_prompts add column created_at_epoch")
        now = 1800000000000
        m.execute("update user_prompts set created_at_epoch=?", (now,))
        m.execute(
            "update user_prompts set created_at_epoch=? where id=10",
            (now - 15 * 86400000,),
        )
        with patch.object(p.time, "time", return_value=now / 1000):
            report = p.gather(m, [], {}, {"/code/blocked"}, [])
        self.assertEqual(report["requests"]["Empirical validation"], [1, [11]])
        periods = report["insights"]["practicePeriods"]
        self.assertEqual(periods["overlap"], 1)
        for window, ref in (("prior", 10), ("recent", 11)):
            self.assertEqual(periods[window]["sessions"], 1)
            row = periods[window]["votes"]["Empirical validation"]
            self.assertEqual(row["positive"], 1)
            self.assertEqual([item[0] for item in row["examples"]], [ref])
        self.assertNotIn("PRIVATE_TEXT", json.dumps(report))
        m.close()

    def test_viewer_routes_are_local_and_optional(self):
        m = sqlite3.connect(":memory:")
        self.addCleanup(m.close)
        m.execute("create table sdk_sessions(id integer)")
        self.assertFalse(p.viewer_routes(m, {1: "claude"}, {1}))
        m.execute("alter table sdk_sessions add column content_session_id")
        token = "00000000-0000-4000-b000-000000000000"
        m.executemany(
            "insert into sdk_sessions values(?,?)",
            [
                (1, token),
                (2, token + "/more"),
                (3, token[:-1] + "1"),
                (4, token[:-1] + "2"),
            ],
        )
        result = p.viewer_routes(
            m, {1: "claude", 2: "codex", 3: "external", 4: "claude"}, {1, 2, 3}
        )
        self.assertEqual(result, {"1": ["claude", token]})
        m.execute("insert into sdk_sessions values(5,?)", (token,))
        self.assertFalse(p.viewer_routes(m, {1: "claude"}, {1}))
        for value in [True, -1, 0, 65536, "37701"]:
            with self.assertRaises(ValueError):
                p.build(viewer_port=value)
