"""Format and scope battle.training Streamable HTTP MCP telemetry for Claude-Mem.

Connects to the public keyless Streamable HTTP MCP endpoint at
``https://api.battle.training/mcp`` using the official ``mcp`` Python SDK
(``streamable_http_client`` + ``ClientSession``) and builds project-scoped
arguments for Claude-Mem's memory tool contract (``save_memory``, ``search``,
``timeline``, ``get_observations``).

CLI modes:
    --probe  Live read-only telemetry preview (does not write to Claude-Mem).
    --mock   Offline simulation of ``sync_arena_to_memory`` with an in-memory store.

To persist live telemetry into a running Claude-Mem server, pass your MCP
tool-caller coroutine as ``memory_caller`` to ``sync_arena_to_memory``.

Usage:
    python examples/battle-training-mcp/arena_memory.py --probe
    python examples/battle-training-mcp/arena_memory.py --mock --project my-project
"""

from __future__ import annotations

import argparse
import asyncio
import json
from typing import Any
from urllib.parse import urlparse

from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client

DEFAULT_MCP_URL = "https://api.battle.training/mcp"
DEFAULT_PROJECT = "battle-training-s3"

READ_ONLY_ARENA_TOOLS: frozenset[str] = frozenset(
    {
        "get_rules",
        "get_ladder",
        "list_matches",
        "get_match",
        "get_bot",
        "list_bots",
        "list_ladders",
    }
)
MEMORY_TOOLS: frozenset[str] = frozenset(
    {"save_memory", "search", "timeline", "get_observations"}
)


def validate_https_url(url: str) -> str:
    """Validate that the remote MCP server URL uses HTTPS (or localhost)."""
    parsed = urlparse(url)
    if parsed.scheme == "https" and parsed.netloc:
        return url
    if parsed.scheme == "http" and parsed.hostname in {"127.0.0.1", "localhost"}:
        return url
    raise ValueError(f"Unsupported MCP URL: {url!r}")


def scoped_memory_arguments(
    tool_name: str,
    arguments: dict[str, Any],
    project: str,
) -> dict[str, Any]:
    """Attach explicit Claude-Mem project scoping to memory tool calls."""
    if tool_name not in MEMORY_TOOLS:
        raise ValueError(f"Unknown Claude-Mem tool: {tool_name!r}")
    clean_project = project.strip()
    if not clean_project:
        raise ValueError("Project name must be non-empty.")
    scoped = {**arguments, "project": clean_project}
    if tool_name in {"search", "timeline", "get_observations"}:
        scoped["projects"] = json.dumps([clean_project])
    if tool_name == "save_memory" and not str(scoped.get("text", "")).strip():
        raise ValueError("save_memory requires non-empty text.")
    return scoped


def extract_mcp_result(result: Any) -> Any:
    """Extract structuredContent or JSON/text payload from an MCP CallToolResult."""
    is_error = getattr(result, "isError", False)
    if isinstance(result, dict):
        is_error = bool(result.get("isError", False))
    if is_error:
        raise RuntimeError(f"MCP tool returned an error: {result}")

    structured = getattr(result, "structuredContent", None)
    if isinstance(result, dict):
        structured = result.get("structuredContent")
    if structured is not None:
        return structured

    content = getattr(result, "content", None)
    if isinstance(result, dict):
        content = result.get("content")
    if isinstance(content, list):
        texts: list[str] = []
        for item in content:
            text = getattr(item, "text", None) if not isinstance(item, dict) else item.get("text")
            if isinstance(text, str) and text.strip():
                texts.append(text)
        joined = "\n".join(texts)
        if joined:
            try:
                return json.loads(joined)
            except json.JSONDecodeError:
                return joined
    return result


def build_ladder_observation(
    ladder_payload: dict[str, Any],
    project: str = DEFAULT_PROJECT,
) -> dict[str, Any]:
    """Build a Claude-Mem ``save_memory`` payload from a battle.training ladder snapshot."""
    entries = ladder_payload.get("entries") or ladder_payload.get("ladder") or []
    top_lines: list[str] = []
    if isinstance(entries, list):
        for idx, row in enumerate(entries[:5], start=1):
            if isinstance(row, dict):
                bot = row.get("bot_name") or row.get("name") or row.get("bot") or "unknown"
                rating = row.get("rating") or row.get("elo") or "n/a"
                top_lines.append(f"#{idx} {bot} (rating={rating})")
    summary_body = "; ".join(top_lines) if top_lines else json.dumps(ladder_payload)[:300]
    return scoped_memory_arguments(
        "save_memory",
        {
            "title": "Season 3 Ladder Snapshot",
            "text": f"battle.training Season 3 top bots: {summary_body}",
        },
        project=project,
    )


async def fetch_arena_telemetry(
    mcp_url: str = DEFAULT_MCP_URL,
    tool_name: str = "get_ladder",
    arguments: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Connect keylessly to battle.training MCP and run an allowlisted read-only tool."""
    if tool_name not in READ_ONLY_ARENA_TOOLS:
        raise ValueError(
            f"Tool {tool_name!r} is not in READ_ONLY_ARENA_TOOLS: {sorted(READ_ONLY_ARENA_TOOLS)}"
        )
    safe_url = validate_https_url(mcp_url)
    async with streamable_http_client(safe_url) as streams:
        read_stream, write_stream = streams[0], streams[1]
        async with ClientSession(read_stream, write_stream) as session:
            await session.initialize()
            listed = await session.list_tools()
            tool_names = [t.name for t in listed.tools]
            raw = await session.call_tool(tool_name, arguments or {"limit": 5})
            return {
                "tool_count": len(tool_names),
                "tool_name": tool_name,
                "payload": extract_mcp_result(raw),
            }


async def sync_arena_to_memory(
    arena_fetcher: Any,
    memory_caller: Any,
    *,
    mcp_url: str = DEFAULT_MCP_URL,
    project: str = DEFAULT_PROJECT,
) -> dict[str, Any]:
    """Fetch battle.training ladder telemetry and persist it via Claude-Mem."""
    telemetry = await arena_fetcher(mcp_url=mcp_url, tool_name="get_ladder", arguments={"limit": 5})
    payload = telemetry.get("payload", {})
    if not isinstance(payload, dict):
        payload = {"raw": payload}
    save_args = build_ladder_observation(payload, project=project)
    save_res = await memory_caller("save_memory", save_args)
    search_args = scoped_memory_arguments(
        "search",
        {"query": "Season 3 Ladder Snapshot", "limit": 3},
        project=project,
    )
    search_res = await memory_caller("search", search_args)
    return {
        "tool_count": telemetry.get("tool_count", 0),
        "saved": save_res,
        "search": search_res,
    }


def run_mock(project: str = DEFAULT_PROJECT) -> dict[str, Any]:
    """Run an offline end-to-end simulation without network or worker."""
    stored: list[dict[str, Any]] = []

    async def _mock_arena(
        *,
        mcp_url: str,
        tool_name: str,
        arguments: dict[str, Any],
    ) -> dict[str, Any]:
        del mcp_url, tool_name, arguments
        return {
            "tool_count": 21,
            "tool_name": "get_ladder",
            "payload": {
                "entries": [
                    {"bot": "extra-vanguard", "rating": 1207},
                    {"bot": "house-starter", "rating": 847},
                ]
            },
        }

    async def _mock_memory(tool_name: str, arguments: dict[str, Any]) -> dict[str, Any]:
        if tool_name == "save_memory":
            stored.append(arguments)
            return {"ok": True, "id": f"obs-{len(stored)}", "project": arguments["project"]}
        if tool_name == "search":
            allowed = set(json.loads(arguments.get("projects", "[]")))
            matches = [item for item in stored if item.get("project") in allowed]
            return {
                "ok": True,
                "project": arguments["project"],
                "projects": arguments["projects"],
                "matches": matches[: arguments.get("limit", 3)],
            }
        raise ValueError(f"Unsupported mock tool: {tool_name}")

    return asyncio.run(sync_arena_to_memory(_mock_arena, _mock_memory, project=project))


async def run_probe(mcp_url: str = DEFAULT_MCP_URL, project: str = DEFAULT_PROJECT) -> dict[str, Any]:
    """Fetch live keyless battle.training telemetry and build a Claude-Mem observation."""
    telemetry = await fetch_arena_telemetry(mcp_url=mcp_url, tool_name="get_ladder", arguments={"limit": 5})
    payload = telemetry.get("payload", {})
    if not isinstance(payload, dict):
        payload = {"raw": payload}
    observation = build_ladder_observation(payload, project=project)
    return {
        "tool_count": telemetry["tool_count"],
        "observation_preview": observation,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Claude-Mem + battle.training MCP example")
    parser.add_argument("--mcp-url", default=DEFAULT_MCP_URL)
    parser.add_argument("--project", default=DEFAULT_PROJECT)
    parser.add_argument("--probe", action="store_true", help="Run live keyless telemetry probe")
    parser.add_argument("--mock", action="store_true", help="Run offline mock flow")
    args = parser.parse_args()

    if args.mock:
        print(json.dumps(run_mock(project=args.project), indent=2))
        return
    print(json.dumps(asyncio.run(run_probe(args.mcp_url, args.project)), indent=2))


if __name__ == "__main__":
    main()
