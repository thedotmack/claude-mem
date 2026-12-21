import json, os, sqlite3, subprocess, tempfile, unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch
from study import evidence_weight, hook, ledger, status
from policy import WEIGHT
from studyctl import hooks
from prospective import COUNTS


class Study(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name).resolve()
        self.repo = self.base / "code"
        subprocess.run(["git", "init", "-q", str(self.repo)], check=True)
        self.source = self.repo / "Render.swift"
        self.source.write_text("struct Render {}")
        self.logs = self.base / ".claude/projects/test"
        self.logs.mkdir(parents=True)
        (self.base / "enabled.json").write_text(json.dumps({"roots": [str(self.repo)]}))
        env = patch.dict(
            os.environ,
            {
                "HOME": str(self.base),
                "CLAUDE_CODE_ENTRYPOINT": "cli",
                "CLAUDE_MEM_REPO_RECALL_PAUSED": "false",
            },
        )
        env.start()
        self.addCleanup(env.stop)
        self.c = sqlite3.connect(self.base / "study.sqlite")
        self.addCleanup(self.c.close)
        self.t = ledger(self.c)
        with self.c:
            self.c.execute(
                "update design set plan=?",
                (json.dumps(["current", "learning", "static"] * 33 + ["learning"]),),
            )

    def send(self, sid, event, **kw):
        return hook(
            self.base,
            dict(
                session_id=sid,
                source="startup",
                cwd=str(self.repo),
                hook_event_name=event,
                transcript_path=str(self.logs / (sid + ".jsonl")),
                **kw,
            ),
        )

    def start(self, sid, q):
        self.send(sid, "SessionStart")
        return self.send(sid, "UserPromptSubmit", prompt=q)

    def finish(self, sid, fail=False, *, tool="Read", checked=False):
        stamp = datetime.now(timezone.utc).isoformat()
        msg = dict(
            id="id",
            model="test",
            usage=dict.fromkeys(COUNTS, 2),
            content=[
                dict(
                    type="tool_use",
                    id="t",
                    name=tool,
                    input=dict(file_path=str(self.source)),
                )
            ],
        )
        rows = [dict(type="assistant", message=msg)] * 2 + [
            dict(
                type="user",
                message=dict(
                    content=[dict(type="tool_result", tool_use_id="t", is_error=fail)]
                ),
            )
        ]
        if checked:
            msg["content"].append(
                dict(
                    type="tool_use",
                    id="check",
                    name="Bash",
                    input={"command": "swift test Render.swift"},
                )
            )
            rows[-1]["message"]["content"].append(
                dict(type="tool_result", tool_use_id="check", is_error=False)
            )
        (self.logs / (sid + ".jsonl")).write_text(
            "".join(
                json.dumps(dict(r, timestamp=stamp, sessionId=sid)) + "\n" for r in rows
            )
        )
        self.send(sid, "SessionEnd")

    def test_real_history_and_change(self):
        result = self.start("one", "Explain quarterly invoice layout")
        self.assertNotIn("hookSpecificOutput", result)
        self.finish("one")
        self.assertEqual(self.t.summary()["current"]["mean_tokens"], 8)
        self.source.write_text("struct Render { let version:Int }")
        with self.c:
            self.c.execute("update sessions set stop=stop-1")
        r = self.start("two", "Fix quarterly invoice previews")
        self.assertIn("Render.swift", r["hookSpecificOutput"]["additionalContext"])
        self.assertIsNone(
            self.send(
                "two", "UserPromptSubmit", prompt="Explain another coding problem"
            )
        )
        self.finish("two")
        self.assertNotIn(
            "hookSpecificOutput",
            self.start("three", "Improve quarterly invoice generation"),
        )
        self.send("three", "SessionEnd")
        summary = status(self.base, self.t)
        self.assertEqual(summary["enrolled"], 3)
        self.assertEqual(summary["arms"]["learning"]["recall"]["all"]["three"], 1)
        self.assertEqual(summary["arms"]["static"]["measured"], 0)
        dump = str(list(self.c.iterdump()))
        for text in ["invoice", "Render.swift", str(self.repo)]:
            self.assertNotIn(text, dump)

    def test_gates(self):
        q = "Fix quarterly invoices"
        for v in [
            "<private>Fix quarterly invoices</private>",
            "good morning",
            "/fix quarterly invoices",
        ]:
            self.assertIsNone(self.start("a", v))
        with patch.dict(os.environ, {"CLAUDE_CODE_ENTRYPOINT": "sdk-cli"}):
            self.assertIsNone(self.start("b", q))
        with patch.dict(os.environ, {"CLAUDE_MEM_REPO_RECALL_PAUSED": "true"}):
            self.assertIsNone(self.start("c", q))
        self.assertIsNone(self.send("other", "UserPromptSubmit", prompt=q))
        self.start("d", q)
        self.finish("d", True)
        self.assertIsNone(self.start("dup", q))
        self.assertEqual(
            self.c.execute("select actions from evidence").fetchone()[0], "{}"
        )
        self.assertEqual(status(self.base, self.t)["enrolled"], 1)

    def test_wrapped_pause_keeps_the_hook_out_of_the_study(self):
        folder = self.base / ".claude-mem"
        folder.mkdir()
        (folder / "settings.json").write_text(
            json.dumps({"env": {"CLAUDE_MEM_REPO_RECALL_PAUSED": True}})
        )
        with patch.dict(os.environ):
            os.environ.pop("CLAUDE_MEM_DATA_DIR", None)
            os.environ.pop("CLAUDE_MEM_REPO_RECALL_PAUSED", None)
            self.assertIsNone(self.start("wrapped", "Fix quarterly invoices"))
            self.assertEqual(status(self.base, self.t)["enrolled"], 0)

    def test_interactive_named_agent_is_distinct_from_a_child(self):
        self.send("child", "SessionStart", agent_type="custom", agent_id="other")
        self.send("main", "SessionStart", agent_type="custom")
        for sid in ("child", "main"):
            self.send(
                sid,
                "UserPromptSubmit",
                agent_type="custom",
                prompt="Fix quarterly invoice layout",
            )
        self.assertEqual(status(self.base, self.t)["enrolled"], 1)
        self.assertEqual(
            self.c.execute("select sid from sessions").fetchone()[0],
            self.t.key("session", "main"),
        )

    def test_confirmation_only_upgrades_actual_edits_even_after_tests(self):
        for i, tool in enumerate(("Read", "Edit")):
            sid = "sample" + str(i)
            self.start(sid, "Fix quarterly invoice layout " + str(i))
            self.finish(sid, tool=tool, checked=True)
            raw = self.c.execute(
                "select actions from evidence where sid=?",
                (self.t.key("session", sid),),
            ).fetchone()[0]
            action = next(iter(json.loads(raw).values()))
            self.assertEqual(action[1:], [WEIGHT["tested"], tool == "Edit"])
            self.assertEqual(
                evidence_weight(action, "confirmed", 0)[1],
                WEIGHT["resolved" if tool == "Edit" else "tested"],
            )
            self.assertEqual(
                evidence_weight(action, "confirmed", 1)[1], WEIGHT["tested"]
            )
            self.assertEqual(evidence_weight(action, "partial", 0)[1], WEIGHT["tested"])
            self.assertEqual(
                evidence_weight(action[:2], "confirmed", 0)[1], WEIGHT["tested"]
            )
        self.assertEqual(
            evidence_weight(["old", WEIGHT["edit"]], "confirmed", 0),
            ("old", WEIGHT["resolved"]),
        )

    def test_registration(self):
        spec = {"hooks": [{"type": "command", "command": "existing"}]}
        settings = {"hooks": {"SessionEnd": [spec]}, "keep": True}
        before = json.dumps(settings)
        for _ in range(2):
            hooks(settings, self.base, True)
        self.assertEqual(len(settings["hooks"]["SessionEnd"]), 2)
        hooks(settings, self.base, False)
        self.assertEqual(json.dumps(settings), before)
