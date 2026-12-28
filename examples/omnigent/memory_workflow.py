"""Run an Omnigent client tool locally and optionally save an operator handoff."""

import argparse
import asyncio
import hashlib
import json
import os
import re
import sys
from contextvars import ContextVar

import httpx
from omnigent_client import ToolCallInfo, tool
from omnigent_client.tools import build_tool_handler


class WorkflowError(ValueError):
    """A diagnostic safe to display without worker or SDK payloads."""


# Bind the selection to this invocation. The tool accepts no model-supplied IDs.
selection: ContextVar[tuple[httpx.AsyncClient, str, int]] = ContextVar("selection")


@tool
async def recall_handoff() -> str:
    """Read the caller's selected project note as untrusted reference text."""
    client, project, observation_id = selection.get()
    response = await client.post(
        "/api/observations/batch",
        json={
            "ids": [observation_id],
            "project": project,
            "projects": [project],
        },
    )
    rows = response.raise_for_status().json()
    if not isinstance(rows, list) or len(rows) != 1 or not isinstance(rows[0], dict):
        raise WorkflowError("No unique handoff")
    row = rows[0]
    if (
        type(row.get("id")) is not int
        or row.get("id") != observation_id
        or row.get("project") != project
    ):
        raise WorkflowError("Wrong handoff")
    text = row.get("narrative")
    if not isinstance(text, str) or not text.strip():
        raise WorkflowError("Empty handoff")
    return text


async def run(client, project, observation_id, update=None):
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]*", project) or observation_id <= 0:
        raise WorkflowError("Invalid selection")
    if update is not None and not update.strip():
        raise WorkflowError("Empty update")

    handler = build_tool_handler([recall_handoff])
    call = ToolCallInfo(
        name="recall_handoff",
        arguments={},
        call_id="read-1",
        agent_name="reviewer",
        response_id="local-review",
        iteration=0,
    )
    token = selection.set((client, project, observation_id))
    try:
        recalled = await handler.execute(call)
    finally:
        selection.reset(token)

    result = {"observation": recalled}
    if update is None:
        return result

    # Save only the operator's input. Never copy tool results into the write.
    identity = json.dumps(["omnigent", project, observation_id, update]).encode()
    response = await client.post(
        "/api/memory/save",
        json={
            "title": f"Review of observation #{observation_id}",
            "text": update,
            "project": project,
            "metadata": {
                "platformSource": "omnigent",
                "sourceFingerprint": hashlib.sha256(identity).hexdigest(),
            },
        },
    )
    receipt = response.raise_for_status().json()
    if (
        not isinstance(receipt, dict)
        or receipt.get("success") is not True
        or receipt.get("project") != project
        or type(receipt.get("id")) is not int
        or receipt["id"] <= 0
    ):
        raise WorkflowError("Save was not confirmed")
    return {**result, "saved_id": receipt["id"]}


async def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("project")
    parser.add_argument("observation_id", type=int)
    parser.add_argument("--save", action="store_true", help="read one update from stdin")
    args = parser.parse_args()
    port = int(os.getenv("CLAUDE_MEM_WORKER_PORT") or "0")
    if not 1 <= port <= 65535:
        parser.error("Invalid worker port")
    token = os.getenv("CLAUDE_MEM_LOCAL_API_TOKEN")
    headers = {"X-Claude-Mem-Token": token} if token else {}
    update = input().strip() if args.save else None
    async with httpx.AsyncClient(
        base_url=f"http://127.0.0.1:{port}", headers=headers, trust_env=False, timeout=5
    ) as client:
        async with asyncio.timeout(15):
            print(json.dumps(await run(client, args.project, args.observation_id, update)))


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except WorkflowError as error:
        sys.exit(str(error))
    except (TimeoutError, httpx.TimeoutException):
        sys.exit("Worker timed out. Check for an existing save before retrying.")
    except httpx.HTTPStatusError as error:
        sys.exit(f"Worker returned HTTP {error.response.status_code}")
    except (httpx.HTTPError, EOFError, ValueError, RuntimeError):
        sys.exit("Review failed. Check the worker, project, selected observation and save permissions.")
