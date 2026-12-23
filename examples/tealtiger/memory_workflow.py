"""Check an existing project note and an optional new handoff with TealTiger."""

import argparse
import asyncio
import hashlib
import json
import os
import re
import sys

import httpx
from tealtiger.guardrails import PIIDetectionGuardrail


class WorkflowError(ValueError):
    """A diagnostic safe to display without worker or SDK payloads."""


async def check(guard, text):
    if not isinstance(text, str) or not text.strip() or len(text) > 4096:
        raise WorkflowError("Expected a note of 1–4096 characters")
    result = await guard.evaluate(text)
    if not result.passed or result.action != "allow":
        raise WorkflowError("TealTiger blocked the note")


async def handoff(client, project, observation_id, note=None):
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]*", project) or observation_id <= 0:
        raise WorkflowError("Expected a project name and positive observation ID")

    guard = PIIDetectionGuardrail({"action": "block"})
    if note is not None:
        await check(guard, note)

    response = await client.post(
        "/api/observations/batch",
        json={
            "project": project,
            "projects": [project],
            "ids": [observation_id],
        },
    )
    rows = response.raise_for_status().json()
    if not isinstance(rows, list) or len(rows) != 1 or not isinstance(rows[0], dict):
        raise WorkflowError("Expected one observation")
    row = rows[0]
    if (
        type(row.get("id")) is not int
        or row.get("project") != project
        or row.get("id") != observation_id
    ):
        raise WorkflowError("Observation or project mismatch")
    await check(guard, row.get("narrative"))
    output = {"observation": row["narrative"]}
    if note is None:
        return output

    # A repeat of the same handoff for this observation reuses the worker receipt.
    identity = json.dumps(["tealtiger", project, observation_id, note]).encode()
    response = await client.post(
        "/api/memory/save",
        json={
            "project": project,
            "title": f"Reviewed handoff for #{observation_id}",
            "text": note,
            "metadata": {
                "platformSource": "tealtiger",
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
        raise WorkflowError("Worker did not confirm the save")
    return {**output, "saved_id": receipt["id"]}


async def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("project")
    parser.add_argument("observation_id", type=int)
    parser.add_argument("--save", action="store_true", help="read one handoff from stdin")
    args = parser.parse_args()
    port = int(os.getenv("CLAUDE_MEM_WORKER_PORT") or "0")
    if not 1 <= port <= 65535:
        parser.error("Invalid worker port")
    token = os.getenv("CLAUDE_MEM_LOCAL_API_TOKEN")
    headers = {"X-Claude-Mem-Token": token} if token else {}
    note = input().strip() if args.save else None
    async with httpx.AsyncClient(
        base_url=f"http://127.0.0.1:{port}", headers=headers, trust_env=False, timeout=5
    ) as client:
        async with asyncio.timeout(15):
            print(json.dumps(await handoff(client, args.project, args.observation_id, note)))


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
        sys.exit("Handoff stopped. Check the worker, project, observation ID and PII policy.")
