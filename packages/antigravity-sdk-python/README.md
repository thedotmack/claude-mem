# claude-mem-antigravity

Persistent cross-session and cross-agent memory hooks and optional OpenTelemetry span enricher for the [Google Antigravity Python SDK](https://antigravity.google/docs/sdk/lifecycle).

## Why a Dedicated SDK Hook Pack?

Unlike the Antigravity App and `agy` CLI, the `google-antigravity` Python SDK does **not** automatically load `~/.gemini/config/plugins/` or `~/.gemini/config/mcp_config.json`. `claude-mem-antigravity` bridges that gap natively with typed `google.antigravity.hooks` implementations and an `McpStdioServer` builder.

## Installation

```bash
pip install claude-mem-antigravity
```

With optional OpenTelemetry span enrichment:

```bash
pip install "claude-mem-antigravity[otel]"
```

With `uv`:

```bash
uv add claude-mem-antigravity
# or with OTel:
uv add "claude-mem-antigravity[otel]"
```

## Quickstart

```python
from google.antigravity import Agent, LocalAgentConfig
from claude_mem_antigravity import (
    ClaudeMemConfig,
    ClaudeMemHooks,
    build_cmem_mcp_server,
)

cmem = ClaudeMemHooks(ClaudeMemConfig.from_env(cwd="/path/to/repo"))

config = LocalAgentConfig(
    model="gemini-3.1-pro",
    hooks=cmem.hooks(),
    mcp_servers=[build_cmem_mcp_server(cmem.config)],
)

agent = Agent(config=config)
```

### Injecting Recalled Context

Pass `on_context_ready` to `ClaudeMemHooks(...)` or read `context.get_state("cmem_startup_context")` after `OnSessionStartHook` / `OnCompactionHook` runs:

```python
def handle_context(memory_text: str, context) -> None:
    print("Loaded CMEM context:", memory_text)

cmem = ClaudeMemHooks(on_context_ready=handle_context)
```

## Included Lifecycle Hooks

| Class | SDK Base Class | Behavior |
| :--- | :--- | :--- |
| `CMEMSessionStartHook` | `OnSessionStartHook` | Drains offline spool, registers session (`POST /api/sessions/init`), fetches startup context (`GET /api/context/inject`), stores `cmem_startup_context` on `SessionContext`. |
| `CMEMPreTurnHook` | `PreTurnHook` | Extracts user prompt from `types.Content`, strips/redacts secrets, records prompt, always returns `HookResult(allow=True)` (fail-open). |
| `CMEMPostToolCallHook` | `PostToolCallHook` | Captures `types.ToolResult`, filters UI-noise and recursive memory reads, redacts & caps payloads at 8KB, enqueues observation. |
| `CMEMOnToolErrorHook` | `OnToolErrorHook` | Records failed tool observation (`is_error=True`) and returns `None` so Antigravity's default error formatting stays intact. |
| `CMEMPostTurnHook` | `PostTurnHook` | Captures assistant turn response as `AntigravityProvider` observation. |
| `CMEMOnCompactionHook` | `OnCompactionHook` | Refreshes compact memory timeline into `HookContext` after context compaction. |
| `CMEMOnSessionEndHook` | `OnSessionEndHook` | Flushes pending background tasks and triggers `POST /api/sessions/summarize`. |

## Optional OpenTelemetry Span Enrichment

`claude_mem_antigravity` never requires `opentelemetry` at import time. When `claude-mem-antigravity[otel]` is installed, wrap the SDK OTel hooks so `cmem.*` attributes are attached **before** `OTelSessionEndHook`, `OTelPostTurnHook`, `OTelPostToolCallHook`, and `OTelOnToolErrorHook` call `span.end()`:

```python
from claude_mem_antigravity import ClaudeMemHooks, get_cmem_otel_hooks

cmem = ClaudeMemHooks()
config = LocalAgentConfig(
    hooks=cmem.hooks() + get_cmem_otel_hooks(agent_name="MyAgent", cmem_hooks=cmem),
    mcp_servers=[cmem.build_mcp_server()],
)
```

Recorded span attributes:
- `cmem.session_id`
- `cmem.project`
- `cmem.recalled_count`
- `cmem.captured_observations`
- `cmem.platform_source`
- `cmem.last_tool_error` *(when a tool error occurred)*

## Privacy, Redaction & Fail-Open Guarantees

- **Fail-open:** All hooks catch transport/worker errors and fall back to Cloud Sync (when `CMEM_API_KEY` is set) or an atomic offline disk spool (`~/.claude-mem/antigravity-sdk-spool/`), without blocking or aborting agent execution.
- **Privacy & Redaction:** `<private>...</private>` blocks are stripped and common credentials (API keys, JWTs, PEM private keys, Bearer tokens, URL passwords) are redacted before HTTP/spool unless `CLAUDE_MEM_REDACT_ENABLED=false`.
- **8KB Payload Cap:** Oversized tool inputs/outputs are capped head+tail with `<elided reason="oversize" />`.
- **Noise Filtering:** UI-only orchestration tools (`update_focus`, `update_steps`, `ask_question`, `list_plugin_accounts`, read-only `manage_task`) and recursive CMEM read calls are filtered automatically.
