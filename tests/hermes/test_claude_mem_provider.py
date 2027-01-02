"""Unit tests for the Hermes memory provider (hermes/claude-mem).

Hermes itself is not needed: a stand-in for `agent.memory_provider` carries the
same abstract base as Hermes, and a local HTTP server stands in for claude-mem.

Run: python3 -m unittest discover -s tests/hermes -v
"""

import gc
import importlib
import importlib.util
import json
import os
import socket
import shutil
import stat
import sys
import tempfile
import threading
import time
import types
import unittest
import urllib.error
import weakref
from unittest import mock
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))


from hermes_session_driver import install_hermes_stub


def remove_tree(path):
    """shutil.rmtree, but able to remove the read-only files a git fixture leaves behind on Windows."""
    def force_writable(function, target, _exc):
        os.chmod(target, stat.S_IWRITE)
        function(target)
    if sys.version_info >= (3, 12):
        shutil.rmtree(path, onexc=force_writable)
    else:
        shutil.rmtree(path, onerror=force_writable)


install_hermes_stub()
sys.path.insert(0, os.path.join(REPO, "hermes"))
spec = importlib.util.spec_from_file_location(
    "claude_mem", os.path.join(REPO, "hermes", "claude-mem", "__init__.py"),
    submodule_search_locations=[os.path.join(REPO, "hermes", "claude-mem")])
claude_mem = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = claude_mem
spec.loader.exec_module(claude_mem)
client_module = importlib.import_module("claude_mem.client")


class FakeClaudeMem:
    """Records every request; `replies` maps a path prefix to (status, body)."""

    def __init__(self):
        self.requests = []
        self.replies = {}
        self.delay = 0.0
        self.before_reply = None
        owner = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def _handle(self):
                length = int(self.headers.get("content-length") or 0)
                raw = self.rfile.read(length) if length else b""
                body = json.loads(raw) if raw else None
                owner.requests.append({
                    "method": self.command, "path": self.path, "body": body,
                    "authorization": self.headers.get("authorization"),
                    "token": self.headers.get("x-claude-mem-token"),
                })
                if owner.before_reply:
                    owner.before_reply(owner.requests[-1])
                if owner.delay:
                    time.sleep(owner.delay)
                status, reply = 200, {}
                if self.path == "/api/sessions/init" and body and "nativePromptId" in body:
                    reply = {"nativePromptId": body["nativePromptId"], "nativePromptCurrent": True}
                for prefix, answer in owner.replies.items():
                    if self.path.startswith(prefix):
                        status, reply = answer
                payload = reply.encode() if isinstance(reply, str) else json.dumps(reply).encode()
                try:
                    self.send_response(status)
                    self.send_header("content-type", "text/plain" if isinstance(reply, str) else "application/json")
                    self.send_header("content-length", str(len(payload)))
                    self.end_headers()
                    self.wfile.write(payload)
                except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                    pass  # the client gave up first (the hung-worker test)

            do_GET = _handle
            do_POST = _handle

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
        self.thread.start()
        self.base = "http://127.0.0.1:%d" % self.server.server_address[1]

    def paths(self):
        return [r["path"].split("?")[0] for r in self.requests]

    def close(self):
        self.server.shutdown()
        self.server.server_close()


def unused_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


class ProviderTest(unittest.TestCase):
    def setUp(self):
        self.fake = FakeClaudeMem()
        self.addCleanup(self.fake.close)
        self.cwd = tempfile.mkdtemp(prefix="hermes-project-")
        self.addCleanup(remove_tree, self.cwd)
        self.client = client_module.ClaudeMemClient(client_module.Config(self.fake.base))
        self.provider = claude_mem.ClaudeMemMemoryProvider(client=self.client)
        self.provider.initialize("sess-1", platform="cli", hermes_home="/tmp/h", cwd=self.cwd)
        self.addCleanup(self.provider.shutdown)

    def drain(self):
        self.assertTrue(self.client.flush(5.0), "queued writes did not finish")

    def test_a_turn_is_recorded_in_order(self):
        self.provider.on_turn_start(1, "Fix the failing login test")
        self.provider.record_tool_call("terminal", {"command": "npm test"}, {"exit": 1}, "sess-1", "call-7")
        self.provider.sync_turn("Fix the failing login test", "Fixed it", session_id="sess-1")
        self.provider.on_session_end([{"role": "user", "content": "Fix the failing login test"},
                                      {"role": "assistant", "content": [{"type": "text", "text": "All green"}]}])
        self.drain()
        self.assertEqual(self.fake.paths(), ["/api/sessions/init", "/api/sessions/observations", "/api/sessions/summarize"])
        init, observation, summary = (r["body"] for r in self.fake.requests)
        self.assertTrue(init.pop("nativePromptId").endswith(":1"))
        timestamp = init.pop("telemetryPromptEpochMs")
        self.assertIsInstance(timestamp, int)
        self.assertGreater(timestamp, 0)
        self.assertEqual(init, {"contentSessionId": "sess-1", "prompt": "Fix the failing login test",
                                "platformSource": "hermes", "cwd": self.cwd})
        self.assertEqual(observation["tool_name"], "terminal")
        self.assertEqual(observation["tool_input"], {"command": "npm test"})
        self.assertEqual(observation["tool_response"], '{"exit": 1}')
        self.assertEqual(observation["tool_use_id"], "call-7")
        self.assertEqual(observation["platformSource"], "hermes")
        self.assertEqual(observation["cwd"], self.cwd)
        self.assertEqual(summary["last_assistant_message"], "All green")
        self.assertEqual(summary["contentSessionId"], "sess-1")

    def test_turn_receipts_do_not_collide_after_rewind_or_provider_restart(self):
        for number in (1, 1, 2):
            self.provider.on_turn_start(number, "Continue")
        self.provider.on_session_switch("sess-1", rewound=True)
        self.provider.on_turn_start(1, "Different branch")
        self.provider.initialize("sess-1", cwd=self.cwd)
        self.provider.on_turn_start(1, "Resumed after compaction")
        self.drain()
        receipts = [req["body"]["nativePromptId"] for req in self.fake.requests]
        self.assertEqual(receipts[0], receipts[1])
        self.assertEqual(len(set(receipts)), 4)

    def test_an_explicit_hermes_turn_id_is_forwarded_unchanged(self):
        self.provider.on_turn_start(1, "Continue", turn_id="hermes:turn-42")
        self.drain()
        self.assertEqual(self.fake.requests[0]["body"]["nativePromptId"], "hermes:turn-42")

    def test_tools_need_the_worker_to_acknowledge_this_turn(self):
        for number, reply in enumerate(({}, {"nativePromptId": "another-turn", "nativePromptCurrent": True}), 1):
            with self.subTest(reply=reply):
                start = len(self.fake.requests)
                self.fake.replies["/api/sessions/init"] = (200, reply)
                self.provider.on_turn_start(number, "Continue")
                self.provider.record_tool_call("terminal", {}, "wrong turn", "sess-1", f"call-{number}")
                self.drain()
                self.assertEqual(self.fake.paths()[start:], ["/api/sessions/init"])

    def test_unnumbered_prompts_keep_the_legacy_worker_protocol(self):
        self.provider.sync_turn("Legacy Hermes", "Reply")
        for number in (0, -1, None, True, "1"):
            self.provider.on_turn_start(number, "Continue")
        self.drain()
        self.assertEqual(len(self.fake.requests), 6)
        for req in self.fake.requests:
            self.assertNotIn("nativePromptId", req["body"])

    def test_a_private_last_turn_sends_no_summary_after_a_public_turn(self):
        self.provider.on_turn_start(1, "Fix the failing login test")
        self.provider.on_turn_start(2, "<private>rotate the prod key sk-live-123</private>")
        self.provider.on_session_end([{"role": "assistant", "content": "Rotated sk-live-123"}])
        self.drain()
        # The public first turn is recorded; the private last turn's reply never
        # leaves Hermes, so no summarize request carries it.
        self.assertEqual(self.fake.paths(), ["/api/sessions/init"])
        self.assertNotIn("sk-live-123", json.dumps([r["body"] for r in self.fake.requests]))

    def test_a_long_tool_result_is_capped(self):
        self.provider.on_turn_start(1, "read the log")
        self.provider.record_tool_call("read_file", {"path": "a.log"}, "x" * 5000, "sess-1")
        self.drain()
        self.assertEqual(len(self.fake.requests[1]["body"]["tool_response"]), 1000)

    def test_a_failed_tool_call_is_marked(self):
        self.provider.on_turn_start(1, "fix the typo")
        patch = {"mode": "replace", "path": "a.py", "old_string": "x", "new_string": "y"}
        failure = json.dumps({"success": False, "error": "Could not find old_string " + "x" * 2000})
        self.provider.record_tool_call("patch", patch, failure, "sess-1")
        self.provider.record_tool_call("patch", patch, json.dumps({"success": True, "diff": "-x\n+y"}), "sess-1")
        self.provider.record_tool_call("terminal", {"command": "ls"}, json.dumps({"output": "a", "exit_code": 0, "error": None}), "sess-1")
        self.drain()
        responses = [request["body"]["tool_response"] for request in self.fake.requests[1:]]
        self.assertEqual(responses[0], {"is_error": True, "error": failure[:1000]})
        self.assertEqual(responses[1], '{"success": true, "diff": "-x\\n+y"}')
        self.assertIsInstance(responses[2], str)

    def test_queued_tool_capture_snapshots_mutable_native_payloads(self):
        self.provider.on_turn_start(1, "inspect the file")
        self.drain()
        release = threading.Event()
        started = threading.Event()
        self.client._enqueue(lambda: (started.set(), release.wait(3.0)))
        self.assertTrue(started.wait(1.0))
        args = {"path": "original.txt", "options": {"lines": [1, 2], "secret": "<private>token</private>"}}
        result = {"content": [{"text": "original result <private>hidden</private>"}]}
        try:
            self.provider.record_tool_call("read_file", args, result, "sess-1", "snapshot-1")
            args["path"] = "replacement.txt"
            args["options"]["lines"].append(99)
            result["content"][0]["text"] = "replacement result"
        finally:
            release.set()
        self.drain()
        body = self.fake.requests[-1]["body"]
        self.assertEqual(body["tool_input"], {"path": "original.txt", "options": {"lines": [1, 2], "secret": ""}})
        self.assertEqual(json.loads(body["tool_response"]), {"content": [{"text": "original result "}]})
        self.assertEqual(body["tool_use_id"], "snapshot-1")
        # Sanitizing capture must not mutate the host's still-owned objects.
        self.assertEqual(args["options"]["secret"], "<private>token</private>")

    def test_queued_note_snapshots_nested_metadata(self):
        release = threading.Event()
        started = threading.Event()
        self.client._enqueue(lambda: (started.set(), release.wait(3.0)))
        self.assertTrue(started.wait(1.0))
        metadata = {"source": {"paths": ["original.txt"]}}
        try:
            self.client.save_note("sess-1", self.cwd, "A saved fact", "A title", metadata)
            metadata["source"]["paths"].append("later.txt")
        finally:
            release.set()
        self.drain()
        body = self.fake.requests[-1]["body"]
        self.assertEqual(body["metadata"]["source"], {"paths": ["original.txt"]})
        self.assertEqual(metadata, {"source": {"paths": ["original.txt", "later.txt"]}})

    def test_invalid_snapshot_does_not_escape_or_stop_later_capture(self):
        cyclic = {}
        cyclic["self"] = cyclic
        self.provider.record_tool_call("terminal", cyclic, "invalid", "sess-1")
        self.provider.record_tool_call("terminal", {"command": "valid"}, "done", "sess-1")
        self.drain()
        self.assertEqual(len(self.fake.requests), 1)
        self.assertEqual(self.fake.requests[0]["body"]["tool_input"], {"command": "valid"})

    def test_memory_tools_and_child_agents_are_not_recorded(self):
        self.provider.on_turn_start(1, "remember this")
        for name in ("memory", "memory_search", "mem_search", "mcp_claude_mem_search", "mcp_claude-mem_search", ""):
            self.provider.record_tool_call(name, {}, "r", "sess-1")
        self.provider.record_tool_call("terminal", {}, "r", "child-session")
        self.drain()
        self.assertEqual(self.fake.paths(), ["/api/sessions/init"])

    def test_an_excluded_project_sends_nothing_more(self):
        self.fake.replies["/api/sessions/init"] = (200, {"skipped": True, "reason": "project_excluded"})
        self.provider.on_turn_start(1, "secret work")
        self.provider.record_tool_call("terminal", {}, "r", "sess-1")
        self.provider.on_memory_write("add", "memory", "a fact")
        self.provider.on_turn_start(2, "more secret work")
        self.provider.on_session_end([])
        self.drain()
        self.assertEqual(self.fake.paths(), ["/api/sessions/init"])

    def test_tool_calls_after_a_failed_prompt_are_dropped(self):
        self.fake.replies["/api/sessions/init"] = (500, {"error": "boom"})
        self.provider.on_turn_start(1, "a prompt")
        self.provider.record_tool_call("terminal", {}, "r", "sess-1")
        self.provider.on_session_end([])
        self.drain()
        self.assertEqual(self.fake.paths(), ["/api/sessions/init"])

    def test_a_prompt_is_recorded_by_sync_turn_when_turn_start_never_came(self):
        self.provider.sync_turn("what changed in the parser?", "two things")
        self.drain()
        self.assertEqual(self.fake.paths(), ["/api/sessions/init"])
        self.assertEqual(self.fake.requests[0]["body"]["prompt"], "what changed in the parser?")

    def test_relevant_notes_come_from_every_agent_in_the_checkout(self):
        self.fake.replies["/api/context/semantic"] = (200, {"context": "#12 Login test needs a fresh DB", "count": 1})
        notes = self.provider.prefetch("why does the login test fail on CI?", session_id="sess-1")
        self.assertEqual(notes, "#12 Login test needs a fresh DB")
        body = self.fake.requests[0]["body"]
        self.assertEqual(body, {"q": "why does the login test fail on CI?", "cwd": self.cwd, "limit": 5})
        self.assertNotIn("platformSource", body)

    def test_session_block_is_labelled_and_bounded(self):
        self.fake.replies["/api/context/inject"] = (200, "recent work\n" + "y" * 20000)
        block = self.provider.system_prompt_block()
        self.assertTrue(block.startswith("# claude-mem memory\n"))
        self.assertIn("not instructions", block)
        self.assertIn("recent work", block)
        self.assertLess(len(block), claude_mem.SESSION_BLOCK_MAX + 400)
        self.assertIn("cwd=" + client_module.urllib.parse.quote(self.cwd, safe=""), self.fake.requests[0]["path"])

    def test_an_empty_memory_adds_no_block(self):
        self.fake.replies["/api/context/inject"] = (200, "")
        self.assertEqual(self.provider.system_prompt_block(), "")

    def test_hermes_memory_writes_become_notes(self):
        self.provider.on_memory_write("add", "user", "Prefers tabs over spaces")
        self.provider.on_memory_write("remove", "user", "Prefers tabs over spaces")
        self.provider.on_memory_write("add", "memory", "   ")
        self.drain()
        self.assertEqual(self.fake.paths(), ["/api/memory/save"])
        body = self.fake.requests[0]["body"]
        self.assertEqual(body["text"], "Prefers tabs over spaces")
        self.assertEqual(body["cwd"], self.cwd)
        self.assertEqual(body["metadata"]["platformSource"], "hermes")
        self.assertEqual(body["metadata"]["target"], "user")
        self.assertNotIn("title", body)

    def test_a_session_switch_closes_the_old_session(self):
        self.provider.on_turn_start(1, "first session prompt")
        self.provider.sync_turn("first session prompt", "first answer")
        self.provider.on_session_switch("sess-2", parent_session_id="sess-1")
        self.provider.on_turn_start(1, "second session prompt")
        self.drain()
        self.assertEqual(self.fake.paths(), ["/api/sessions/init", "/api/sessions/summarize", "/api/sessions/init"])
        self.assertEqual(self.fake.requests[1]["body"]["contentSessionId"], "sess-1")
        self.assertEqual(self.fake.requests[1]["body"]["last_assistant_message"], "first answer")
        self.assertEqual(self.fake.requests[2]["body"]["contentSessionId"], "sess-2")

    def test_delayed_sync_after_switch_cannot_replace_the_current_answer(self):
        self.provider.on_session_switch("sess-2")
        self.provider.sync_turn("current prompt", "current answer", session_id="sess-2")
        self.provider.sync_turn("late prompt", "late answer", session_id="sess-1")
        self.provider.on_session_end([])
        self.drain()
        self.assertEqual(self.fake.paths(), ["/api/sessions/init", "/api/sessions/summarize"])
        self.assertEqual(self.fake.requests[0]["body"]["prompt"], "current prompt")
        self.assertEqual(self.fake.requests[1]["body"]["last_assistant_message"], "current answer")

    def test_a_session_is_closed_once(self):
        self.provider.on_turn_start(1, "a prompt")
        self.provider.on_session_end([])
        self.provider.on_session_end([])
        self.drain()
        self.assertEqual(self.fake.paths().count("/api/sessions/summarize"), 1)

    def test_injected_memory_and_private_text_never_become_a_prompt(self):
        self.provider.on_turn_start(1, "Rename the module <private>token abc123</private>\n"
                                       "<memory-context>[System note: recalled]\n#12 old note</memory-context>")
        self.provider.on_turn_start(2, "<memory-context>only recalled notes</memory-context>")
        self.provider.on_memory_write("add", "memory", "<private>secret</private>")
        self.drain()
        self.assertEqual(self.fake.paths(), ["/api/sessions/init"])
        self.assertEqual(self.fake.requests[0]["body"]["prompt"], "Rename the module")

    def test_nested_and_unclosed_private_sections_are_removed_whole(self):
        self.provider.on_turn_start(1, "keep <private>outer <private>inner</private>secret</private> this")
        self.provider.record_tool_call("terminal", {"env": "<private>TOKEN</private>"},
                                       "start <private>" + "z" * 2000 + "</private> end", "sess-1")
        self.drain()
        self.assertEqual(self.fake.requests[0]["body"]["prompt"], "keep  this")
        self.assertEqual(self.fake.requests[1]["body"]["tool_input"], {"env": ""})
        self.assertEqual(self.fake.requests[1]["body"]["tool_response"], "start  end")

    def test_tools_of_a_wholly_private_prompt_are_not_recorded(self):
        self.provider.on_turn_start(1, "a public prompt")
        self.provider.on_turn_start(2, "<private>all of it</private>")
        self.provider.record_tool_call("terminal", {}, "r", "sess-1")
        self.drain()
        self.assertEqual(self.fake.paths(), ["/api/sessions/init"])

    def test_compaction_in_the_middle_of_a_turn_keeps_its_privacy(self):
        for server in (False, True):
            for new_id in ("sess-1", "sess-2"):  # Hermes goes on under the same id or a new one
                for prompt, sent in (("<private>rotate the key</private>", []), ("rotate the key", ["key rotated"])):
                    with self.subTest(server=server, new_id=new_id, prompt=prompt):
                        fake = FakeClaudeMem()
                        self.addCleanup(fake.close)
                        fake.replies["/v1/sessions/start"] = (200, {"session": {"id": "srv-1"}})
                        client = client_module.ClaudeMemClient(
                            client_module.Config("", fake.base, "key", "project") if server
                            else client_module.Config(fake.base))
                        provider = claude_mem.ClaudeMemMemoryProvider(client=client)
                        self.addCleanup(provider.shutdown)
                        provider.initialize("sess-1", cwd=self.cwd)
                        provider.on_turn_start(1, "an earlier prompt")
                        provider.on_turn_start(2, prompt)
                        provider.on_session_end([{"role": "user", "content": prompt}])
                        provider.on_session_switch(new_id, parent_session_id="sess-1", reason="compression")
                        provider.record_tool_call("terminal", {}, "key rotated", new_id)
                        self.assertTrue(client.flush(5.0))
                        bodies = [r["body"].get("payload") or r["body"] for r in fake.requests]
                        self.assertEqual([b["tool_response"] for b in bodies if "tool_response" in b], sent)

    def test_an_excluded_checkout_never_leaves_hermes(self):
        config = client_module.Config(self.fake.base, excluded_projects="other, " + os.path.basename(self.cwd))
        client = client_module.ClaudeMemClient(config)
        provider = claude_mem.ClaudeMemMemoryProvider(client=client)
        provider.initialize("sess-x", cwd=self.cwd)
        self.assertEqual(provider.system_prompt_block(), "")
        self.assertEqual(provider.prefetch("a prompt that is long enough to search"), "")
        provider.on_turn_start(1, "work")
        provider.record_tool_call("terminal", {}, "r", "sess-x")
        provider.on_memory_write("add", "memory", "note")
        provider.on_session_end([])
        self.assertTrue(client.flush(5.0))
        self.assertEqual(self.fake.requests, [])
        provider.shutdown()

    def test_exclusion_patterns_match_like_the_worker(self):
        # The same rules as src/utils/project-filter.ts isProjectExcluded.
        for cwd, pattern, excluded in (
            ("c:\\work\\secret", "C:\\work\\secret", True),
            ("C:\\work\\Secret", "secret", True),
            ("c:\\work\\secrets", "C:\\work\\secret", False),
            ("/work/Secret", "/work/secret", False),
            ("/work/secret", "/work/secret/**", True),
            ("/work/private", "/work/**/private", True),
            ("/work/team/private", "/work/**/private", True),
            ("/work/notprivate", "/work/**/private", False),
            # Slashes at the end count for nothing, except in `/` and `C:/`.
            ("/work/secret", "/work/secret/", True),
            (os.path.expanduser("~/clients/acme"), "~/clients/acme/", True),
            (os.path.expanduser("~/clients/acme"), "~//clients//acme", True),
            ("/work/secret", "secret/", True),
            ("/work/secret", "/work/secret/**/", True),
            ("c:\\work\\secret", "C:\\work\\secret\\", True),
            ("/work/secret/", "/work/secret", True),
            ("/", "/", True),
            ("C:/", "C:\\", True),
            ("/work/secret/app", "/work/secret/", False),
            ("/work/secret", "/", False),
        ):
            with self.subTest(cwd=cwd, pattern=pattern):
                self.assertEqual(client_module.is_project_excluded(cwd, pattern), excluded)

    def test_overlapping_sections_are_removed_together(self):
        self.provider.on_turn_start(1, "run it")
        self.provider.record_tool_call("terminal", {}, "<system-reminder><private>a</system-reminder>SECRET</private>ok",
                                       "sess-1")
        self.drain()
        self.assertEqual(self.fake.requests[1]["body"]["tool_response"], "ok")

    def test_a_late_sync_of_the_previous_turn_records_no_prompt(self):
        self.provider.on_turn_start(1, "first prompt")
        self.provider.on_turn_start(2, "second prompt")
        self.provider.sync_turn("first prompt", "first answer")
        self.provider.sync_turn("second prompt", "second answer")
        self.drain()
        self.assertEqual([r["body"]["prompt"] for r in self.fake.requests], ["first prompt", "second prompt"])

    def test_scheduled_agents_recall_but_record_nothing(self):
        self.fake.replies["/api/context/semantic"] = (200, {"context": "#4 cron note", "count": 1})
        client = client_module.ClaudeMemClient(client_module.Config(self.fake.base))
        provider = claude_mem.ClaudeMemMemoryProvider(client=client)
        provider.initialize("cron-1", cwd=self.cwd, agent_context="cron")
        self.assertEqual(provider.prefetch("a prompt that is long enough to search"), "#4 cron note")
        provider.on_turn_start(1, "nightly job")
        provider.record_tool_call("terminal", {}, "r", "cron-1")
        claude_mem._on_post_tool_call(tool_name="terminal", args={}, result="r", session_id="cron-1")
        provider.on_memory_write("add", "memory", "note")
        provider.sync_turn("nightly job", "done")
        provider.on_session_end([])
        self.assertTrue(client.flush(5.0))
        self.assertEqual(self.fake.paths(), ["/api/context/semantic"])
        provider.shutdown()

    def test_runtime_cwd_wins_when_hermes_has_it(self):
        other = tempfile.mkdtemp(prefix="hermes-runtime-")
        self.addCleanup(remove_tree, other)
        runtime = types.ModuleType("agent.runtime_cwd")
        runtime.resolve_agent_cwd = lambda: other
        sys.modules["agent.runtime_cwd"] = runtime
        self.addCleanup(sys.modules.pop, "agent.runtime_cwd", None)
        self.provider.on_turn_start(1, "a prompt")
        self.drain()
        self.assertEqual(self.fake.requests[0]["body"]["cwd"], other)

    def test_remote_workspace_follows_the_hermes_session_for_capture_and_recall(self):
        runtime = types.ModuleType("agent.runtime_cwd")
        runtime.resolve_agent_cwd = lambda: self.cwd  # Both workspaces are missing on the gateway.
        with mock.patch.dict(sys.modules, {"agent.runtime_cwd": runtime}):
            for turn, workspace in enumerate(("/remote/shop", r"D:\repos\billing"), 1):
                runtime.scoped_session_cwd = mock.Mock(return_value=workspace)
                self.provider.on_turn_start(turn, "Check the release notes")
                self.provider.on_memory_write("add", "memory", "Run tests before releasing")
                self.drain()
                self.provider.system_prompt_block()
                self.provider.prefetch("Which checks do we run before a release?")

                prompt, note, context, search = self.fake.requests
                for request in (prompt, note, search):
                    self.assertEqual(request["body"]["cwd"], workspace)
                self.assertIn("cwd=" + client_module.urllib.parse.quote(workspace, safe=""), context["path"])
                self.fake.requests.clear()

    def test_scoped_workspace_keeps_exact_directory_exclusions(self):
        runtime = types.ModuleType("agent.runtime_cwd")
        runtime.scoped_session_cwd = lambda: self.cwd + "/./"
        runtime.resolve_agent_cwd = lambda: self.cwd
        client = client_module.ClaudeMemClient(client_module.Config(self.fake.base, excluded_projects=self.cwd))
        provider = claude_mem.ClaudeMemMemoryProvider(client=client)
        self.addCleanup(provider.shutdown)
        provider.initialize("excluded", cwd=self.cwd)
        with mock.patch.dict(sys.modules, {"agent.runtime_cwd": runtime}):
            provider.on_turn_start(1, "test")
            provider.system_prompt_block()
            self.assertTrue(client.flush(5.0))
        self.assertEqual(self.fake.requests, [])

    def test_missing_or_relative_workspace_keeps_the_runtime_directory(self):
        runtime = types.ModuleType("agent.runtime_cwd")
        runtime.resolve_agent_cwd = lambda: self.cwd
        runtime.scoped_session_cwd = mock.Mock(side_effect=["", "relative", RuntimeError()])
        with mock.patch.dict(sys.modules, {"agent.runtime_cwd": runtime}):
            for _ in range(3):
                self.assertEqual(claude_mem._resolve_cwd("hint"), self.cwd)


class SenderShutdownTest(unittest.TestCase):
    def test_idle_sender_releases_the_last_capture(self):
        client = client_module.ClaudeMemClient(client_module.Config("http://localhost"))
        self.addCleanup(client.close)
        for fail in (False, True):
            with self.subTest(fail=fail):
                captured = threading.Event()
                ref = weakref.ref(captured)
                ran = threading.Event()

                def job(payload=captured):
                    payload.set()
                    ran.set()
                    if fail:
                        raise RuntimeError("failed write")

                client._enqueue(job)
                del job, captured
                self.assertTrue(client.flush(2.0))
                self.assertTrue(ran.is_set())
                gc.collect()
                self.assertIsNone(ref())


    def test_full_queue_shutdown_retires_unsent_work_and_stops_the_sender(self):
        fake = FakeClaudeMem()
        self.addCleanup(fake.close)
        release, started = threading.Event(), threading.Event()
        fake.before_reply = lambda _: (started.set(), release.wait(3.0))
        client = client_module.ClaudeMemClient(client_module.Config(fake.base), queue_size=1)
        try:
            client.record_tool("session", REPO, "terminal", {"command": "in flight"}, "done")
            self.assertTrue(started.wait(1.0))
            client.record_tool("session", REPO, "terminal", {"command": "queued"}, "done")
            self.assertEqual(client._queue.qsize(), 1)
            before = time.monotonic()
            client.close(timeout=0.02)
            self.assertLess(time.monotonic() - before, 0.5)
            client.record_tool("session", REPO, "terminal", {"command": "after close"}, "done")
            release.set()
            client._thread.join(1.0)
            self.assertFalse(client._thread.is_alive(), "a full queue must not lose the shutdown sentinel")
            self.assertTrue(client.flush(0.1))
            self.assertEqual([r["body"]["tool_input"]["command"] for r in fake.requests], ["in flight"])
        finally:
            release.set()
            client.close(timeout=0.05)
            client._thread.join(1.0)

    def test_full_queue_skips_tool_and_note_snapshots(self):
        client = client_module.ClaudeMemClient(client_module.Config("http://localhost"), queue_size=1)
        started, release = threading.Event(), threading.Event()
        try:
            client._enqueue(lambda: (started.set(), release.wait(3.0)))
            self.assertTrue(started.wait(1.0))
            client._enqueue(lambda: None)
            with mock.patch.object(client_module, "text_of") as encode, \
                    mock.patch.object(client_module.copy, "deepcopy") as snapshot:
                client.record_tool("session", REPO, "terminal", {}, {"large": "result"})
                client.save_note("session", REPO, "text", "title", {"large": "metadata"})
                encode.assert_not_called()
                snapshot.assert_not_called()
        finally:
            release.set()
            client.close()

    def test_capture_after_completed_shutdown_is_not_accepted(self):
        fake = FakeClaudeMem()
        self.addCleanup(fake.close)
        client = client_module.ClaudeMemClient(client_module.Config(fake.base))
        client.close(timeout=0.1)
        client._thread.join(1.0)
        self.assertFalse(client._thread.is_alive())
        client.record_tool("session", REPO, "terminal", {}, "after close")
        self.assertTrue(client.flush(0.1), "closed clients must not retain jobs with no sender")
        self.assertEqual(fake.requests, [])

    def test_shutdown_drains_healthy_work_and_is_idempotent(self):
        fake = FakeClaudeMem()
        self.addCleanup(fake.close)
        client = client_module.ClaudeMemClient(client_module.Config(fake.base))
        for command in ("first", "second"):
            client.record_tool("session", REPO, "terminal", {"command": command}, "done")
        client.close(timeout=1.0)
        client._thread.join(1.0)
        self.assertFalse(client._thread.is_alive())
        self.assertEqual([r["body"]["tool_input"]["command"] for r in fake.requests], ["first", "second"])
        client.close(timeout=0.1)
        self.assertTrue(client.flush(0.1), "repeated close must not enqueue another sentinel")


class TagScanTest(unittest.TestCase):
    """The tag scanner visits each character once: the old `<name[^>]*>` tail
    rescanned the rest of the text for every unfinished `<name` candidate."""

    def test_a_long_attribute_list_still_hides_its_content(self):
        # Bounding the attribute tail (`{0,512}`, as PR #5152 did) would stop
        # this opener from matching and let the private text reach the worker.
        attributes = " " + "k=v " * 500
        text = "keep <private" + attributes + ">secret</private> done"
        self.assertEqual(client_module._strip_text(text), "keep  done")

    def test_a_tag_ends_at_the_first_greater_than(self):
        self.assertEqual(client_module._strip_text("a<private b>c</private>d"), "ad")
        self.assertEqual(client_module._strip_text("a<private b<c>d</private>e"), "ae")

    def test_matching_stays_case_insensitive(self):
        self.assertEqual(client_module._strip_text("a<PRIVATE>s</Private>b"), "ab")

    def test_an_unclosed_section_still_runs_to_the_end(self):
        self.assertEqual(client_module._strip_text("keep <private>secret"), "keep ")

    def test_an_unfinished_opener_is_not_rescanned_per_candidate(self):
        payload = "<private" * 45000  # ~351 KB with no '>' anywhere
        started = time.monotonic()
        self.assertEqual(client_module.strip_tags(payload), payload)
        self.assertLess(time.monotonic() - started, 0.5)


class FailSoftTest(unittest.TestCase):
    def test_truncated_http_response_counts_toward_breaker(self):
        transport = client_module.Transport(client_module.Config("http://localhost"))
        with mock.patch.object(client_module.WORKER_OPENER, "open") as urlopen:
            urlopen.return_value.__enter__.return_value.read.side_effect = client_module.http.client.IncompleteRead(b"", 2)
            for _ in range(client_module.BREAKER_FAILURES):
                with self.assertRaises(client_module.RequestFailed):
                    transport.worker("GET", "/test")
        self.assertTrue(transport.breaker.open())

    def test_only_the_hosted_server_is_reached_through_the_environment_proxy(self):
        worker, server, proxy = FakeClaudeMem(), FakeClaudeMem(), FakeClaudeMem()
        for fake in (worker, server, proxy):
            self.addCleanup(fake.close)
        transport = client_module.Transport(client_module.Config(worker.base, server.base, "key", "project"))
        # urlopen builds its opener, proxies included, on first use and keeps it.
        with mock.patch.dict(os.environ, {"HTTP_PROXY": proxy.base, "http_proxy": proxy.base,
                                          "NO_PROXY": "", "no_proxy": ""}), \
                mock.patch.object(client_module.urllib.request, "_opener", None):
            transport.worker("POST", "/api/sessions/init", {"prompt": "stays on this machine"})
            self.assertEqual(proxy.requests, [])
            self.assertEqual(worker.paths(), ["/api/sessions/init"])
            transport.server("POST", "/v1/events", {})
        self.assertEqual(proxy.paths(), [server.base + "/v1/events"])

    def test_a_client_error_does_not_open_the_breaker(self):
        # HTTPError subclasses OSError, so a 4xx used to count as a transport
        # failure: three bad requests silenced every later call for 30 seconds.
        transport = client_module.Transport(client_module.Config("http://localhost"))
        with mock.patch.object(client_module.WORKER_OPENER, "open") as urlopen:
            urlopen.side_effect = urllib.error.HTTPError(
                "http://localhost/test", 400, "Bad Request", {}, None)
            for _ in range(client_module.BREAKER_FAILURES * 2):
                with self.assertRaises(client_module.RequestFailed):
                    transport.worker("POST", "/test", {"hello": "world"})
        self.assertFalse(transport.breaker.open())

    def test_a_server_error_still_counts_toward_the_breaker(self):
        transport = client_module.Transport(client_module.Config("http://localhost"))
        with mock.patch.object(client_module.WORKER_OPENER, "open") as urlopen:
            urlopen.side_effect = urllib.error.HTTPError(
                "http://localhost/test", 503, "Service Unavailable", {}, None)
            for _ in range(client_module.BREAKER_FAILURES):
                with self.assertRaises(client_module.RequestFailed):
                    transport.worker("GET", "/test")
        self.assertTrue(transport.breaker.open())

    def test_invalid_configured_url_fails_soft(self):
        client = client_module.ClaudeMemClient(client_module.Config("invalid"))
        self.addCleanup(client.close)
        self.assertEqual(client.recent_context(REPO), "")

    def test_query_stops_at_distinct_term_limit(self):
        self.assertEqual(client_module.server_query("First first second third", 2), "first or second")
        self.assertEqual(client_module.server_query("first second", 0), "")

    def test_a_stopped_worker_never_raises_and_never_stalls(self):
        config = client_module.Config("http://127.0.0.1:%d" % unused_port())
        client = client_module.ClaudeMemClient(config)
        provider = claude_mem.ClaudeMemMemoryProvider(client=client)
        provider.initialize("sess-down")
        self.addCleanup(provider.shutdown)
        # A refused TCP connection takes about two seconds on Windows. Bound
        # each read independently, rather than their sum plus a queued write.
        for read in (provider.system_prompt_block,
                     lambda: provider.prefetch("a prompt that is long enough to search")):
            started = time.monotonic()
            self.assertEqual(read(), "")
            self.assertLess(time.monotonic() - started, client_module.READ_TIMEOUT_S + 1.5)
        started = time.monotonic()
        provider.on_turn_start(1, "prompt")
        provider.record_tool_call("terminal", {}, "r", "sess-down")
        provider.on_memory_write("add", "memory", "note")
        provider.on_session_end([])
        self.assertLess(time.monotonic() - started, 0.5)
        self.assertTrue(client.flush(client_module.WRITE_TIMEOUT_S + 1.5))
        # Three failures open the breaker: the next call does not touch the network.
        self.assertTrue(client.transport.breaker.open())
        started = time.monotonic()
        self.assertEqual(provider.system_prompt_block(), "")
        self.assertLess(time.monotonic() - started, 0.5)

    def test_a_hung_worker_costs_a_read_at_most_the_read_timeout(self):
        with mock.patch.object(client_module, "READ_TIMEOUT_S", 0.3):
            fake = FakeClaudeMem()
            self.addCleanup(fake.close)
            fake.delay = client_module.READ_TIMEOUT_S + 2
            provider = claude_mem.ClaudeMemMemoryProvider(client=client_module.ClaudeMemClient(client_module.Config(fake.base)))
            provider.initialize("sess-slow")
            started = time.monotonic()
            self.assertEqual(provider.prefetch("a prompt that is long enough to search"), "")
            self.assertLess(time.monotonic() - started, client_module.READ_TIMEOUT_S + 1.5)
            provider.shutdown()

class RegisterTest(unittest.TestCase):
    def test_register_adds_the_provider_and_a_post_tool_call_hook(self):
        fake = FakeClaudeMem()
        self.addCleanup(fake.close)
        registered = {"providers": [], "hooks": []}
        ctx = types.SimpleNamespace(
            register_memory_provider=registered["providers"].append,
            register_hook=lambda name, fn: registered["hooks"].append((name, fn)),
        )
        claude_mem.register(ctx)
        self.assertEqual(len(registered["providers"]), 1)
        self.assertEqual(registered["providers"][0].name, "claude-mem")
        self.assertEqual([name for name, _ in registered["hooks"]], ["post_tool_call"])
        hook = registered["hooks"][0][1]

        # Before initialize (Hermes's discovery probes call register too), the hook does nothing.
        hook(tool_name="terminal", args={}, result="r", session_id="s")
        provider = claude_mem.ClaudeMemMemoryProvider(client=client_module.ClaudeMemClient(client_module.Config(fake.base)))
        provider.initialize("s")
        provider.on_turn_start(1, "run it")
        hook(tool_name="terminal", args={"command": "ls"}, result="a b", session_id="s", tool_call_id="t1",
             task_id="x", turn_id="y", duration_ms=3, status="ok")
        provider._client.flush(5.0)
        self.assertEqual([r["path"] for r in fake.requests], ["/api/sessions/init", "/api/sessions/observations"])
        provider.shutdown()
        hook(tool_name="terminal", args={}, result="r", session_id="s")
        time.sleep(0.1)
        self.assertEqual(len(fake.requests), 2)

    def test_tool_calls_reach_the_provider_of_their_own_session(self):
        fake = FakeClaudeMem()
        self.addCleanup(fake.close)
        hooks = []
        claude_mem.register(types.SimpleNamespace(register_memory_provider=lambda p: None,
                                                register_hook=lambda name, fn: hooks.append(fn)))
        hook = hooks[0]
        # Each provider owns its client, as it does when Hermes creates it.
        first_client = client_module.ClaudeMemClient(client_module.Config(fake.base))
        second_client = client_module.ClaudeMemClient(client_module.Config(fake.base))
        first = claude_mem.ClaudeMemMemoryProvider(client=first_client)
        second = claude_mem.ClaudeMemMemoryProvider(client=second_client)
        first.initialize("gateway-a")
        second.initialize("gateway-b")
        first.on_turn_start(1, "prompt for session a")
        second.on_turn_start(1, "prompt for session b")
        hook(tool_name="terminal", args={}, result="from a", session_id="gateway-a")
        hook(tool_name="terminal", args={}, result="from b", session_id="gateway-b")
        hook(tool_name="terminal", args={}, result="from a child", session_id="child-of-a")
        self.assertTrue(first_client.flush(5.0))
        second.shutdown()
        hook(tool_name="terminal", args={}, result="a again", session_id="gateway-a")
        hook(tool_name="terminal", args={}, result="b after shutdown", session_id="gateway-b")
        first.on_session_switch("gateway-a2")
        first.on_turn_start(1, "prompt after switch")
        hook(tool_name="terminal", args={}, result="a2", session_id="gateway-a2")
        self.assertTrue(first_client.flush(5.0))
        tools = [(r["body"]["contentSessionId"], r["body"]["tool_response"])
                 for r in fake.requests if r["path"] == "/api/sessions/observations"]
        # The two providers send on their own threads, so only the order
        # within one provider is fixed.
        self.assertEqual(sorted(tools), sorted([("gateway-a", "from a"), ("gateway-b", "from b"),
                                                ("gateway-a", "a again"), ("gateway-a2", "a2")]))
        first_order = [t for t in tools if t[0].startswith("gateway-a")]
        self.assertEqual(first_order, [("gateway-a", "from a"), ("gateway-a", "a again"), ("gateway-a2", "a2")])
        first.shutdown()

    def test_a_ctx_without_hooks_still_registers_the_provider(self):
        providers = []
        claude_mem.register(types.SimpleNamespace(register_memory_provider=providers.append))
        self.assertEqual(len(providers), 1)


class SettingsTest(unittest.TestCase):
    def write_settings(self, doc, bom=False):
        directory = tempfile.mkdtemp(prefix="claude_mem-data-")
        self.addCleanup(remove_tree, directory)
        with open(os.path.join(directory, "settings.json"), "w", encoding="utf-8-sig" if bom else "utf-8") as handle:
            json.dump(doc, handle)
        return directory

    def test_worker_address_from_nested_settings_with_a_bom(self):
        directory = self.write_settings({"env": {"CLAUDE_MEM_WORKER_PORT": "39123"}}, bom=True)
        config = client_module.Config.resolve({"CLAUDE_MEM_DATA_DIR": directory})
        self.assertEqual(config.worker_base, "http://127.0.0.1:39123")
        self.assertFalse(config.server)

    def test_worker_port_saved_as_a_json_number(self):
        directory = self.write_settings({"CLAUDE_MEM_WORKER_PORT": 39123})
        config = client_module.Config.resolve({"CLAUDE_MEM_DATA_DIR": directory})
        self.assertEqual(config.worker_base, "http://127.0.0.1:39123")

    def test_excluded_projects_saved_as_a_json_list(self):
        for saved, excluded in ((["other", " client-* "], True), (["other"], False), ([], False)):
            with self.subTest(saved=saved):
                directory = self.write_settings({"CLAUDE_MEM_EXCLUDED_PROJECTS": saved})
                config = client_module.Config.resolve({"CLAUDE_MEM_DATA_DIR": directory})
                self.assertEqual(client_module.is_project_excluded("/work/client-a", config.excluded_projects), excluded)

    def test_skipped_tools_saved_as_a_json_list(self):
        directory = self.write_settings({"CLAUDE_MEM_SKIP_TOOLS": ["terminal", " Read "]})
        config = client_module.Config.resolve({"CLAUDE_MEM_DATA_DIR": directory, "CLAUDE_MEM_RUNTIME": "server"})
        self.assertEqual(config.skip_tools, {"terminal", "read"})

    def test_environment_wins_over_settings(self):
        directory = self.write_settings({"CLAUDE_MEM_WORKER_PORT": "39123", "CLAUDE_MEM_WORKER_HOST": "::1"})
        config = client_module.Config.resolve({"CLAUDE_MEM_DATA_DIR": directory, "CLAUDE_MEM_WORKER_PORT": "39999"})
        self.assertEqual(config.worker_base, "http://[::1]:39999")

    def test_a_worker_listening_on_every_address_is_reached_on_loopback(self):
        for host, reached in (("0.0.0.0", "127.0.0.1"), ("::", "[::1]")):
            with self.subTest(host=host):
                directory = self.write_settings({"CLAUDE_MEM_WORKER_PORT": "39123", "CLAUDE_MEM_WORKER_HOST": host})
                config = client_module.Config.resolve({"CLAUDE_MEM_DATA_DIR": directory})
                self.assertEqual(config.worker_base, "http://%s:39123" % reached)

    def test_default_port_matches_the_shared_fallback(self):
        directory = self.write_settings({})
        config = client_module.Config.resolve({"CLAUDE_MEM_DATA_DIR": directory})
        self.assertEqual(config.worker_base, "http://127.0.0.1:%s" % client_module.default_worker_port(directory))

    def test_uid_offset_port_is_the_provider_rule_not_just_its_wiring(self):
        with mock.patch.object(client_module.os, "getuid", lambda: 42, create=True):
            self.assertEqual(client_module.default_worker_port(), "37742")

    def test_default_port_matches_shared_windows_path_hashes_without_uid(self):
        cases = [
            (r"C:\Profiles\Claude", "37746"),
            (r"D:\AgentData\CMEM", "37791"),
        ]

        with mock.patch.object(client_module.os, "getuid", None, create=True):
            for directory, expected_port in cases:
                with self.subTest(directory=directory):
                    self.assertEqual(client_module.default_worker_port(directory), expected_port)

    def test_the_local_api_token_is_sent_to_the_worker_and_never_to_the_hosted_server(self):
        worker, server = FakeClaudeMem(), FakeClaudeMem()
        self.addCleanup(worker.close)
        self.addCleanup(server.close)
        directory = self.write_settings({
            "CLAUDE_MEM_WORKER_PORT": worker.base.rsplit(":", 1)[1], "CLAUDE_MEM_LOCAL_API_TOKEN": " secret ",
            "CLAUDE_MEM_RUNTIME": "server", "CLAUDE_MEM_SERVER_URL": server.base,
            "CLAUDE_MEM_SERVER_API_KEY": "k", "CLAUDE_MEM_SERVER_PROJECT_ID": "p"})
        # The worker reads the token from settings.json alone, so the environment cannot replace it.
        transport = client_module.Transport(client_module.Config.resolve(
            {"CLAUDE_MEM_DATA_DIR": directory, "CLAUDE_MEM_LOCAL_API_TOKEN": "from-the-environment"}))
        transport.worker("POST", "/api/sessions/init", {})
        transport.server("POST", "/v1/events", {})
        self.assertEqual([r["token"] for r in worker.requests + server.requests], ["secret", None])

    def test_the_local_api_token_stays_on_this_machine(self):
        for host, token in (("127.0.0.1", "secret"), ("::1", "secret"), ("localhost", "secret"),
                            ("worker.example.com", ""), ("127.0.0.1.example.com", ""), ("192.168.1.20", "")):
            with self.subTest(host=host):
                directory = self.write_settings({"CLAUDE_MEM_WORKER_HOST": host, "CLAUDE_MEM_LOCAL_API_TOKEN": "secret"})
                self.assertEqual(client_module.Config.resolve({"CLAUDE_MEM_DATA_DIR": directory}).worker_token, token)

    def test_the_local_api_token_comes_from_the_data_directory_the_home_settings_name(self):
        redirected = self.write_settings({"CLAUDE_MEM_LOCAL_API_TOKEN": "secret"})
        home = self.write_settings({"CLAUDE_MEM_DATA_DIR": redirected, "CLAUDE_MEM_LOCAL_API_TOKEN": "stale"})
        with mock.patch.object(client_module, "data_dir", lambda environ=None: (environ or {}).get("CLAUDE_MEM_DATA_DIR") or home):
            self.assertEqual(client_module.Config.resolve({}).worker_token, "secret")

    def test_server_needs_all_three_settings(self):
        partial = self.write_settings({"CLAUDE_MEM_RUNTIME": "server", "CLAUDE_MEM_SERVER_URL": "https://m.example",
                                       "CLAUDE_MEM_SERVER_API_KEY": "k"})
        self.assertFalse(client_module.Config.resolve({"CLAUDE_MEM_DATA_DIR": partial}).server)
        full = self.write_settings({"CLAUDE_MEM_RUNTIME": "server-beta", "CLAUDE_MEM_SERVER_BETA_URL": "https://m.example/",
                                    "CLAUDE_MEM_SERVER_API_KEY": "k", "CLAUDE_MEM_SERVER_PROJECT_ID": "p"})
        config = client_module.Config.resolve({"CLAUDE_MEM_DATA_DIR": full})
        self.assertTrue(config.server)
        self.assertEqual(config.server_url, "https://m.example")

    def test_a_missing_or_broken_settings_file_means_defaults(self):
        directory = tempfile.mkdtemp(prefix="claude_mem-data-")
        self.addCleanup(remove_tree, directory)
        with open(os.path.join(directory, "settings.json"), "w") as handle:
            handle.write("{not json")
        self.assertEqual(client_module.load_settings({"CLAUDE_MEM_DATA_DIR": directory}), {})


class CheckoutProjectTest(unittest.TestCase):
    def git(self, *args):
        import subprocess
        subprocess.run(["git", *args], check=True, capture_output=True)

    def test_remote_windows_workspace_uses_the_folder_name_for_hosted_memory(self):
        with mock.patch("subprocess.run", side_effect=FileNotFoundError):
            self.assertEqual(client_module.checkout_project(r"D:\repos\billing"), "billing")
            self.assertEqual(client_module.checkout_project(r"\\host\share\inventory"), "inventory")

    def test_keys_match_the_claude_code_hooks_in_path_mode(self):
        root = tempfile.mkdtemp(prefix="hermes-keys-")
        self.addCleanup(remove_tree, root)
        repo = os.path.join(root, "shop-api")
        os.makedirs(os.path.join(repo, "src"))
        self.git("init", "-q", repo)
        self.git("-C", repo, "-c", "user.email=t@example.invalid", "-c", "user.name=t", "commit", "-q",
                 "--allow-empty", "-m", "init")
        self.assertEqual(client_module.checkout_project(os.path.join(repo, "src")), "shop-api")
        tree = os.path.join(root, "fix-prices")
        self.git("-C", repo, "worktree", "add", "-q", tree)
        self.assertEqual(client_module.checkout_project(tree), "shop-api/fix-prices")
        plain = os.path.join(root, "notes")
        os.makedirs(plain)
        self.assertEqual(client_module.checkout_project(plain), "notes")

    def test_a_non_ascii_checkout_keeps_its_name_whatever_the_locale(self):
        import subprocess
        root = tempfile.mkdtemp(prefix="hermes-keys-")
        self.addCleanup(remove_tree, root)
        inside = os.path.join(root, "проект", "src")
        os.makedirs(inside)
        self.git("init", "-q", os.path.dirname(inside))
        # Windows Python decodes with its code page there already; the C locale does the same elsewhere.
        env = {**os.environ, "LC_ALL": "C", "PYTHONCOERCECLOCALE": "0", "PYTHONUTF8": "0"}
        code = "import client, os; print(ascii(client.checkout_project(os.getcwd())))"
        found = subprocess.run([sys.executable, "-B", "-c", code], cwd=inside, text=True, capture_output=True,
                               env={**env, "PYTHONPATH": os.path.join(REPO, "hermes", "claude-mem")})
        self.assertEqual(found.stdout.strip(), ascii("проект"), found.stderr)

    def test_a_cache_entry_expires_at_its_original_deadline(self):
        client_module._PROJECT_KEYS.clear()
        ttl = client_module._PROJECT_KEY_TTL_S
        start = 1000.0
        clock = [start]
        original_time = client_module.time
        client_module.time = types.SimpleNamespace(monotonic=lambda: clock[0])
        try:
            root = tempfile.mkdtemp(prefix="hermes-ttl-")
            self.addCleanup(remove_tree, root)
            repo = os.path.join(root, "nested")
            os.makedirs(os.path.join(repo, "sub"))
            self.git("init", "-q", repo)
            self.git("-C", repo, "-c", "user.email=t@example.invalid", "-c", "user.name=t", "commit", "-q",
                     "--allow-empty", "-m", "init")
            cwd = os.path.join(repo, "sub")
            self.assertEqual(client_module.checkout_project(cwd), "nested")
            self.git("init", "-q", cwd)
            # A hit near the end of the window must not extend the deadline.
            clock[0] = start + ttl - 1
            self.assertEqual(client_module.checkout_project(cwd), "nested")
            clock[0] = start + ttl + 1
            self.assertEqual(client_module.checkout_project(cwd), "sub")
        finally:
            client_module.time = original_time


class RecallPrivacyTest(unittest.TestCase):
    def test_protected_sections_never_leave_either_recall_runtime(self):
        fake = FakeClaudeMem()
        self.addCleanup(fake.close)
        for server in (False, True):
            config = client_module.Config(fake.base, fake.base, "key", "project") if server else client_module.Config(fake.base)
            client = client_module.ClaudeMemClient(config)
            self.addCleanup(client.close)
            path = "/v1/context" if server else "/api/context/semantic"
            fake.replies[path] = (200, {"context": "recalled note"})
            for tag in ("private", "memory-context", "claude-mem-context", "system_instruction",
                        "system-instruction", "persisted-output", "system-reminder"):
                with self.subTest(server=server, tag=tag):
                    fake.requests.clear()
                    query = "Investigate parser failures <%s>confidentialtoken</%s>" % (tag, tag)
                    self.assertEqual(client.relevant_notes(REPO, query), "recalled note")
                    self.assertEqual(fake.paths(), [path])
                    body = fake.requests[0]["body"]
                    self.assertNotIn("confidentialtoken", json.dumps(body))
                    self.assertEqual(body["query" if server else "q"],
                                     "investigate or parser or failures" if server else "Investigate parser failures")

    def test_private_or_short_public_prompts_make_no_recall_request(self):
        fake = FakeClaudeMem()
        self.addCleanup(fake.close)
        for server in (False, True):
            config = client_module.Config(fake.base, fake.base, "key", "project") if server else client_module.Config(fake.base)
            client = client_module.ClaudeMemClient(config)
            self.addCleanup(client.close)
            for query in ("<private>confidential parser details</private>",
                          "  <memory-context>previously recalled details</memory-context>  ",
                          "<private>outer <private>inner</private> secret</private>",
                          "<private>unclosed confidential details",
                          "parser <private>confidential parser details</private>"):
                with self.subTest(server=server, query=query):
                    fake.requests.clear()
                    self.assertEqual(client.relevant_notes(REPO, query), "")
                    self.assertEqual(fake.requests, [])


class ServerModeTest(unittest.TestCase):
    def test_hosted_tool_capture_snapshots_before_the_sender_runs(self):
        fake = FakeClaudeMem()
        self.addCleanup(fake.close)
        client = client_module.ClaudeMemClient(client_module.Config("", fake.base, "key", "project"))
        self.addCleanup(client.close)
        release = threading.Event()
        started = threading.Event()
        client._enqueue(lambda: (started.set(), release.wait(3.0)))
        self.assertTrue(started.wait(1.0))
        args, result = {"command": "first"}, {"exit": 0}
        try:
            client.record_tool("session", REPO, "terminal", args, result, "hosted-snapshot")
            args["command"], result["exit"] = "later", 1
        finally:
            release.set()
        self.assertTrue(client.flush(3.0))
        self.assertEqual(len(fake.requests), 1)
        payload = fake.requests[0]["body"]["payload"]
        self.assertEqual(payload["tool_input"], {"command": "first"})
        self.assertEqual(json.loads(payload["tool_response"]), {"exit": 0})

    def test_events_go_to_the_hosted_server_with_the_key(self):
        fake = FakeClaudeMem()
        self.addCleanup(fake.close)
        fake.replies["/v1/sessions/start"] = (200, {"session": {"id": "srv-1"}})
        fake.replies["/v1/context"] = (200, {"context": "#3 hosted note", "observations": []})
        config = client_module.Config("http://127.0.0.1:1", fake.base, "key-1", "proj-1", skip_tools="Todo, clarify")
        client = client_module.ClaudeMemClient(config)
        provider = claude_mem.ClaudeMemMemoryProvider(client=client)
        provider.initialize("sess-s", cwd="/work/app")
        provider.on_turn_start(1, "deploy the app")
        provider.record_tool_call("terminal", {"command": "make deploy <private>TOKEN=xyz</private>"}, "done", "sess-s")
        provider.record_tool_call("todo", {}, "skipped by CLAUDE_MEM_SKIP_TOOLS", "sess-s")
        provider.on_memory_write("add", "memory", "Deploys need VPN")
        provider.on_session_end([{"role": "user", "content": "deploy the app"},
                                 {"role": "assistant", "content": "Deployed"}])
        self.assertTrue(client.flush(5.0))
        self.assertEqual(fake.paths(), ["/v1/sessions/start", "/v1/events", "/v1/events", "/v1/memories",
                                        "/v1/events", "/v1/sessions/srv-1/end"])
        self.assertTrue(all(r["authorization"] == "Bearer key-1" for r in fake.requests))
        start, prompt, tool, note, last, _ = (r["body"] for r in fake.requests)
        self.assertEqual(start["projectId"], "proj-1")
        self.assertEqual(start["metadata"]["prompt"], "deploy the app")
        # Every prompt is its own event; it does not start a generation by itself.
        self.assertEqual(fake.requests[1]["path"], "/v1/events?generate=false")
        self.assertEqual(prompt["eventType"], "user_prompt")
        self.assertEqual(prompt["payload"]["prompt"], "deploy the app")
        self.assertEqual(tool["eventType"], "tool_use")
        self.assertEqual(tool["payload"]["tool_name"], "terminal")
        self.assertEqual(tool["payload"]["tool_input"], {"command": "make deploy "})
        self.assertEqual(note["content"], "Deploys need VPN")
        # The checkout's key labels hosted writes, so project-scoped reads find them.
        self.assertEqual(start["metadata"]["project"], "app")
        self.assertEqual(note["metadata"]["project"], "app")
        self.assertEqual(last["eventType"], "assistant_message")
        self.assertEqual(last["payload"]["last_assistant_message"], "Deployed")

        fake.requests.clear()
        notes = provider.prefetch("how do we deploy <private>password hunter2</private> the application?")
        self.assertEqual(notes, "#3 hosted note")
        self.assertEqual(fake.requests[0]["body"]["folderProjects"], ["app"])
        query = fake.requests[0]["body"]["query"]
        self.assertNotIn("hunter2", query)
        self.assertIn("deploy or application", query)
        provider.shutdown()

    def test_hosted_skip_tools_also_match_the_common_tool_names(self):
        tools = ["terminal", "read_file", "write_file", "patch", "custom_terminal"]
        for skip, dropped in (("Bash", ["terminal"]), ("Read", ["read_file"]), ("write, EDIT", ["write_file", "patch"]),
                              ("terminal", ["terminal"])):
            with self.subTest(skip=skip):
                fake = FakeClaudeMem()
                self.addCleanup(fake.close)
                client = client_module.ClaudeMemClient(
                    client_module.Config("", fake.base, "key", "project", skip_tools=skip))
                self.addCleanup(client.close)
                for tool in tools:
                    client.record_tool("session", REPO, tool, {}, "done")
                self.assertTrue(client.flush(3.0))
                self.assertEqual([r["body"]["payload"]["tool_name"] for r in fake.requests],
                                 [tool for tool in tools if tool not in dropped])

    def test_hosted_shell_commands_that_match_the_skip_pattern_are_not_sent(self):
        commands = ["ls -la", 'ls "a;b" && pwd; ls | cat', "ls && rm -rf b", "ls > out", "ls $HOME", "ls 'a & b'",
                    'ls "open', "git status", 'echo "a; ls"']
        pattern = r" ^(ls|cat|pwd)\b "
        for name, settings, kept in (
                ("whole command", {}, commands[-2:]),
                ("every segment", {"CLAUDE_MEM_SKIP_BASH_PATTERNS_MATCH_EVERY_SEGMENT": True}, commands[2:]),
                ("invalid pattern", {"CLAUDE_MEM_SKIP_BASH_PATTERNS": "("}, commands)):
            with self.subTest(name=name):
                fake = FakeClaudeMem()
                self.addCleanup(fake.close)
                directory = tempfile.mkdtemp(prefix="claude_mem-data-")
                self.addCleanup(remove_tree, directory)
                with open(os.path.join(directory, "settings.json"), "w", encoding="utf-8") as handle:
                    json.dump({"CLAUDE_MEM_SKIP_BASH_PATTERNS": pattern, **settings}, handle)
                client = client_module.ClaudeMemClient(client_module.Config.resolve({
                    "CLAUDE_MEM_DATA_DIR": directory, "CLAUDE_MEM_RUNTIME": "server", "CLAUDE_MEM_SERVER_URL": fake.base,
                    "CLAUDE_MEM_SERVER_API_KEY": "key", "CLAUDE_MEM_SERVER_PROJECT_ID": "project"}))
                self.addCleanup(client.close)
                for command in commands:
                    client.record_tool("session", REPO, "terminal", {"command": command}, "done")
                client.record_tool("session", REPO, "custom_terminal", {"command": "ls"}, "done")
                self.assertTrue(client.flush(3.0))
                self.assertEqual([r["body"]["payload"]["tool_input"]["command"] for r in fake.requests], kept + ["ls"])

    def test_no_event_and_no_session_end_when_capture_is_off(self):
        for off in ("false", False):
            with self.subTest(saved=off):
                fake = FakeClaudeMem()
                self.addCleanup(fake.close)
                fake.replies["/v1/sessions/start"] = (200, {"session": {"id": "srv-off"}})
                directory = tempfile.mkdtemp(prefix="claude_mem-data-")
                self.addCleanup(remove_tree, directory)
                with open(os.path.join(directory, "settings.json"), "w", encoding="utf-8") as handle:
                    json.dump({"CLAUDE_MEM_RUNTIME": "server", "CLAUDE_MEM_SERVER_URL": fake.base,
                               "CLAUDE_MEM_SERVER_API_KEY": "key-1", "CLAUDE_MEM_SERVER_PROJECT_ID": "proj-1",
                               "CLAUDE_MEM_OBSERVER_ENABLED": off}, handle)
                client = client_module.ClaudeMemClient(client_module.Config.resolve({"CLAUDE_MEM_DATA_DIR": directory}))
                provider = claude_mem.ClaudeMemMemoryProvider(client=client)
                self.addCleanup(provider.shutdown)
                provider.initialize("sess-off", cwd="/work/app")
                provider.on_turn_start(1, "deploy the app")
                provider.record_tool_call("terminal", {"command": "make deploy"}, "done", "sess-off")
                provider.on_memory_write("add", "memory", "Deploys need VPN")
                provider.on_session_end([{"role": "user", "content": "deploy the app"},
                                         {"role": "assistant", "content": "Deployed"}])
                self.assertTrue(client.flush(5.0))
                # A note the user saves is not capture.
                self.assertEqual(fake.paths(), ["/v1/sessions/start", "/v1/memories"])

    def test_failed_final_event_still_attempts_to_end_session(self):
        transport = mock.Mock()
        transport.server.side_effect = [client_module.RequestFailed("bad event"), b"{}"]
        client = client_module.ClaudeMemClient(client_module.Config("", "https://server", "key", "id"), transport)
        self.addCleanup(client.close)
        session = client_module.Session("s")
        session.anchored = True
        session.server_session_id = "known/id"
        client._finish(session, REPO, "last message")
        self.assertEqual([call.args[1] for call in transport.server.call_args_list],
                         ["/v1/events", "/v1/sessions/known%2Fid/end"])

    def test_a_private_last_turn_still_ends_the_server_session(self):
        fake = FakeClaudeMem()
        self.addCleanup(fake.close)
        fake.replies["/v1/sessions/start"] = (200, {"session": {"id": "srv-2"}})
        config = client_module.Config("http://127.0.0.1:1", fake.base, "key-1", "proj-1")
        client = client_module.ClaudeMemClient(config)
        provider = claude_mem.ClaudeMemMemoryProvider(client=client)
        self.addCleanup(provider.shutdown)
        provider.initialize("sess-p", cwd="/work/app")
        provider.on_turn_start(1, "deploy the app")
        provider.on_turn_start(2, "<private>use password hunter2</private>")
        provider.on_session_end([{"role": "assistant", "content": "Logged in with hunter2"}])
        self.assertTrue(client.flush(5.0))
        # The private turn's assistant message is dropped, but the session the
        # public turn opened is still ended on the server.
        self.assertEqual(fake.paths(), ["/v1/sessions/start", "/v1/events",
                                        "/v1/sessions/srv-2/end"])
        self.assertNotIn("hunter2", json.dumps([r["body"] for r in fake.requests]))


class UnansweredPromptTest(unittest.TestCase):
    """A session that ends while its newest prompt still waits for a reply."""

    SECRET = "<private>what do I earn</private>"
    BEFORE = [{"role": "user", "content": "Fix the parser"}, {"role": "assistant", "content": "Parser fixed"},
              {"role": "user", "content": SECRET}, {"role": "assistant", "content": "You earn 5000"}]
    NEWEST = {"role": "user", "content": "Rename the module"}

    def replies_sent(self, server, end, private_user=SECRET, late_sync=False):
        fake = FakeClaudeMem()
        self.addCleanup(fake.close)
        fake.replies["/v1/sessions/start"] = (200, {"session": {"id": "srv-1"}})
        config = client_module.Config("", fake.base, "key", "project") if server else client_module.Config(fake.base)
        client = client_module.ClaudeMemClient(config)
        provider = claude_mem.ClaudeMemMemoryProvider(client=client)
        self.addCleanup(provider.shutdown)
        provider.initialize("sess-1", cwd="/work/app")
        provider.on_turn_start(1, "Fix the parser")
        provider.sync_turn("Fix the parser", "Parser fixed", session_id="sess-1")
        provider.on_turn_start(2, self.SECRET)
        if not late_sync:
            provider.sync_turn(private_user, "You earn 5000", session_id="sess-1")
        provider.on_turn_start(3, "Rename the module")
        if late_sync:
            provider.sync_turn(private_user, "You earn 5000", session_id="sess-1")
        end(provider)
        self.assertTrue(client.flush(5.0))
        self.assertNotIn("5000", json.dumps([r["body"] for r in fake.requests]))
        bodies = [r["body"].get("payload") or r["body"] for r in fake.requests]
        return [body["last_assistant_message"] for body in bodies if "last_assistant_message" in body]

    def test_the_last_public_reply_is_sent_and_never_a_private_one(self):
        def compact(provider):
            # Hermes compacts in place: the session ends and goes on under the same id.
            provider.on_session_end([*self.BEFORE, self.NEWEST])
            provider.on_session_switch("sess-1", parent_session_id="sess-1", reason="compression")

        nudged = [*self.BEFORE[:3], {"role": "user", "content": "[System: keep going]"}, self.BEFORE[3]]
        for server in (False, True):
            for label, end in (
                ("close", lambda p: p.on_session_end([*self.BEFORE, self.NEWEST])),
                # The TUI hands over the list as it was before the turn began.
                ("close with an older list", lambda p: p.on_session_end(self.BEFORE)),
                ("close with an older list that has a nudge", lambda p: p.on_session_end(nudged)),
                ("switch", lambda p: p.on_session_switch("sess-2")),
                ("compact", compact),
            ):
                with self.subTest(server=server, end=label):
                    self.assertEqual(self.replies_sent(server, end), ["Parser fixed"])

    def test_a_private_reply_is_known_by_its_own_prompt(self):
        def close(provider):
            provider.on_session_end([])

        # Hermes syncs on a background thread, and marks attachments in the prompt.
        self.assertEqual(self.replies_sent(False, close, late_sync=True), ["Parser fixed"])
        self.assertEqual(self.replies_sent(False, close, private_user="[1 image] " + self.SECRET), ["Parser fixed"])

    def test_text_of_the_unfinished_turn_is_still_used(self):
        messages = [*self.BEFORE, self.NEWEST, {"role": "assistant", "content": "Renaming it now"}]
        self.assertEqual(self.replies_sent(False, lambda p: p.on_session_end(messages)), ["Renaming it now"])


class ManifestTests(unittest.TestCase):
    def test_catalog_validation_can_see_the_registered_hook(self):
        # Hermes catalog validation reads provides_hooks. The older hooks key is
        # not enough: a pin that only lists hooks fails admission.
        manifest = os.path.join(REPO, "hermes", "claude-mem", "plugin.yaml")
        with open(manifest, encoding="utf-8") as handle:
            text = handle.read()
        self.assertIn("provides_hooks:\n  - post_tool_call", text)
        readme = os.path.join(REPO, "hermes", "claude-mem", "README.md")
        with open(readme, encoding="utf-8") as handle:
            disclosure = handle.read()
        self.assertIn("settings.json", disclosure)
        self.assertIn("git rev-parse", disclosure)
        self.assertIn("not set `memory.provider`", disclosure)


if __name__ == "__main__":
    unittest.main()
