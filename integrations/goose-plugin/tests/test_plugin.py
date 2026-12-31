"""Validation tests for the Claude-Mem Goose Open Plugin."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

PLUGIN_ROOT = Path(__file__).resolve().parent.parent
BRIDGE_SCRIPT = PLUGIN_ROOT / "scripts" / "hook-bridge.py"

GOOSE_HOOK_EVENTS = {
    "PreToolUse",
    "PreToolUseResult",
    "PostToolUse",
    "PostToolUseFailure",
    "SessionStart",
    "SessionEnd",
    "UserPromptSubmit",
    "BeforeReadFile",
    "AfterFileEdit",
    "BeforeShellExecution",
    "AfterShellExecution",
    "Stop",
}


class RecordingHandler(BaseHTTPRequestHandler):
    requests: list[dict] = []
    context_body = "Saved note: use PostgreSQL for billing."

    def log_message(self, format: str, *args) -> None:  # noqa: A003
        return

    def _read_json(self) -> dict:
        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length) if length else b"{}"
        try:
            parsed = json.loads(raw.decode("utf-8"))
        except json.JSONDecodeError:
            parsed = {}
        return parsed if isinstance(parsed, dict) else {}

    def do_POST(self) -> None:  # noqa: N802
        body = self._read_json()
        self.requests.append({
            "method": "POST",
            "path": self.path,
            "body": body,
            "token": self.headers.get("X-Claude-Mem-Token"),
        })
        payload = b'{"status":"ok"}'
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_GET(self) -> None:  # noqa: N802
        self.requests.append({
            "method": "GET",
            "path": self.path,
            "body": {},
            "token": self.headers.get("X-Claude-Mem-Token"),
        })
        if self.path.startswith("/api/health"):
            payload = b'{"status":"ok"}'
            content_type = "application/json"
        else:
            payload = self.context_body.encode("utf-8")
            content_type = "text/plain; charset=utf-8"
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)


class TestGooseOpenPluginManifests(unittest.TestCase):
    def test_plugin_json_conforms_to_open_plugins_rs(self) -> None:
        manifest_path = PLUGIN_ROOT / ".plugin" / "plugin.json"
        self.assertTrue(manifest_path.is_file())
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        name = manifest["name"]
        self.assertTrue(1 <= len(name) <= 64)
        self.assertRegex(name, r"^[a-z0-9][a-z0-9.-]*[a-z0-9]$")
        self.assertIn("version", manifest)
        skills_path = manifest.get("skills")
        self.assertTrue((PLUGIN_ROOT / skills_path / "memory" / "SKILL.md").is_file())

    def test_mcp_json_conforms_to_mcp_servers_rs(self) -> None:
        mcp_path = PLUGIN_ROOT / ".mcp.json"
        self.assertTrue(mcp_path.is_file(), "Goose loads MCP servers from .mcp.json")
        doc = json.loads(mcp_path.read_text(encoding="utf-8"))
        servers = doc["mcpServers"]
        self.assertGreaterEqual(len(servers), 1)
        for cfg in servers.values():
            expanded_cmd = cfg["command"].replace("${PLUGIN_ROOT}", str(PLUGIN_ROOT))
            self.assertTrue(Path(expanded_cmd).is_file(), f"missing launcher: {expanded_cmd}")
            self.assertTrue(os.access(expanded_cmd, os.X_OK), f"launcher not executable: {expanded_cmd}")

    def test_launcher_does_not_pin_a_claude_mem_version(self) -> None:
        launcher = (PLUGIN_ROOT / "scripts" / "mcp-launcher.sh").read_text(encoding="utf-8")
        self.assertNotRegex(launcher, r"claude-mem@\d")
        self.assertIn("npx -y claude-mem mcp", launcher)

    def test_hooks_json_conforms_to_hooks_mod_rs(self) -> None:
        doc = json.loads((PLUGIN_ROOT / "hooks" / "hooks.json").read_text(encoding="utf-8"))
        hooks_map = doc["hooks"]
        self.assertTrue(set(hooks_map.keys()).issubset(GOOSE_HOOK_EVENTS))
        for expected in ("SessionStart", "UserPromptSubmit", "PostToolUse", "PostToolUseFailure", "Stop"):
            self.assertIn(expected, hooks_map)
        # goose fires PostToolUse only after a tool succeeds. A failed call is
        # PostToolUseFailure, and AfterFileEdit / AfterShellExecution repeat a
        # call that already succeeded.
        for repeated in ("AfterFileEdit", "AfterShellExecution"):
            self.assertNotIn(repeated, hooks_map)
        for rules in hooks_map.values():
            for rule in rules:
                for action in rule.get("hooks", []):
                    self.assertIn("${PLUGIN_ROOT}", action["command"])

    def test_readme_install_paths_match_this_folder(self) -> None:
        readme = (PLUGIN_ROOT / "README.md").read_text(encoding="utf-8")
        self.assertIn("integrations/goose-plugin", readme)
        self.assertIn("git clone https://github.com/thedotmack/claude-mem.git", readme)
        self.assertNotIn("play1/goose/plugin", readme)

    def test_mcp_registry_server_json(self) -> None:
        doc = json.loads((PLUGIN_ROOT / "server.json").read_text(encoding="utf-8"))
        self.assertRegex(doc["name"], r"^[a-z0-9.-]+/[a-z0-9.-]+$")
        self.assertEqual(doc["packages"][0]["registryType"], "npm")


class TestHookBridgeWorkerForwarding(unittest.TestCase):
    def setUp(self) -> None:
        RecordingHandler.requests = []
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), RecordingHandler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.worker_url = f"http://127.0.0.1:{self.server.server_address[1]}"

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()

    def _run_hook(
        self,
        event: str,
        payload: dict,
        tom_path: Path | None = None,
        worker_url: str | None = None,
        extra_env: dict | None = None,
    ):
        cmd = [sys.executable, str(BRIDGE_SCRIPT), "--event", event]
        if tom_path is not None:
            cmd.extend(["--tom-file", str(tom_path)])
        env = dict(os.environ)
        env["CLAUDE_MEM_WORKER_URL"] = worker_url or self.worker_url
        env.pop("GOOSE_MOIM_MESSAGE_FILE", None)
        env.pop("CLAUDE_MEM_TOM_FILE", None)
        env.pop("CLAUDE_MEM_LOCAL_API_TOKEN", None)
        if extra_env:
            env.update(extra_env)
        return subprocess.run(cmd, input=json.dumps(payload), text=True, capture_output=True, env=env, check=False)

    def test_private_prompt_text_never_leaves_the_bridge(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            message = "Keep this. <private>secret-one</private><PRIVATE>secret-two</PRIVATE> And this."
            result = self._run_hook(
                "UserPromptSubmit",
                {
                    "event": "UserPromptSubmit",
                    "session_id": "goose-session-1",
                    "working_dir": "/work/repo-alpha",
                    "message": message,
                },
            )
            self.assertEqual(result.returncode, 0)
            self.assertEqual(result.stdout.strip(), "")
            posted = [item for item in RecordingHandler.requests if item["path"] == "/api/sessions/init"]
            self.assertEqual(len(posted), 1)
            body = posted[0]["body"]
            self.assertEqual(body["contentSessionId"], "goose-session-1")
            self.assertEqual(body["platformSource"], "goose")
            self.assertEqual(body["prompt"], "Keep this.  And this.")
            self.assertFalse((home / "goose-plugin.db").exists())
            self.assertEqual(list(home.glob("*.db")), [])

    def test_entirely_private_prompt_sends_an_empty_private_marker(self) -> None:
        for message in ("<private>do-not-store</private>", "<Private>do-not-store</Private>", "<private>do-not-store"):
            with self.subTest(message=message):
                RecordingHandler.requests = []
                result = self._run_hook(
                    "UserPromptSubmit",
                    {
                        "event": "UserPromptSubmit",
                        "session_id": "goose-session-private",
                        "working_dir": "/work/repo-alpha",
                        "message": message,
                    },
                )
                self.assertEqual(result.returncode, 0)
                posted = [item for item in RecordingHandler.requests if item["path"] == "/api/sessions/init"]
                self.assertEqual(len(posted), 1)
                self.assertEqual(posted[0]["body"]["prompt"], "<private></private>")

    def test_one_tool_call_is_sent_once_with_its_call_id(self) -> None:
        call = {
            "session_id": "goose-session-once",
            "working_dir": "/work/repo-alpha",
            "tool_name": "developer__shell",
            "tool_input": {"command": "pytest"},
        }
        self._run_hook("PostToolUse", {**call, "event": "PostToolUse", "tool_call_id": "call-1", "tool_output": "ok"})
        self._run_hook("AfterShellExecution", {**call, "event": "AfterShellExecution", "matcher_context": "pytest"})
        posted = [item for item in RecordingHandler.requests if item["path"] == "/api/sessions/observations"]
        self.assertEqual(len(posted), 1)
        self.assertEqual(posted[0]["body"]["tool_use_id"], "call-1")

    def test_failed_shell_call_is_recorded_once_with_its_error(self) -> None:
        self._run_hook(
            "PostToolUseFailure",
            {
                "event": "PostToolUseFailure",
                "session_id": "goose-session-fail",
                "working_dir": "/work/repo-alpha",
                "tool_name": "shell",
                "tool_input": {"command": "false"},
                "tool_call_id": "call-fail",
                "tool_output": {"isError": True, "content": [{"type": "text", "text": "exit status 1"}]},
                "error": "exit status 1 <private>failure-secret</private>",
            },
        )
        posted = [item for item in RecordingHandler.requests if item["path"] == "/api/sessions/observations"]
        self.assertEqual(len(posted), 1)
        body = posted[0]["body"]
        self.assertEqual(body["tool_name"], "Bash")
        self.assertEqual(body["native_tool_name"], "shell")
        self.assertEqual(body["tool_use_id"], "call-fail")
        self.assertEqual(body["tool_response"], {"is_error": True, "error": "exit status 1"})
        self.assertNotIn("failure-secret", json.dumps(body))

    def test_file_tools_are_sent_under_the_worker_names(self) -> None:
        for tool_name, expected in (
            ("edit", "Edit"),
            ("developer__edit", "Edit"),
            ("write", "Write"),
            ("developer__write", "Write"),
        ):
            with self.subTest(tool_name=tool_name):
                RecordingHandler.requests.clear()
                self._run_hook(
                    "PostToolUse",
                    {
                        "event": "PostToolUse",
                        "session_id": "goose-session-file",
                        "working_dir": "/work/repo-alpha",
                        "tool_name": tool_name,
                        "tool_input": {"path": "a.txt"},
                        "tool_output": "ok",
                    },
                )
                body = RecordingHandler.requests[0]["body"]
                self.assertEqual(body["tool_name"], expected)
                self.assertEqual(body["native_tool_name"], tool_name)
                self.assertEqual(body["tool_input"], {"path": "a.txt"})

    def test_other_tools_keep_their_goose_name(self) -> None:
        self._run_hook(
            "PostToolUse",
            {
                "event": "PostToolUse",
                "session_id": "goose-session-tree",
                "working_dir": "/work/repo-alpha",
                "tool_name": "developer__tree",
                "tool_input": {"path": "src"},
                "tool_output": "ok",
            },
        )
        self.assertEqual(RecordingHandler.requests[0]["body"]["tool_name"], "developer__tree")

    def test_stop_sends_its_time_so_a_private_turn_reply_is_dropped(self) -> None:
        before = int(time.time() * 1000)
        self._run_hook(
            "Stop",
            {
                "event": "Stop",
                "session_id": "goose-session-stop",
                "working_dir": "/work/repo-alpha",
                "last_assistant_message": "Done.",
            },
        )
        body = RecordingHandler.requests[0]["body"]
        self.assertEqual(body["last_assistant_message"], "Done.")
        self.assertGreaterEqual(body["enqueuedAtEpochMs"], before)

    def test_worker_requests_ignore_the_environment_proxy(self) -> None:
        proxy = "http://127.0.0.1:1"
        self._run_hook(
            "UserPromptSubmit",
            {
                "event": "UserPromptSubmit",
                "session_id": "goose-session-proxy",
                "working_dir": "/work/repo-alpha",
                "message": "goes straight to the worker",
            },
            extra_env={"HTTP_PROXY": proxy, "http_proxy": proxy, "NO_PROXY": "", "no_proxy": ""},
        )
        self.assertEqual([item["path"] for item in RecordingHandler.requests], ["/api/sessions/init"])

    def test_a_utf8_prompt_is_forwarded_intact_whatever_the_locale(self) -> None:
        # Goose writes raw UTF-8, and Python on Windows opens stdin as cp1252. PYTHONIOENCODING gives
        # stdin that code page on every platform.
        env = {**os.environ, "CLAUDE_MEM_WORKER_URL": self.worker_url, "PYTHONUTF8": "0", "PYTHONIOENCODING": "cp1252"}
        for name in ("GOOSE_MOIM_MESSAGE_FILE", "CLAUDE_MEM_TOM_FILE", "CLAUDE_MEM_LOCAL_API_TOKEN"):
            env.pop(name, None)
        # cp1252 has no character for the last byte of a closing curly quote, so that one failed outright.
        for message in ("rename the café page", "the \u201cquoted\u201d title", "日本語のメモ 🚀"):
            RecordingHandler.requests = []
            payload = {
                "event": "UserPromptSubmit",
                "session_id": "goose-session-utf8",
                "working_dir": "/work/repo-alpha",
                "message": message,
            }
            with self.subTest(message=message):
                result = subprocess.run(
                    [sys.executable, str(BRIDGE_SCRIPT), "--event", "UserPromptSubmit"],
                    input=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
                    capture_output=True, env=env, check=False,
                )
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual([item["body"]["prompt"] for item in RecordingHandler.requests], [message])

    def test_input_that_is_not_utf8_never_fails_the_hook(self) -> None:
        env = {**os.environ, "CLAUDE_MEM_WORKER_URL": self.worker_url}
        for name in ("GOOSE_MOIM_MESSAGE_FILE", "CLAUDE_MEM_TOM_FILE", "CLAUDE_MEM_LOCAL_API_TOKEN"):
            env.pop(name, None)
        result = subprocess.run(
            [sys.executable, str(BRIDGE_SCRIPT), "--event", "UserPromptSubmit"],
            input=b'{"message": "caf\xe9"}', capture_output=True, env=env, check=False,
        )
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_digest_survives_an_event_without_a_folder(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tom_path = Path(tmp) / "tom.md"
            tom_path.write_text("# Claude-Mem Project Digest\nUse PostgreSQL.\n", encoding="utf-8")
            self._run_hook("SessionEnd", {"event": "SessionEnd", "session_id": "goose-session-end"}, tom_path)
            self.assertIn("Use PostgreSQL.", tom_path.read_text(encoding="utf-8"))

    def test_generated_markdown_digest_is_removed_when_next_project_has_no_context(self) -> None:
        original = RecordingHandler.context_body
        self.addCleanup(setattr, RecordingHandler, "context_body", original)
        with tempfile.TemporaryDirectory() as tmp:
            tom_path = Path(tmp) / "tom.md"
            RecordingHandler.context_body = "# Previous project\nUse PostgreSQL."
            self._run_hook(
                "SessionStart", {"session_id": "first", "working_dir": "/work/first"}, tom_path
            )
            self.assertIn("Use PostgreSQL.", tom_path.read_text(encoding="utf-8"))

            RecordingHandler.context_body = ""
            self._run_hook(
                "UserPromptSubmit", {"session_id": "second", "working_dir": "/work/second", "message": "Hi"}, tom_path
            )
            self.assertFalse(tom_path.exists(), "The previous project's digest must not remain")

    def test_too_small_budget_does_not_leave_an_unrecognizable_digest(self) -> None:
        original = RecordingHandler.context_body
        self.addCleanup(setattr, RecordingHandler, "context_body", original)
        RecordingHandler.context_body = "Use PostgreSQL. " * 50
        with tempfile.TemporaryDirectory() as tmp:
            tom_path = Path(tmp) / "tom.md"
            self._run_hook(
                "SessionStart", {"session_id": "first", "working_dir": "/work/first"}, tom_path
            )
            self.assertTrue(tom_path.is_file())
            self._run_hook(
                "SessionStart", {"session_id": "second", "working_dir": "/work/second"}, tom_path,
                extra_env={"CLAUDE_MEM_TOM_MAX_BYTES": "40"},
            )
            self.assertFalse(tom_path.exists(), "The budget cannot fit the digest's identifying header")

    def test_empty_context_preserves_a_non_generated_tom_file(self) -> None:
        original = RecordingHandler.context_body
        self.addCleanup(setattr, RecordingHandler, "context_body", original)
        RecordingHandler.context_body = ""
        with tempfile.TemporaryDirectory() as tmp:
            tom_path = Path(tmp) / "tom.md"
            custom = "# Claude-Mem Project Digest notes\nMy own notes.\n"
            tom_path.write_text(custom, encoding="utf-8")
            self._run_hook("SessionStart", {"session_id": "first", "working_dir": "/work/first"}, tom_path)
            self.assertTrue(tom_path.is_file())
            self.assertEqual(tom_path.read_text(encoding="utf-8"), custom)

    def test_session_start_checks_health_and_does_not_record_a_prompt(self) -> None:
        result = self._run_hook(
            "SessionStart",
            {"event": "SessionStart", "session_id": "goose-session-start", "working_dir": "/work/repo-alpha"},
        )
        self.assertEqual(result.returncode, 0)
        banner = json.loads(result.stdout.strip())["banner"]
        self.assertIn("recording this Goose session", banner)
        self.assertFalse(any(item["path"] == "/api/sessions/init" for item in RecordingHandler.requests))
        self.assertTrue(any(item["path"] == "/api/health" for item in RecordingHandler.requests))

    def test_tool_event_uses_content_session_id_and_tool_name(self) -> None:
        result = self._run_hook(
            "PostToolUse",
            {
                "event": "PostToolUse",
                "session_id": "goose-session-2",
                "working_dir": "/work/repo-alpha",
                "tool_name": "developer__shell",
                "tool_input": {"command": "pytest"},
                "tool_output": "2 passed",
            },
        )
        self.assertEqual(result.returncode, 0)
        posted = [item for item in RecordingHandler.requests if item["path"] == "/api/sessions/observations"]
        self.assertEqual(len(posted), 1)
        body = posted[0]["body"]
        self.assertEqual(body["contentSessionId"], "goose-session-2")
        # The worker's shell exclusions match "Bash"; the goose name is kept beside it.
        self.assertEqual(body["tool_name"], "Bash")
        self.assertEqual(body["native_tool_name"], "developer__shell")
        self.assertEqual(body["tool_response"], "2 passed")
        self.assertNotIn("session_id", body)

    def test_private_tool_text_is_removed_before_the_worker_request(self) -> None:
        result = self._run_hook(
            "PostToolUse",
            {
                "event": "PostToolUse",
                "session_id": "goose-session-5",
                "working_dir": "/work/repo-alpha",
                "tool_name": "developer__shell",
                "tool_input": {"command": "printenv", "note": "<private>tool-secret</private>"},
                "tool_output": "ok <private>output-secret</private>",
            },
        )
        self.assertEqual(result.returncode, 0)
        posted = [item for item in RecordingHandler.requests if item["path"] == "/api/sessions/observations"]
        self.assertEqual(len(posted), 1)
        body = posted[0]["body"]
        self.assertEqual(body["tool_input"]["command"], "printenv")
        self.assertNotIn("tool-secret", json.dumps(body))
        self.assertNotIn("output-secret", json.dumps(body))

    def test_worker_failure_still_exits_zero(self) -> None:
        result = self._run_hook(
            "SessionStart",
            {"event": "SessionStart", "session_id": "goose-session-3", "working_dir": "/work/repo-alpha"},
            worker_url="http://127.0.0.1:1",
        )
        self.assertEqual(result.returncode, 0)
        banner = json.loads(result.stdout.strip())["banner"]
        self.assertIn("not recorded", banner)

    def test_digest_comes_from_the_worker_and_drops_private_text(self) -> None:
        RecordingHandler.context_body = "Use PostgreSQL. <private>digest-secret</private>"
        with tempfile.TemporaryDirectory() as tmp:
            tom_path = Path(tmp) / "tom.md"
            result = self._run_hook(
                "SessionStart",
                {"event": "SessionStart", "session_id": "goose-session-4", "working_dir": "/work/repo-alpha"},
                tom_path,
            )
            self.assertEqual(result.returncode, 0)
            digest = tom_path.read_text(encoding="utf-8")
            self.assertIn("Use PostgreSQL.", digest)
            self.assertNotIn("digest-secret", digest)
            self.assertTrue(any(item["path"].startswith("/api/context/inject") for item in RecordingHandler.requests))
        RecordingHandler.context_body = "Saved note: use PostgreSQL for billing."

    def test_unreadable_digest_size_uses_the_default(self) -> None:
        RecordingHandler.context_body = "x" * 20_000
        with tempfile.TemporaryDirectory() as tmp:
            tom_path = Path(tmp) / "tom.md"
            for size, stored in (("8k", 8192), ("", 8192), ("4096", 4096)):
                result = self._run_hook(
                    "SessionStart",
                    {"event": "SessionStart", "session_id": "goose-session-size", "working_dir": "/work/repo-alpha"},
                    tom_path,
                    extra_env={"CLAUDE_MEM_TOM_MAX_BYTES": size},
                )
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(tom_path.stat().st_size, stored)
        RecordingHandler.context_body = "Saved note: use PostgreSQL for billing."

    def test_digest_byte_budget_includes_newline_and_truncation_marker(self) -> None:
        context = "# Claude-Mem Project Digest\n" + "猫" * 40
        original = RecordingHandler.context_body
        self.addCleanup(setattr, RecordingHandler, "context_body", original)
        RecordingHandler.context_body = context
        full_bytes = len((context + "\n").encode("utf-8"))
        with tempfile.TemporaryDirectory() as tmp:
            for budget in (0, 1, 29, 31, 90, full_bytes - 1, full_bytes):
                with self.subTest(budget=budget):
                    tom_path = Path(tmp) / f"tom-{budget}.md"
                    result = self._run_hook(
                        "SessionStart",
                        {"session_id": "goose-session-budget", "working_dir": "/work/repo-alpha"},
                        tom_path,
                        extra_env={"CLAUDE_MEM_TOM_MAX_BYTES": str(budget)},
                    )
                    self.assertEqual(result.returncode, 0, result.stderr)
                    digest = tom_path.read_bytes() if tom_path.exists() else b""
                    self.assertLessEqual(len(digest), budget)
                    digest.decode("utf-8")
                    if budget == full_bytes:
                        self.assertEqual(digest, (context + "\n").encode("utf-8"))
                    elif budget >= 90:
                        self.assertIn(b"truncated to tom budget", digest)
                    else:
                        self.assertEqual(digest, b"")

    def test_missing_session_id_does_not_post(self) -> None:
        result = self._run_hook(
            "UserPromptSubmit",
            {"event": "UserPromptSubmit", "working_dir": "/work/repo-alpha", "message": "always use sqlite"},
        )
        self.assertEqual(result.returncode, 0)
        self.assertEqual(RecordingHandler.requests, [])

    def test_local_api_token_is_sent_only_to_this_worker(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp)
            (data_dir / "settings.json").write_text(
                json.dumps({"CLAUDE_MEM_LOCAL_API_TOKEN": "saved-token"}),
                encoding="utf-8",
            )
            port = str(self.server.server_address[1])
            matching = {
                "CLAUDE_MEM_DATA_DIR": str(data_dir),
                "CLAUDE_MEM_WORKER_HOST": "127.0.0.1",
                "CLAUDE_MEM_WORKER_PORT": port,
                "CLAUDE_MEM_LOCAL_API_TOKEN": "env-token-must-be-ignored",
            }
            result = self._run_hook(
                "UserPromptSubmit",
                {
                    "event": "UserPromptSubmit",
                    "session_id": "goose-session-token",
                    "working_dir": "/work/repo-alpha",
                    "message": "remember the token path",
                },
                extra_env=matching,
            )
            self.assertEqual(result.returncode, 0)
            posted = [item for item in RecordingHandler.requests if item["path"] == "/api/sessions/init"]
            self.assertEqual(len(posted), 1)
            self.assertEqual(posted[0]["token"], "saved-token")

            RecordingHandler.requests = []
            other_port = str(int(port) + 1 if int(port) < 65535 else int(port) - 1)
            mismatched = dict(matching)
            mismatched["CLAUDE_MEM_WORKER_PORT"] = other_port
            result = self._run_hook(
                "PostToolUse",
                {
                    "event": "PostToolUse",
                    "session_id": "goose-session-token",
                    "working_dir": "/work/repo-alpha",
                    "tool_name": "developer__shell",
                    "tool_input": {"command": "true"},
                    "tool_output": "ok",
                },
                extra_env=mismatched,
            )
            self.assertEqual(result.returncode, 0)
            posted = [item for item in RecordingHandler.requests if item["path"] == "/api/sessions/observations"]
            self.assertEqual(len(posted), 1)
            self.assertIsNone(posted[0]["token"])

            RecordingHandler.requests = []
            result = self._run_hook(
                "SessionStart",
                {
                    "event": "SessionStart",
                    "session_id": "goose-session-token",
                    "working_dir": "/work/repo-alpha",
                },
                tom_path=data_dir / "tom.md",
                extra_env=matching,
            )
            self.assertEqual(result.returncode, 0)
            health = [item for item in RecordingHandler.requests if item["path"] == "/api/health"]
            digest = [item for item in RecordingHandler.requests if item["path"].startswith("/api/context/inject")]
            self.assertEqual(len(health), 1)
            self.assertIsNone(health[0]["token"])
            self.assertEqual(len(digest), 1)
            self.assertEqual(digest[0]["token"], "saved-token")


if __name__ == "__main__":
    unittest.main()
