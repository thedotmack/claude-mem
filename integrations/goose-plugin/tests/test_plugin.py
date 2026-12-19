"""Validation tests for the Claude-Mem Goose Open Plugin."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import threading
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
        self.requests.append({"method": "POST", "path": self.path, "body": body})
        payload = b'{"status":"ok"}'
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_GET(self) -> None:  # noqa: N802
        self.requests.append({"method": "GET", "path": self.path, "body": {}})
        payload = self.context_body.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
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
        for expected in ("SessionStart", "UserPromptSubmit", "PostToolUse", "AfterFileEdit", "AfterShellExecution", "Stop"):
            self.assertIn(expected, hooks_map)
        for rules in hooks_map.values():
            for rule in rules:
                for action in rule.get("hooks", []):
                    self.assertIn("${PLUGIN_ROOT}", action["command"])

    def test_readme_install_paths_match_this_folder(self) -> None:
        readme = (PLUGIN_ROOT / "README.md").read_text(encoding="utf-8")
        self.assertIn("integrations/goose-plugin", readme)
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

    def _run_hook(self, event: str, payload: dict, tom_path: Path | None = None, worker_url: str | None = None):
        cmd = [sys.executable, str(BRIDGE_SCRIPT), "--event", event]
        if tom_path is not None:
            cmd.extend(["--tom-file", str(tom_path)])
        env = dict(os.environ)
        env["CLAUDE_MEM_WORKER_URL"] = worker_url or self.worker_url
        env.pop("GOOSE_MOIM_MESSAGE_FILE", None)
        env.pop("CLAUDE_MEM_TOM_FILE", None)
        return subprocess.run(cmd, input=json.dumps(payload), text=True, capture_output=True, env=env, check=False)

    def test_private_prompt_is_removed_before_the_worker_request(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            result = self._run_hook(
                "UserPromptSubmit",
                {
                    "event": "UserPromptSubmit",
                    "session_id": "goose-session-1",
                    "working_dir": "/work/repo-alpha",
                    "message": "Keep this. <private>do-not-store-this-secret</private> And this.",
                },
            )
            self.assertEqual(result.returncode, 0)
            self.assertEqual(result.stdout.strip(), "")
            posted = [item for item in RecordingHandler.requests if item["path"] == "/api/sessions/init"]
            self.assertEqual(len(posted), 1)
            body = posted[0]["body"]
            self.assertEqual(body["contentSessionId"], "goose-session-1")
            self.assertEqual(body["platformSource"], "goose")
            self.assertIn("Keep this.", body["prompt"])
            self.assertIn("And this.", body["prompt"])
            self.assertNotIn("do-not-store-this-secret", body["prompt"])
            self.assertNotIn("<private>", body["prompt"])
            self.assertFalse((home / "goose-plugin.db").exists())
            self.assertEqual(list(home.glob("*.db")), [])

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
        self.assertEqual(body["tool_name"], "developer__shell")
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

    def test_missing_session_id_does_not_post(self) -> None:
        result = self._run_hook(
            "UserPromptSubmit",
            {"event": "UserPromptSubmit", "working_dir": "/work/repo-alpha", "message": "always use sqlite"},
        )
        self.assertEqual(result.returncode, 0)
        self.assertEqual(RecordingHandler.requests, [])


if __name__ == "__main__":
    unittest.main()
