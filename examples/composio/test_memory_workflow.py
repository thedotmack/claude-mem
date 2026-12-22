import json
import unittest

import httpx
from composio import AsyncComposio
from mcp.types import CallToolResult, TextContent

from memory_workflow import NOTE, MemoryError, demonstrate, execute, memory_tools


class SessionAPI:
    """Stand in for the Composio cloud; the actual SDK executes tools locally."""

    def __init__(self):
        self.requests = []
        self.register_tools = True

    def create(self, request):
        self.requests.append(request)
        if request.method != "POST" or not request.url.path.endswith("/session"):
            raise AssertionError("Local note execution must not make a second API call.")
        payload = json.loads(request.content)
        if NOTE in request.content.decode() or "private, project" in request.content.decode():
            raise AssertionError("Local note contents or project were sent to Composio.")
        tools = payload["experimental"]["custom_tools"] if self.register_tools else []
        return httpx.Response(200, json={
            "session_id": f"session-{len(self.requests)}", "config_version": 1,
            "config": {"execute": {}, "preload": {"tools": []}, "search": {}},
            "mcp": {"type": "http", "url": "https://backend.composio.dev/mcp"}, "tool_router_tools": [],
            "experimental": {"custom_tools": [
                {**tool, "original_slug": tool["slug"], "slug": "LOCAL_" + tool["slug"]} for tool in tools
            ]},
        })


class MemoryFixture:
    def __init__(self):
        self.notes = {}
        self.calls = []
        self.available = True

    async def call_tool(self, name, arguments):
        self.calls.append((name, arguments))
        if not self.available:
            return CallToolResult(is_error=True, content=[TextContent(type="text", text="Worker unavailable")])
        if name == "save_memory":
            fingerprint = arguments["metadata"]["sourceFingerprint"]
            if fingerprint in self.notes:
                message = f"Memory already saved as #{self.notes[fingerprint][0]}"
            else:
                identifier = len(self.notes) + 1
                self.notes[fingerprint] = (identifier, arguments["project"], arguments["text"])
                message = f"Saved memory #{identifier}"
        elif name == "get_observations":
            projects = json.loads(arguments["projects"])
            message = "\n".join(f"#{identifier} — {note}" for identifier, project, note in self.notes.values()
                                if identifier in arguments["ids"] and project in projects) or "No observations found"
        else:
            raise AssertionError(f"Unexpected local tool {name}")
        return CallToolResult(content=[TextContent(type="text", text=message)])


class WorkflowTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.api = SessionAPI()
        self.memory = MemoryFixture()
        self.client = await self.enterAsyncContext(AsyncComposio(
            api_key="offline-test-key", http_client=httpx.AsyncClient(transport=httpx.MockTransport(self.api.create)),
        ))

    async def test_repeat_save_and_project_isolation(self):
        project = "private, project"
        first = await demonstrate(self.client, self.memory, project, "demo-user")
        repeated = await demonstrate(self.client, self.memory, project, "demo-user")
        self.assertEqual(first, repeated)
        self.assertEqual(len(self.memory.notes), 1)
        self.assertEqual(len(self.api.requests), 4)

        _, recall = memory_tools(self.client, self.memory, "another project", "demo-user")
        session = await self.client.create(user_id="demo-user", experimental={"local_tools": [recall]})
        with self.assertRaises(MemoryError):
            await execute(session, "LOCAL_RECALL_PROJECT_NOTE", {"observation_id": first["observation_id"]})
        self.assertEqual(json.loads(self.memory.calls[-1][1]["projects"]), ["another project"])

    async def test_worker_failure_does_not_retry_or_report_success(self):
        self.memory.available = False
        with self.assertRaises(MemoryError):
            await demonstrate(self.client, self.memory, "demo", "demo-user")
        self.assertEqual([name for name, _ in self.memory.calls], ["save_memory"])
        self.assertEqual(len(self.api.requests), 1)

    async def test_missing_local_registration_does_not_send_note_to_cloud(self):
        self.api.register_tools = False
        with self.assertRaises(MemoryError):
            await demonstrate(self.client, self.memory, "demo", "demo-user")
        self.assertEqual(self.memory.calls, [])
        self.assertEqual(len(self.api.requests), 1)
