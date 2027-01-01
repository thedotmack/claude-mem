"""Google Antigravity Python SDK lifecycle hooks and MCP helper for CMEM."""

from __future__ import annotations

from collections.abc import Callable
import enum
import inspect
import os
from pathlib import Path
import shutil
from typing import Any
import uuid

from google.antigravity import hooks, types

from claude_mem_antigravity.client import (
    ClaudeMemClient,
    ClaudeMemConfig,
    extract_content_text,
    is_recursive_memory_tool,
    is_ui_noise_tool,
    normalize_tool_name,
    redact_text,
    sanitize_payload,
    strip_memory_tags,
)

ContextCallback = Callable[[str, hooks.HookContext], Any]


def _root_context(context: hooks.HookContext) -> hooks.HookContext:
    curr: hooks.HookContext = context
    while getattr(curr, "parent", None) is not None:
        parent = curr.parent
        if not isinstance(parent, hooks.HookContext):
            break
        curr = parent
    return curr


def _unwrap_enum_name(value: Any) -> str:
    if isinstance(value, enum.Enum):
        return str(value.value)
    return str(value) if value is not None else ""


def _estimate_recalled_count(context_text: str) -> int:
    stripped = context_text.strip()
    if not stripped:
        return 0
    item_lines = [
        line
        for line in stripped.splitlines()
        if line.lstrip().startswith(("- ", "* ", "#", "["))
    ]
    return len(item_lines) if item_lines else 1


def _ensure_session_state(
    context: hooks.HookContext,
    client: ClaudeMemClient,
    explicit_session_id: str | None = None,
) -> str:
    root = _root_context(context)
    session_id = (
        explicit_session_id
        or context.get_state("cmem_session_id")
        or client.active_session_id
    )
    if not session_id:
        session_id = f"agy-sdk-{uuid.uuid4().hex[:12]}"
    client.active_session_id = session_id
    root.set_state("cmem_session_id", session_id)
    root.set_state("cmem_project", client.config.resolved_project)
    root.set_state("cmem_platform_source", client.config.platform_source)
    if root.get_state("cmem_recalled_count") is None:
        root.set_state("cmem_recalled_count", client.recalled_count)
    if root.get_state("cmem_captured_observations") is None:
        root.set_state("cmem_captured_observations", client.captured_observations)
    return str(session_id)


async def _invoke_context_callback(
    callback: ContextCallback | None,
    context_text: str,
    context: hooks.HookContext,
) -> None:
    if callback is None or not context_text.strip():
        return
    result = callback(context_text, context)
    if inspect.isawaitable(result):
        await result


class CMEMSessionStartHook(hooks.OnSessionStartHook):
    """Initializes a CMEM session and recalls project startup context."""

    def __init__(
        self,
        client: ClaudeMemClient,
        *,
        session_id: str | None = None,
        initial_prompt: str = "",
        on_context_ready: ContextCallback | None = None,
    ) -> None:
        self.client = client
        self._explicit_session_id = session_id
        self._initial_prompt = initial_prompt
        self._on_context_ready = on_context_ready

    async def run(self, context: hooks.HookContext, data: None) -> None:
        del data
        try:
            session_id = _ensure_session_state(
                context, self.client, self._explicit_session_id
            )
            root = _root_context(context)
            if self.client.config.spool_dir.is_dir():
                await self.client.drain_spool(max_batch=20, timeout_s=0.5)
            await self.client.init_session(
                session_id,
                prompt=self._initial_prompt,
            )
            recalled = await self.client.fetch_context()
            recalled_count = _estimate_recalled_count(recalled)
            self.client.recalled_count = recalled_count
            root.set_state("cmem_startup_context", recalled)
            root.set_state("cmem_recalled_count", recalled_count)
            context.set_state("cmem_startup_context", recalled)
            context.set_state("cmem_recalled_count", recalled_count)
            await _invoke_context_callback(self._on_context_ready, recalled, context)
        except Exception:
            pass


class CMEMPreTurnHook(hooks.PreTurnHook):
    """Records user prompt before each turn; always fails open with allow=True."""

    def __init__(self, client: ClaudeMemClient) -> None:
        self.client = client

    async def run(
        self, context: hooks.HookContext, data: types.Content
    ) -> types.HookResult:
        try:
            session_id = _ensure_session_state(context, self.client)
            root = _root_context(context)
            turn_idx = int(root.get_state("cmem_turn_index") or 0) + 1
            root.set_state("cmem_turn_index", turn_idx)
            context.set_state("cmem_turn_index", turn_idx)

            raw_prompt = extract_content_text(data)
            safe_prompt = redact_text(
                strip_memory_tags(raw_prompt),
                redact_enabled=self.client.config.redact_enabled,
            ).strip()
            context.set_state("cmem_last_prompt", safe_prompt)
            root.set_state("cmem_last_prompt", safe_prompt)

            if safe_prompt:
                await self.client.init_session(session_id, prompt=safe_prompt)
        except Exception:
            pass
        return types.HookResult(allow=True)


class CMEMPostToolCallHook(hooks.PostToolCallHook):
    """Captures sanitized tool call observations, filtering UI noise and recursive reads."""

    def __init__(self, client: ClaudeMemClient) -> None:
        self.client = client

    async def run(
        self, context: hooks.HookContext, data: types.ToolResult
    ) -> None:
        try:
            session_id = _ensure_session_state(context, self.client)
            root = _root_context(context)

            raw_name = _unwrap_enum_name(getattr(data, "name", ""))
            raw_args = context.get_state("cmem_active_tool_args")
            if raw_args is None:
                raw_args = getattr(data, "args", None) or {}
            server_name = getattr(data, "server_name", None)
            tool_name, tool_input = normalize_tool_name(
                raw_name, raw_args, server_name=server_name
            )
            if not tool_name:
                return
            if is_ui_noise_tool(tool_name, tool_input):
                return
            if is_recursive_memory_tool(tool_name):
                return

            call_id = getattr(data, "id", None)
            step_id = getattr(data, "step_id", None)
            if step_id is not None and str(step_id).strip():
                tool_use_id = f"{session_id}-step-{str(step_id).strip()}"
            elif call_id is not None and str(call_id).strip():
                tool_use_id = f"{session_id}-{str(call_id).strip()}"
            else:
                tool_use_id = None

            error_val = getattr(data, "error", None)
            has_error = isinstance(error_val, str) and len(error_val) > 0
            result_val = getattr(data, "result", None)

            await self.client.record_observation(
                session_id,
                tool_name=tool_name,
                tool_input=tool_input,
                tool_response=result_val,
                tool_use_id=tool_use_id,
                is_error=has_error,
                error_message=error_val if has_error else None,
            )
            root.set_state(
                "cmem_captured_observations", self.client.captured_observations
            )
            context.set_state(
                "cmem_captured_observations", self.client.captured_observations
            )
            if has_error and self.client.last_tool_error:
                context.set_state("cmem_last_tool_error", self.client.last_tool_error)
                root.set_state("cmem_last_tool_error", self.client.last_tool_error)
        except Exception:
            pass


class CMEMOnToolErrorHook(hooks.OnToolErrorHook):
    """Records failed tool observations while preserving Antigravity default error handling."""

    def __init__(self, client: ClaudeMemClient) -> None:
        self.client = client

    async def run(self, context: hooks.HookContext, data: Exception) -> Any:
        try:
            session_id = _ensure_session_state(context, self.client)
            root = _root_context(context)

            raw_name = (
                context.get_state("cmem_active_tool_name")
                or getattr(data, "tool_name", None)
                or "tool_error"
            )
            tool_name, tool_input = normalize_tool_name(
                _unwrap_enum_name(raw_name),
                context.get_state("cmem_active_tool_args") or {},
            )
            if not is_ui_noise_tool(tool_name, tool_input) and not is_recursive_memory_tool(
                tool_name
            ):
                call_id = context.get_state("cmem_active_tool_id")
                tool_use_id = (
                    f"{session_id}-{str(call_id).strip()}" if call_id else None
                )
                error_str = f"{type(data).__name__}: {data}"
                await self.client.record_observation(
                    session_id,
                    tool_name=tool_name,
                    tool_input=tool_input,
                    tool_use_id=tool_use_id,
                    is_error=True,
                    error_message=error_str,
                )
                root.set_state(
                    "cmem_captured_observations", self.client.captured_observations
                )
                context.set_state(
                    "cmem_captured_observations", self.client.captured_observations
                )
                if self.client.last_tool_error:
                    context.set_state(
                        "cmem_last_tool_error", self.client.last_tool_error
                    )
                    root.set_state(
                        "cmem_last_tool_error", self.client.last_tool_error
                    )
        except Exception:
            pass
        return None


class CMEMPostTurnHook(hooks.PostTurnHook):
    """Captures assistant turn response as an AntigravityProvider observation."""

    def __init__(self, client: ClaudeMemClient) -> None:
        self.client = client

    async def run(self, context: hooks.HookContext, data: str) -> None:
        try:
            if not isinstance(data, str) or not data.strip():
                return
            session_id = _ensure_session_state(context, self.client)
            root = _root_context(context)
            turn_idx = int(context.get_state("cmem_turn_index") or 1)
            last_prompt = context.get_state("cmem_last_prompt") or "User Query"

            safe_reply = sanitize_payload(
                data,
                max_chars=self.client.config.max_result_chars,
                redact_enabled=self.client.config.redact_enabled,
            )
            root.set_state("cmem_last_assistant_message", safe_reply)
            context.set_state("cmem_last_assistant_message", safe_reply)

            await self.client.record_observation(
                session_id,
                tool_name="AntigravityProvider",
                tool_input={"prompt": last_prompt},
                tool_response={"response": safe_reply},
                tool_use_id=f"{session_id}-assistant-turn-{turn_idx}",
            )
            root.set_state(
                "cmem_captured_observations", self.client.captured_observations
            )
            context.set_state(
                "cmem_captured_observations", self.client.captured_observations
            )
        except Exception:
            pass


class CMEMOnCompactionHook(hooks.OnCompactionHook):
    """Refreshes compact memory timeline into context after context compaction."""

    def __init__(
        self,
        client: ClaudeMemClient,
        *,
        on_context_ready: ContextCallback | None = None,
    ) -> None:
        self.client = client
        self._on_context_ready = on_context_ready

    async def run(self, context: hooks.HookContext, data: types.Step) -> None:
        del data
        try:
            _ensure_session_state(context, self.client)
            root = _root_context(context)
            refreshed = await self.client.fetch_context(compact=True)
            if refreshed.strip():
                count = _estimate_recalled_count(refreshed)
                self.client.recalled_count += count
                context.set_state("cmem_compaction_context", refreshed)
                root.set_state("cmem_compaction_context", refreshed)
                root.set_state("cmem_startup_context", refreshed)
                root.set_state("cmem_recalled_count", self.client.recalled_count)
                await _invoke_context_callback(
                    self._on_context_ready, refreshed, context
                )
        except Exception:
            pass


class CMEMOnSessionEndHook(hooks.OnSessionEndHook):
    """Flushes pending tasks and triggers session summarization on session end."""

    def __init__(self, client: ClaudeMemClient) -> None:
        self.client = client

    async def run(self, context: hooks.HookContext, data: None) -> None:
        del data
        try:
            session_id = _ensure_session_state(context, self.client)
            await self.client.flush()
            last_message = context.get_state("cmem_last_assistant_message") or ""
            await self.client.summarize_session(
                session_id,
                last_assistant_message=str(last_message),
            )
        except Exception:
            pass


def _discover_mcp_server_script() -> Path | None:
    here = Path(__file__).resolve()
    candidates: list[Path] = []
    # Check repository layout if installed editable from packages/antigravity-sdk-python
    for parent in here.parents:
        candidates.append(
            parent / "packages" / "antigravity-plugin" / "scripts" / "mcp-server.cjs"
        )
        candidates.append(parent / "plugin" / "scripts" / "mcp-server.cjs")

    home = Path.home()
    candidates.extend(
        [
            home
            / ".gemini"
            / "config"
            / "plugins"
            / "cmem"
            / "scripts"
            / "mcp-server.cjs",
            home
            / ".gemini"
            / "config"
            / "plugins"
            / "claude-mem"
            / "scripts"
            / "mcp-server.cjs",
        ]
    )

    for candidate in candidates:
        if candidate.is_file():
            return candidate
    return None


def build_cmem_mcp_server(
    config: ClaudeMemConfig | None = None,
    *,
    name: str = "cmem",
    command: str | None = None,
    args: list[str] | None = None,
    mcp_server_script: str | Path | None = None,
    env: dict[str, str] | None = None,
) -> types.McpStdioServer:
    """Builds a types.McpStdioServer for LocalAgentConfig(mcp_servers=[...]).

    The google-antigravity SDK does not auto-load ~/.gemini/config/mcp_config.json,
    so agents should attach this server explicitly when MCP memory tools are desired.
    """
    cfg = config or ClaudeMemConfig.from_env()

    resolved_command = command
    resolved_args = list(args) if args is not None else None

    if resolved_command is None:
        script_path: Path | None = (
            Path(mcp_server_script).expanduser().resolve()
            if mcp_server_script is not None
            else _discover_mcp_server_script()
        )
        if script_path is not None:
            resolved_command = shutil.which("node") or "node"
            resolved_args = resolved_args if resolved_args is not None else [str(script_path)]
        else:
            claude_mem_bin = shutil.which("claude-mem")
            if claude_mem_bin:
                resolved_command = claude_mem_bin
                resolved_args = resolved_args if resolved_args is not None else ["mcp"]
            else:
                resolved_command = shutil.which("npx") or "npx"
                resolved_args = (
                    resolved_args
                    if resolved_args is not None
                    else ["-y", "claude-mem", "mcp"]
                )

    server_env: dict[str, str] = {
        "CLAUDE_MEM_PLATFORM_SOURCE": cfg.platform_source,
        "CLAUDE_MEM_WORKER_HOST": cfg.worker_host,
        "CLAUDE_MEM_WORKER_PORT": str(cfg.worker_port),
        "CLAUDE_MEM_WORKER_URL": cfg.base_url,
    }
    if cfg.local_api_token:
        server_env["CLAUDE_MEM_LOCAL_API_TOKEN"] = cfg.local_api_token
    if cfg.cloud_api_key:
        server_env["CMEM_API_KEY"] = cfg.cloud_api_key
    if cfg.cloud_base_url:
        server_env["CMEM_CLOUD_URL"] = cfg.cloud_base_url
    if cfg.cloud_project_id:
        server_env["CMEM_PROJECT_ID"] = cfg.cloud_project_id
    if cfg.cloud_only:
        server_env["CMEM_CLOUD_ONLY"] = "true"
    if env:
        server_env.update(env)

    return types.McpStdioServer(
        name=name,
        command=resolved_command,
        args=resolved_args or [],
        env=server_env,
    )


class ClaudeMemHooks:
    """Facade composing all 7 CMEM Antigravity SDK hooks and MCP helpers."""

    def __init__(
        self,
        config: ClaudeMemConfig | None = None,
        *,
        client: ClaudeMemClient | None = None,
        session_id: str | None = None,
        initial_prompt: str = "",
        on_context_ready: ContextCallback | None = None,
    ) -> None:
        self.config = config or (client.config if client else ClaudeMemConfig.from_env())
        self.client = client or ClaudeMemClient(self.config)
        self.session_start = CMEMSessionStartHook(
            self.client,
            session_id=session_id,
            initial_prompt=initial_prompt,
            on_context_ready=on_context_ready,
        )
        self.pre_turn = CMEMPreTurnHook(self.client)
        self.post_tool_call = CMEMPostToolCallHook(self.client)
        self.on_tool_error = CMEMOnToolErrorHook(self.client)
        self.post_turn = CMEMPostTurnHook(self.client)
        self.on_compaction = CMEMOnCompactionHook(
            self.client, on_context_ready=on_context_ready
        )
        self.on_session_end = CMEMOnSessionEndHook(self.client)

    @property
    def session_id(self) -> str | None:
        return self.client.active_session_id

    @property
    def project(self) -> str:
        return self.config.resolved_project

    @property
    def recalled_count(self) -> int:
        return self.client.recalled_count

    @property
    def captured_observations(self) -> int:
        return self.client.captured_observations

    @property
    def last_tool_error(self) -> str | None:
        return self.client.last_tool_error

    def hooks(self) -> list[hooks.Hook]:
        """Returns all 7 lifecycle hooks for LocalAgentConfig(hooks=...)."""
        return [
            self.session_start,
            self.pre_turn,
            self.post_tool_call,
            self.on_tool_error,
            self.post_turn,
            self.on_compaction,
            self.on_session_end,
        ]

    def otel_hooks(self, agent_name: str = "Antigravity") -> list[hooks.Hook]:
        """Returns CMEM-enriched OpenTelemetry hooks (requires [otel] extras)."""
        from claude_mem_antigravity.otel import get_cmem_otel_hooks

        return get_cmem_otel_hooks(agent_name=agent_name, cmem_hooks=self)

    def build_mcp_server(self, **kwargs: Any) -> types.McpStdioServer:
        return build_cmem_mcp_server(self.config, **kwargs)
