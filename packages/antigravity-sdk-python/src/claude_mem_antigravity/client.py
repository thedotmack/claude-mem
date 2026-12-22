"""Fail-open HTTP/Cloud/spool transport and capture hygiene for CMEM Antigravity SDK."""

from __future__ import annotations

import asyncio
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
import json
import os
from pathlib import Path
import re
import secrets
import time
from typing import Any
import urllib.error
import urllib.parse
import urllib.request

DEFAULT_WORKER_HOST = "127.0.0.1"
DEFAULT_WORKER_PORT = 37701
DEFAULT_CLOUD_URL = "https://api.cmem.ai"
DEFAULT_RESULT_MAX_CHARS = 8192
DEFAULT_PLATFORM_SOURCE = "antigravity-sdk"
OVERSIZE_MARKER = '\n<elided reason="oversize" />\n'

UI_NOISE_TOOLS: frozenset[str] = frozenset(
    {
        "update_focus",
        "update_steps",
        "ask_question",
        "list_plugin_accounts",
    }
)

RECURSIVE_MEMORY_TOOLS: frozenset[str] = frozenset(
    {
        "search",
        "timeline",
        "get_observations",
        "get_summaries",
        "get_tool_uses",
        "get_transcript_segment",
        "reobserve_transcript",
        "save_meta_observation",
        "session_start_context",
        "observation_search",
        "observation_context",
        "memory_search",
        "memory_context",
        "get_review_stack",
        "import_review_cards",
        "smart_outline",
        "mem_search",
        "dumb_search",
    }
)

MEMORY_MCP_SERVERS: tuple[str, ...] = tuple(
    sorted(
        (
            "claude-mem_claude-mem",
            "claude-mem_cmem",
            "cmem_claude-mem",
            "cmem_cmem",
            "claude-mem-ro",
            "claude-mem",
            "claude_mem",
            "mcp-search",
            "mcp_search",
            "cmem",
        ),
        key=len,
        reverse=True,
    )
)

CLAUDE_MEM_SERVER_RE = re.compile(
    r"(?:^|[-_:./])(?:claude[-_]mem|mcp[-_]search|cmem)(?:$|[-_:./])",
    re.IGNORECASE,
)
BRAIN_SCRATCH_RE = re.compile(
    r"(?:^|[\\/])(?:\.gemini[\\/])?antigravity(?:-(?:cli|ide))?[\\/]brain[\\/][^\\/]+[\\/]scratch[\\/]?$",
    re.IGNORECASE,
)
PRIVATE_TAG_RE = re.compile(r"<private\b[^>]*>[\s\S]*?</private>", re.IGNORECASE)
CONTEXT_TAG_RE = re.compile(
    r"<claude-mem-context\b[^>]*>[\s\S]*?</claude-mem-context>",
    re.IGNORECASE,
)
SYSTEM_REMINDER_RE = re.compile(
    r"<system-reminder\b[^>]*>[\s\S]*?</system-reminder>",
    re.IGNORECASE,
)
ADDITIONAL_METADATA_RE = re.compile(
    r"<ADDITIONAL_METADATA>[\s\S]*?</ADDITIONAL_METADATA>"
)
USER_SETTINGS_CHANGE_RE = re.compile(
    r"<USER_SETTINGS_CHANGE>[\s\S]*?</USER_SETTINGS_CHANGE>"
)
USER_REQUEST_RE = re.compile(r"^<USER_REQUEST>([\s\S]*)</USER_REQUEST>$")

SECRET_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    (
        "private_key_pem",
        re.compile(
            r"-----BEGIN (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----[\s\S]*?-----END (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----"
        ),
    ),
    (
        "url_credentials",
        re.compile(
            r"(\b[a-z][a-z0-9+.-]*://[^\s:/@'\"<>]*:)(?![${<])[^\s/@'\"<>]+(?=@)",
            re.IGNORECASE,
        ),
    ),
    ("aws_access_key", re.compile(r"(?:AKIA|ASIA)[0-9A-Z]{16}")),
    (
        "aws_secret_key",
        re.compile(
            r"((?:aws_secret_access_key|\bSecretAccessKey)(?:\\{0,3}[\"'])?\s{0,8}[=:]\s{0,8}(?:\\{0,3}[\"'])?)[A-Za-z0-9/+=]{40}",
            re.IGNORECASE,
        ),
    ),
    (
        "github_pat",
        re.compile(r"\bgh[oprsu]_[A-Za-z0-9]{36}\b|\bgithub_pat_[A-Za-z0-9_]{82}\b"),
    ),
    ("anthropic_key", re.compile(r"\bsk-ant-[A-Za-z0-9_-]{20,}(?!\w)")),
    ("openai_key", re.compile(r"\bsk-(?!ant-)[A-Za-z0-9_-]{20,}(?!\w)")),
    ("google_api_key", re.compile(r"\bAIza[0-9A-Za-z_-]{35}(?!\w)")),
    (
        "google_oauth_token",
        re.compile(r"\bya29\.(?:c\.)?[0-9A-Za-z_-]{20,}(?!\w)"),
    ),
    (
        "stripe_key",
        re.compile(
            r"\b(?:(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{24,}|whsec_[A-Za-z0-9]{32,})\b"
        ),
    ),
    (
        "slack_token",
        re.compile(r"\b(?:xox[abeprs]|xapp)-[A-Za-z0-9-]{10,}(?!\w)"),
    ),
    (
        "jwt",
        re.compile(
            r"\beyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(?!\w)"
        ),
    ),
    ("npm_token", re.compile(r"\bnpm_[A-Za-z0-9]{36}\b")),
    (
        "claude_mem_key",
        re.compile(r"\b(?:cmem|cm_pro)_[A-Za-z0-9_-]{16,}(?!\w)"),
    ),
    (
        "bearer_token",
        re.compile(
            r"(\bAuthorization\s{0,4}:\s{0,4}Bearer\s{1,4})[A-Za-z0-9._\-+/=~]{16,}",
            re.IGNORECASE,
        ),
    ),
    (
        "cookie_header",
        re.compile(
            r"(\b(?:set-)?cookie\s{0,4}:\s{0,4})[^\r\n\"'`<>]{8,}",
            re.IGNORECASE,
        ),
    ),
)

SPOOL_KIND_ROUTES: dict[str, str] = {
    "session_init": "/api/sessions/init",
    "observation": "/api/sessions/observations",
    "summarize": "/api/sessions/summarize",
}


def _string_or_none(value: Any) -> str | None:
    if isinstance(value, str):
        stripped = value.strip()
        if stripped:
            return stripped
    return None


def _parse_port(value: Any, fallback: int = DEFAULT_WORKER_PORT) -> int:
    try:
        port = int(value)
    except (TypeError, ValueError):
        return fallback
    return port if 1 <= port <= 65535 else fallback


def _resolve_home_dir(env: Mapping[str, str]) -> Path:
    from_env = _string_or_none(env.get("HOME")) or _string_or_none(env.get("USERPROFILE"))
    return Path(from_env) if from_env else Path.home()


def _resolve_data_dir(env: Mapping[str, str]) -> Path:
    override = _string_or_none(env.get("CLAUDE_MEM_DATA_DIR"))
    if override:
        return Path(override).expanduser().resolve()
    return _resolve_home_dir(env) / ".claude-mem"


def _load_user_settings(data_dir: Path) -> dict[str, Any]:
    settings_path = data_dir / "settings.json"
    try:
        if not settings_path.is_file():
            return {}
        raw = settings_path.read_text(encoding="utf-8-sig").strip()
        if not raw:
            return {}
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, dict) else {}
    except Exception:
        return {}


def is_brain_scratch_path(cwd: str | Path | None) -> bool:
    if cwd is None:
        return False
    return bool(BRAIN_SCRATCH_RE.search(str(cwd).strip()))


def resolve_project_name(
    cwd: str | Path | None = None,
    *,
    env: Mapping[str, str] | None = None,
) -> str:
    active_env = env if env is not None else os.environ
    cwd_str = str(cwd) if cwd is not None else os.getcwd()
    if is_brain_scratch_path(cwd_str):
        return (
            _string_or_none(active_env.get("CLAUDE_MEM_ANTIGRAVITY_GENERAL_PROJECT"))
            or "antigravity-general"
        )
    cleaned = cwd_str.rstrip("/\\")
    if not cleaned:
        return "unknown-project"
    return Path(cleaned).name or "unknown-project"


def strip_memory_tags(text: str) -> str:
    """Strip <private>, <claude-mem-context>, and <system-reminder> blocks."""
    if not isinstance(text, str):
        return ""
    stripped = PRIVATE_TAG_RE.sub("", text)
    stripped = CONTEXT_TAG_RE.sub("", stripped)
    stripped = SYSTEM_REMINDER_RE.sub("", stripped)
    return stripped


def unwrap_user_input(text: str) -> str:
    if not isinstance(text, str):
        return ""
    has_private = bool(re.search(r"<private\b", text, re.IGNORECASE))
    stripped = ADDITIONAL_METADATA_RE.sub("", text)
    stripped = USER_SETTINGS_CHANGE_RE.sub("", stripped).strip()
    match = USER_REQUEST_RE.match(stripped)
    inner = match.group(1).strip() if match else stripped
    if has_private and not re.search(r"<private\b", inner, re.IGNORECASE):
        return text.strip()
    return inner


def redact_text(
    text: str,
    *,
    redact_enabled: bool | None = None,
    env: Mapping[str, str] | None = None,
) -> str:
    """Redact common secrets unless CLAUDE_MEM_REDACT_ENABLED is 'false'."""
    if not isinstance(text, str):
        return text
    active_env = env if env is not None else os.environ
    if redact_enabled is None:
        redact_enabled = active_env.get("CLAUDE_MEM_REDACT_ENABLED", "").lower() != "false"
    if not redact_enabled:
        return text
    result = text
    for name, pattern in SECRET_PATTERNS:
        if pattern.groups:
            result = pattern.sub(rf"\g<1><redacted type='{name}'/>", result)
        else:
            result = pattern.sub(f"<redacted type='{name}'/>", result)
    return result


def cap_text_head_tail(text: str, max_chars: int = DEFAULT_RESULT_MAX_CHARS) -> str:
    """Cap oversized payloads with an explicit head+tail marker (default 8KB)."""
    if not isinstance(text, str) or len(text) <= max_chars:
        return text
    head = max(1, max_chars // 2)
    tail = max(1, max_chars - head)
    return text[:head] + OVERSIZE_MARKER + text[-tail:]


def sanitize_payload(
    value: Any,
    *,
    max_chars: int = DEFAULT_RESULT_MAX_CHARS,
    redact_enabled: bool | None = None,
    env: Mapping[str, str] | None = None,
) -> Any:
    """Strip <private>/memory tags, redact secrets, and cap size at max_chars."""
    if isinstance(value, str):
        stripped = strip_memory_tags(value)
        redacted = redact_text(stripped, redact_enabled=redact_enabled, env=env)
        return cap_text_head_tail(redacted, max_chars)

    if isinstance(value, (dict, list, tuple)):
        try:
            serialized = json.dumps(value, default=str)
        except Exception:
            serialized = str(value)
        stripped = strip_memory_tags(serialized)
        redacted = redact_text(stripped, redact_enabled=redact_enabled, env=env)
        if len(redacted) > max_chars:
            return cap_text_head_tail(redacted, max_chars)
        if redacted != serialized:
            try:
                return json.loads(redacted)
            except Exception:
                return redacted
        return value

    if value is None or isinstance(value, (bool, int, float)):
        return value

    return sanitize_payload(
        str(value),
        max_chars=max_chars,
        redact_enabled=redact_enabled,
        env=env,
    )


def normalize_tool_name(
    raw_name: Any,
    tool_input: Any = None,
    server_name: str | None = None,
) -> tuple[str, Any]:
    tool_name = str(raw_name) if raw_name is not None else ""
    normalized_input = tool_input

    if (
        tool_name == "call_mcp_tool"
        and isinstance(tool_input, Mapping)
    ):
        srv = _string_or_none(tool_input.get("ServerName"))
        tool = _string_or_none(tool_input.get("ToolName"))
        if srv and tool:
            tool_name = f"mcp__{srv}__{tool}"
            normalized_input = tool_input.get("Arguments", {})

    srv_clean = _string_or_none(server_name)
    if srv_clean and tool_name and not tool_name.startswith("mcp__"):
        tool_name = f"mcp__{srv_clean}__{tool_name}"

    if tool_name:
        for srv in MEMORY_MCP_SERVERS:
            prefix = f"mcp_{srv}_"
            if tool_name.startswith(prefix) and len(tool_name) > len(prefix):
                tool_name = f"mcp__{srv}__{tool_name[len(prefix):]}"
                break

    return tool_name, normalized_input


def is_ui_noise_tool(tool_name: str | None, tool_input: Any = None) -> bool:
    if not tool_name:
        return False
    if tool_name in UI_NOISE_TOOLS:
        return True
    if tool_name == "manage_task" and isinstance(tool_input, Mapping):
        raw_action = tool_input.get("Action") or tool_input.get("action")
        action = raw_action.strip().lower() if isinstance(raw_action, str) else ""
        if action in ("list", "status"):
            return True
    return False


def is_recursive_memory_tool(tool_name: str | None) -> bool:
    if not tool_name or not isinstance(tool_name, str):
        return False
    if tool_name.startswith("memory_"):
        return True
    if tool_name in RECURSIVE_MEMORY_TOOLS:
        return True
    if not tool_name.startswith("mcp__"):
        return False
    parts = tool_name.split("__")
    if len(parts) < 3 or not CLAUDE_MEM_SERVER_RE.search(parts[1]):
        return False
    return "__".join(parts[2:]) in RECURSIVE_MEMORY_TOOLS


def extract_content_text(content: Any) -> str:
    """Extract plain text from google.antigravity.types.Content or primitives."""
    if content is None:
        return ""
    if isinstance(content, str):
        return content
    if isinstance(content, Sequence) and not isinstance(content, (bytes, bytearray)):
        parts = [extract_content_text(item) for item in content]
        return "\n".join(p for p in parts if p)
    if isinstance(content, Mapping):
        for key in ("text", "command", "prompt", "name", "path"):
            val = content.get(key)
            if isinstance(val, str) and val.strip():
                return val
        return ""
    for attr in ("text", "command", "prompt", "name", "path"):
        val = getattr(content, attr, None)
        if isinstance(val, str) and val.strip():
            return val
    return ""


@dataclass(slots=True)
class ClaudeMemConfig:
    """Configuration for connecting the Antigravity Python SDK to CMEM."""

    base_url: str = f"http://{DEFAULT_WORKER_HOST}:{DEFAULT_WORKER_PORT}"
    worker_host: str = DEFAULT_WORKER_HOST
    worker_port: int = DEFAULT_WORKER_PORT
    local_api_token: str | None = None
    project: str | None = None
    cwd: str = field(default_factory=os.getcwd)
    platform_source: str = DEFAULT_PLATFORM_SOURCE
    telemetry_platform_source: str = DEFAULT_PLATFORM_SOURCE
    data_dir: Path = field(default_factory=lambda: _resolve_data_dir(os.environ))
    spool_dir: Path = field(
        default_factory=lambda: _resolve_data_dir(os.environ) / "antigravity-sdk-spool"
    )
    cloud_api_key: str | None = None
    cloud_base_url: str = DEFAULT_CLOUD_URL
    cloud_project_id: str | None = None
    cloud_only: bool = False
    redact_enabled: bool = True
    max_result_chars: int = DEFAULT_RESULT_MAX_CHARS
    context_timeout_s: float = 1.5
    fire_and_forget_timeout_s: float = 0.25
    include_all_sources: bool = False

    @property
    def cloud_sync_enabled(self) -> bool:
        return bool(self.cloud_api_key)

    @property
    def resolved_project(self) -> str:
        return self.project or resolve_project_name(self.cwd)

    @classmethod
    def from_env(
        cls,
        *,
        cwd: str | Path | None = None,
        project: str | None = None,
        platform_source: str | None = None,
        env: Mapping[str, str] | None = None,
    ) -> ClaudeMemConfig:
        active_env = env if env is not None else os.environ
        data_dir = _resolve_data_dir(active_env)
        settings = _load_user_settings(data_dir)

        def pick(keys: Sequence[str], default: str = "") -> str:
            for k in keys:
                val = _string_or_none(active_env.get(k))
                if val is not None:
                    return val
            for k in keys:
                val = _string_or_none(settings.get(k))
                if val is not None:
                    return val
            return default

        host = pick(["CLAUDE_MEM_WORKER_HOST"], DEFAULT_WORKER_HOST)
        port = _parse_port(
            pick(["CLAUDE_MEM_WORKER_PORT"], str(DEFAULT_WORKER_PORT)),
            DEFAULT_WORKER_PORT,
        )
        explicit_url = pick(["CLAUDE_MEM_WORKER_URL"], "")
        if explicit_url:
            base_url = explicit_url.rstrip("/")
        else:
            host_fmt = f"[{host}]" if ":" in host and not host.startswith("[") else host
            base_url = f"http://{host_fmt}:{port}"

        token = _string_or_none(active_env.get("CLAUDE_MEM_LOCAL_API_TOKEN"))
        if not token:
            token_path = data_dir / "local-api-token"
            try:
                if token_path.is_file():
                    token = _string_or_none(token_path.read_text(encoding="utf-8"))
            except Exception:
                token = None

        cloud_api_key = pick(
            [
                "CMEM_API_KEY",
                "CLAUDE_MEM_SERVER_API_KEY",
                "CLAUDE_MEM_API_KEY",
                "CLAUDE_MEM_SERVER_BETA_API_KEY",
            ],
            "",
        ) or None
        cloud_base_url = pick(
            [
                "CMEM_CLOUD_URL",
                "CLAUDE_MEM_SERVER_URL",
                "CLAUDE_MEM_SERVER_BETA_URL",
            ],
            DEFAULT_CLOUD_URL,
        ).rstrip("/")
        cloud_project_id = pick(
            [
                "CMEM_PROJECT_ID",
                "CLAUDE_MEM_SERVER_PROJECT_ID",
                "CLAUDE_MEM_SERVER_BETA_PROJECT_ID",
            ],
            "",
        ) or None

        cloud_only_raw = active_env.get("CMEM_CLOUD_ONLY", "").strip().lower()
        cloud_only = cloud_only_raw in ("1", "true")

        redact_raw = pick(["CLAUDE_MEM_REDACT_ENABLED"], "true").lower()
        redact_enabled = redact_raw != "false"

        include_all_raw = pick(["CLAUDE_MEM_SESSION_START_INCLUDE_ALL_SOURCES"], "false").lower()
        include_all_sources = include_all_raw == "true"

        plugin_data_override = (
            _string_or_none(active_env.get("CMEM_PLUGIN_DATA"))
            or _string_or_none(active_env.get("PLUGIN_DATA"))
        )
        if plugin_data_override and "${" not in plugin_data_override:
            spool_dir = Path(plugin_data_override).expanduser().resolve() / "spool"
        else:
            spool_dir = data_dir / "antigravity-sdk-spool"

        resolved_cwd = str(cwd) if cwd is not None else os.getcwd()
        resolved_platform = (
            platform_source
            or _string_or_none(active_env.get("CLAUDE_MEM_PLATFORM_SOURCE"))
            or DEFAULT_PLATFORM_SOURCE
        )

        return cls(
            base_url=base_url,
            worker_host=host,
            worker_port=port,
            local_api_token=token,
            project=project,
            cwd=resolved_cwd,
            platform_source=resolved_platform,
            telemetry_platform_source=resolved_platform,
            data_dir=data_dir,
            spool_dir=spool_dir,
            cloud_api_key=cloud_api_key,
            cloud_base_url=cloud_base_url,
            cloud_project_id=cloud_project_id,
            cloud_only=cloud_only,
            redact_enabled=redact_enabled,
            include_all_sources=include_all_sources,
        )


class ClaudeMemClient:
    """Fail-open async/sync client for the local CMEM worker, Cloud Sync, and disk spool."""

    def __init__(self, config: ClaudeMemConfig | None = None) -> None:
        self.config = config or ClaudeMemConfig.from_env()
        self._pending_tasks: set[asyncio.Task[Any]] = set()
        self.recalled_count: int = 0
        self.captured_observations: int = 0
        self.last_tool_error: str | None = None
        self.active_session_id: str | None = None

    def _auth_headers(self) -> dict[str, str]:
        headers = {"Content-Type": "application/json"}
        if self.config.local_api_token:
            headers["Authorization"] = f"Bearer {self.config.local_api_token}"
        return headers

    def _sync_http_json(
        self,
        url: str,
        *,
        method: str = "GET",
        headers: Mapping[str, str] | None = None,
        body: Any = None,
        timeout_s: float = 1.5,
    ) -> tuple[bool, int, str, Any]:
        req_headers = dict(headers or {})
        data: bytes | None = None
        if body is not None:
            serialized = body if isinstance(body, str) else json.dumps(body)
            data = serialized.encode("utf-8")
            req_headers.setdefault("Content-Type", "application/json")
        request = urllib.request.Request(
            url,
            data=data,
            headers=req_headers,
            method=method,
        )
        try:
            with urllib.request.urlopen(request, timeout=timeout_s) as resp:
                status = getattr(resp, "status", 200)
                text = resp.read().decode("utf-8", errors="replace")
                parsed: Any = None
                if text.strip():
                    try:
                        parsed = json.loads(text)
                    except Exception:
                        parsed = None
                return (200 <= status < 300), status, text, parsed
        except urllib.error.HTTPError as err:
            text = ""
            try:
                text = err.read().decode("utf-8", errors="replace")
            except Exception:
                text = ""
            return False, err.code, text, None

    async def _http_json(
        self,
        url: str,
        *,
        method: str = "GET",
        headers: Mapping[str, str] | None = None,
        body: Any = None,
        timeout_s: float = 1.5,
    ) -> tuple[bool, int, str, Any]:
        return await asyncio.to_thread(
            self._sync_http_json,
            url,
            method=method,
            headers=headers,
            body=body,
            timeout_s=timeout_s,
        )

    def write_spool_fallback(self, kind: str, payload: dict[str, Any]) -> Path | None:
        try:
            self.config.spool_dir.mkdir(parents=True, exist_ok=True)
            ts = int(time.time() * 1000)
            nonce = secrets.token_hex(4)
            target = self.config.spool_dir / f"{kind}-{ts}-{os.getpid()}-{nonce}.json"
            tmp = Path(f"{target}.tmp")
            envelope = {
                "kind": kind,
                "enqueuedAtEpochMs": ts,
                "payload": payload,
            }
            tmp.write_text(json.dumps(envelope) + "\n", encoding="utf-8")
            os.replace(tmp, target)
            return target
        except Exception:
            return None

    def _build_cloud_request(
        self,
        kind: str,
        payload: dict[str, Any],
        project: str,
    ) -> tuple[str, dict[str, Any]]:
        project_id = self.config.cloud_project_id or project or "antigravity-general"
        occurred_at = payload.get("enqueuedAtEpochMs")
        if not isinstance(occurred_at, (int, float)):
            occurred_at = int(time.time() * 1000)
        platform_source = self.config.platform_source

        if kind == "session_init":
            return (
                "/v1/sessions/start",
                {
                    "projectId": project_id,
                    "externalSessionId": payload.get("contentSessionId"),
                    "contentSessionId": payload.get("contentSessionId"),
                    "platformSource": platform_source,
                    "metadata": {
                        "project": payload.get("project") or project,
                        "prompt": payload.get("prompt"),
                    },
                },
            )

        if kind == "summarize":
            return (
                "/v1/events",
                {
                    "projectId": project_id,
                    "contentSessionId": payload.get("contentSessionId"),
                    "platformSource": platform_source,
                    "sourceType": "hook",
                    "eventType": "assistant_message",
                    "occurredAtEpoch": occurred_at,
                    "payload": {
                        "last_assistant_message": payload.get("last_assistant_message"),
                        "platformSource": platform_source,
                    },
                },
            )

        tool_payload: dict[str, Any] = {
            "tool_name": payload.get("tool_name"),
            "tool_input": payload.get("tool_input"),
            "tool_response": payload.get("tool_response"),
            "cwd": payload.get("cwd"),
            "platformSource": platform_source,
        }
        if payload.get("toolUseId"):
            tool_payload["tool_use_id"] = payload["toolUseId"]
        return (
            "/v1/events",
            {
                "projectId": project_id,
                "contentSessionId": payload.get("contentSessionId"),
                "platformSource": platform_source,
                "sourceType": "hook",
                "eventType": "tool_use",
                "occurredAtEpoch": occurred_at,
                "payload": tool_payload,
            },
        )

    async def _post_worker_or_spool(
        self,
        route: str,
        kind: str,
        payload: dict[str, Any],
        *,
        timeout_s: float | None = None,
        project: str | None = None,
    ) -> dict[str, Any]:
        effective_timeout = (
            timeout_s if timeout_s is not None else self.config.fire_and_forget_timeout_s
        )
        effective_project = project or self.config.resolved_project

        if not self.config.cloud_only:
            try:
                ok, _, _, _ = await self._http_json(
                    f"{self.config.base_url}{route}",
                    method="POST",
                    headers=self._auth_headers(),
                    body=payload,
                    timeout_s=effective_timeout,
                )
                if ok:
                    return {"delivered": True, "transport": "local-worker"}
            except Exception:
                pass

        if self.config.cloud_sync_enabled and self.config.cloud_api_key:
            try:
                cloud_path, cloud_body = self._build_cloud_request(
                    kind, payload, effective_project
                )
                ok, _, _, _ = await self._http_json(
                    f"{self.config.cloud_base_url}{cloud_path}",
                    method="POST",
                    headers={
                        "Content-Type": "application/json",
                        "Authorization": f"Bearer {self.config.cloud_api_key}",
                    },
                    body=cloud_body,
                    timeout_s=effective_timeout,
                )
                if ok:
                    return {"delivered": True, "transport": "cloud"}
            except Exception:
                pass

        if not self.config.cloud_only:
            spooled = self.write_spool_fallback(kind, payload)
            return {
                "delivered": False,
                "transport": "spool",
                "spoolPath": str(spooled) if spooled else None,
            }

        return {"delivered": False, "transport": "dropped"}

    async def health(self, timeout_s: float = 0.5) -> dict[str, Any]:
        if self.config.cloud_only:
            return {"healthy": False, "status": 0, "mode": "cloud-only"}
        try:
            ok, status, _, data = await self._http_json(
                f"{self.config.base_url}/api/health",
                method="GET",
                headers=self._auth_headers(),
                timeout_s=timeout_s,
            )
            return {"healthy": ok, "status": status, "data": data}
        except Exception as err:
            return {"healthy": False, "status": 0, "error": str(err)}

    async def fetch_context(
        self,
        *,
        project: str | None = None,
        cwd: str | None = None,
        compact: bool = False,
    ) -> str:
        effective_cwd = cwd or self.config.cwd
        effective_project = project or self.config.resolved_project

        if not self.config.cloud_only:
            try:
                params: dict[str, str] = {}
                if effective_project:
                    params["projects"] = effective_project
                if effective_cwd:
                    params["cwd"] = effective_cwd
                if not self.config.include_all_sources:
                    params["platformSource"] = self.config.platform_source
                if compact:
                    params["compact"] = "true"
                query = urllib.parse.urlencode(params)
                ok, _, text, parsed = await self._http_json(
                    f"{self.config.base_url}/api/context/inject?{query}",
                    method="GET",
                    headers=self._auth_headers(),
                    timeout_s=self.config.context_timeout_s,
                )
                if ok and text.strip():
                    if isinstance(parsed, dict) and isinstance(parsed.get("context"), str):
                        return parsed["context"]
                    return text
            except Exception:
                pass

        if self.config.cloud_sync_enabled and self.config.cloud_api_key:
            try:
                project_id = self.config.cloud_project_id or effective_project
                ok, _, _, parsed = await self._http_json(
                    f"{self.config.cloud_base_url}/v1/context",
                    method="POST",
                    headers={
                        "Content-Type": "application/json",
                        "Authorization": f"Bearer {self.config.cloud_api_key}",
                    },
                    body={
                        "projectId": project_id,
                        "platformSource": self.config.platform_source,
                        "folderProjects": [effective_project],
                    },
                    timeout_s=self.config.context_timeout_s,
                )
                if ok and isinstance(parsed, dict) and isinstance(parsed.get("context"), str):
                    return parsed["context"]
            except Exception:
                pass

        return ""

    async def init_session(
        self,
        session_id: str,
        *,
        prompt: str = "",
        cwd: str | None = None,
        project: str | None = None,
    ) -> dict[str, Any]:
        self.active_session_id = session_id
        effective_cwd = cwd or self.config.cwd
        effective_project = project or self.config.resolved_project
        safe_prompt = ""
        if prompt:
            unwrapped = unwrap_user_input(prompt)
            safe_prompt = redact_text(
                strip_memory_tags(unwrapped),
                redact_enabled=self.config.redact_enabled,
            ).strip()

        payload = {
            "contentSessionId": session_id,
            "project": effective_project,
            "prompt": safe_prompt,
            "cwd": effective_cwd,
            "platformSource": self.config.platform_source,
            "telemetryPlatformSource": self.config.telemetry_platform_source,
        }
        return await self._post_worker_or_spool(
            "/api/sessions/init",
            "session_init",
            payload,
            timeout_s=self.config.context_timeout_s,
            project=effective_project,
        )

    async def record_observation(
        self,
        session_id: str,
        *,
        tool_name: str,
        tool_input: Any = None,
        tool_response: Any = None,
        tool_use_id: str | None = None,
        cwd: str | None = None,
        project: str | None = None,
        is_error: bool = False,
        error_message: str | None = None,
    ) -> dict[str, Any]:
        effective_cwd = cwd or self.config.cwd
        effective_project = project or self.config.resolved_project
        safe_input = sanitize_payload(
            tool_input if tool_input is not None else {},
            max_chars=self.config.max_result_chars,
            redact_enabled=self.config.redact_enabled,
        )
        if is_error:
            safe_error = sanitize_payload(
                error_message or "Tool execution failed",
                max_chars=self.config.max_result_chars,
                redact_enabled=self.config.redact_enabled,
            )
            self.last_tool_error = str(safe_error)
            if tool_response is not None:
                safe_response: Any = {
                    "is_error": True,
                    "error": safe_error,
                    "result": sanitize_payload(
                        tool_response,
                        max_chars=self.config.max_result_chars,
                        redact_enabled=self.config.redact_enabled,
                    ),
                }
            else:
                safe_response = {"is_error": True, "error": safe_error}
        elif tool_response is not None:
            safe_response = sanitize_payload(
                tool_response,
                max_chars=self.config.max_result_chars,
                redact_enabled=self.config.redact_enabled,
            )
        else:
            safe_response = {"status": "completed"}

        payload: dict[str, Any] = {
            "contentSessionId": session_id,
            "platformSource": self.config.platform_source,
            "telemetryPlatformSource": self.config.telemetry_platform_source,
            "tool_name": tool_name,
            "tool_input": safe_input,
            "tool_response": safe_response,
            "cwd": effective_cwd,
            "enqueuedAtEpochMs": int(time.time() * 1000),
        }
        if tool_use_id:
            payload["toolUseId"] = tool_use_id

        self.captured_observations += 1
        return await self._post_worker_or_spool(
            "/api/sessions/observations",
            "observation",
            payload,
            timeout_s=self.config.fire_and_forget_timeout_s,
            project=effective_project,
        )

    async def summarize_session(
        self,
        session_id: str,
        *,
        last_assistant_message: str = "",
        cwd: str | None = None,
        project: str | None = None,
    ) -> dict[str, Any]:
        effective_cwd = cwd or self.config.cwd
        effective_project = project or self.config.resolved_project
        safe_message = sanitize_payload(
            last_assistant_message,
            max_chars=self.config.max_result_chars,
            redact_enabled=self.config.redact_enabled,
        )
        payload = {
            "contentSessionId": session_id,
            "platformSource": self.config.platform_source,
            "telemetryPlatformSource": self.config.telemetry_platform_source,
            "last_assistant_message": safe_message,
            "cwd": effective_cwd,
            "enqueuedAtEpochMs": int(time.time() * 1000),
        }
        return await self._post_worker_or_spool(
            "/api/sessions/summarize",
            "summarize",
            payload,
            timeout_s=self.config.fire_and_forget_timeout_s,
            project=effective_project,
        )

    async def drain_spool(self, *, max_batch: int = 50, timeout_s: float = 1.5) -> dict[str, int]:
        spool_dir = self.config.spool_dir
        if not spool_dir.is_dir():
            return {"drained": 0, "dropped": 0, "remaining": 0}

        entries = sorted(
            (p for p in spool_dir.iterdir() if p.is_file() and p.suffix == ".json"),
            key=lambda p: (p.stat().st_mtime_ns, p.name),
        )
        if not entries:
            return {"drained": 0, "dropped": 0, "remaining": 0}

        drained = 0
        dropped = 0
        for entry in entries[:max_batch]:
            try:
                parsed = json.loads(entry.read_text(encoding="utf-8"))
            except Exception:
                entry.unlink(missing_ok=True)
                dropped += 1
                continue

            kind = parsed.get("kind") if isinstance(parsed, dict) else None
            payload = parsed.get("payload") if isinstance(parsed, dict) else None
            route = SPOOL_KIND_ROUTES.get(kind) if isinstance(kind, str) else None
            if not route or not isinstance(payload, dict):
                entry.unlink(missing_ok=True)
                dropped += 1
                continue

            try:
                ok, status, _, _ = await self._http_json(
                    f"{self.config.base_url}{route}",
                    method="POST",
                    headers=self._auth_headers(),
                    body=payload,
                    timeout_s=timeout_s,
                )
                if ok:
                    entry.unlink(missing_ok=True)
                    drained += 1
                elif 400 <= status < 500 and status != 429:
                    entry.unlink(missing_ok=True)
                    dropped += 1
                else:
                    break
            except Exception:
                break

        remaining = sum(
            1 for p in spool_dir.iterdir() if p.is_file() and p.suffix == ".json"
        )
        return {"drained": drained, "dropped": dropped, "remaining": remaining}

    def track_task(self, coro: Any) -> asyncio.Task[Any]:
        task = asyncio.create_task(coro)
        self._pending_tasks.add(task)
        task.add_done_callback(self._pending_tasks.discard)
        return task

    async def flush(self, timeout_s: float = 2.0) -> None:
        if not self._pending_tasks:
            return
        pending = list(self._pending_tasks)
        try:
            await asyncio.wait_for(
                asyncio.gather(*pending, return_exceptions=True),
                timeout=timeout_s,
            )
        except Exception:
            pass
