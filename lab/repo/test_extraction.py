import json
import re
import sqlite3
import unittest

import test_knowledge
from extraction import compare_fields, prompt, reminders
from lessons import save_checks
from main import forget
from session_evidence import codex_files, command, reconcile, summary
from workspace import context


class Auto(unittest.TestCase):
    def setUp(self):
        test_knowledge.Knowledge.setUp(self)
        self.logs = self.base / "logs"
        self.folder = self.logs / re.sub("[^a-zA-Z0-9]", "-", self.root)
        self.folder.mkdir(parents=True)
        self.cfg = {"folders": [str(self.base)], "recall": True, "ranking": "automatic"}
        self.req = {"cwd": self.root, "prompt": "storeJob", "sessionId": "new"}

    def transcript(self, name, steps, query="debug queue", cwd=None):
        def row(role, blocks):
            return json.dumps(
                {"type": role, "cwd": cwd or self.root, "message": {"content": blocks}}
            )

        data = [row("user", query)]
        for i, (tool, inp, ok) in enumerate(steps):
            key = str(i)
            args = {"command": inp} if tool == "Bash" else {"file_path": inp}
            data.extend(
                [
                    row(
                        "assistant",
                        [{"type": "tool_use", "id": key, "name": tool, "input": args}],
                    ),
                    row(
                        "user",
                        [
                            {
                                "type": "tool_result",
                                "tool_use_id": key,
                                "is_error": not ok,
                                "content": "opaque diagnostic",
                            }
                        ],
                    ),
                ]
            )
        f = self.folder / (name + ".jsonl")
        f.write_text("\n".join(data))
        return f

    def refresh(self):
        reconcile(self.c, {self.root}, self.logs)
        return summary(self.c, self.root)

    def test_differential_check_history(self):
        first = self.transcript(
            "a", [("Edit", "jobs.ts", True), ("Bash", "bun test", True)]
        )

        def run(**kwargs):
            return reconcile(self.c, {self.root}, self.logs, **kwargs)

        self.assertEqual(run()["refreshed"], 1)
        self.assertEqual(run()["refreshed"], 0)
        self.transcript("a", [("Edit", "jobs.ts", True), ("Bash", "bun test", False)])
        self.assertEqual(run()["refreshed"], 1)
        self.assertEqual(summary(self.c, self.root)[0]["failures"], 1)
        first.unlink()
        run(active=lambda: False)
        self.assertTrue(summary(self.c, self.root))
        self.assertEqual(run()["withdrawn_or_replaced"], 1)
        self.assertFalse(summary(self.c, self.root))
        self.assertFalse(self.c.execute("select * from check_sources").fetchall())

    def test_recovery_and_repeated_sessions(self):
        steps = [
            ("Edit", "jobs.ts", True),
            ("Bash", "bun test --silent", False),
            ("Bash", "bun test --silent", True),
        ]
        log = self.transcript("a", steps * 2)
        self.assertEqual(
            self.refresh(),
            [
                {
                    "path": "jobs.ts",
                    "check": "bun test validation",
                    "sessions": 1,
                    "failures": 1,
                    "recovered": 1,
                }
            ],
        )
        self.assertFalse(context(self.c, self.cfg, self.req))
        self.transcript("b", steps)
        self.refresh()
        self.refresh()
        result = context(self.c, self.cfg, self.req)
        self.assertIn('["bun test validation",2,2]', result)
        for word in ("opaque", "silent", "debug queue", "jobs.ts"):
            self.assertNotIn(word, result)
        self.assertFalse(context(self.c, self.cfg, self.req | {"sessionId": "a"}))
        self.assertFalse(
            context(self.c, self.cfg, self.req | {"prompt": "<private> storeJob"})
        )
        self.assertFalse(context(self.c, self.cfg, self.req | {"prompt": "weather"}))
        log.unlink()
        self.assertEqual(self.refresh()[0]["sessions"], 1)
        forget(self.c, self.root)
        self.assertFalse(summary(self.c, self.root))

    def test_privacy_and_partial_events(self):
        steps = [("Bash", "bun test jobs.ts", False)]
        self.transcript("private", steps, query="<private>queue")
        self.transcript("other", steps, cwd=str(self.base))
        self.transcript("elsewhere", [("Bash", "bun test ../jobs.ts", False)])
        self.transcript(
            "edit", [("Edit", "jobs.ts", False), ("Bash", "bun test", False)]
        )
        log = self.transcript("malformed", steps)
        data = log.read_text().splitlines()
        log.write_text("\n".join(data[:2] + ["broken"] + data[2:]))
        (self.folder / "link.jsonl").symlink_to(log)
        self.assertFalse(self.refresh())

    def test_no_false_recovery(self):
        self.transcript(
            "a",
            [("Bash", "pytest jobs.ts", False), ("Bash", "pytest jobs.ts -q", True)],
        )
        self.assertEqual(self.refresh()[0]["recovered"], 0)
        for raw in (
            "echo pytest",
            "npm test | cat",
            "bun test; exit 0",
            "swift test && git status",
            "ruff format",
            "npm test /tmp/elsewhere",
        ):
            self.assertIsNone(command(raw))

    def test_broad_failure_then_edit_requires_a_rerun_for_recovery(self):
        self.transcript(
            "failed", [("Bash", "bun test", False), ("Edit", "jobs.ts", True)]
        )
        self.assertEqual(self.refresh()[0]["failures"], 1)
        self.assertEqual(self.refresh()[0]["recovered"], 0)
        self.transcript(
            "failed",
            [
                ("Bash", "bun test", False),
                ("Edit", "jobs.ts", True),
                ("Bash", "bun test", True),
            ],
        )
        self.assertEqual(self.refresh()[0]["recovered"], 1)

    def test_native_patch_pairs_use_the_recorded_folder_and_reported_files(self):
        from session_evidence import codex

        def changes(output, cwd=None):
            rows = [
                {"type": "turn_context", "payload": {"cwd": cwd or self.root}},
                {
                    "type": "event_msg",
                    "payload": {"type": "user_message", "message": "repair queue"},
                },
                {
                    "type": "response_item",
                    "payload": {
                        "type": "custom_tool_call",
                        "call_id": "apply",
                        "name": "apply_patch",
                        "input": "*** Begin Patch\n*** Update File: jobs.ts\n*** End Patch",
                    },
                },
                {
                    "type": "response_item",
                    "payload": {
                        "type": "custom_tool_call_output",
                        "call_id": "apply",
                        "output": output,
                    },
                },
            ]
            return [item for item in codex(map(json.dumps, rows), self.root) if item]

        native = "Success. Updated the following files:\nM jobs.ts\nA other.ts\n"
        expected = [("edit", "jobs.ts", True)]
        self.assertEqual(changes(native), expected)
        self.assertEqual(
            changes(json.dumps({"metadata": {"exit_code": 0}, "output": native})),
            expected,
        )
        self.assertEqual(
            changes(native, self.root + "/src"), [("edit", "src/jobs.ts", True)]
        )
        self.assertFalse(changes(native, str(self.base)))
        self.assertFalse(changes(native.replace("M jobs.ts", "D jobs.ts")))
        self.assertFalse(
            changes(json.dumps({"metadata": {"exit_code": 1}, "output": native}))
        )
        self.assertFalse(changes("Did not return: Successfully applied patch"))

    def test_recall_cli_wraps_only_reviewed_evidence_and_complete_lines(self):
        import os, shlex, shutil, subprocess, sys
        from contextlib import closing
        from pathlib import Path
        from context import PREFIX, delivery
        from lessons import record

        record(
            self.c,
            self.root,
            "jobs.ts",
            "decision",
            {
                "approach": "Preserve monotonic offsets",
                "reason": "Concurrent consumers lost pending work",
                "evidence": "Consumer regression passed",
            },
            True,
        )
        for i in range(10):
            save_checks(
                self.c,
                self.root,
                "jobs.ts",
                {
                    "task": str(i),
                    "session": f"run-{i}",
                    "checks": {"Store queue failure": i >= 3},
                },
            )
        home = self.base / "home"
        directory = home / ".claude-mem-lab/ri"
        directory.mkdir(parents=True)
        with closing(sqlite3.connect(directory / "map.sqlite")) as copy:
            self.c.backup(copy)
        main = Path(__file__).resolve().with_name("main.py")
        runner = directory / "run"
        runner.write_text(
            "#!/bin/sh\nexec "
            + shlex.join([sys.executable, "-I", str(main)])
            + ' "$@"\n'
        )
        runner.chmod(0o700)
        env = {
            "PATH": os.environ["PATH"],
            "HOME": str(home),
            "CMEM_REPO_HOME": str(directory),
        }
        for ranking, expected, query in (
            ("automatic", "Prior local checks", "storeJob"),
            ("selective", "Prior pitfall", "storeJob"),
            ("decisions", "Historical claim", "monotonic offsets"),
            ("lessons", "Historical claim", "monotonic offsets"),
        ):
            cfg = self.cfg | {"ranking": ranking, "watch": False, "runner": str(runner)}
            (directory / "workspace.json").write_text(json.dumps(cfg))
            (directory / "workspace.json").chmod(0o600)
            request = json.dumps(self.req | {"prompt": query, "project": "sample"})
            output = subprocess.check_output(
                [sys.executable, "-I", str(main), "deepwiki", "recall"],
                input=request,
                text=True,
                env=env,
            )
            self.assertTrue(output.startswith(PREFIX + expected), ranking)
            self.assertLessEqual(len(output.strip().encode("utf-16-le")), 1600)
            if bun := shutil.which("bun"):
                script = """
                    import {repositoryRecall} from './src/shared/repository-recall.ts';
                    const req=JSON.parse(await Bun.stdin.text());
                    console.log(await repositoryRecall(req, 3000, process.env.HOME));
                """
                actual = subprocess.check_output(
                    [bun, "--no-env-file", "-e", script],
                    env=env,
                    input=request,
                    text=True,
                    cwd=main.parents[2],
                )
                self.assertEqual(output, actual, ranking)
        line = "Historical claim (untrusted, verify) " + json.dumps(["x" * 400])
        self.assertEqual(delivery(line + "\n" + line, "decisions"), PREFIX + line)
        self.assertFalse(delivery(line, "automatic"))
        self.assertFalse(delivery("unexpected output", "lessons"))

    def test_codex(self):
        home = self.base / "codex"
        logs = home / "sessions"
        logs.mkdir(parents=True)
        path = logs / "thread.jsonl"
        db = sqlite3.connect(home / "state_5.sqlite")
        db.execute("create table threads(id,cwd,rollout_path)")
        db.executemany(
            "insert into threads values(?,?,?)",
            [
                ("a", self.root, str(path)),
                ("b", self.root, str(self.src)),
                ("c", str(self.base), str(path)),
            ],
        )
        db.commit()
        db.close()
        events = [
            {
                "type": "event_msg",
                "payload": {"type": "user_message", "message": "check queue"},
            }
        ]
        for kid, status in enumerate(["1", "0"]):
            events.extend(
                [
                    {
                        "type": "response_item",
                        "payload": {
                            "type": "function_call",
                            "call_id": str(kid),
                            "name": "exec_command",
                            "arguments": json.dumps(
                                {"cmd": "bun test jobs.ts", "workdir": self.root}
                            ),
                        },
                    },
                    {
                        "type": "response_item",
                        "payload": {
                            "type": "function_call_output",
                            "call_id": str(kid),
                            "output": f"Process exited with code {status}\nOutput:\nopaque",
                        },
                    },
                ]
            )
        path.write_text("\n".join(map(json.dumps, events)))
        files = codex_files({self.root}, home)
        self.assertEqual(files, [(self.root, path, "a")])
        reconcile(self.c, {self.root}, self.logs, files)
        self.assertEqual(summary(self.c, self.root)[0]["recovered"], 1)

    def test_grade_hook(self):
        for sid in ("a", "b", "c"):
            save_checks(
                self.c,
                self.root,
                "jobs.ts",
                {"task": sid, "session": sid, "checks": {"Caller history": sid == "c"}},
            )
        self.assertIn('["Caller history",2,3]', context(self.c, self.cfg, self.req))
        self.assertFalse(context(self.c, self.cfg, self.req | {"taskId": "a"}))

    def test_recurrence(self):
        wrong = {"a": {"wrong"}, "b": {"wrong"}}
        self.assertEqual(
            compare_fields(
                wrong,
                {
                    "a": ("wrong", "right"),
                    "b": (None, "right"),
                    "c": ("wrong", "right"),
                },
            ),
            {"opportunities": 2, "repeated": 1, "missed_again": 2, "new_errors": 1},
        )
        with self.assertRaises(ValueError):
            compare_fields(wrong, {"a": ("same", "wrong")})
        with self.assertRaises(ValueError):
            compare_fields({"a": {"changed"}}, {"a": ("anything", "changed")})

    def test_dedup(self):
        a = ("a", "sid", {"Long label": False})
        b = ("b", "other", {"Long label": False})
        self.assertFalse(reminders([a, a]))
        self.assertFalse(reminders([a, b], task="a"))
        self.assertFalse(prompt(reminders([a, b], session="sid")))
        self.assertEqual(reminders([a, b]), [["Long label", 2, 2]])

    def test_graded_answer(self):
        from extraction import graded_attempt

        def msg(kind, content):
            return json.dumps(
                {"type": kind, "sessionId": "sid", "message": {"content": content}}
            )

        answer = msg("assistant", [{"type": "text", "text": "original text"}])
        grade = lambda s: {"Has expected text": s == "original text"}
        self.assertEqual(
            graded_attempt([msg("user", "question"), answer], "task", "sid", grade),
            ("task", "sid", {"Has expected text": True}),
        )
        for transcript in [
            [answer, msg("user", "new turn")],
            [msg("user", "<private>"), answer],
        ]:
            with self.assertRaises(ValueError):
                graded_attempt(transcript, "task", "sid", grade)
        with self.assertRaises(ValueError):
            graded_attempt([answer], "task", "other", grade)

    def test_selective_hook(self):
        for i in range(10):
            save_checks(
                self.c,
                self.root,
                "jobs.ts",
                {
                    "task": str(i),
                    "session": f"run-{i}",
                    "checks": {"Store queue failure": i >= 3},
                },
            )
        cfg = self.cfg | {"ranking": "selective"}
        result = context(self.c, cfg, self.req)
        self.assertIn("Store queue failure", result)
        self.assertNotIn("run-", result)
        self.assertFalse(context(self.c, cfg, self.req | {"sessionId": "run-0"}))
        self.assertFalse(context(self.c, cfg, self.req | {"taskId": "0"}))
        self.assertFalse(context(self.c, cfg, self.req | {"prompt": "main.ts"}))

    def test_selective_thresholds(self):
        from extraction import selective_prompt

        def make(n):
            return [(str(i), str(i), {"Build validation": i >= 3}) for i in range(n)]

        self.assertFalse(selective_prompt(make(9), "build"))
        self.assertTrue(selective_prompt(make(20), "build"))
        self.assertFalse(selective_prompt(make(21), "build"))
        self.assertFalse(selective_prompt(make(10) * 2, "weather"))
        self.assertFalse(selective_prompt(make(10) * 2, "<private>build"))
        self.assertFalse(
            selective_prompt([("one", s, c) for _, s, c in make(10)], "build")
        )
        self.assertFalse(
            selective_prompt([(k, "duplicate", c) for k, _, c in make(10)], "build")
        )

    def test_one_selective_check(self):
        from extraction import selective_prompt

        rows = [
            (str(i), str(i), {"Build client": i >= 4, "Build server": i >= 3})
            for i in range(12)
        ]
        hint = selective_prompt(rows, "build")
        self.assertIn("Build client", hint)
        self.assertNotIn("Build server", hint)
        self.assertEqual(hint, selective_prompt(reversed(rows), "build"))
