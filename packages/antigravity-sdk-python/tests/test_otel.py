"""Tests for optional OpenTelemetry span enrichment and pre-span.end() ordering."""

from __future__ import annotations

import builtins
from pathlib import Path
import sys
from typing import Any

from google.antigravity import types
from google.antigravity.hooks.hook_runner import HookRunner
from google.antigravity.hooks.hooks import (
    OperationContext,
    SessionContext,
    TurnContext,
)
from opentelemetry import trace
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter
import pytest

from claude_mem_antigravity import (
    CMEMOTelEnricherHook,
    ClaudeMemConfig,
    ClaudeMemHooks,
    enrich_span_with_cmem,
    get_cmem_otel_hooks,
)


@pytest.fixture
def span_exporter() -> Any:
    exporter = InMemorySpanExporter()
    provider = TracerProvider()
    provider.add_span_processor(SimpleSpanProcessor(exporter))
    prev_provider = trace.get_tracer_provider()
    trace._TRACER_PROVIDER = provider  # noqa: SLF001 - isolated test tracer
    try:
        yield exporter
    finally:
        provider.shutdown()
        trace._TRACER_PROVIDER = prev_provider  # noqa: SLF001


@pytest.mark.asyncio
async def test_otel_hooks_enrich_spans_before_span_end(
    tmp_path: Path,
    span_exporter: InMemorySpanExporter,
    stub_worker: Any,
) -> None:
    cfg = ClaudeMemConfig(
        base_url=stub_worker.base_url,
        project="otel-demo",
        cwd=str(tmp_path),
        data_dir=tmp_path / "data",
        spool_dir=tmp_path / "spool",
    )
    cmem = ClaudeMemHooks(cfg, session_id="sess-otel-1")
    otel_hooks = get_cmem_otel_hooks(agent_name="OtelTestAgent", cmem_hooks=cmem)

    runner = HookRunner(hooks=cmem.hooks() + otel_hooks)

    # 1. SessionStart -> starts session_span
    await runner.dispatch_session_start()

    # 2. PreTurn -> starts turn_span
    _, turn_ctx = await runner.dispatch_pre_turn("Explain the architecture")
    assert isinstance(turn_ctx, TurnContext)

    # 3. Successful tool call -> starts & ends active_tool_span
    _, _, op_ctx = await runner.dispatch_pre_tool_call(
        turn_ctx,
        types.ToolCall(id="traj-1:1", name="read_file", args={"Path": "README.md"}),
    )
    assert isinstance(op_ctx, OperationContext)
    await runner.dispatch_post_tool_call(
        op_ctx,
        types.ToolResult(id="traj-1:1", name="read_file", result="readme body"),
    )

    # 4. Failing tool call -> records exception & ends active_tool_span with last_tool_error
    _, _, err_op_ctx = await runner.dispatch_pre_tool_call(
        turn_ctx,
        types.ToolCall(id="traj-1:2", name="run_command", args={"CommandLine": "false"}),
    )
    err_op_ctx.set_state("cmem_active_tool_name", "run_command")
    await runner.dispatch_on_tool_error(
        err_op_ctx,
        RuntimeError("command failed with exit 1"),
    )

    # 5. PostTurn -> ends turn_span
    await runner.dispatch_post_turn(turn_ctx, "Turn completed.")

    # 6. SessionEnd -> ends session_span
    await runner.dispatch_session_end()

    finished = span_exporter.get_finished_spans()
    by_name = {s.name: s for s in finished}
    assert "antigravity.session" in by_name
    assert "invoke_agent OtelTestAgent" in by_name
    assert "execute_tool read_file" in by_name
    assert "execute_tool run_command" in by_name

    session_attrs = dict(by_name["antigravity.session"].attributes or {})
    assert session_attrs["cmem.session_id"] == "sess-otel-1"
    assert session_attrs["cmem.project"] == "otel-demo"
    assert session_attrs["cmem.recalled_count"] == 2
    assert session_attrs["cmem.captured_observations"] >= 3
    assert session_attrs["cmem.platform_source"] == "antigravity-sdk"

    turn_attrs = dict(by_name["invoke_agent OtelTestAgent"].attributes or {})
    assert turn_attrs["cmem.session_id"] == "sess-otel-1"
    assert turn_attrs["cmem.project"] == "otel-demo"
    assert turn_attrs["cmem.captured_observations"] >= 3

    read_tool_attrs = dict(by_name["execute_tool read_file"].attributes or {})
    assert read_tool_attrs["cmem.session_id"] == "sess-otel-1"
    assert read_tool_attrs["cmem.captured_observations"] >= 1

    err_tool_attrs = dict(by_name["execute_tool run_command"].attributes or {})
    assert err_tool_attrs["cmem.session_id"] == "sess-otel-1"
    assert "command failed with exit 1" in str(err_tool_attrs.get("cmem.last_tool_error"))


def test_enrich_span_with_cmem_respects_recording_state(
    span_exporter: InMemorySpanExporter,
) -> None:
    tracer = trace.get_tracer("test-cmem")
    span = tracer.start_span("manual.span")
    assert (
        enrich_span_with_cmem(
            span,
            session_id="s-1",
            project="proj-x",
            recalled_count=4,
            captured_count=7,
            platform_source="antigravity-sdk",
        )
        is True
    )
    span.end()

    # Ended span must safely return False without raising
    assert (
        enrich_span_with_cmem(span, session_id="s-1", project="proj-x")
        is False
    )

    finished = span_exporter.get_finished_spans()
    assert len(finished) == 1
    attrs = dict(finished[0].attributes or {})
    assert attrs["cmem.session_id"] == "s-1"
    assert attrs["cmem.project"] == "proj-x"
    assert attrs["cmem.recalled_count"] == 4
    assert attrs["cmem.captured_observations"] == 7
    assert attrs["cmem.platform_source"] == "antigravity-sdk"


@pytest.mark.asyncio
async def test_cmem_otel_enricher_hook_standalone(
    span_exporter: InMemorySpanExporter,
) -> None:
    tracer = trace.get_tracer("test-cmem-standalone")
    session_ctx = SessionContext()
    session_ctx.set_state("cmem_session_id", "s-standalone")
    session_ctx.set_state("cmem_project", "proj-standalone")
    session_ctx.set_state("cmem_recalled_count", 3)
    session_ctx.set_state("cmem_captured_observations", 5)

    op_ctx = OperationContext(TurnContext(session_ctx))
    span = tracer.start_span("execute_tool custom_tool")
    op_ctx.set_state("active_tool_span", span)

    enricher = CMEMOTelEnricherHook()
    await enricher.run(
        op_ctx,
        types.ToolResult(id="1", name="custom_tool", result="ok", error="minor warn"),
    )
    span.end()

    attrs = dict(span_exporter.get_finished_spans()[0].attributes or {})
    assert attrs["cmem.session_id"] == "s-standalone"
    assert attrs["cmem.last_tool_error"] == "minor warn"


def test_missing_opentelemetry_is_safe_on_import_and_raises_on_call(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    real_import = builtins.__import__

    def blocked_otel_import(name: str, *args: Any, **kwargs: Any) -> Any:
        if name == "opentelemetry" or name.startswith("opentelemetry."):
            raise ImportError("Simulated missing opentelemetry")
        return real_import(name, *args, **kwargs)

    # Remove cached opentelemetry & google.antigravity.utils.otel modules temporarily
    saved_modules = {
        k: sys.modules.pop(k)
        for k in list(sys.modules)
        if k == "opentelemetry"
        or k.startswith("opentelemetry.")
        or k == "google.antigravity.utils.otel"
        or k.startswith("claude_mem_antigravity")
    }
    monkeypatch.setattr(builtins, "__import__", blocked_otel_import)

    try:
        import claude_mem_antigravity  # Must succeed without opentelemetry!

        assert hasattr(claude_mem_antigravity, "ClaudeMemHooks")
        assert hasattr(claude_mem_antigravity, "get_cmem_otel_hooks")

        with pytest.raises(ImportError, match="claude-mem-antigravity\\[otel\\]"):
            claude_mem_antigravity.get_cmem_otel_hooks()

        with pytest.raises(ImportError, match="claude-mem-antigravity\\[otel\\]"):
            claude_mem_antigravity.CMEMOTelEnricherHook()

        with pytest.raises(ImportError, match="claude-mem-antigravity\\[otel\\]"):
            claude_mem_antigravity.enrich_span_with_cmem(None, session_id="x")
    finally:
        for k in list(sys.modules):
            if k.startswith("claude_mem_antigravity"):
                sys.modules.pop(k, None)
        sys.modules.update(saved_modules)
