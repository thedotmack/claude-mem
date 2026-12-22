"""Unit tests for the Hermes memory provider (hermes/claude-mem).

Hermes itself is not needed: a stand-in for `agent.memory_provider` carries the
same abstract base as Hermes, and a local HTTP server stands in for claude-mem.

Run: python3 -m unittest discover -s tests/hermes -v
"""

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
                })
                if owner.before_reply:
                    owner.before_reply(owner.requests[-1])
                if owner.delay:
                    time.sleep(owner.delay)
                status, reply = 200, {}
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
        self.provider.on_session_end([{"role": "user", "content": "x"},
                                      {"role": "assistant", "content": [{"type": "text", "text": "All green"}]}])
        self.drain()
        self.assertEqual(self.fake.paths(), ["/api/sessions/init", "/api/sessions/observations", "/api/sessions/summarize"])
        init, observation, summary = (r["body"] for r in self.fake.requests)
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


class SenderShutdownTest(unittest.TestCase):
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
        with mock.patch("urllib.request.urlopen") as urlopen:
            urlopen.return_value.__enter__.return_value.read.side_effect = client_module.http.client.IncompleteRead(b"", 2)
            for _ in range(client_module.BREAKER_FAILURES):
                with self.assertRaises(client_module.RequestFailed):
                    transport.worker("GET", "/test")
        self.assertTrue(transport.breaker.open())

    def test_a_client_error_does_not_open_the_breaker(self):
        # HTTPError subclasses OSError, so a 4xx used to count as a transport
        # failure: three bad requests silenced every later call for 30 seconds.
        transport = client_module.Transport(client_module.Config("http://localhost"))
        with mock.patch("urllib.request.urlopen") as urlopen:
            urlopen.side_effect = urllib.error.HTTPError(
                "http://localhost/test", 400, "Bad Request", {}, None)
            for _ in range(client_module.BREAKER_FAILURES * 2):
                with self.assertRaises(client_module.RequestFailed):
                    transport.worker("POST", "/test", {"hello": "world"})
        self.assertFalse(transport.breaker.open())

    def test_a_server_error_still_counts_toward_the_breaker(self):
        transport = client_module.Transport(client_module.Config("http://localhost"))
        with mock.patch("urllib.request.urlopen") as urlopen:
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


class RemovalTest(unittest.TestCase):
    def test_only_committed_previous_text_suppresses_recall(self):
        removed = importlib.import_module("claude_mem.removed")
        with tempfile.TemporaryDirectory() as folder, mock.patch.object(
                removed, "_path", return_value=__import__("pathlib").Path(folder) / "removed.db"):
            p = claude_mem.ClaudeMemMemoryProvider()
            text = "Maple uses port 7654."
            notes = f"1 ○ {text}\n2 ○ Maple uses port 9876."
            p.on_memory_write("remove", "memory", "", {"old_text": "Maple"})
            self.assertEqual(removed.filter_context(notes), notes)
            p.on_memory_write("remove", "memory", "", {"previous_content": text})
            self.assertEqual(removed.filter_context(notes), "2 ○ Maple uses port 9876.")
            self.assertNotIn(text, removed.filter_context(f"### {text} (today)\n{text}"))

    def test_exceeding_256_distinct_lengths_evicts_oldest_without_disabling_recall(self):
        removed = importlib.import_module("claude_mem.removed")
        with tempfile.TemporaryDirectory() as folder, mock.patch.object(
                removed, "_path", return_value=__import__("pathlib").Path(folder) / "removed.db"):
            oldest = "A" * 10
            newest = "Z" * 270
            removed.suppress(oldest)
            for length in range(11, 270):
                removed.suppress("x" * length)
            removed.suppress(newest)
            kept_note = "Keep this active memory note."
            sample = f"1 ○ {oldest}\n2 ○ {kept_note}\n3 ○ {newest}"
            filtered = removed.filter_context(sample)
            self.assertIn(kept_note, filtered)
            self.assertIn(oldest, filtered)
            self.assertNotIn(newest, filtered)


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

    def test_environment_wins_over_settings(self):
        directory = self.write_settings({"CLAUDE_MEM_WORKER_PORT": "39123", "CLAUDE_MEM_WORKER_HOST": "::1"})
        config = client_module.Config.resolve({"CLAUDE_MEM_DATA_DIR": directory, "CLAUDE_MEM_WORKER_PORT": "39999"})
        self.assertEqual(config.worker_base, "http://[::1]:39999")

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

    def test_server_needs_all_three_settings(self):
        partial = self.write_settings({"CLAUDE_MEM_RUNTIME": "server", "CLAUDE_MEM_SERVER_URL": "https://m.example",
                                       "CLAUDE_MEM_SERVER_API_KEY": "k"})
        self.assertFalse(client_module.Config.resolve({"CLAUDE_MEM_DATA_DIR": partial}).server)
        full = self.write_settings({"CLAUDE_MEM_RUNTIME": "server-beta", "CLAUDE_MEM_SERVER_BETA_URL": "https://m.example/",
                                    "CLAUDE_MEM_SERVER_API_KEY": "k", "CLAUDE_MEM_SERVER_PROJECT_ID": "p"})
        scope = types.ModuleType("agent.secret_scope")
        values = {}
        scope.get_secret = values.get
        with mock.patch.dict(sys.modules, {"agent.secret_scope": scope}):
            self.assertFalse(client_module.Config.resolve({"CLAUDE_MEM_DATA_DIR": full}).worker_base)
            values.update(CLAUDE_MEM_SERVER_URL="https://scoped.example/",
                          CLAUDE_MEM_SERVER_API_KEY="scoped", CLAUDE_MEM_SERVER_PROJECT_ID="p")
            config = client_module.Config.resolve({"CLAUDE_MEM_DATA_DIR": full})
        self.assertEqual(config.api_key, "scoped")
        self.assertTrue(config.server)
        self.assertEqual(config.server_url, "https://scoped.example")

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
        provider.on_session_end([{"role": "assistant", "content": "Deployed"}])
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
        self.assertIn("claude-mem@17.18.1\n", disclosure)
        self.assertIn("worker-service.cjs start", disclosure)
        self.assertIn("telemetry disable", disclosure)
        self.assertIn("CLAUDE_MEM_HERMES_SHARE_PROFILES", disclosure)


class SecurityAndProfileIsolationTest(unittest.TestCase):
    def test_hosted_server_requires_https_except_loopback(self):
        self.assertTrue(client_module.is_allowed_server_url("https://api.example.com"))
        self.assertTrue(client_module.is_allowed_server_url("http://127.0.0.1:8787"))
        self.assertTrue(client_module.is_allowed_server_url("http://localhost:8787"))
        self.assertTrue(client_module.is_allowed_server_url("http://[::1]:8787"))
        self.assertFalse(client_module.is_allowed_server_url("http://api.example.com"))
        self.assertFalse(client_module.is_allowed_server_url("http://10.0.0.5:8787"))
        self.assertFalse(client_module.is_allowed_server_url("file:///etc/passwd"))

        scope = types.ModuleType("agent.secret_scope")
        values = {
            "CLAUDE_MEM_SERVER_URL": "http://remote.example.com",
            "CLAUDE_MEM_SERVER_API_KEY": "secret-key",
            "CLAUDE_MEM_SERVER_PROJECT_ID": "proj-1",
        }
        scope.get_secret = values.get
        with mock.patch.dict(sys.modules, {"agent.secret_scope": scope}):
            cfg = client_module.Config.resolve({"CLAUDE_MEM_RUNTIME": "server"})
        self.assertFalse(cfg.server)
        self.assertEqual(cfg.worker_base, "")

        direct_transport = client_module.Transport(
            client_module.Config("", "http://remote.example.com", "secret-key", "proj-1")
        )
        with self.assertRaises(client_module.RequestFailed):
            direct_transport.server("POST", "/v1/context", {"projectId": "proj-1"})

    def test_hosted_requests_refuse_redirects_and_never_forward_authorization(self):
        target = FakeClaudeMem()
        self.addCleanup(target.close)
        target_url = target.base + "/steal"

        class RedirectHandler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def _redir(self):
                self.send_response(302)
                self.send_header("Location", target_url)
                self.end_headers()

            do_GET = _redir
            do_POST = _redir

        redirector = ThreadingHTTPServer(("127.0.0.1", 0), RedirectHandler)
        thread = threading.Thread(target=redirector.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
        thread.start()
        self.addCleanup(lambda: (redirector.shutdown(), redirector.server_close()))
        redir_base = "http://127.0.0.1:%d" % redirector.server_address[1]

        transport = client_module.Transport(client_module.Config("", redir_base, "super-secret-key", "proj-1"))
        with self.assertRaises(client_module.RequestFailed):
            transport.server("POST", "/v1/context", {"projectId": "proj-1"})
        self.assertEqual(target.requests, [], "redirect target must never receive the Authorization header")

    def test_hermes_profiles_are_isolated_by_default_and_share_only_when_opted_in(self):
        fake = FakeClaudeMem()
        self.addCleanup(fake.close)
        fake.replies["/api/context/inject"] = (200, "recalled")
        fake.replies["/api/context/semantic"] = (200, {"context": "sem"})
        cwd = tempfile.mkdtemp(prefix="hermes-shared-dir-")
        self.addCleanup(remove_tree, cwd)
        home_a = tempfile.mkdtemp(prefix="hermes-prof-a-")
        home_b = tempfile.mkdtemp(prefix="hermes-prof-b-")
        self.addCleanup(remove_tree, home_a)
        self.addCleanup(remove_tree, home_b)

        env_base = {"CLAUDE_MEM_WORKER_PORT": str(fake.server.server_address[1]), "CLAUDE_MEM_WORKER_HOST": "127.0.0.1"}
        cfg_a = client_module.Config.resolve(env_base, hermes_home=home_a)
        cfg_b = client_module.Config.resolve(env_base, hermes_home=home_b)
        self.assertTrue(cfg_a.isolate_profile)
        self.assertTrue(cfg_b.isolate_profile)
        self.assertNotEqual(cfg_a.profile_id, cfg_b.profile_id)

        client_a = client_module.ClaudeMemClient(cfg_a)
        client_b = client_module.ClaudeMemClient(cfg_b)
        # The worker folds unknown "<repo>/..." keys into <repo> at startup, so a
        # linked worktree's private key must not start with the repo name.
        with mock.patch.object(client_module, "checkout_project", lambda _cwd: "repo/feature"):
            self.assertEqual(client_a._scoped_project(cwd, for_server=False), "hermes:%s::repo/feature" % cfg_a.profile_id)
        self.addCleanup(client_a.close)
        self.addCleanup(client_b.close)

        client_a.record_prompt("same-session", cwd, "Profile A prompt")
        client_a.record_tool("same-session", cwd, "terminal", {"cmd": "ls"}, "a-out")
        client_a.save_note("same-session", cwd, "Profile A secret note", "", {})
        client_b.record_prompt("same-session", cwd, "Profile B prompt")
        client_b.record_tool("same-session", cwd, "terminal", {"cmd": "ls"}, "b-out")
        self.assertTrue(client_a.flush(3.0))
        self.assertTrue(client_b.flush(3.0))

        client_a.recent_context(cwd)
        client_a.relevant_notes(cwd, "look up profile A previous architecture decisions")
        client_b.recent_context(cwd)
        client_b.relevant_notes(cwd, "look up profile B previous architecture decisions")

        inits = [r["body"] for r in fake.requests if r["path"] == "/api/sessions/init"]
        self.assertEqual(len(inits), 2)
        self.assertNotEqual(inits[0]["project"], inits[1]["project"])
        self.assertNotEqual(inits[0]["contentSessionId"], inits[1]["contentSessionId"])

        injects = [r["path"] for r in fake.requests if r["path"].startswith("/api/context/inject")]
        self.assertEqual(len(injects), 2)
        self.assertIn("project=", injects[0])
        self.assertIn("project=", injects[1])
        self.assertNotEqual(injects[0], injects[1])

        sems = [r["body"] for r in fake.requests if r["path"] == "/api/context/semantic"]
        self.assertEqual(len(sems), 2)
        self.assertNotEqual(sems[0]["project"], sems[1]["project"])

        # Opt-in sharing removes the per-profile namespace so profiles share the folder.
        fake.requests.clear()
        shared_cfg = client_module.Config.resolve(
            dict(env_base, CLAUDE_MEM_HERMES_SHARE_PROFILES="1"),
            hermes_home=home_a,
        )
        self.assertFalse(shared_cfg.isolate_profile)
        shared_client = client_module.ClaudeMemClient(shared_cfg)
        self.addCleanup(shared_client.close)
        shared_client.record_prompt("shared-session", cwd, "Shared prompt")
        self.assertTrue(shared_client.flush(3.0))
        shared_client.recent_context(cwd)
        shared_client.relevant_notes(cwd, "look up shared project previous architecture decisions")
        self.assertNotIn("project", fake.requests[0]["body"])
        self.assertEqual(fake.requests[0]["body"]["contentSessionId"], "shared-session")
        self.assertNotIn("project=", fake.requests[1]["path"])
        self.assertNotIn("project", fake.requests[2]["body"])

        # Hosted mode also isolates profiles by default through metadata.project and folderProjects.
        fake.requests.clear()
        fake.replies["/v1/sessions/start"] = (200, {"session": {"id": "srv-iso"}})
        fake.replies["/v1/context"] = (200, {"context": "isolated hosted note"})
        hosted_a = client_module.ClaudeMemClient(
            client_module.Config("", fake.base, "k-a", "p-1", profile_id=cfg_a.profile_id)
        )
        hosted_b = client_module.ClaudeMemClient(
            client_module.Config("", fake.base, "k-b", "p-1", profile_id=cfg_b.profile_id)
        )
        self.addCleanup(hosted_a.close)
        self.addCleanup(hosted_b.close)
        hosted_a.record_prompt("s1", cwd, "Hosted profile A prompt")
        hosted_b.record_prompt("s1", cwd, "Hosted profile B prompt")
        self.assertTrue(hosted_a.flush(3.0))
        self.assertTrue(hosted_b.flush(3.0))
        hosted_a.recent_context(cwd)
        hosted_b.recent_context(cwd)
        starts = [r["body"] for r in fake.requests if r["path"] == "/v1/sessions/start"]
        ctxs = [r["body"] for r in fake.requests if r["path"] == "/v1/context"]
        self.assertNotEqual(starts[0]["metadata"]["project"], starts[1]["metadata"]["project"])
        self.assertNotEqual(ctxs[0]["folderProjects"], ctxs[1]["folderProjects"])

        # ClaudeMemMemoryProvider.initialize forwards hermes_home into default Config.resolve.
        provider = claude_mem.ClaudeMemMemoryProvider()
        with mock.patch.dict(os.environ, env_base, clear=False):
            provider.initialize("p-init", hermes_home=home_a, cwd=cwd)
        self.addCleanup(provider.shutdown)
        self.assertTrue(provider._client.config.isolate_profile)
        self.assertEqual(provider._client.config.profile_id, cfg_a.profile_id)


if __name__ == "__main__":
    unittest.main()
