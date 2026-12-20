"""Offline unit tests for examples/battle-training-mcp/arena_memory.py."""

from __future__ import annotations

import asyncio
import importlib.util
import json
from pathlib import Path
from types import ModuleType

import pytest

EXAMPLE_PATH = Path(__file__).resolve().parent / "arena_memory.py"


def load_module() -> ModuleType:
    spec = importlib.util.spec_from_file_location("arena_memory", EXAMPLE_PATH)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_scoped_memory_arguments_and_validation() -> None:
    mod = load_module()
    args = mod.scoped_memory_arguments(
        "save_memory",
        {"title": "Test", "text": "Observation text"},
        project="battle-training-s3",
    )
    assert args["project"] == "battle-training-s3"
    assert "projects" not in args

    for read_tool in ("search", "timeline", "get_observations"):
        scoped_read = mod.scoped_memory_arguments(
            read_tool,
            {"query": "ladder", "projects": json.dumps(["other-project"])},
            project="battle-training-s3",
        )
        assert scoped_read["project"] == "battle-training-s3"
        assert scoped_read["projects"] == json.dumps(["battle-training-s3"])

    with pytest.raises(ValueError, match="Unknown Claude-Mem tool"):
        mod.scoped_memory_arguments("delete_all", {}, project="battle-training-s3")

    with pytest.raises(ValueError, match="non-empty"):
        mod.scoped_memory_arguments("search", {"query": "x"}, project="   ")


def test_sync_arena_to_memory_persists_and_searches() -> None:
    mod = load_module()
    res = mod.run_mock()
    assert res["tool_count"] == 21
    assert res["saved"]["ok"] is True
    assert len(res["search"]["matches"]) == 1
    saved_text = res["search"]["matches"][0]["text"]
    assert "extra-vanguard" in saved_text
    assert res["search"]["matches"][0]["project"] == "battle-training-s3"

    custom = mod.run_mock(project="custom-arena")
    assert custom["saved"]["project"] == "custom-arena"
    assert custom["search"]["project"] == "custom-arena"
    assert custom["search"]["projects"] == json.dumps(["custom-arena"])
    assert custom["search"]["matches"][0]["project"] == "custom-arena"


def test_read_only_allowlist_and_https_guard() -> None:
    mod = load_module()
    with pytest.raises(ValueError, match="Unsupported MCP URL"):
        mod.validate_https_url("http://example.com/mcp")

    async def _call_write() -> None:
        await mod.fetch_arena_telemetry(tool_name="create_bot")

    with pytest.raises(ValueError, match="READ_ONLY_ARENA_TOOLS"):
        asyncio.run(_call_write())
