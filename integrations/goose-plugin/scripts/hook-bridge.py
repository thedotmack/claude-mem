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
import hashlib
import json
import os
import re
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

PLATFORM_SOURCE = "goose"
WORKER_TIMEOUT_SECONDS = 1.5
GOOSE_TOM_MAX_BYTES = 65_536
DEFAULT_TOM_MAX_BYTES = 8_192
TOM_DIGEST_HEADER = "# Claude-Mem Project Digest"
WORKER_PORT_BASE = 37700
LOCAL_API_TOKEN_HEADER = "X-Claude-Mem-Token"
LEGACY_WINDOWS_WORKER_PORT = 37777
# An empty private span: the worker marks the turn private and has no text to store.
PRIVATE_TURN_MARKER = "<private></private>"
# The tools goose itself treats as a shell (categorize_tool in its tool_hooks.rs).
GOOSE_SHELL_TOOLS = {"shell", "bash", "exec", "run"}
# Goose's own file tools (developer/edit.rs). The worker reads the changed file from an Edit or a Write.
GOOSE_FILE_TOOLS = {"edit": "Edit", "developer__edit": "Edit", "write": "Write", "developer__write": "Write"}
# Like the other Claude-Mem clients, never route worker requests through
# HTTP_PROXY: they carry prompts and the local API token.
WORKER_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def strip_private_spans(text: str) -> str:
    """Drop `<private>...</private>` spans before any local use of hook text.

    The worker strips lowercase tags only and keeps an unclosed one. This copy
    also drops `<Private>` spans and everything after an unclosed tag.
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


def expand_data_dir(directory: str) -> Path:
    return Path(os.path.expanduser(directory.strip()))


def install_dir() -> Path:
    """Directory the worker binds from. Port and host stay here even when settings redirect the ledger."""
    raw = os.environ.get("CLAUDE_MEM_DATA_DIR", "").strip()
    return expand_data_dir(raw) if raw else Path.home() / ".claude-mem"


def read_settings_file(directory: Path) -> dict[str, Any]:
    path = directory / "settings.json"
    try:
        document = json.loads(path.read_text(encoding="utf-8").lstrip("\ufeff"))
    except (OSError, json.JSONDecodeError):
        return {}
    if not isinstance(document, dict):
        return {}
    nested = document.get("env")
    if isinstance(nested, dict) and any(str(key).startswith("CLAUDE_MEM_") for key in nested):
        return nested
    return document


def data_dir() -> Path:
    """Ledger and token directory, including a data dir named in ~/.claude-mem/settings.json."""
    if os.environ.get("CLAUDE_MEM_DATA_DIR", "").strip():
        return install_dir()
    redirected = read_settings_file(install_dir()).get("CLAUDE_MEM_DATA_DIR")
    if isinstance(redirected, str) and redirected.strip():
        return expand_data_dir(redirected)
    return install_dir()


def read_settings() -> dict[str, Any]:
    return read_settings_file(install_dir())


def parse_port(raw: Any) -> int | None:
    text = str(raw).strip() if raw is not None else ""
    if not text.isdigit():
        return None
    port = int(text)
    if 1 <= port <= 65535:
        return port
    return None


def default_worker_port(directory: Path) -> int:
    getuid = getattr(os, "getuid", None)
    if callable(getuid):
        return WORKER_PORT_BASE + (int(getuid()) % 100)
    settings_port = parse_port(read_settings_file(directory).get("CLAUDE_MEM_WORKER_PORT"))
    if os.name == "nt" and settings_port == LEGACY_WINDOWS_WORKER_PORT:
        return LEGACY_WINDOWS_WORKER_PORT
    folder = os.path.abspath(str(directory))
    if os.name == "nt":
        folder = folder.lower()
    digest = hashlib.sha256(folder.encode("utf-8")).digest()
    return WORKER_PORT_BASE + int.from_bytes(digest[:4], "big") % 100


def format_host_for_url(host: str) -> str:
    if host.startswith("[") and host.endswith("]"):
        return host
    return f"[{host}]" if ":" in host else host


def configured_worker_host() -> str:
    host = os.environ.get("CLAUDE_MEM_WORKER_HOST", "").strip()
    if not host:
        raw = read_settings().get("CLAUDE_MEM_WORKER_HOST")
        host = raw.strip() if isinstance(raw, str) else ""
    if not host or host in {"0.0.0.0", "::"}:
        return "127.0.0.1"
    return host


def configured_worker_port() -> int:
    port = parse_port(os.environ.get("CLAUDE_MEM_WORKER_PORT"))
    if port is None:
        port = parse_port(read_settings().get("CLAUDE_MEM_WORKER_PORT"))
    if port is None:
        port_file = install_dir() / ".worker.port"
        try:
            port = parse_port(port_file.read_text(encoding="utf-8"))
        except OSError:
            port = None
    if port is None:
        port = default_worker_port(install_dir())
    return port


def local_worker_origin() -> str:
    """This machine's worker origin. An explicit worker URL is a separate destination."""
    return f"http://{format_host_for_url(configured_worker_host())}:{configured_worker_port()}"


def worker_base_url() -> str:
    explicit = os.environ.get("CLAUDE_MEM_WORKER_URL", "").strip()
    if explicit:
        return explicit.rstrip("/")
    return local_worker_origin()


def request_origin(url: str) -> str | None:
    parsed = urllib.parse.urlsplit(url)
    if not parsed.scheme or not parsed.hostname:
        return None
    port = parsed.port
    if port is None:
        port = 443 if parsed.scheme == "https" else 80
    return f"{parsed.scheme}://{format_host_for_url(parsed.hostname)}:{port}"


def is_loopback_hostname(hostname: str) -> bool:
    host = hostname.lower().strip("[]")
    return (
        host == "localhost"
        or host.endswith(".localhost")
        or host == "::1"
        or re.fullmatch(r"127(?:\.\d{1,3}){1,3}", host) is not None
    )


def settings_text(settings: dict[str, Any], key: str) -> str:
    value = settings.get(key)
    return value.strip() if isinstance(value, str) else ""


def worker_auth_headers() -> dict[str, str]:
    """Token headers for the worker this request is about to call.

    The token and the remote-host opt-in come from settings.json only. The
    environment cannot turn the check on, and it cannot name a host that
    should receive the token. On loopback the token goes only to this
    machine's configured worker origin, because another local port may be
    an SSH forward.
    """
    token_settings = read_settings_file(data_dir())
    token = settings_text(token_settings, "CLAUDE_MEM_LOCAL_API_TOKEN")
    if not token:
        return {}
    target_url = worker_base_url()
    origin = request_origin(target_url)
    if origin is None:
        return {}
    parsed = urllib.parse.urlsplit(target_url)
    hostname = parsed.hostname or ""
    if is_loopback_hostname(hostname):
        return {LOCAL_API_TOKEN_HEADER: token} if origin == local_worker_origin() else {}
    if parsed.scheme not in {"http", "https"}:
        return {}
    remote = settings_text(token_settings, "CLAUDE_MEM_LOCAL_API_TOKEN_REMOTE_HOST")
    configured = configured_worker_host()
    if not remote or remote != configured:
        return {}
    if hostname.lower().strip("[]") != remote.lower().strip("[]"):
        return {}
    if parsed.scheme == "http" and origin != local_worker_origin():
        return {}
    return {LOCAL_API_TOKEN_HEADER: token}


def post_worker(path: str, body: dict[str, Any]) -> dict[str, Any] | None:
    payload = json.dumps(body).encode("utf-8")
    headers = {"Content-Type": "application/json"}
    headers.update(worker_auth_headers())
    request = urllib.request.Request(
        f"{worker_base_url()}{path}",
        data=payload,
        headers=headers,
        method="POST",
    )
    try:
        with WORKER_OPENER.open(request, timeout=WORKER_TIMEOUT_SECONDS) as response:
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


def get_worker_text(path: str, query: dict[str, str] | None = None) -> str | None:
    url = f"{worker_base_url()}{path}"
    if query:
        url = f"{url}?{urllib.parse.urlencode(query)}"
    headers = {}
    if path != "/api/health":
        headers.update(worker_auth_headers())
    request = urllib.request.Request(url, headers=headers, method="GET")
    try:
        with WORKER_OPENER.open(request, timeout=WORKER_TIMEOUT_SECONDS) as response:
            return response.read().decode("utf-8", errors="replace")
    except (urllib.error.URLError, TimeoutError, OSError, ValueError):
        return None


def worker_reachable() -> bool:
    return get_worker_text("/api/health") is not None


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


def shared_tool_name(tool_name: str, tool_input: Any) -> str:
    """The worker's name for a goose shell or file call, so its settings and changed-file list apply to it."""
    is_shell = tool_name.rsplit("__", 1)[-1] in GOOSE_SHELL_TOOLS
    if is_shell and isinstance(tool_input, dict) and isinstance(tool_input.get("command"), str):
        return "Bash"
    return GOOSE_FILE_TOOLS.get(tool_name, tool_name)


def forward_hook(event: str, ctx: dict[str, Any]) -> bool:
    """Send one Goose event to the worker. Returns True when the worker answered."""
    session_id = session_id_of(ctx)
    if not session_id:
        return False
    cwd = working_dir_of(ctx)
    tool_name = tool_name_of(ctx, "")
    if tool_name.startswith("claude-mem:") or tool_name.startswith("claude-mem__"):
        return True

    if event == "SessionStart":
        # Session init records a user prompt. A missing prompt becomes
        # "[media prompt]" and is stored as a turn, so startup only checks
        # that the worker is up. The later user prompt creates the session.
        return worker_reachable()

    if event == "UserPromptSubmit":
        prompt = ctx.get("message")
        if not isinstance(prompt, str) or not prompt.strip():
            return True
        # Private text never leaves this process. When nothing else was typed,
        # send an empty private span so the worker marks the turn private and
        # stores none of its tool results. Omitting the prompt would make it
        # store "[media prompt]" instead.
        return post_worker(
            "/api/sessions/init",
            {
                "contentSessionId": session_id,
                "platformSource": PLATFORM_SOURCE,
                "cwd": cwd,
                "prompt": strip_private_spans(prompt).strip() or PRIVATE_TURN_MARKER,
            },
        ) is not None

    # Goose also fires AfterFileEdit and AfterShellExecution for a call it has
    # already reported here. Sending those too would pay to observe it twice.
    if event in {"PostToolUse", "PostToolUseFailure"}:
        tool_input = ctx.get("tool_input")
        response = ctx.get("tool_output")
        # Goose puts the failure text in `error`. `tool_output` is the raw
        # result when the call returned one, and older Goose releases omit it.
        # Marked as an error, so the worker does not list the file of a failed edit as changed.
        if event == "PostToolUseFailure":
            error = ctx.get("error")
            if isinstance(error, str) and error.strip():
                response = strip_private_spans(error).strip()
            response = {"is_error": True, "error": response or ""}
        native_name = tool_name_of(ctx, event)
        body = {
            "contentSessionId": session_id,
            "tool_name": shared_tool_name(native_name, tool_input),
            "native_tool_name": native_name,
            "tool_input": strip_private_value(tool_input if tool_input is not None else {}),
            "tool_response": strip_private_value(response if response is not None else ""),
            "cwd": cwd,
            "platformSource": PLATFORM_SOURCE,
        }
        tool_call_id = ctx.get("tool_call_id")
        if isinstance(tool_call_id, str) and tool_call_id:
            body["tool_use_id"] = tool_call_id
        return post_worker("/api/sessions/observations", body) is not None

    if event == "Stop":
        last_message = ctx.get("last_assistant_message")
        body = {
            "contentSessionId": session_id,
            "platformSource": PLATFORM_SOURCE,
            "cwd": cwd,
            # Without a time the worker files the reply under the last public
            # prompt, so the reply to a private prompt would be saved.
            "enqueuedAtEpochMs": int(time.time() * 1000),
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
    # The first line identifies files we own, even when the worker returns Markdown.
    if cleaned.splitlines()[0] != TOM_DIGEST_HEADER:
        cleaned = TOM_DIGEST_HEADER + "\n" + cleaned
    body = cleaned + "\n"
    encoded = body.encode("utf-8")
    budget = min(max_bytes, GOOSE_TOM_MAX_BYTES)
    if len(encoded) <= budget:
        return body
    suffix = "\n... (truncated to tom budget)\n"
    cut = budget - len(suffix.encode("utf-8"))
    if cut <= 0:
        return ""
    prefix = encoded[:cut].decode("utf-8", errors="ignore").rstrip()
    # Never write a fragment that a later project cannot recognize and remove.
    return prefix + suffix if prefix and prefix.splitlines()[0] == TOM_DIGEST_HEADER else ""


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


def configured_tom_max_bytes() -> int:
    raw = os.environ.get("CLAUDE_MEM_TOM_MAX_BYTES", "").strip()
    return int(raw) if raw.isdecimal() else DEFAULT_TOM_MAX_BYTES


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
    # Goose's CLI sends no folder with SessionStart and SessionEnd. Without one
    # there is no project to read, which is no reason to delete the digest.
    cwd = working_dir_of(ctx)
    if tom_path is not None and cwd and event in {"SessionStart", "UserPromptSubmit", "Stop", "SessionEnd"}:
        digest = render_tom_digest(cwd, tom_max_bytes)
        if digest:
            tom_updated = write_tom_digest_if_changed(tom_path, digest)
        elif tom_path.is_file():
            try:
                with tom_path.open(encoding="utf-8", errors="ignore") as handle:
                    generated = handle.readline().rstrip("\r\n") == TOM_DIGEST_HEADER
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

    # Goose writes UTF-8. Text-mode stdin decodes with the locale's code page, which on
    # Windows garbles non-ASCII prompts or fails on them.
    raw_stdin = sys.stdin.buffer.read().strip()
    if raw_stdin:
        try:
            ctx = json.loads(raw_stdin)
            if not isinstance(ctx, dict):
                ctx = {}
        except ValueError:  # not JSON, or not UTF-8
            ctx = {}
    else:
        ctx = {}

    try:
        result = handle_hook(
            ctx,
            event_override=args.event,
            tom_path=resolve_tom_path(args.tom_file),
            tom_max_bytes=configured_tom_max_bytes(),
        )
        if result["event"] == "SessionStart" and result["banner"]:
            print(json.dumps({"banner": result["banner"]}))
    except Exception:
        return 0
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
