"""Persistent cross-session memory hooks for the Google Antigravity Python SDK."""

from claude_mem_antigravity.client import ClaudeMemClient, ClaudeMemConfig
from claude_mem_antigravity.hooks import (
    CMEMOnCompactionHook,
    CMEMOnSessionEndHook,
    CMEMOnToolErrorHook,
    CMEMPostToolCallHook,
    CMEMPostTurnHook,
    CMEMPreTurnHook,
    CMEMSessionStartHook,
    ClaudeMemHooks,
    build_cmem_mcp_server,
)
from claude_mem_antigravity.otel import (
    CMEMOTelEnricherHook,
    enrich_span_with_cmem,
    get_cmem_otel_hooks,
)

__all__ = [
    "ClaudeMemConfig",
    "ClaudeMemClient",
    "ClaudeMemHooks",
    "build_cmem_mcp_server",
    "CMEMSessionStartHook",
    "CMEMPreTurnHook",
    "CMEMPostToolCallHook",
    "CMEMOnToolErrorHook",
    "CMEMPostTurnHook",
    "CMEMOnCompactionHook",
    "CMEMOnSessionEndHook",
    "CMEMOTelEnricherHook",
    "enrich_span_with_cmem",
    "get_cmem_otel_hooks",
]
