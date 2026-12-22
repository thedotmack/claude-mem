"""Explicitly save a checklist and recall it in a fresh Composio session."""

import argparse
import asyncio
import hashlib
import json
import os
from pathlib import Path
import re
import sys

from composio import AsyncComposio
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client
from pydantic import BaseModel, ConfigDict, Field


TITLE = "Composio release checklist"
NOTE = "Run the smoke tests before publishing the demo release."


class SaveInput(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    title: str = Field(min_length=1, max_length=200)
    text: str = Field(min_length=1, max_length=2000)


class RecallInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    observation_id: int = Field(gt=0)


class MemoryError(Exception):
    pass


async def call_memory(memory, name, arguments):
    try:
        async with asyncio.timeout(10):
            result = await memory.call_tool(name, arguments)
    except Exception:
        raise MemoryError("The Claude-Mem worker did not confirm the operation.") from None
    text = "\n".join(block.text for block in result.content if block.type == "text")
    if result.is_error or not text.strip():
        raise MemoryError("The Claude-Mem worker did not confirm the operation.")
    return text


def memory_tools(composio, memory, project, user_id):
    loop = asyncio.get_running_loop()

    def call(name, arguments):
        # The SDK runs synchronous local handlers off the event loop. Keep the
        # MCP request on the loop that owns the open stdio session.
        future = asyncio.run_coroutine_threadsafe(call_memory(memory, name, arguments), loop)
        try:
            return future.result(timeout=11)
        finally:
            future.cancel()

    @composio.experimental.tool()
    def save_project_note(input: SaveInput, ctx):
        """Explicitly save one durable note in the configured project."""
        if ctx.user_id != user_id:
            raise MemoryError("Choose the configured Composio user.")
        fingerprint = hashlib.sha256(json.dumps(
            ["composio-example-v1", project, input.title, input.text], ensure_ascii=False,
        ).encode()).hexdigest()
        saved = call("save_memory", {
            "project": project, "title": input.title, "text": input.text,
            "metadata": {"integration": "composio", "platformSource": "composio",
                         "sourceFingerprint": fingerprint},
        })
        match = re.search(r"(?:Saved memory #|Memory already saved as #)(\d+)", saved)
        if not match:
            raise MemoryError("The worker did not return a saved observation ID.")
        return {"observation_id": int(match[1])}

    @composio.experimental.tool()
    def recall_project_note(input: RecallInput, ctx):
        """Read a known observation from the configured project."""
        if ctx.user_id != user_id:
            raise MemoryError("Choose the configured Composio user.")
        detail = call("get_observations", {
            "ids": [input.observation_id], "project": project,
            "projects": json.dumps([project], ensure_ascii=False),
        })
        if not re.search(rf"^#{input.observation_id}\s+—", detail, re.MULTILINE):
            raise MemoryError("The observation was not returned for this project.")
        return {"observation_id": input.observation_id, "detail": detail}

    return save_project_note, recall_project_note


async def execute(session, slug, arguments):
    if not any(tool.slug == slug for tool in session.local_tools()):
        raise MemoryError("Composio did not register the tool for local execution.")
    result = await session.execute(slug, arguments=arguments)
    if result.result_type != "completed" or result.error or not isinstance(result.data, dict):
        raise MemoryError("The Composio local tool did not complete.")
    return result.data


async def demonstrate(composio, memory, project, user_id):
    save, recall = memory_tools(composio, memory, project, user_id)
    first = await composio.create(user_id=user_id, experimental={"local_tools": [save]})
    saved = await execute(first, "LOCAL_SAVE_PROJECT_NOTE", {"title": TITLE, "text": NOTE})
    second = await composio.create(user_id=user_id, experimental={"local_tools": [recall]})
    observation_id = saved["observation_id"]
    result = await execute(second, "LOCAL_RECALL_PROJECT_NOTE", {"observation_id": observation_id})
    if first.session_id == second.session_id or NOTE not in result.get("detail", ""):
        raise MemoryError("The saved checklist was not recalled in a fresh session.")
    return {"project": project, "observation_id": observation_id, "recalled": True}


async def run(composio, server, project, user_id):
    # Worker settings are inherited selectively. The Composio key is used only
    # by this process and never forwarded to the MCP server.
    worker_keys = ("CLAUDE_MEM_DATA_DIR", "CLAUDE_MEM_WORKER_PORT", "CLAUDE_MEM_WORKER_HOST",
                   "CLAUDE_MEM_MODES_DIR", "CLAUDE_CONFIG_DIR", "DO_NOT_TRACK")
    env = {key: os.environ[key] for key in worker_keys if key in os.environ}
    env.update(CLAUDE_MEM_RUNTIME="worker", CLAUDE_MEM_WORKER_AUTOSTART="false")
    params = StdioServerParameters(command="node", args=[str(server)], env=env)
    async with asyncio.timeout(60):
        async with stdio_client(params) as (reader, writer), ClientSession(reader, writer) as memory:
            await memory.initialize()
            return await demonstrate(composio, memory, project, user_id)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mcp-server", required=True, type=Path)
    parser.add_argument("--project", required=True)
    parser.add_argument("--user-id", default="claude-mem-demo", help="An opaque Composio user identifier")
    args = parser.parse_args()
    if not args.mcp_server.is_file() or not args.project.strip() or not args.user_id.strip():
        parser.error("Supply an existing MCP server file and nonempty project and user identifiers.")
    if not os.environ.get("COMPOSIO_API_KEY"):
        parser.error("Set COMPOSIO_API_KEY for the Composio project used to create the two sessions.")

    async def workflow():
        async with AsyncComposio() as composio:
            return await run(composio, args.mcp_server.resolve(), args.project, args.user_id)

    try:
        result = asyncio.run(workflow())
    except (Exception, KeyboardInterrupt):
        print("The workflow did not complete. Check the Composio account and run `npx claude-mem doctor`. "
              "A save may already exist if the failure occurred during recall.", file=sys.stderr)
        return 1
    print(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
