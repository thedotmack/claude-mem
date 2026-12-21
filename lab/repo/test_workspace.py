import json, os, sqlite3, subprocess, tempfile, time, unittest
from pathlib import Path
from unittest.mock import patch
from indexer import db, scan
from workspace import context
from context import route, recent_edits
from trial import assign, bill


class Workspace(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name).resolve()
        self.c = db(self.base / "store")
        self.addCleanup(self.c.close)
        self.a, self.b = (self.base / name for name in ["first", "second"])
        for repo in [self.a, self.b]:
            subprocess.run(["git", "init", "-q", str(repo)], check=True)
            (repo / (repo.name + ".ts")).write_text("export function findRecord(){}")
            scan(self.c, repo)
        self.cfg = dict(folders=[str(self.base)], recall=True)
        self.req = dict(cwd=str(self.a), prompt="findRecord")

    def test_scoped_by_default(self):
        text = context(self.c, self.cfg, self.req)
        self.assertIn("first.ts", text)
        self.assertNotIn("second.ts", text)
        self.assertNotIn(str(self.base), text)
        self.assertLessEqual(len(text), 800)
        for cfg in [dict(recall=False), dict(folders=[str(self.b)])]:
            self.assertFalse(context(self.c, self.cfg | cfg, self.req))
        with patch.dict(os.environ, CLAUDE_MEM_EXCLUDED_PROJECTS="first"):
            self.assertFalse(context(self.c, self.cfg, self.req))
        self.assertFalse(
            context(self.c, self.cfg, self.req | dict(prompt="<PRIVATE>findRecord"))
        )

    def test_subdirectory_labels_resolve_from_the_session(self):
        cwd = self.a / "lib" / "src"
        cwd.mkdir(parents=True)
        text = context(self.c, self.cfg, self.req | dict(cwd=str(cwd)))
        result = json.loads(text.splitlines()[1])
        self.assertIn("first.ts", result["../.."])

    def test_watcher_buffers_changes_during_startup(self):
        from main import watch
        from watchdog.events import FileModifiedEvent

        selected = set()
        seen = []
        with patch("watchdog.observers.Observer") as make:
            observer = make.return_value

            def prepare(observe):
                observe(str(self.a))
                observer.start.assert_called_once()
                handler = observer.schedule.call_args.args[0]
                handler.on_any_event(FileModifiedEvent(str(self.a / "first.ts")))
                observe(str(self.b))
                return {str(self.a), str(self.b)}

            with patch("main.queue.SimpleQueue") as work:
                import queue

                events = queue.Queue()
                work.return_value = events
                watch(
                    self.c,
                    selected,
                    active=lambda: not seen and not events.empty(),
                    renew=True,
                    prepare=prepare,
                    refresh_root=seen.append,
                )
            self.assertEqual(seen, [str(self.a)])
            self.assertEqual(selected, {str(self.a), str(self.b)})
            observer.stop.assert_called_once()
            observer.join.assert_called_once()

    def test_both_sides_must_opt_in(self):
        req = self.req | dict(prompt="@repo:second findRecord")
        for share in [[], [str(self.a)], [str(self.b)]]:
            self.assertFalse(context(self.c, self.cfg | dict(share=share), req))
        cfg = self.cfg | dict(share=[str(self.a), str(self.b)])
        self.assertIn("second.ts", context(self.c, cfg, req))
        with patch.dict(os.environ, CLAUDE_MEM_EXCLUDED_PROJECTS="second"):
            self.assertFalse(context(self.c, cfg, req))

    def test_follow_uses_only_preceding_session_activity(self):
        m = sqlite3.connect(":memory:")
        self.addCleanup(m.close)
        m.executescript(
            "create table sdk_sessions(content_session_id,memory_session_id,cwd);create table observations(id,memory_session_id,created_at_epoch,files_modified);"
        )
        m.execute("insert into sdk_sessions values('s',1,?)", (str(self.base),))
        m.executemany(
            "insert into observations values(?,1,?,?)",
            [(1, 10, '["first/first.ts"]'), (2, 20, '["second/second.ts"]')],
        )
        allowed = {str(self.a), str(self.b)}
        root, paths = recent_edits(m, "s", 20, allowed)
        self.assertEqual((str(self.a), ["first.ts"]), (root, paths))
        self.assertEqual(recent_edits(m, "other", 30, allowed), (None, []))
        parent = str(self.base)
        self.assertIsNone(route(parent, allowed, root, [parent], False))
        self.assertIsNone(route(parent, allowed, root, [], True))
        self.assertEqual(route(parent, allowed, root, [parent], True), root)
        self.assertEqual(route(str(self.b), allowed, root, [parent], True), str(self.b))

    def test_trial_sticky_and_deduplicated(self):
        a = assign(self.c, "salt", "example-session-id")
        self.assertEqual(assign(self.c, "salt", "example-session-id"), a)
        self.assertEqual(self.c.execute("select count(*) from cohort").fetchone()[0], 1)
        f = self.base / "log"
        line = dict(
            type="assistant",
            message=dict(id="id", usage=dict(input_tokens=7, output_tokens=9)),
            timestamp="2025-01-01T00:00:00Z",
        )
        f.write_text(
            "\n".join(
                json.dumps(x) for x in [line, line, line | dict(isSidechain=True)]
            )
        )
        self.assertEqual(sum(bill(f).values()), 16)
        self.assertFalse(bill(f, 2000000000))

    def test_enroll_refresh_disable(self):
        env = {
            **os.environ,
            "CMEM_REPO_HOME": str(self.base / "pilot"),
            "HOME": str(self.base),
        }

        def invoke(*args):
            return subprocess.check_output(
                [str(Path(__file__).with_name("run").resolve()), "deepwiki", *args],
                env=env,
                input=json.dumps(self.req).encode(),
                timeout=8,
            )

        invoke("enable", str(self.a), "--recall", "--no-watch")
        self.addCleanup(invoke, "disable")
        for _ in range(40):
            state = json.loads(invoke("status"))
            if state["last_scan"] and not state["running"]:
                break
            time.sleep(0.05)
        self.assertEqual(state["last_scan"]["projects"], 1)
        self.assertIn(b"first.ts", invoke("recall"))
        invoke("disable")
        self.assertFalse(invoke("recall"))


class Replay(unittest.TestCase):
    def test_observed_window_excludes_other_messages_and_duplicated_results(self):
        from session_bench import transcript

        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "events.jsonl"
            event = dict(
                timestamp="2025-01-01T00:00:01Z",
                type="assistant",
                message=dict(
                    id="m",
                    usage=dict(input_tokens=10, output_tokens=3),
                    content=[dict(type="tool_use", name="Grep", id="tool")],
                ),
            )
            result = dict(
                timestamp=event["timestamp"],
                type="user",
                message=dict(
                    content=[
                        dict(type="tool_result", tool_use_id="tool", content="single")
                    ]
                ),
            )
            path.write_text(
                "\n".join(
                    map(
                        json.dumps,
                        [
                            event,
                            event,
                            result,
                            result,
                            event | dict(isSidechain=True),
                            event
                            | dict(
                                timestamp="2026-01-01T00:00:01Z",
                                message=dict(id="late", usage=dict(input_tokens=99)),
                            ),
                        ],
                    )
                )
            )
            start = 1735689600000
            observed = transcript(path, {start: start + 2000}, len)[start]
            self.assertEqual(
                (
                    observed["input_tokens"],
                    observed["output_tokens"],
                    observed["search_calls"],
                ),
                (10, 3, 1),
            )
