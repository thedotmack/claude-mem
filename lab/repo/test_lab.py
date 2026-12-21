import tempfile, unittest, subprocess, os, json, time
from pathlib import Path
from unittest.mock import patch
import indexer
from indexer import scan
from signals import refresh, profile
from recall import Index
from scope import discover, exclusions, recall_paused
from main import forget


class Repo(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name).resolve()
        self.path = self.base / "repo"
        self.root = str(self.path)
        subprocess.run(["git", "init", "-q", self.root], check=True)
        with patch.object(indexer, "HOME", self.base / "store"):
            self.c = indexer.db()
        self.addCleanup(self.c.close)
        self.a = self.path / "worker.ts"
        self.b = self.path / "db.ts"
        self.a.write_text(
            'import { persist } from "./db.js"; export function runJob(){persist()}'
        )
        self.b.write_text(
            'export function persist(){ writeFileSync("notes.db", data) }'
        )

    def test_settings_follow_the_viewer_shape_and_environment(self):
        directory = self.base / ".claude-mem"
        directory.mkdir()
        file = directory / "settings.json"
        key = "CLAUDE_MEM_EXCLUDED_PROJECTS"
        pause = "CLAUDE_MEM_REPO_RECALL_PAUSED"
        with patch.dict(os.environ, {"HOME": str(self.base)}, clear=True):
            file.write_text(json.dumps({key: "root", "env": {"EDITOR": "any"}}))
            self.assertEqual(exclusions(), ["root"])
            file.write_text(
                json.dumps({key: "stale", "env": {key: "~/skip/**,old", pause: True}}),
                encoding="utf-8-sig",
            )
            self.assertEqual(exclusions(), [str(self.base / "skip"), "old"])
            self.assertTrue(recall_paused())
            with patch.dict(os.environ, {key: "override", pause: "false"}):
                self.assertEqual(exclusions(), ["override"])
                self.assertFalse(recall_paused())
            file.write_text(
                json.dumps({key: "stale", "env": {"CLAUDE_MEM_DISABLED": "1"}})
            )
            self.assertEqual(exclusions(), [])
            self.assertTrue(recall_paused())
            file.write_text(json.dumps({"env": {"CLAUDE_MEM_DATA_DIR": "~/other"}}))
            other = self.base / "other"
            other.mkdir()
            (other / "settings.json").write_text(json.dumps({"env": {key: "new"}}))
            self.assertEqual(exclusions(), ["new"])
            (other / "settings.json").write_text("{")
            with self.assertRaises(ValueError):
                exclusions()
            self.assertTrue(recall_paused())

    def test_priority_cannot_bypass_discovery(self):
        import main

        private = self.base / "Downloads" / "nested"
        private.mkdir(parents=True)
        (private / ".git").mkdir()
        with (
            patch.object(main, "HOME", self.base / "store"),
            patch.object(Path, "cwd", return_value=private),
            patch.object(main, "batch") as batch,
        ):
            main.install(self.c, [self.base], False)
            self.assertEqual(
                [list(call.args[1]) for call in batch.call_args_list], [[self.path]]
            )

    def test_saved_exclusion_with_unchanged_head(self):
        import personal

        sub = self.path / "internal"
        sub.mkdir()
        file = sub / "core.ts"
        file.write_text('import React from "react"; export function renderCore(){}')
        scan(self.c, self.path)
        history = {"2026-W01": {"#commits": 1, "internal/core.ts": 2, "db.ts": 1}}
        self.c.execute("update projects set history=?", (json.dumps(history),))
        cfg = self.base / ".claude-mem"
        cfg.mkdir()
        settings = cfg / "settings.json"
        settings.write_text(
            json.dumps({"env": {"CLAUDE_MEM_EXCLUDED_PROJECTS": str(sub)}})
        )
        with patch.dict(os.environ, HOME=str(self.base)):
            os.environ.pop("CLAUDE_MEM_EXCLUDED_PROJECTS", None)
            os.environ.pop("CLAUDE_MEM_DATA_DIR", None)
            self.assertFalse(Index(self.c, self.root).valid("internal/core.ts"))
            project = {"scope": "checkout"}
            personal.describe(self.c, self.root, project, patterns=exclusions())
            self.assertEqual(project["files"], 2)
            self.assertNotIn("internal", json.dumps(project))
            self.assertNotIn("React", json.dumps(project))
            self.assertEqual(scan(self.c, self.path)[0], 2)
            self.assertIsNone(
                self.c.execute(
                    "select 1 from names where path='internal/core.ts'"
                ).fetchone()
            )
            self.assertIsNone(
                self.c.execute(
                    "select 1 from symterms where name='renderCore'"
                ).fetchone()
            )
            self.assertFalse(
                self.c.execute(
                    "select 1 from files where path like 'internal/%'"
                ).fetchone()
            )
            self.assertNotIn(
                "internal", self.c.execute("select history from projects").fetchone()[0]
            )
            settings.write_text("{}")
            self.assertEqual(scan(self.c, self.path)[0], 3)
            self.assertTrue(Index(self.c, self.root).valid("internal/core.ts"))

    def test_replay_has_no_denominator_on_a_new_install(self):
        from contextlib import closing, redirect_stdout
        import bench, io, sqlite3

        with closing(sqlite3.connect(":memory:")) as m:
            m.executescript("""
                create table user_prompts(id,prompt_text,created_at_epoch,content_session_id,prompt_number);
                create table sdk_sessions(content_session_id,memory_session_id,cwd);
                create table observations(project,files_modified,created_at_epoch,memory_session_id,prompt_number);
            """)
            out = io.StringIO()
            with (
                patch.object(bench, "memory", return_value=m),
                patch.object(bench, "baseline") as call,
                redirect_stdout(out),
            ):
                bench.replay(self.c)
            self.assertIn("eligible 0", out.getvalue())
            self.assertIn("unavailable", out.getvalue())
            call.assert_not_called()

    def test_installer_and_context_hook(self):
        run = str(Path(__file__).with_name("run").resolve())
        env = {
            **os.environ,
            "HOME": str(self.base),
            "CLAUDE_MEM_DATA_DIR": str(self.base / ".claude-mem"),
            "CMEM_REPO_HOME": str(self.base / "store"),
        }
        subprocess.run(
            [run, "install", str(self.base)],
            cwd=self.path,
            env=env,
            check=True,
            stdout=subprocess.DEVNULL,
        )

        def context(prompt):
            return subprocess.check_output(
                [run, "hook"],
                env=env,
                input=json.dumps(dict(prompt=prompt, cwd=self.root)).encode(),
            )

        self.assertIn(b"db.ts", context("persist"))
        self.assertFalse(context("<private>persist</private>"))
        env["CLAUDE_MEM_EXCLUDED_PROJECTS"] = self.root
        self.assertFalse(context("persist"))

    def test_persistent_ranking(self):
        scan(self.c, self.path)
        for q in ("persist", "runJob", "worker", "unrelated"):
            self.assertEqual(
                Index(self.c, self.root).rank(q),
                Index(self.c, self.root, query=q).rank(q),
            )
        self.b.write_text("export function other(){}")
        scan(self.c, self.path)
        self.assertFalse(Index(self.c, self.root, query="persist").rank("persist"))
        self.assertEqual(
            Index(self.c, self.root, query="other").rank("other")[0][0], "db.ts"
        )

    def test_maps_and_updates(self):
        self.assertEqual(scan(self.c, self.path), (2, 2))
        self.assertEqual(
            self.c.execute("select source,target from edges").fetchall(),
            [("worker.ts", "db.ts")],
        )
        self.assertIn(
            "notes.db", str(self.c.execute("select writes from facts").fetchall())
        )
        self.assertEqual(scan(self.c, self.path), (2, 0))
        self.b.write_text("export function archive(){}")
        self.assertFalse(Index(self.c, self.root).rank("persist"))
        self.assertEqual(scan(self.c, self.path), (2, 1))
        self.assertEqual(Index(self.c, self.root).rank("archive")[0][0], "db.ts")
        self.b.rename(self.path / "other.ts")
        self.assertEqual(scan(self.c, self.path), (2, 0))
        self.assertFalse(self.c.execute("select * from edges").fetchall())
        self.a.unlink()
        self.assertEqual(scan(self.c, self.path), (1, 0))
        forget(self.c, self.root)
        for table in ("projects", "facts", "files", "edges"):
            self.assertFalse(self.c.execute("select * from " + table).fetchall())

    def test_scope(self):
        (self.path / "secrets.ts").write_text("never")
        (self.path / ".env").write_text("never")
        (self.path / "bad.ts").symlink_to(self.a)
        (self.path / ".gitignore").write_text("ignored.ts")
        (self.path / "ignored.ts").write_text("ignored")
        self.assertEqual(list(discover([self.base])), [self.path])
        self.assertEqual(scan(self.c, self.path), (2, 2))

    def test_isolation(self):
        scan(self.c, self.path)
        second = self.base / "b" / "repo"
        subprocess.run(["git", "init", "-q", str(second)], check=True)
        (second / "db.ts").write_text("export function isolated(){}")
        scan(self.c, second)
        self.assertFalse(Index(self.c, self.root).rank("isolated"))
        self.assertFalse(Index(self.c, str(second)).rank("persist"))

    def test_profile(self):
        d = self.base / "sessions"
        d.mkdir()
        content = [
            dict(type="tool_use", name=n, id=str(i), input=arg)
            for i, (n, arg) in enumerate(
                [
                    ("Skill", {"skill": "checking"}),
                    ("Bash", {"command": "git diff"}),
                    ("Bash", {"command": "npm test"}),
                ]
            )
        ]
        line = json.dumps(
            dict(cwd=self.root, type="assistant", message={"content": content})
        )
        (d / "a.jsonl").write_text(line + "\n" + line)
        refresh(self.c, {self.root}, self.base)
        x = profile(self.c)
        self.assertEqual(x["mean"], 3)
        self.assertEqual(x["skills"], [("checking", 1)])
        self.assertEqual(x["transitions"], [("review → test", 1)])

    def test_watch(self):
        proc = subprocess.Popen(
            [str(Path(__file__).with_name("run").resolve()), "watch"],
            cwd=self.path,
            env={**os.environ, "CMEM_REPO_HOME": str(self.base / "store")},
            stdout=subprocess.DEVNULL,
        )
        self.addCleanup(proc.wait, 5)
        self.addCleanup(proc.terminate)

        def waitfor(name):
            start = time.monotonic()
            while time.monotonic() - start < 8:
                if Index(self.c, self.root).rank(name):
                    return
                time.sleep(0.1)
            self.fail(name)

        waitfor("persist")
        self.b.write_text("export function propagated(){}")
        waitfor("propagated")
        self.assertFalse(Index(self.c, self.root).rank("persist"))


if __name__ == "__main__":
    unittest.main()
