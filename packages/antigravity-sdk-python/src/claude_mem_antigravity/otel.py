"""Optional OpenTelemetry span enrichment for the CMEM Antigravity SDK.

Important: importing this module does NOT import `opentelemetry` or
`google.antigravity.utils.otel` at import time. An actionable `ImportError` is
raised only when OTel helpers or hooks are explicitly called without the
`[otel]` extra installed.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from google.antigravity import hooks, types

from claude_mem_antigravity.client import DEFAULT_PLATFORM_SOURCE, sanitize_payload

if TYPE_CHECKING:
    from claude_mem_antigravity.hooks import ClaudeMemHooks

_MISSING_OTEL_MESSAGE = (
    "OpenTelemetry packages are required for CMEM OTel span enrichment. "
    "Install them with: pip install 'claude-mem-antigravity[otel]' "
    "(or opentelemetry-api and opentelemetry-sdk)."
)


def _ensure_otel_available() -> None:
    try:
        from opentelemetry import trace as _trace  # noqa: F401
    except ImportError as exc:
        raise ImportError(_MISSING_OTEL_MESSAGE) from exc


def _import_sdk_otel() -> Any:
    _ensure_otel_available()
    try:
        from google.antigravity.utils import otel as sdk_otel
    except ImportError as exc:
        raise ImportError(_MISSING_OTEL_MESSAGE) from exc
    return sdk_otel


def enrich_span_with_cmem(
    span: Any,
    *,
    session_id: str | None = None,
    project: str | None = None,
    recalled_count: int | None = None,
    captured_count: int | None = None,
    platform_source: str = DEFAULT_PLATFORM_SOURCE,
    last_tool_error: str | None = None,
) -> bool:
    """Attaches `cmem.*` attributes to a recording OpenTelemetry span.

    Returns True if the span was recording and attributes were written, False
    if the span was None or already ended (`is_recording() == False`).
    """
    _ensure_otel_available()
    if span is None or not span.is_recording():
        return False
    if session_id:
        span.set_attribute("cmem.session_id", str(session_id))
    if project:
        span.set_attribute("cmem.project", str(project))
    if recalled_count is not None:
        span.set_attribute("cmem.recalled_count", int(recalled_count))
    if captured_count is not None:
        span.set_attribute("cmem.captured_observations", int(captured_count))
    if platform_source:
        span.set_attribute("cmem.platform_source", str(platform_source))
    if last_tool_error:
        span.set_attribute("cmem.last_tool_error", str(last_tool_error))
    return True


def _resolve_cmem_metadata(
    context: hooks.HookContext,
    cmem_hooks: ClaudeMemHooks | None = None,
    *,
    fallback_session_id: str | None = None,
    fallback_project: str | None = None,
    fallback_platform_source: str = DEFAULT_PLATFORM_SOURCE,
    extra_tool_error: str | None = None,
) -> dict[str, Any]:
    session_id = (
        context.get_state("cmem_session_id")
        or (cmem_hooks.session_id if cmem_hooks else None)
        or fallback_session_id
    )
    project = (
        context.get_state("cmem_project")
        or (cmem_hooks.project if cmem_hooks else None)
        or fallback_project
    )
    recalled_count = context.get_state("cmem_recalled_count")
    if recalled_count is None and cmem_hooks is not None:
        recalled_count = cmem_hooks.recalled_count
    captured_count = context.get_state("cmem_captured_observations")
    if captured_count is None and cmem_hooks is not None:
        captured_count = cmem_hooks.captured_observations
    platform_source = (
        context.get_state("cmem_platform_source")
        or (cmem_hooks.config.platform_source if cmem_hooks else None)
        or fallback_platform_source
    )
    last_tool_error = (
        extra_tool_error
        or context.get_state("cmem_last_tool_error")
        or (cmem_hooks.last_tool_error if cmem_hooks else None)
    )
    return {
        "session_id": session_id,
        "project": project,
        "recalled_count": recalled_count,
        "captured_count": captured_count,
        "platform_source": platform_source,
        "last_tool_error": last_tool_error,
    }


def _enrich_context_spans(
    context: hooks.HookContext,
    cmem_hooks: ClaudeMemHooks | None = None,
    *,
    span_keys: tuple[str, ...] = (
        "active_tool_span",
        "turn_span",
        "session_span",
        "current_active_step_span",
    ),
    fallback_session_id: str | None = None,
    fallback_project: str | None = None,
    fallback_platform_source: str = DEFAULT_PLATFORM_SOURCE,
    extra_tool_error: str | None = None,
) -> None:
    meta = _resolve_cmem_metadata(
        context,
        cmem_hooks,
        fallback_session_id=fallback_session_id,
        fallback_project=fallback_project,
        fallback_platform_source=fallback_platform_source,
        extra_tool_error=extra_tool_error,
    )
    seen: set[int] = set()
    for key in span_keys:
        span = context.get_state(key)
        if span is not None and id(span) not in seen:
            seen.add(id(span))
            enrich_span_with_cmem(span, **meta)


class CMEMOTelEnricherHook(hooks.PostToolCallHook):
    """Helper hook that enriches active SDK OTel spans with CMEM attributes."""

    def __init__(
        self,
        cmem_hooks: ClaudeMemHooks | None = None,
        *,
        session_id: str | None = None,
        project: str | None = None,
        platform_source: str = DEFAULT_PLATFORM_SOURCE,
    ) -> None:
        _import_sdk_otel()
        self.cmem_hooks = cmem_hooks
        self.session_id = session_id
        self.project = project
        self.platform_source = platform_source

    def enrich_context(
        self,
        context: hooks.HookContext,
        *,
        span_keys: tuple[str, ...] = (
            "active_tool_span",
            "turn_span",
            "session_span",
            "current_active_step_span",
        ),
        extra_tool_error: str | None = None,
    ) -> None:
        _enrich_context_spans(
            context,
            self.cmem_hooks,
            span_keys=span_keys,
            fallback_session_id=self.session_id,
            fallback_project=self.project,
            fallback_platform_source=self.platform_source,
            extra_tool_error=extra_tool_error,
        )

    async def run(
        self, context: hooks.HookContext, data: types.ToolResult
    ) -> None:
        err = getattr(data, "error", None)
        safe_err = (
            str(sanitize_payload(err)) if isinstance(err, str) and err else None
        )
        self.enrich_context(context, extra_tool_error=safe_err)


def get_cmem_otel_hooks(
    agent_name: str = "Antigravity",
    cmem_hooks: ClaudeMemHooks | None = None,
) -> list[hooks.Hook]:
    """Returns SDK OTel hooks wrapped so `cmem.*` attributes are written before `span.end()`.

    In `google.antigravity.utils.otel`, `OTelSessionEndHook`, `OTelPostTurnHook`,
    `OTelPostToolCallHook`, and `OTelOnToolErrorHook` call `span.end()`, after which
    `span.is_recording()` becomes False. Wrapping each SDK OTel hook ensures
    CMEM attributes are attached while spans are still active and recording.
    """
    sdk_otel = _import_sdk_otel()

    class _CMEMOTelSessionStartHook(sdk_otel.OTelSessionStartHook):
        async def run(self, context: hooks.HookContext, data: None) -> None:
            await super().run(context, data)
            _enrich_context_spans(
                context, cmem_hooks, span_keys=("session_span",)
            )

    class _CMEMOTelSessionEndHook(sdk_otel.OTelSessionEndHook):
        async def run(self, context: hooks.HookContext, data: None) -> None:
            _enrich_context_spans(
                context, cmem_hooks, span_keys=("session_span",)
            )
            await super().run(context, data)

    class _CMEMOTelPreTurnHook(sdk_otel.OTelPreTurnHook):
        async def run(
            self, context: hooks.HookContext, data: types.Content
        ) -> hooks.HookResult:
            res = await super().run(context, data)
            _enrich_context_spans(
                context, cmem_hooks, span_keys=("turn_span", "session_span")
            )
            return res

    class _CMEMOTelPostTurnHook(sdk_otel.OTelPostTurnHook):
        async def run(self, context: hooks.HookContext, data: str) -> None:
            _enrich_context_spans(
                context,
                cmem_hooks,
                span_keys=("turn_span", "active_tool_span", "session_span"),
            )
            await super().run(context, data)

    class _CMEMOTelPreToolCallHook(sdk_otel.OTelPreToolCallHook):
        async def run(
            self, context: hooks.HookContext, data: types.ToolCall
        ) -> hooks.HookResult:
            res = await super().run(context, data)
            _enrich_context_spans(
                context,
                cmem_hooks,
                span_keys=("active_tool_span", "turn_span", "session_span"),
            )
            return res

    class _CMEMOTelPostToolCallHook(sdk_otel.OTelPostToolCallHook):
        async def run(
            self, context: hooks.HookContext, data: types.ToolResult
        ) -> None:
            err = getattr(data, "error", None)
            safe_err = (
                str(sanitize_payload(err))
                if isinstance(err, str) and err
                else None
            )
            _enrich_context_spans(
                context,
                cmem_hooks,
                span_keys=("active_tool_span", "turn_span", "session_span"),
                extra_tool_error=safe_err,
            )
            await super().run(context, data)

    class _CMEMOTelOnToolErrorHook(sdk_otel.OTelOnToolErrorHook):
        async def run(self, context: hooks.HookContext, data: Exception) -> Any:
            safe_err = str(sanitize_payload(f"{type(data).__name__}: {data}"))
            _enrich_context_spans(
                context,
                cmem_hooks,
                span_keys=("active_tool_span", "turn_span", "session_span"),
                extra_tool_error=safe_err,
            )
            return await super().run(context, data)

    return [
        _CMEMOTelSessionStartHook(),
        _CMEMOTelSessionEndHook(),
        _CMEMOTelPreTurnHook(agent_name=agent_name),
        _CMEMOTelPostTurnHook(),
        sdk_otel.OTelPreStepHook(),
        sdk_otel.OTelPostStepHook(),
        _CMEMOTelPreToolCallHook(),
        _CMEMOTelPostToolCallHook(),
        _CMEMOTelOnToolErrorHook(),
    ]
