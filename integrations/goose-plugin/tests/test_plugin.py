"""Validation tests for the Claude-Mem Goose Open Plugin and MCP Registry manifest.

Verifies exact compatibility with upstream `aaif-goose/goose`:
- `crates/goose/src/plugins/formats/open_plugins.rs` (manifest naming & paths)
- `crates/goose/src/plugins/mcp_servers.rs` (`.mcp.json` schema & `${PLUGIN_ROOT}`)
- `crates/goose/src/hooks/mod.rs` (`hooks/hooks.json` events, regexes, stdin/stdout contracts)
- `crates/goose/src/agents/platform_extensions/tom.rs` (64 KiB `MAX_BYTES` UTF-8 budget)
- Official MCP Registry `server.json` manifest schema
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

PLUGIN_ROOT = Path(__file__).resolve().parent.parent
BRIDGE_SCRIPT = PLUGIN_ROOT / "scripts" / "hook-bridge.py"

# Exact event names from `crates/goose/src/hooks/mod.rs::HookEvent::from_name`.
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


class TestGooseOpenPluginManifests(unittest.TestCase):
    def test_plugin_json_conforms_to_open_plugins_rs(self) -> None:
        manifest_path = PLUGIN_ROOT / ".plugin" / "plugin.json"
        self.assertTrue(manifest_path.is_file())
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))

        name = manifest["name"]
        # Exact checks from `open_plugins.rs::validate_plugin_name`.
        self.assertTrue(1 <= len(name) <= 64)
        self.assertRegex(name, r"^[a-z0-9][a-z0-9.-]*[a-z0-9]$")
        self.assertNotIn("--", name)
        self.assertNotIn("..", name)
        self.assertIn("version", manifest)

        skills_path = manifest.get("skills")
        if isinstance(skills_path, str):
            self.assertTrue(skills_path.startswith("./"))
            self.assertTrue((PLUGIN_ROOT / skills_path).is_dir())
            self.assertTrue((PLUGIN_ROOT / skills_path / "memory" / "SKILL.md").is_file())

    def test_mcp_json_conforms_to_mcp_servers_rs(self) -> None:
        mcp_path = PLUGIN_ROOT / ".mcp.json"
        self.assertTrue(mcp_path.is_file())
        doc = json.loads(mcp_path.read_text(encoding="utf-8"))
        self.assertIn("mcpServers", doc)
        servers = doc["mcpServers"]
        self.assertIsInstance(servers, dict)
        self.assertGreaterEqual(len(servers), 1)

        for server_name, cfg in servers.items():
            self.assertTrue(server_name.strip())
            self.assertIsInstance(cfg.get("command"), str)
            self.assertTrue(cfg["command"].strip(), "command must not be empty")
            expanded_cmd = cfg["command"].replace("${PLUGIN_ROOT}", str(PLUGIN_ROOT))
            self.assertTrue(Path(expanded_cmd).is_file(), f"missing launcher: {expanded_cmd}")
            self.assertTrue(os.access(expanded_cmd, os.X_OK), f"launcher not executable: {expanded_cmd}")
            self.assertIsInstance(cfg.get("args", []), list)
            self.assertIsInstance(cfg.get("env", {}), dict)

    def test_hooks_json_conforms_to_hooks_mod_rs(self) -> None:
        hooks_path = PLUGIN_ROOT / "hooks" / "hooks.json"
        self.assertTrue(hooks_path.is_file())
        doc = json.loads(hooks_path.read_text(encoding="utf-8"))
        self.assertIn("hooks", doc)

        hooks_map = doc["hooks"]
        self.assertTrue(set(hooks_map.keys()).issubset(GOOSE_HOOK_EVENTS))
        for expected in ("SessionStart", "UserPromptSubmit", "PostToolUse", "AfterFileEdit", "AfterShellExecution", "Stop"):
            self.assertIn(expected, hooks_map)

        for event_name, rules in hooks_map.items():
            self.assertIsInstance(rules, list, f"{event_name} must be a list of rules")
            for rule in rules:
                matcher = rule.get("matcher")
                if matcher:
                    # Must be valid Rust-compatible regex (no lookahead/lookbehind).
                    self.assertNotIn("(?!", matcher)
                    self.assertNotIn("(?=", matcher)
                    self.assertNotIn("(?<", matcher)
                    re.compile(matcher)
                actions = rule.get("hooks", [])
                self.assertGreaterEqual(len(actions), 1)
                for action in actions:
                    self.assertEqual(action.get("type"), "command")
                    self.assertTrue(action.get("command", "").strip())
                    self.assertIn("${PLUGIN_ROOT}", action["command"])
                    timeout = action.get("timeout")
                    if timeout is not None:
                        self.assertIsInstance(timeout, int)
                        self.assertGreater(timeout, 0)

    def test_mcp_registry_server_json(self) -> None:
        server_path = PLUGIN_ROOT / "server.json"
        self.assertTrue(server_path.is_file())
        doc = json.loads(server_path.read_text(encoding="utf-8"))

        self.assertIn("$schema", doc)
        self.assertRegex(doc["name"], r"^[a-z0-9.-]+/[a-z0-9.-]+$")
        self.assertTrue(doc["description"].strip())
        self.assertRegex(doc["version"], r"^\d+\.\d+\.\d+")
        self.assertIn("repository", doc)
        self.assertEqual(doc["repository"]["source"], "github")
        self.assertIn("packages", doc)
        self.assertGreaterEqual(len(doc["packages"]), 1)
        pkg = doc["packages"][0]
        self.assertEqual(pkg["registryType"], "npm")
        self.assertEqual(pkg["transport"]["type"], "stdio")


class TestHookBridgeExecution(unittest.TestCase):
    def _run_hook(
        self,
        event: str,
        payload: dict,
        db_path: Path,
        tom_path: Path | None = None,
    ) -> subprocess.CompletedProcess[str]:
        cmd = [sys.executable, str(BRIDGE_SCRIPT), "--event", event, "--db", str(db_path)]
        if tom_path is not None:
            cmd.extend(["--tom-file", str(tom_path)])
        env = dict(os.environ)
        env["CLAUDE_MEM_WORKER_SYNC"] = "0"
        env.pop("GOOSE_MOIM_MESSAGE_FILE", None)
        env.pop("CLAUDE_MEM_TOM_FILE", None)
        return subprocess.run(
            cmd,
            input=json.dumps(payload),
            text=True,
            capture_output=True,
            env=env,
            check=False,
        )

    def test_end_to_end_capture_superseding_isolation_and_deterministic_tom(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            db_path = tmp_dir / "mem.db"
            tom_path = tmp_dir / "tom-digest.md"

            # 1. SessionStart emits valid banner JSON for Goose `emit_collecting_banners`.
            start_res = self._run_hook(
                "SessionStart",
                {"event": "SessionStart", "session_id": "s1", "working_dir": "/work/repo-alpha"},
                db_path,
                tom_path,
            )
            self.assertEqual(start_res.returncode, 0)
            banner_doc = json.loads(start_res.stdout.strip())
            self.assertIn("banner", banner_doc)
            self.assertIn("repo-alpha", banner_doc["banner"])

            # 2. UserPromptSubmit captures initial database preference; stdout must be empty.
            prompt1 = self._run_hook(
                "UserPromptSubmit",
                {
                    "event": "UserPromptSubmit",
                    "session_id": "s1",
                    "working_dir": "/work/repo-alpha",
                    "message": "For repo-alpha, always use SQLite for local storage and pytest as the test runner.",
                },
                db_path,
                tom_path,
            )
            self.assertEqual(prompt1.returncode, 0)
            self.assertEqual(prompt1.stdout.strip(), "")

            # 3. Stop event must also emit empty stdout so Goose `emit_blocking` classifies Allow.
            stop_res = self._run_hook(
                "Stop",
                {
                    "event": "Stop",
                    "session_id": "s1",
                    "working_dir": "/work/repo-alpha",
                    "last_assistant_message": "Done setting up tests.",
                },
                db_path,
                tom_path,
            )
            self.assertEqual(stop_res.returncode, 0)
            self.assertEqual(stop_res.stdout.strip(), "")

            # 4. Separate project repo-beta writes its own database choice.
            prompt_beta = self._run_hook(
                "UserPromptSubmit",
                {
                    "event": "UserPromptSubmit",
                    "session_id": "s2",
                    "working_dir": "/work/repo-beta",
                    "message": "For repo-beta, always use MongoDB and listen on port 9090.",
                },
                db_path,
                None,
            )
            self.assertEqual(prompt_beta.returncode, 0)

            # 5. Later session in repo-alpha supersedes SQLite with PostgreSQL.
            prompt2 = self._run_hook(
                "UserPromptSubmit",
                {
                    "event": "UserPromptSubmit",
                    "session_id": "s3",
                    "working_dir": "/work/repo-alpha",
                    "message": "We migrated from SQLite to PostgreSQL 16 for repo-alpha.",
                },
                db_path,
                tom_path,
            )
            self.assertEqual(prompt2.returncode, 0)

            digest_v1 = tom_path.read_text(encoding="utf-8")
            self.assertIn("PostgreSQL 16", digest_v1)
            self.assertNotIn("always use SQLite", digest_v1)
            self.assertNotIn("MongoDB", digest_v1)
            self.assertLessEqual(len(digest_v1.encode("utf-8")), 65_536)

            # 6. Repeated SessionStart must keep byte-identical tom digest (cache stability).
            mtime_before = tom_path.stat().st_mtime_ns
            start2 = self._run_hook(
                "SessionStart",
                {"event": "SessionStart", "session_id": "s4", "working_dir": "/work/repo-alpha"},
                db_path,
                tom_path,
            )
            self.assertEqual(start2.returncode, 0)
            digest_v2 = tom_path.read_text(encoding="utf-8")
            self.assertEqual(digest_v1, digest_v2)
            self.assertEqual(mtime_before, tom_path.stat().st_mtime_ns)

    def test_self_capture_ignored_for_claude_mem_tools(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            db_path = Path(tmp) / "mem.db"
            res = self._run_hook(
                "PostToolUse",
                {
                    "event": "PostToolUse",
                    "session_id": "s1",
                    "working_dir": "/work/repo-alpha",
                    "tool_name": "claude-mem:memory__search",
                    "tool_output": "Always use Postgres for database.",
                },
                db_path,
            )
            self.assertEqual(res.returncode, 0)
            self.assertEqual(res.stdout.strip(), "")

            start = self._run_hook(
                "SessionStart",
                {"event": "SessionStart", "session_id": "s2", "working_dir": "/work/repo-alpha"},
                db_path,
            )
            banner = json.loads(start.stdout.strip())["banner"]
            self.assertIn("(0 active memories)", banner)


if __name__ == "__main__":
    unittest.main()
