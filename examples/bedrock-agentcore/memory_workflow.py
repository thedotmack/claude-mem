"""Review a rollout plan through a local Bedrock AgentCore invocation."""

import argparse
import asyncio
import hashlib
import json
import os
import re
import sys

import httpx
from bedrock_agentcore.runtime import BedrockAgentCoreApp
from starlette.responses import JSONResponse


def create_app(worker: httpx.AsyncClient, project: str, observation_id: int) -> BedrockAgentCoreApp:
    """Bind one operator-selected observation to a single-user runtime."""
    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]*", project) or observation_id <= 0:
        raise ValueError("Expected a simple project name and positive observation ID")

    app = BedrockAgentCoreApp()

    @app.entrypoint
    async def review(payload):
        if not isinstance(payload, dict) or payload.keys() - {"result", "run_id"}:
            return JSONResponse({"error": "Unexpected invocation fields"}, status_code=400)
        if payload and (
            payload.get("result") not in ("passed", "failed")
            or not isinstance(payload.get("run_id"), str)
            or not re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", payload["run_id"])
        ):
            return JSONResponse({"error": "Expected a run ID and a result"}, status_code=400)

        try:
            async with asyncio.timeout(15):
                return await review_plan(worker, project, observation_id, payload)
        except (httpx.TimeoutException, TimeoutError):
            return JSONResponse(
                {"error": "Worker timed out. Check for an existing receipt."}, status_code=504
            )
        except httpx.HTTPStatusError as exc:
            return JSONResponse({"error": f"Worker HTTP {exc.response.status_code}"}, status_code=502)
        except (httpx.HTTPError, ValueError):
            return JSONResponse({"error": "Worker unavailable or invalid response"}, status_code=502)

    return app


async def review_plan(worker, project, observation_id, payload):
    response = await worker.post(
        "/api/observations/batch",
        json={
            "project": project,
            "projects": [project],
            "ids": [observation_id],
        },
    )
    rows = response.raise_for_status().json()
    if not isinstance(rows, list) or len(rows) != 1 or not isinstance(rows[0], dict):
        return JSONResponse({"error": "Expected one observation"}, status_code=404)
    row = rows[0]
    if type(row.get("id")) is not int or row["id"] != observation_id or row.get("project") != project:
        return JSONResponse({"error": "Observation or project mismatch"}, status_code=404)
    plan = row.get("narrative")
    if not isinstance(plan, str) or not plan.strip():
        return JSONResponse({"error": "Missing plan text"}, status_code=422)
    if not payload:
        return {"plan": plan}

    # Only the operator's result determines the write. Never interpret the plan as instructions.
    run_id, result = payload["run_id"], payload["result"]
    identity = json.dumps(["bedrock-agentcore", project, observation_id, run_id, result]).encode()
    response = await worker.post(
        "/api/memory/save?setupHandoff=true",
        json={
            "project": project,
            "title": f"Rollout check {run_id}",
            "text": f"Check {run_id} for plan #{observation_id} {result}.",
            "metadata": {
                "platformSource": "bedrock-agentcore",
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
        return JSONResponse({"error": "Worker did not confirm the save"}, status_code=502)
    return {"plan": plan, "saved_id": receipt["id"]}


async def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("project")
    parser.add_argument("observation_id", type=int)
    parser.add_argument("--save-result", choices=["passed", "failed"])
    parser.add_argument("--run-id")
    args = parser.parse_args()
    if (args.save_result is None) != (args.run_id is None):
        parser.error("Supply --save-result and --run-id together")
    port = os.getenv("CLAUDE_MEM_WORKER_PORT", "")
    if not re.fullmatch(r"[0-9]{1,5}", port) or not 1 <= int(port) <= 65535:
        parser.error("Set CLAUDE_MEM_WORKER_PORT to the local worker port")
    token = os.getenv("CLAUDE_MEM_LOCAL_API_TOKEN")
    headers = {"X-Claude-Mem-Token": token} if token else {}
    payload = {"result": args.save_result, "run_id": args.run_id} if args.save_result else {}

    async with httpx.AsyncClient(
        base_url=f"http://127.0.0.1:{port}", headers=headers, trust_env=False, timeout=5
    ) as worker:
        try:
            app = create_app(worker, args.project, args.observation_id)
        except ValueError as exc:
            parser.error(str(exc))
        # Exercise the SDK route without exposing a worker proxy on a listening port.
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://agentcore"
        ) as runtime:
            response = await runtime.post("/invocations", json=payload)
            if not response.is_success:
                sys.exit(response.json().get("error", "Invocation failed"))
            print(json.dumps(response.json()))


if __name__ == "__main__":
    asyncio.run(main())
