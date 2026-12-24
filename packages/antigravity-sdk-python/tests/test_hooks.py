"""Tests for CMEM Antigravity Python SDK hooks, transport, redaction, and MCP helper."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from google.antigravity import LocalAgentConfig, hooks, types
from google.antigravity.hooks.hook_runner import HookRunner
from google.antigravity.hooks.hooks import (
    OperationContext,
    SessionContext,
    TurnContext,
)
import pytest

from claude_mem_antigravity import (
    CMEMOnCompactionHook,
    CMEMOnSessionEndHook,
    CMEMOnToolErrorHook,
    CMEMPostToolCallHook,
    CMEMPostTurnHook,
    CMEMPreTurnHook,
    CMEMSessionStartHook,
    ClaudeMemClient,
    ClaudeMemConfig,
    ClaudeMemHooks,
    build_cmem_mcp_server,
)
from claude_mem_antigravity.client import (
    DEFAULT_RESULT_MAX_CHARS,
    OVERSIZE_MARKER,
    resolve_project_name,
)


def _make_config(
    tmp_path: Path,
    *,
    base_url: str = "http://127.0.0.1:1",
    token: str | None = "tok-secret-local",
    cloud_api_key: str | None = None,
    cloud_base_url: str = "https://api.cmem.ai",
    cloud_only: bool = False,
) -> ClaudeMemConfig:
    return ClaudeMemConfig(
        base_url=base_url,
        worker_host="127.0.0.1",
        worker_port=1,
        local_api_token=token,
        project="demo-repo",
        cwd=str(tmp_path),
        data_dir=tmp_path / "data",
        spool_dir=tmp_path / "spool",
        cloud_api_key=cloud_api_key,
        cloud_base_url=cloud_base_url,
        cloud_only=cloud_only,
    )


def test_hook_subclasses_and_local_agent_config(tmp_path: Path) -> None:
    cfg = _make_config(tmp_path)
    cmem = ClaudeMemHooks(cfg)
    hook_list = cmem.hooks()
    assert len(hook_list) == 7
    assert isinstance(hook_list[0], (CMEMSessionStartHook, hooks.OnSessionStartHook))
    assert isinstance(hook_list[1], (CMEMPreTurnHook, hooks.PreTurnHook))
    assert isinstance(hook_list[2], (CMEMPostToolCallHook, hooks.PostToolCallHook))
    assert isinstance(hook_list[3], (CMEMOnToolErrorHook, hooks.OnToolErrorHook))
    assert isinstance(hook_list[4], (CMEMPostTurnHook, hooks.PostTurnHook))
    assert isinstance(hook_list[5], (CMEMOnCompactionHook, hooks.OnCompactionHook))
    assert isinstance(hook_list[6], (CMEMOnSessionEndHook, hooks.OnSessionEndHook))

    mcp = build_cmem_mcp_server(cfg)
    assert isinstance(mcp, types.McpStdioServer)
    assert mcp.name == "cmem"
    assert mcp.env is not None
    assert mcp.env["CLAUDE_MEM_PLATFORM_SOURCE"] == "antigravity-sdk"
    assert mcp.env["CLAUDE_MEM_WORKER_URL"] == cfg.base_url

    agent_cfg = LocalAgentConfig(
        hooks=hook_list,
        mcp_servers=[mcp],
    )
    assert len(agent_cfg.hooks or []) == 7
    assert len(agent_cfg.mcp_servers or []) == 1


@pytest.mark.asyncio
async def test_full_sdk_hook_lifecycle_with_hook_runner(
    tmp_path: Path, stub_worker: StubWorker
) -> None:
    callbacks: list[str] = []
    cfg = _make_config(tmp_path, base_url=stub_worker.base_url, token="local-bearer-123")
    cmem = ClaudeMemHooks(
        cfg,
        session_id="sess-sdk-1",
        on_context_ready=lambda text, _ctx: callbacks.append(text),
    )

    runner = HookRunner(hooks=cmem.hooks())
    assert isinstance(runner.session_context, SessionContext)

    # 1. SessionStart
    await runner.dispatch_session_start()
    startup_ctx = runner.session_context.get_state("cmem_startup_context")
    assert "Use pytest-asyncio" in startup_ctx
    assert runner.session_context.get_state("cmem_recalled_count") == 2
    assert len(callbacks) == 1

    # 2. PreTurn with multimodal Content and <private> + secret
    pre_res, turn_ctx = await runner.dispatch_pre_turn(
        [
            "Fix auth bug ",
            "<private>do not save this</private> token=sk-ant-api03-abcdefghijklmnopqrstuvwxyz1234",
        ]
    )
    assert isinstance(pre_res, types.HookResult)
    assert pre_res.allow is True
    assert isinstance(turn_ctx, TurnContext)

    # 3. PostToolCall with real types.ToolResult
    op_ctx = OperationContext(turn_ctx)
    await runner.dispatch_post_tool_call(
        op_ctx,
        types.ToolResult(
            id="call-1",
            step_id="3",
            name="read_file",
            result="output <private>secret-pin</private> key=ghp_1234567890abcdefghijklmnopqrstuvwxyz",
        ),
    )

    # 4. UI noise and recursive CMEM reads must be filtered
    await runner.dispatch_post_tool_call(
        op_ctx,
        types.ToolResult(id="call-2", name="update_focus", result="ok"),
    )
    await runner.dispatch_post_tool_call(
        op_ctx,
        types.ToolResult(id="call-3", name="search", server_name="cmem", result="hits"),
    )
    assert cmem.captured_observations == 1

    # 5. OnToolError must return None (HookRunner sees allow=False, adjusted=None)
    op_err_ctx = OperationContext(turn_ctx)
    op_err_ctx.set_state("cmem_active_tool_name", "run_command")
    err_res, adjusted = await runner.dispatch_on_tool_error(
        op_err_ctx,
        RuntimeError("boom with sk-proj-abcdefghijklmnopqrstuvwxyz123456"),
    )
    assert err_res.allow is False
    assert adjusted is None
    assert cmem.captured_observations == 2

    # 6. PostTurn
    await runner.dispatch_post_turn(turn_ctx, "Fixed the auth middleware.")
    assert cmem.captured_observations == 3

    # 7. Compaction
    step = types.Step(
        id="traj-1:4",
        step_index=4,
        trajectory_id="traj-1",
        type=types.StepType.COMPACTION,
        status=types.StepStatus.DONE,
    )
    await runner.dispatch_compaction(turn_ctx, step)
    assert len(callbacks) == 2

    # 8. SessionEnd
    await runner.dispatch_session_end()

    paths = [req["path"] for req in stub_worker.requests]
    assert "/api/sessions/init" in paths
    assert any(p.startswith("/api/context/inject") for p in paths)
    assert "/api/sessions/observations" in paths
    assert "/api/sessions/summarize" in paths

    # Check Bearer token header and redaction on captured requests
    for req in stub_worker.requests:
        assert req["headers"].get("authorization") == "Bearer local-bearer-123"
    serialized_all = json.dumps(stub_worker.requests)
    assert "do not save this" not in serialized_all
    assert "secret-pin" not in serialized_all
    assert "sk-ant-" not in serialized_all
    assert "ghp_1234567890" not in serialized_all
    assert "sk-proj-" not in serialized_all
    assert "<redacted type=" in serialized_all


@pytest.mark.asyncio
async def test_8kb_truncation_and_brain_scratch_scoping(
    tmp_path: Path, stub_worker: StubWorker
) -> None:
    cfg = _make_config(tmp_path, base_url=stub_worker.base_url)
    client = ClaudeMemClient(cfg)
    hook = CMEMPostToolCallHook(client)
    ctx = OperationContext(TurnContext(SessionContext()))

    huge = "HEAD_" + ("A" * (DEFAULT_RESULT_MAX_CHARS + 2000)) + "_TAIL"
    await hook.run(ctx, types.ToolResult(id="big-1", name="run_command", result=huge))

    obs_reqs = [r for r in stub_worker.requests if r["path"] == "/api/sessions/observations"]
    assert len(obs_reqs) == 1
    captured_resp = obs_reqs[0]["body"]["tool_response"]
    assert OVERSIZE_MARKER in captured_resp
    assert captured_resp.startswith("HEAD_")
    assert captured_resp.endswith("_TAIL")

    assert (
        resolve_project_name("/Users/dev/.gemini/antigravity/brain/abc-123/scratch")
        == "antigravity-general"
    )
    assert resolve_project_name("/Users/dev/repos/my-service") == "my-service"


@pytest.mark.asyncio
async def test_fail_open_spool_and_drain_when_worker_recovers(
    tmp_path: Path, stub_worker: StubWorker
) -> None:
    # Point at dead port first
    dead_cfg = _make_config(tmp_path, base_url="http://127.0.0.1:1")
    cmem = ClaudeMemHooks(dead_cfg, session_id="sess-offline")
    runner = HookRunner(hooks=cmem.hooks())

    # Must not raise even when worker is offline
    await runner.dispatch_session_start()
    res, turn_ctx = await runner.dispatch_pre_turn("offline turn")
    assert res.allow is True
    await runner.dispatch_post_tool_call(
        OperationContext(turn_ctx),
        types.ToolResult(id="off-1", name="write_to_file", result="ok"),
    )
    await runner.dispatch_session_end()

    spool_files = list(dead_cfg.spool_dir.glob("*.json"))
    assert len(spool_files) >= 3

    # Recover worker URL and drain spool
    dead_cfg.base_url = stub_worker.base_url
    drain_stats = await cmem.client.drain_spool()
    assert drain_stats["drained"] == len(spool_files)
    assert drain_stats["remaining"] == 0


@pytest.mark.asyncio
async def test_cloud_fallback_when_local_worker_offline(
    tmp_path: Path, stub_worker: StubWorker
) -> None:
    cfg = _make_config(
        tmp_path,
        base_url="http://127.0.0.1:1",
        cloud_api_key="cmem_test_cloud_key_123456",
        cloud_base_url=stub_worker.base_url,
    )
    cmem = ClaudeMemHooks(cfg, session_id="sess-cloud")
    runner = HookRunner(hooks=cmem.hooks())

    await runner.dispatch_session_start()
    _, turn_ctx = await runner.dispatch_pre_turn("cloud fallback turn")
    await runner.dispatch_post_tool_call(
        OperationContext(turn_ctx),
        types.ToolResult(id="c-1", name="read_file", result="content"),
    )
    await runner.dispatch_session_end()

    paths = [req["path"] for req in stub_worker.requests]
    assert "/v1/sessions/start" in paths
    assert "/v1/context" in paths
    assert "/v1/events" in paths
    assert not list(cfg.spool_dir.glob("*.json"))
