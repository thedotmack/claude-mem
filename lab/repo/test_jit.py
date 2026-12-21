import json
import os
import sqlite3
import subprocess
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

import jit
import test_knowledge
from lessons import save_checks
from workspace import context


class JustInTime(unittest.TestCase):
    def setUp(self):
        test_knowledge.Knowledge.setUp(self)
        self.state = sqlite3.connect(":memory:")
        self.addCleanup(self.state.close)
        self.cfg = {
            "folders": [str(self.base)],
            "generation": 1,
            "ranking": "jit",
            "recall": True,
        }
        self.start = {
            "cwd": self.root,
            "session_id": "session",
            "hook_event_name": "UserPromptSubmit",
            "prompt": "Review the job queue history",
        }
        self.read = {
            "cwd": self.root,
            "session_id": "session",
            "hook_event_name": "PostToolUse",
            "tool_name": "Read",
            "tool_input": {"file_path": "jobs.ts"},
        }
        for i in range(12):
            save_checks(
                self.c,
                self.root,
                "jobs.ts",
                {
                    "task": str(i),
                    "session": f"old-{i}",
                    "checks": {"Check job queue history": i >= 4},
                },
            )

    def fire(self, event):
        return jit.handle(self.c, self.state, self.cfg, event)

    def test_waits_for_matching_file_and_fires_once(self):
        self.assertFalse(context(self.c, self.cfg, self.start))
        self.assertIsNone(self.fire(self.start))
        self.assertNotIn(
            "queue", str(self.state.execute("select * from pending").fetchall())
        )
        self.assertFalse(
            self.fire(self.read | {"tool_input": {"file_path": "main.ts"}})
        )
        self.assertFalse(self.fire(self.read | {"agent_id": "child"}))
        self.assertFalse(self.fire(self.read | {"session_id": "other"}))
        response = self.fire(self.read | {"tool_response": "private tool output"})
        self.assertEqual(response["hookSpecificOutput"]["hookEventName"], "PostToolUse")
        self.assertIn("job queue", json.dumps(response))
        self.assertNotIn("private tool", json.dumps(response))
        self.assertFalse(self.fire(self.read))

    def test_private_and_replaced_turns(self):
        for text in ["<private>queue", "unrelated", ""]:
            self.fire(self.start)
            self.fire(self.start | {"prompt": text})
            self.assertFalse(self.fire(self.read))
        self.fire(self.start)
        self.cfg["generation"] = 2
        self.assertFalse(self.fire(self.read))

    def test_exclusions_pause_stale(self):
        self.fire(self.start)
        with patch.dict(os.environ, HOME=str(self.base)):
            os.environ.pop("CLAUDE_MEM_DATA_DIR", None)
            os.environ.pop("CLAUDE_MEM_REPO_RECALL_PAUSED", None)
            folder = self.base / ".claude-mem"
            folder.mkdir()
            (folder / "settings.json").write_text(
                json.dumps({"env": {"CLAUDE_MEM_REPO_RECALL_PAUSED": "true"}})
            )
            self.assertFalse(self.fire(self.read))
        with patch.dict(os.environ, CLAUDE_MEM_REPO_RECALL_PAUSED="true"):
            self.assertFalse(self.fire(self.read))
        with patch.dict(os.environ, CLAUDE_MEM_EXCLUDED_PROJECTS="jobs.ts"):
            self.assertFalse(self.fire(self.read))
        self.src.write_text("export function newName(){}")
        self.assertFalse(self.fire(self.read))

    def test_failure(self):
        self.fire(self.start)
        event = self.read | {
            "tool_name": "Bash",
            "tool_input": {"command": "bun test jobs.ts"},
        }
        self.assertFalse(self.fire(event))
        event["hook_event_name"] = "PostToolUseFailure"
        self.assertFalse(
            self.fire(event | {"tool_input": {"command": "bun test; echo jobs.ts"}})
        )
        output = self.fire(event)
        self.assertEqual(
            output["hookSpecificOutput"]["hookEventName"], "PostToolUseFailure"
        )

    def test_expiry_and_scope(self):
        with patch("jit.time.time", return_value=100):
            self.fire(self.start)
        self.assertFalse(self.fire(self.read))
        self.fire(self.start)
        self.assertFalse(self.fire(self.read | {"cwd": str(self.base)}))
        self.assertFalse(
            self.fire(self.read | {"tool_input": {"file_path": "../jobs.ts"}})
        )
        self.assertTrue(
            self.fire(
                self.read | {"tool_name": "Grep", "tool_input": {"path": str(self.src)}}
            )
        )

    def test_claim_with_two_connections(self):
        file = self.base / "state"
        a = sqlite3.connect(file)
        b = sqlite3.connect(file)
        self.addCleanup(a.close)
        self.addCleanup(b.close)
        jit.arm(a, "session", "scope", ["first"])
        old = jit.pending(b, "session", "scope")
        jit.arm(a, "session", "scope", ["next"])
        self.assertFalse(jit.deliver(b, self.read, "scope", old, "wrong"))
        keys = jit.pending(a, "session", "scope")
        self.assertTrue(jit.deliver(b, self.read, "scope", keys, "correct"))
        self.assertFalse(jit.deliver(a, self.read, "scope", keys, "duplicate"))

    def test_real_hook_cli(self):
        import shlex

        home = self.base / "data"
        (home / "workspace.json").write_text(json.dumps(self.cfg))
        settings = json.loads(
            subprocess.check_output(
                [sys.executable, "-I", str(Path(jit.__file__)), "settings"]
            )
        )

        def call(event):
            cmd = settings["hooks"][event["hook_event_name"]][0]["hooks"][0]["command"]
            return subprocess.check_output(
                shlex.split(cmd),
                input=json.dumps(event),
                text=True,
                cwd=self.root,
                env={**os.environ, "CMEM_REPO_HOME": str(home)},
            )

        self.assertFalse(call(self.start))
        self.assertIn("job queue", call(self.read))
        self.assertFalse(call(self.read))
