#!/usr/bin/env python3
"""Goose Open Plugin hook bridge for Claude-Mem.

Reads Goose's HookContext JSON from stdin and forwards capture to the local
Claude-Mem worker. The worker owns privacy filtering, storage, and search, so
this script does not keep a second database.

Exit contract with Goose (`crates/goose/src/hooks/mod.rs`):
- Always exits 0 (fail-open; never crashes or blocks the host agent).
- On `SessionStart`: prints `{"banner": "..."}` JSON for `emit_collecting_banners`.
- On `Stop` and all other events: prints nothing on stdout so `emit_blocking`
  classifies the hook as `HookVerdict::Allow`.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import tempfile
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

PLATFORM_SOURCE = "goose"
WORKER_TIMEOUT_SECONDS = 1.5
GOOSE_TOM_MAX_BYTES = 65_536
DEFAULT_TOM_MAX_BYTES = 8_192
WORKER_PORT_BASE = 37700


def strip_private_spans(text: str) -> str:
    """Drop `<private>...</private>` spans before any local use of hook text.

    The worker applies the same rule when it stores an observation. This copy
    keeps a private prompt out of the optional digest file even when the worker
    is unreachable.
    """
    if not text:
        return ""
    result: list[str] = []
    depth = 0
    cursor = 0
    for match in re.finditer(r"<private(?=[\s>]|$)[^>]*>|</private\s*>", text, re.I):
        token = match.group(0)
        if token.lower().startswith("</"):
            if depth > 0:
                depth -= 1
                if depth == 0:
                    cursor = match.end()
        else:
            if depth == 0:
                result.append(text[cursor:match.start()])
            depth += 1
    if depth == 0:
        result.append(text[cursor:])
    return "".join(result)


def strip_private_value(value: Any) -> Any:
    """Remove private spans from hook text before it leaves this process."""
    if isinstance(value, str):
        return strip_private_spans(value)
    if isinstance(value, list):
        return [strip_private_value(item) for item in value]
    if isinstance(value, dict):
        return {key: strip_private_value(item) for key, item in value.items()}
    return value


def data_dir() -> Path:
    raw = os.environ.get("CLAUDE_MEM_DATA_DIR", "").strip()
    return Path(os.path.expanduser(raw)) if raw else Path.home() / ".claude-mem"


def read_settings() -> dict[str, Any]:
    path = data_dir() / "settings.json"
    try:
        document = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}
    if not isinstance(document, dict):
        return {}
    nested = document.get("env")
    if isinstance(nested, dict) and any(str(key).startswith("CLAUDE_MEM_") for key in nested):
        return nested
    return document


def parse_port(raw: Any) -> int | None:
    text = str(raw).strip() if raw is not None else ""
    if not text.isdigit():
        return None
    port = int(text)
    if 1 <= port <= 65535:
        return port
    return None


def default_worker_port() -> int:
    getuid = getattr(os, "getuid", None)
    if callable(getuid):
        return WORKER_PORT_BASE + (int(getuid()) % 100)
    return 37777


def worker_base_url() -> str:
    explicit = os.environ.get("CLAUDE_MEM_WORKER_URL", "").strip()
    if explicit:
        return explicit.rstrip("/")
    port = parse_port(os.environ.get("CLAUDE_MEM_WORKER_PORT"))
    if port is None:
        port = parse_port(read_settings().get("CLAUDE_MEM_WORKER_PORT"))
    if port is None:
        port_file = data_dir() / ".worker.port"
        try:
            port = parse_port(port_file.read_text(encoding="utf-8"))
        except OSError:
            port = None
    if port is None:
        port = default_worker_port()
    return f"http://127.0.0.1:{port}"


def post_worker(path: str, body: dict[str, Any]) -> dict[str, Any] | None:
    payload = json.dumps(body).encode("utf-8")
    request = urllib.request.Request(
        f"{worker_base_url()}{path}",
        data=payload,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=WORKER_TIMEOUT_SECONDS) as response:
            raw = response.read().decode("utf-8", errors="replace")
    except (urllib.error.URLError, TimeoutError, OSError, ValueError):
        return None
    if not raw.strip():
        return {}
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError:
        return {}
    return parsed if isinstance(parsed, dict) else {}


def get_worker_text(path: str, query: dict[str, str]) -> str | None:
    url = f"{worker_base_url()}{path}?{urllib.parse.urlencode(query)}"
    request = urllib.request.Request(url, method="GET")
    try:
        with urllib.request.urlopen(request, timeout=WORKER_TIMEOUT_SECONDS) as response:
            return response.read().decode("utf-8", errors="replace")
    except (urllib.error.URLError, TimeoutError, OSError, ValueError):
        return None


def session_id_of(ctx: dict[str, Any]) -> str:
    value = ctx.get("session_id")
    return value.strip() if isinstance(value, str) else ""


def working_dir_of(ctx: dict[str, Any]) -> str:
    value = ctx.get("working_dir")
    return value.strip() if isinstance(value, str) else ""


def tool_name_of(ctx: dict[str, Any], fallback: str) -> str:
    value = ctx.get("tool_name")
    if isinstance(value, str) and value.strip():
        return value.strip()
    return fallback


def as_text(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, str):
        return value
    try:
        return json.dumps(value, ensure_ascii=False)
    except (TypeError, ValueError):
        return str(value)


def forward_hook(event: str, ctx: dict[str, Any]) -> bool:
    """Send one Goose event to the worker. Returns True when the worker answered."""
    session_id = session_id_of(ctx)
    if not session_id:
        return False
    cwd = working_dir_of(ctx)
    tool_name = tool_name_of(ctx, "")
    if tool_name.startswith("claude-mem:") or tool_name.startswith("claude-mem__"):
        return True

    if event in {"SessionStart", "UserPromptSubmit"}:
        prompt = ctx.get("message") if event == "UserPromptSubmit" else ""
        body: dict[str, Any] = {
            "contentSessionId": session_id,
            "platformSource": PLATFORM_SOURCE,
            "cwd": cwd,
        }
        if isinstance(prompt, str) and prompt.strip():
            cleaned_prompt = strip_private_spans(prompt).strip()
            if cleaned_prompt:
                body["prompt"] = cleaned_prompt
        return post_worker("/api/sessions/init", body) is not None

    if event in {"PostToolUse", "PostToolUseFailure", "AfterFileEdit", "AfterShellExecution"}:
        raw_input = ctx.get("tool_input")
        tool_input: Any = raw_input if raw_input is not None else {}
        if event == "AfterFileEdit" and not tool_input:
            path = ctx.get("matcher_context")
            tool_input = {"path": path} if isinstance(path, str) else {}
        if event == "AfterShellExecution" and not tool_input:
            command = ctx.get("matcher_context")
            tool_input = {"command": command} if isinstance(command, str) else {}
        response = ctx.get("tool_output")
        if event == "PostToolUseFailure" and not response:
            response = ctx.get("error") or ctx.get("tool_error")
        return post_worker(
            "/api/sessions/observations",
            {
                "contentSessionId": session_id,
                "tool_name": tool_name_of(ctx, event),
                "tool_input": strip_private_value(tool_input),
                "tool_response": strip_private_value(response if response is not None else ""),
                "cwd": cwd,
                "platformSource": PLATFORM_SOURCE,
            },
        ) is not None

    if event == "Stop":
        last_message = ctx.get("last_assistant_message")
        body = {
            "contentSessionId": session_id,
            "platformSource": PLATFORM_SOURCE,
            "cwd": cwd,
        }
        if isinstance(last_message, str) and last_message.strip():
            cleaned_message = strip_private_spans(last_message).strip()
            if cleaned_message:
                body["last_assistant_message"] = cleaned_message
        return post_worker("/api/sessions/summarize", body) is not None

    if event == "SessionEnd":
        return post_worker(
            "/api/sessions/session-end",
            {
                "contentSessionId": session_id,
                "platformSource": PLATFORM_SOURCE,
                "cwd": cwd,
                "reason": "session_end",
            },
        ) is not None

    return True


def render_tom_digest(cwd: str, max_bytes: int) -> str:
    if not cwd:
        return ""
    text = get_worker_text("/api/context/inject", {"cwd": cwd, "platformSource": PLATFORM_SOURCE})
    if text is None:
        return ""
    cleaned = strip_private_spans(text).strip()
    if not cleaned:
        return ""
    header = "# Claude-Mem Project Digest\n"
    body = cleaned if cleaned.startswith("#") else header + cleaned
    encoded = body.encode("utf-8")
    budget = min(max_bytes, GOOSE_TOM_MAX_BYTES)
    if len(encoded) <= budget:
        return body if body.endswith("\n") else body + "\n"
    suffix = "\n... (truncated to tom budget)\n"
    cut = max(0, budget - len(suffix.encode("utf-8")))
    return encoded[:cut].decode("utf-8", errors="ignore").rstrip() + suffix


def write_tom_digest_if_changed(tom_path: Path, content: str) -> bool:
    tom_path.parent.mkdir(parents=True, exist_ok=True)
    new_bytes = content.encode("utf-8")
    if tom_path.is_file():
        try:
            if tom_path.read_bytes() == new_bytes:
                return False
        except OSError:
            pass
    fd, tmp_name = tempfile.mkstemp(prefix=".claude-mem-tom-", dir=str(tom_path.parent))
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(new_bytes)
        os.replace(tmp_name, tom_path)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise
    return True


def resolve_tom_path(cli_tom_file: str | None) -> Path | None:
    raw = cli_tom_file or os.environ.get("CLAUDE_MEM_TOM_FILE") or os.environ.get("GOOSE_MOIM_MESSAGE_FILE")
    if not raw or not raw.strip():
        return None
    return Path(os.path.expanduser(raw.strip()))


def handle_hook(
    ctx: dict[str, Any],
    *,
    event_override: str | None = None,
    tom_path: Path | None = None,
    tom_max_bytes: int = DEFAULT_TOM_MAX_BYTES,
) -> dict[str, Any]:
    event = event_override or ctx.get("event") or "Unknown"
    ctx = dict(ctx, event=event)
    forwarded = forward_hook(event, ctx)

    tom_updated = False
    if tom_path is not None and event in {"SessionStart", "UserPromptSubmit", "Stop", "SessionEnd"}:
        digest = render_tom_digest(working_dir_of(ctx), tom_max_bytes)
        if digest:
            tom_updated = write_tom_digest_if_changed(tom_path, digest)
        elif tom_path.is_file():
            try:
                generated = tom_path.read_text(encoding="utf-8", errors="ignore").startswith(
                    "# Claude-Mem Project Digest"
                )
            except OSError:
                generated = False
            if generated:
                tom_path.unlink()
                tom_updated = True

    banner = None
    if event == "SessionStart":
        if forwarded:
            banner = "claude-mem: recording this Goose session"
        else:
            banner = "claude-mem: worker unavailable; this session was not recorded"
        if not session_id_of(ctx):
            banner = "claude-mem: Goose did not provide a session id; this session was not recorded"

    return {
        "event": event,
        "forwarded": forwarded,
        "tom_updated": tom_updated,
        "banner": banner,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Goose Open Plugin hook bridge for Claude-Mem")
    parser.add_argument("--event", help="Hook event name override")
    parser.add_argument("--tom-file", help="Override deterministic tom digest file path")
    args = parser.parse_args(argv)

    raw_stdin = sys.stdin.read().strip()
    if raw_stdin:
        try:
            ctx = json.loads(raw_stdin)
            if not isinstance(ctx, dict):
                ctx = {}
        except json.JSONDecodeError:
            ctx = {}
    else:
        ctx = {}

    tom_max_bytes = int(os.environ.get("CLAUDE_MEM_TOM_MAX_BYTES", str(DEFAULT_TOM_MAX_BYTES)))
    try:
        result = handle_hook(
            ctx,
            event_override=args.event,
            tom_path=resolve_tom_path(args.tom_file),
            tom_max_bytes=tom_max_bytes,
        )
        if result["event"] == "SessionStart" and result["banner"]:
            print(json.dumps({"banner": result["banner"]}))
    except Exception:
        return 0
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
