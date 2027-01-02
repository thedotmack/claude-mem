"""claude-mem transport for the Hermes memory provider.

Standard library only, so the plugin installs into any Hermes without pip.

Settings resolve the way every claude-mem integration resolves them: an
environment variable wins, then ``settings.json`` in the claude-mem data
directory (``CLAUDE_MEM_DATA_DIR``, default ``~/.claude-mem``), then claude-mem's own
default. With ``CLAUDE_MEM_RUNTIME=server`` and a server URL, API key and project
id, notes go to the hosted server's ``/v1`` API; otherwise to the local worker.

Nothing here raises to the caller. Every request has a timeout, and three
failures in a row open a breaker for 30 seconds, so a stopped worker costs a
Hermes turn nothing.
"""

from __future__ import annotations

import copy
import hashlib
import http.client
import json
import ntpath
import os
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Callable, Dict, Iterator, List, Optional, Tuple

PLATFORM_SOURCE = "hermes"
# The names other agents use for these tools. The worker matches CLAUDE_MEM_SKIP_TOOLS against both.
_COMMON_TOOL_NAMES = {"terminal": "bash", "read_file": "read", "write_file": "write", "patch": "edit"}
# One part of a shell command, up to a separator outside quotes. It stops at syntax
# simpleCommandSegments (src/shared/shell-command-skip.ts) calls ambiguous.
_COMMAND_PART = re.compile(
    r"""(?:[^%^!`\\$'"<>(){}#;|&\n\r]|'[^%^!'"<>(){};|&\n\r]*'|"[^%^!`\\$"\n\r]*")+""")
_PREFIXES = ("CLAUDE_MEM_",)
MAX_TOOL_RESPONSE = 1000
WRITE_TIMEOUT_S = 5.0
READ_TIMEOUT_S = 3.0
BREAKER_FAILURES = 3
BREAKER_OPEN_S = 30.0
# Sections that never become memory: <private> text, memory Hermes was handed
# (<memory-context>), and agent-internal blocks. Matches the worker's own list.
_TAGS = ("private", "memory-context", "claude-mem-context", "system_instruction",
         "system-instruction", "persisted-output", "system-reminder")
# Only the opening of a tag; its end is found with `str.find` below. A
# `<name\b[^>]*>` tail would rescan the rest of the text for every unfinished
# `<name` candidate, which is quadratic on adversarial input (issue #5146).
_TAG_START = re.compile(r"<(/?)(%s)\b" % "|".join(re.escape(t) for t in _TAGS), re.IGNORECASE)


def _iter_tags(text: str) -> Iterator[Tuple[int, int, bool, str]]:
    """Yields `(start, end, closing, name)` for each tag in `text`, in order.

    A tag ends at the first ``>`` after its name, exactly the range the old
    ``<name[^>]*>`` matched, but the tail is searched once per tag instead of
    once per ``<name`` candidate. A missing ``>`` means none follows any later
    candidate either, so the scan stops there."""
    scan_from = 0
    while True:
        found = _TAG_START.search(text, scan_from)
        if found is None:
            return
        end = text.find(">", found.end())
        if end < 0:
            return
        end += 1
        yield found.start(), end, found.group(1) == "/", found.group(2).lower()
        scan_from = end


def _has_tag(text: str) -> bool:
    """Whether `text` holds a complete tag, checked with the linear scanner."""
    for _ in _iter_tags(text):
        return True
    return False


def _strip_text(text: str) -> str:
    """Removes each tagged section whole. A section ends only when every tag
    opened inside it is closed again, so nested and overlapping sections go
    together; one that is never closed runs to the end of the text."""
    out: List[str] = []
    position = 0
    open_tags: Dict[str, int] = {}
    for start, end, closing, name in _iter_tags(text):
        if not open_tags:
            if closing:
                continue
            out.append(text[position:start])
            open_tags = {name: 1}
            continue
        if closing:
            if open_tags.get(name):
                open_tags[name] -= 1
                if not open_tags[name]:
                    del open_tags[name]
        else:
            open_tags[name] = open_tags.get(name, 0) + 1
        if not open_tags:
            position = end
    if not open_tags:
        out.append(text[position:])
    return "".join(out)


def strip_tags(value: Any) -> Any:
    """The value with those sections removed from every string in it, at any
    depth; strings without one are returned unchanged."""
    if isinstance(value, str):
        return _strip_text(value) if _has_tag(value) else value
    if isinstance(value, list):
        return [strip_tags(item) for item in value]
    if isinstance(value, dict):
        return {key: strip_tags(item) for key, item in value.items()}
    return value


def _names(key: str) -> List[str]:
    suffix = key[len("CLAUDE_MEM_"):] if key.startswith("CLAUDE_MEM_") else key
    return [prefix + suffix for prefix in _PREFIXES]


def data_dir(environ: Optional[Dict[str, str]] = None) -> str:
    env = os.environ if environ is None else environ
    for name in _names("CLAUDE_MEM_DATA_DIR"):
        if env.get(name):
            return os.path.expanduser(env[name])
    return os.path.join(os.path.expanduser("~"), ".claude-mem")


def load_settings(environ: Optional[Dict[str, str]] = None) -> Dict[str, Any]:
    """settings.json as claude-mem reads it: keys under ``env`` when that block
    holds claude-mem keys, else at the root. Empty on any error."""
    path = os.path.join(data_dir(environ), "settings.json")
    try:
        with open(path, "r", encoding="utf-8-sig") as handle:
            doc = json.load(handle)
    except (OSError, ValueError):
        return {}
    if not isinstance(doc, dict):
        return {}
    nested = doc.get("env")
    if isinstance(nested, dict) and any(k.startswith(_PREFIXES) for k in nested):
        return nested
    return doc


def setting(settings: Dict[str, Any], key: str, default: str = "",
            environ: Optional[Dict[str, str]] = None) -> str:
    env = os.environ if environ is None else environ
    for name in _names(key):
        value = env.get(name)
        if value and value.strip():
            return value.strip()
    for name in _names(key):
        value = settings.get(name)
        if isinstance(value, str) and value.strip():
            return value.strip()
        # A switch may be saved as a JSON boolean.
        if isinstance(value, bool):
            return str(value).lower()
        # The worker accepts a numeric JSON port as well as a string.
        if isinstance(value, int):
            return str(value)
        # A comma-separated setting may be saved as a JSON list.
        if isinstance(value, list):
            joined = ",".join(str(item) for item in value if item is not None)
            if joined.strip():
                return joined
    return default


def _normalize_path(path: str) -> str:
    """normalizePath of src/utils/project-filter.ts: forward slashes, and none at
    the end except in `/` and `C:/`."""
    forward = path.replace("\\", "/")
    root = re.fullmatch(r"((?:[A-Za-z]:)?/)/*", forward)
    return root.group(1) if root else forward.rstrip("/")


def _glob_regex(pattern: str, ignore_case: bool) -> "re.Pattern[str]":
    expanded = pattern.replace("\\", "/")
    if expanded.startswith("~"):
        # The worker joins the home folder and the rest, which also folds a doubled slash.
        expanded = os.path.normpath(os.path.expanduser(expanded))
    expanded = _normalize_path(expanded)
    regex = re.sub(r"[.+^${}()|\[\]\\]", lambda m: "\\" + m.group(0), expanded)
    # A complete `**/` segment also matches no directory.
    regex = re.sub(r"(^|/)\*\*(?=/)", "\\1\1", regex)
    regex = regex.replace("**", "\0").replace("*", "[^/]*").replace("?", "[^/]").replace("\0", ".*")
    regex = regex.replace("\1/", "(?:.*/)?")
    return re.compile(regex, re.DOTALL | (re.IGNORECASE if ignore_case else 0))


def is_project_excluded(cwd: str, patterns: str) -> bool:
    """CLAUDE_MEM_EXCLUDED_PROJECTS, matched as the worker matches it: comma-separated
    globs (*, **, ?, leading ~) against the full path and its last folder name.
    `dir/**` also covers `dir` itself, and Windows drive paths ignore case."""
    if not cwd or not patterns or not patterns.strip():
        return False
    path = _normalize_path(cwd)
    name = path.rstrip("/").rsplit("/", 1)[-1]
    ignore_case = re.match(r"[A-Za-z]:(?:/|$)", path) is not None
    for pattern in (_normalize_path(p.strip()) for p in patterns.split(",")):
        if not pattern:
            continue
        try:
            regex = _glob_regex(pattern, ignore_case)
            if regex.fullmatch(path) or regex.fullmatch(name):
                return True
            if pattern.endswith("/**") and _glob_regex(pattern[:-3], ignore_case).fullmatch(path):
                return True
        except re.error:
            continue
    return False


# Bounded cache lifetime for the derived checkout key. A checkout whose git
# structure changes while keeping the same cwd path (a nested git init, or a
# clone converted into a linked worktree) must not be served a stale project
# key for the rest of the Hermes process lifetime.
# Why 300 s: deriving the key costs one `git rev-parse` (measured 20 ms median,
# 25 ms max over 50 runs on macOS in a linked worktree), paid at most once per cwd
# per interval on the turn path. A changed git structure is accepted as stale for
# up to five minutes, which is short enough for a rare event like a nested `git init`.
_PROJECT_KEY_TTL_S = 300.0
_PROJECT_KEYS: Dict[str, tuple[str, float]] = {}


def checkout_project(cwd: str) -> str:
    """The project key the Claude Code hooks give this checkout in their
    default (path) mode: the git root's folder name, or `<repo>/<worktree>` for
    a linked worktree; the folder name outside git. Only hosted mode needs it:
    the local worker resolves the key itself from the cwd.

    The derived key is cached per cwd for ``_PROJECT_KEY_TTL_S`` seconds; an
    expired entry is recomputed so a changed git structure is picked up."""
    if not cwd:
        return ""
    if os.name != "nt" and (cwd.startswith("\\\\") or re.match(r"^[A-Za-z]:[\\/]", cwd)):
        # A POSIX gateway cannot inspect the Windows checkout. Match the worker's
        # folder key so both deployments group notes under the same project.
        folder = ntpath.normpath(cwd).rstrip("\\").rsplit("\\", 1)[-1]
        return "drive-" + folder[0].upper() if re.fullmatch(r"[A-Za-z]:", folder) else folder
    now = time.monotonic()
    cached = _PROJECT_KEYS.get(cwd)
    if cached is not None:
        key, expires_at = cached
        if expires_at > now:
            return key
    key = os.path.basename(os.path.normpath(cwd))
    try:
        import subprocess

        found = subprocess.run(
            ["git", "-C", cwd, "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-dir",
             "--git-common-dir"],
            # Git prints paths as UTF-8; the locale encoding is a legacy code page on Windows.
            capture_output=True, text=True, encoding="utf-8", timeout=2.0, check=False)
        lines = found.stdout.split("\n") if found.returncode == 0 else []
        if len(lines) >= 3 and lines[0]:
            top, git_dir, common = (os.path.normpath(line) for line in lines[:3])
            key = os.path.basename(top)
            if git_dir != common and os.path.basename(common) == ".git":
                parent = os.path.basename(os.path.dirname(common))
                key = parent if key == parent else parent + "/" + key
    except Exception:  # noqa: BLE001 - no git (or no answer) means the folder name
        pass
    _PROJECT_KEYS[cwd] = (key, now + _PROJECT_KEY_TTL_S)
    return key


def default_worker_port(data_directory: Optional[str] = None) -> str:
    getuid = getattr(os, "getuid", None)
    if callable(getuid):
        return str(37700 + getuid() % 100)
    directory = os.path.expanduser(data_directory or data_dir())
    if os.name == "nt" or ntpath.splitdrive(directory)[0]:
        directory = ntpath.abspath(directory).lower()
    else:
        directory = os.path.abspath(directory)
    offset = int.from_bytes(hashlib.sha256(directory.encode("utf-8")).digest()[:4], "big") % 100
    return str(37700 + offset)


def worker_token(settings: Dict[str, Any], host: str, environ: Optional[Dict[str, str]] = None) -> str:
    """The local API token, from settings.json alone as the worker reads it: the
    file in the data directory, which the home settings may point elsewhere.
    Empty unless the worker is on loopback, so no other machine is sent it."""
    name = host.strip("[]").lower()
    if not (name in ("localhost", "::1") or name.endswith(".localhost")
            or re.fullmatch(r"127(?:\.\d{1,3}){3}", name)):
        return ""
    env = os.environ if environ is None else environ
    redirected = settings.get("CLAUDE_MEM_DATA_DIR")
    if not env.get("CLAUDE_MEM_DATA_DIR") and isinstance(redirected, str) and redirected:
        settings = load_settings({"CLAUDE_MEM_DATA_DIR": redirected})
    token = settings.get("CLAUDE_MEM_LOCAL_API_TOKEN")
    return token.strip() if isinstance(token, str) else ""


class Config:
    """Where notes go: the local worker, or the hosted server."""

    def __init__(self, worker_base: str, server_url: str = "", api_key: str = "",
                 project_id: str = "", excluded_projects: str = "", skip_tools: str = "",
                 token: str = "", capture_enabled: bool = True, skip_commands: str = "",
                 skip_needs_every_segment: bool = False) -> None:
        self.worker_base = worker_base
        self.worker_token = token
        self.server_url = server_url.rstrip("/")
        self.api_key = api_key
        self.project_id = project_id
        self.excluded_projects = excluded_projects
        # The worker drops these at ingest; the hosted path has to drop them here.
        self.skip_tools = {t.strip().lower() for t in skip_tools.split(",") if t.strip()}
        try:
            # ASCII: \b and \w mean what they mean in the worker's JavaScript regex.
            self.skip_commands = re.compile(skip_commands, re.ASCII) if skip_commands else None
        except re.error:
            self.skip_commands = None
        self.skip_needs_every_segment = skip_needs_every_segment
        # Likewise CLAUDE_MEM_OBSERVER_ENABLED: when off, the server gets no event and no session end.
        self.capture_enabled = capture_enabled

    def skips_tool(self, tool_name: str) -> bool:
        return tool_name.lower() in self.skip_tools or _COMMON_TOOL_NAMES.get(tool_name) in self.skip_tools

    def skips_command(self, tool_name: str, tool_input: Any) -> bool:
        """CLAUDE_MEM_SKIP_BASH_PATTERNS, with the result of isShellCommandSkipped (src/shared/shell-command-skip.ts)."""
        pattern = self.skip_commands
        command = tool_input.get("command") if tool_name == "terminal" and isinstance(tool_input, dict) else None
        if not pattern or not isinstance(command, str) or not command or not pattern.search(command):
            return False
        if not self.skip_needs_every_segment:
            return True
        # Anything left over but separators is ambiguous, so the command is kept.
        if _COMMAND_PART.sub("", command).strip(";|&\n\r"):
            return False
        parts = [part.strip() for part in _COMMAND_PART.findall(command) if part.strip()]
        return bool(parts) and all(pattern.search(part) for part in parts)

    @property
    def server(self) -> bool:
        return bool(self.server_url and self.api_key and self.project_id)

    @classmethod
    def resolve(cls, environ: Optional[Dict[str, str]] = None) -> "Config":
        settings = load_settings(environ)
        port = setting(settings, "CLAUDE_MEM_WORKER_PORT", default_worker_port(data_dir(environ)), environ)
        host = setting(settings, "CLAUDE_MEM_WORKER_HOST", "127.0.0.1", environ)
        # The worker listens on these; Windows refuses a connection to them.
        host = {"0.0.0.0": "127.0.0.1", "::": "::1"}.get(host, host)
        if ":" in host and not host.startswith("["):
            host = "[" + host + "]"
        worker_base = "http://" + host + ":" + port
        excluded = setting(settings, "CLAUDE_MEM_EXCLUDED_PROJECTS", "", environ)
        runtime = setting(settings, "CLAUDE_MEM_RUNTIME", "worker", environ).lower()
        token = worker_token(settings, host, environ)
        if runtime not in ("server", "server-beta"):
            return cls(worker_base, excluded_projects=excluded, token=token)

        def pick(key: str) -> str:
            return setting(settings, key, "", environ) or setting(
                settings, key.replace("CLAUDE_MEM_SERVER_", "CLAUDE_MEM_SERVER_BETA_"), "", environ)

        # Like the other integrations, a server selection missing any of its
        # three settings falls back to the worker.
        return cls(worker_base, pick("CLAUDE_MEM_SERVER_URL"), pick("CLAUDE_MEM_SERVER_API_KEY"),
                   pick("CLAUDE_MEM_SERVER_PROJECT_ID"), excluded,
                   setting(settings, "CLAUDE_MEM_SKIP_TOOLS", "", environ), token,
                   setting(settings, "CLAUDE_MEM_OBSERVER_ENABLED", "true", environ) != "false",
                   setting(settings, "CLAUDE_MEM_SKIP_BASH_PATTERNS", "", environ),
                   setting(settings, "CLAUDE_MEM_SKIP_BASH_PATTERNS_MATCH_EVERY_SEGMENT", "false", environ) == "true")


class Breaker:
    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        self._clock = clock
        self._failures = 0
        self._open_until = 0.0
        self._lock = threading.Lock()

    def open(self) -> bool:
        with self._lock:
            return self._clock() < self._open_until

    def ok(self) -> None:
        with self._lock:
            self._failures = 0
            self._open_until = 0.0

    def fail(self) -> None:
        with self._lock:
            self._failures += 1
            if self._failures >= BREAKER_FAILURES:
                self._open_until = self._clock() + BREAKER_OPEN_S
                self._failures = 0


class RequestFailed(Exception):
    pass


# Like the other claude-mem clients, never route worker requests through
# HTTP_PROXY: they carry prompts and tool output.
WORKER_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


class Transport:
    """One bounded HTTP request at a time; a failure counts toward the breaker."""

    def __init__(self, config: Config, breaker: Optional[Breaker] = None) -> None:
        self.config = config
        self.breaker = breaker or Breaker()

    def _send(self, method: str, url: str, body: Any, timeout: float,
              headers: Dict[str, str], open_url: Callable[..., Any]) -> bytes:
        if self.breaker.open():
            raise RequestFailed("breaker open")
        data = None if body is None else json.dumps(body).encode("utf-8")
        try:
            request = urllib.request.Request(url, data=data, method=method)
            request.add_header("content-type", "application/json")
            for name, value in headers.items():
                request.add_header(name, value)
            with open_url(request, timeout=timeout) as response:
                payload = response.read()
        except urllib.error.HTTPError as error:
            # A 4xx is a permanent client error: the same request fails the same
            # way on every retry, so a burst of them must not silence the
            # transport. Only a server-side or transport failure counts, which is
            # what the breaker is for -- a 5xx may clear on its own.
            if error.code >= 500:
                self.breaker.fail()
            raise RequestFailed(str(error)) from error
        except (http.client.HTTPException, OSError, ValueError) as error:
            self.breaker.fail()
            raise RequestFailed(str(error)) from error
        self.breaker.ok()
        return payload

    def worker(self, method: str, path: str, body: Any = None,
               timeout: float = WRITE_TIMEOUT_S) -> bytes:
        token = self.config.worker_token
        return self._send(method, self.config.worker_base + path, body, timeout,
                          {"x-claude-mem-token": token} if token else {}, WORKER_OPENER.open)

    def server(self, method: str, path: str, body: Any = None,
               timeout: float = WRITE_TIMEOUT_S) -> bytes:
        return self._send(method, self.config.server_url + path, body, timeout,
                          {"authorization": "Bearer " + self.config.api_key}, urllib.request.urlopen)


def as_json(payload: bytes) -> Dict[str, Any]:
    try:
        value = json.loads(payload.decode("utf-8") or "null")
    except (UnicodeDecodeError, ValueError):
        return {}
    return value if isinstance(value, dict) else {}


def text_of(value: Any) -> str:
    """A tool result as text: strings stay, anything else is JSON."""
    if value is None:
        return ""
    if isinstance(value, str):
        return value
    try:
        return json.dumps(value, ensure_ascii=False, default=str)
    except (TypeError, ValueError):
        return str(value)


def is_failed_result(value: Any) -> bool:
    """Hermes tools report a failure as JSON text with a non-empty `error`."""
    if isinstance(value, str) and value.lstrip().startswith("{"):
        try:
            value = json.loads(value)
        except ValueError:
            return False
    return isinstance(value, dict) and bool(value.get("error"))


def server_query(prompt: str, max_terms: int = 12) -> str:
    """The hosted server ANDs every word of a query, so a whole prompt would
    match almost nothing: keep its distinct longer words, joined with "or".
    Private blocks never leave the machine."""
    if max_terms <= 0:
        return ""
    distinct = {}
    for match in re.finditer(r"\w{4,}", _strip_text(prompt).lower()):
        distinct[match.group()] = None
        if len(distinct) == max_terms:
            break
    return " or ".join(distinct)


class Session:
    """What the sender knows about one Hermes session."""

    def __init__(self, session_id: str) -> None:
        self.id = session_id
        self.anchored = False
        self.excluded = False
        self.server_session_id = ""


class ClaudeMemClient:
    """Writes go through one background thread, in the order Hermes produced
    them: a prompt, then its tool calls, then the summary. Reads are direct
    and bounded by READ_TIMEOUT_S."""

    def __init__(self, config: Optional[Config] = None, transport: Optional[Transport] = None,
                 queue_size: int = 1000) -> None:
        import queue

        self.config = config or Config.resolve()
        self.transport = transport or Transport(self.config)
        self._queue: "queue.Queue[Optional[Callable[[], None]]]" = queue.Queue(maxsize=queue_size)
        self._queue_full = queue.Full
        self._queue_empty = queue.Empty
        self._enqueue_lock = threading.Lock()
        self._closed = False
        self._sessions: Dict[str, Session] = {}
        # Whether the prompt of the turn in progress was recorded. It outlives the session: when
        # Hermes compacts in the middle of a turn, it ends the session and goes on with that turn.
        self._turn_recorded = True
        self._thread = threading.Thread(target=self._run, name="claude-mem-sender", daemon=True)
        self._thread.start()

    # -- sender thread ------------------------------------------------------

    def _run(self) -> None:
        while True:
            job = self._queue.get()
            try:
                if job is None:
                    return
                job()
            except Exception:  # noqa: BLE001 - a failed write must never kill the sender
                pass
            finally:
                del job  # Do not retain the last capture while waiting for the next write.
                self._queue.task_done()

    def _capture_backlogged(self) -> bool:
        # Avoid expensive snapshots for captures we would drop. The sender may
        # make progress meanwhile, so _enqueue still checks admission atomically.
        with self._enqueue_lock:
            return self._closed or self._queue.full()

    def _enqueue(self, job: Callable[[], None]) -> None:
        with self._enqueue_lock:
            if self._closed:
                return
            try:
                self._queue.put_nowait(job)
            except self._queue_full:
                pass  # a worker that is that far behind loses the newest writes, never the turn

    def flush(self, timeout: float = 4.0) -> bool:
        """Wait up to ``timeout`` seconds for queued writes. True when drained."""
        deadline = time.monotonic() + timeout
        while self._queue.unfinished_tasks:
            if time.monotonic() >= deadline:
                return False
            time.sleep(0.02)
        return True

    def close(self, timeout: float = 4.0) -> None:
        with self._enqueue_lock:
            if self._closed:
                return
            self._closed = True
        if not self.flush(timeout):
            # The shutdown budget expired. Retire unsent inputs rather than
            # letting them run after shutdown, and reserve space for the stop.
            while True:
                try:
                    self._queue.get_nowait()
                except self._queue_empty:
                    break
                self._queue.task_done()
        self._queue.put_nowait(None)

    def _excluded(self, cwd: str) -> bool:
        # Checked here as well as by the worker, so nothing from an excluded
        # checkout leaves Hermes, whichever runtime is selected.
        return is_project_excluded(cwd, self.config.excluded_projects)

    def _session(self, session_id: str) -> Session:
        session = self._sessions.get(session_id)
        if session is None:
            session = self._sessions[session_id] = Session(session_id)
        return session

    # -- writes -------------------------------------------------------------

    def record_prompt(self, session_id: str, cwd: str, prompt: str, *, native_prompt_id: str = "") -> None:
        occurred_at = int(time.time() * 1000)
        self._enqueue(lambda: self._record_prompt(
            self._session(session_id), cwd, prompt, occurred_at, native_prompt_id))

    def record_tool(self, session_id: str, cwd: str, tool_name: str, tool_input: Any,
                    tool_response: Any, tool_use_id: str = "") -> None:
        if self._capture_backlogged():
            return
        try:
            # The host may reuse its dictionaries as soon as this hook returns.
            # Strip before capping, and retain our own snapshot for the sender.
            tool_input = strip_tags(tool_input)
            failed = is_failed_result(tool_response)
            tool_response = strip_tags(text_of(tool_response))[:MAX_TOOL_RESPONSE]
            if failed:
                # The mark the worker knows: a failed edit changed no file.
                tool_response = {"is_error": True, "error": tool_response}
        except Exception:  # noqa: BLE001 - malformed capture must not break the host
            return
        self._enqueue(lambda: self._record_tool(
            self._session(session_id), cwd, tool_name, tool_input, tool_response, tool_use_id))

    def finish_session(self, session_id: str, cwd: str, last_assistant_message: str) -> None:
        self._enqueue(lambda: self._finish(self._session(session_id), cwd, last_assistant_message))

    def save_note(self, session_id: str, cwd: str, text: str, title: str,
                  metadata: Dict[str, Any]) -> None:
        if self._capture_backlogged():
            return
        try:
            metadata = copy.deepcopy(metadata)
        except Exception:  # noqa: BLE001 - keep the sender's fail-soft behavior
            return
        self._enqueue(lambda: self._save_note(self._session(session_id), cwd, text, title, metadata))

    def _record_prompt(self, session: Session, cwd: str, prompt: str, occurred_at: int,
                       native_prompt_id: str) -> None:
        self._turn_recorded = False
        # Notes Hermes was handed come back inside the user message; they are
        # not part of what the user asked.
        if session.excluded or self._excluded(cwd):
            session.excluded = True
            return
        prompt = strip_tags(prompt).strip()
        if not prompt:
            # A wholly private prompt is not recorded, and neither are its tools.
            return
        try:
            if self.config.server:
                reply = as_json(self.transport.server("POST", "/v1/sessions/start", {
                    "projectId": self.config.project_id,
                    "externalSessionId": session.id,
                    "contentSessionId": session.id,
                    "platformSource": PLATFORM_SOURCE,
                    "metadata": {"prompt": prompt, "cwd": cwd, "project": checkout_project(cwd)},
                }))
                started = reply.get("session")
                if isinstance(started, dict) and isinstance(started.get("id"), str):
                    session.server_session_id = started["id"]
                # Starting a session is idempotent and keeps only the first
                # prompt, so every prompt is also its own event.
                if self.config.capture_enabled:
                    self.transport.server("POST", "/v1/events?generate=false", {
                        "projectId": self.config.project_id,
                        "contentSessionId": session.id,
                        "platformSource": PLATFORM_SOURCE,
                        "sourceType": "hook",
                        "eventType": "user_prompt",
                        "occurredAtEpoch": int(time.time() * 1000),
                        "payload": {"prompt": prompt, "cwd": cwd, "platformSource": PLATFORM_SOURCE},
                    })
            else:
                reply = as_json(self.transport.worker("POST", "/api/sessions/init", {
                    "contentSessionId": session.id,
                    "prompt": prompt,
                    "platformSource": PLATFORM_SOURCE,
                    "telemetryPromptEpochMs": occurred_at,
                    **({"nativePromptId": native_prompt_id} if native_prompt_id else {}),
                    "cwd": cwd,
                }))
                if reply.get("reason") == "project_excluded":
                    session.excluded = True
                    return
                # Tool writes use the worker's current prompt. A late retry
                # of an earlier turn must not attach them to a newer one.
                if native_prompt_id and reply.get("nativePromptId") != native_prompt_id:
                    return
                if reply.get("nativePromptCurrent") is False:
                    return
                if reply.get("skipped") is True and reply.get("reason") != "duplicate":
                    return
        except RequestFailed:
            return
        session.anchored = True
        self._turn_recorded = True

    def _record_tool(self, session: Session, cwd: str, tool_name: str, tool_input: Any,
                     tool_response: Any, tool_use_id: str) -> None:
        # A tool call belongs to the prompt before it: when the worker did not
        # record that prompt, the call is dropped rather than filed without one.
        if session.excluded or self._excluded(cwd) or not self._turn_recorded:
            return
        try:
            if self.config.server:
                if (not self.config.capture_enabled or self.config.skips_tool(tool_name)
                        or self.config.skips_command(tool_name, tool_input)):
                    return
                payload: Dict[str, Any] = {
                    "tool_name": tool_name, "tool_input": tool_input, "tool_response": tool_response,
                    "cwd": cwd, "platformSource": PLATFORM_SOURCE,
                }
                if tool_use_id:
                    payload["tool_use_id"] = tool_use_id
                self.transport.server("POST", "/v1/events", {
                    "projectId": self.config.project_id,
                    "contentSessionId": session.id,
                    "platformSource": PLATFORM_SOURCE,
                    "sourceType": "hook",
                    "eventType": "tool_use",
                    "occurredAtEpoch": int(time.time() * 1000),
                    "payload": payload,
                })
            else:
                body: Dict[str, Any] = {
                    "contentSessionId": session.id,
                    "tool_name": tool_name,
                    "tool_input": tool_input,
                    "tool_response": tool_response,
                    "platformSource": PLATFORM_SOURCE,
                    "cwd": cwd,
                }
                if tool_use_id:
                    body["tool_use_id"] = tool_use_id
                self.transport.worker("POST", "/api/sessions/observations", body)
        except RequestFailed:
            pass

    def _finish(self, session: Session, cwd: str, last_assistant_message: str) -> None:
        self._sessions.pop(session.id, None)
        if not session.anchored or session.excluded or self._excluded(cwd):
            return
        # Same gate as _record_tool: when the last prompt was wholly private the
        # turn was never recorded, so its closing assistant message is dropped
        # too — session.anchored is historical and does not cover the last turn.
        # The session itself still ends: its earlier public turns were recorded.
        last_turn_private = not self._turn_recorded
        try:
            if self.config.server:
                if not self.config.capture_enabled:
                    return  # Ending the session starts a summary, so it is left open.
                server_id = session.server_session_id
                if not server_id:
                    reply = as_json(self.transport.server("POST", "/v1/sessions/start", {
                        "projectId": self.config.project_id,
                        "externalSessionId": session.id,
                        "contentSessionId": session.id,
                        "platformSource": PLATFORM_SOURCE,
                    }))
                    started = reply.get("session")
                    server_id = started.get("id") if isinstance(started, dict) else None
                if not isinstance(server_id, str) or not server_id:
                    return
                if not last_turn_private:
                    try:
                        self.transport.server("POST", "/v1/events", {
                            "projectId": self.config.project_id,
                            "serverSessionId": server_id,
                            "contentSessionId": session.id,
                            "platformSource": PLATFORM_SOURCE,
                            "sourceType": "hook",
                            "eventType": "assistant_message",
                            "occurredAtEpoch": int(time.time() * 1000),
                            "payload": {"last_assistant_message": strip_tags(last_assistant_message),
                                        "platformSource": PLATFORM_SOURCE},
                        })
                    except RequestFailed:
                        pass  # A failed summary should not prevent the session from ending.
                self.transport.server("POST", "/v1/sessions/" + urllib.parse.quote(server_id, safe="") + "/end", {})
            elif not last_turn_private:
                # The worker also skips summarize for a private last prompt;
                # not sending the message at all keeps it off the wire.
                self.transport.worker("POST", "/api/sessions/summarize", {
                    "contentSessionId": session.id,
                    "last_assistant_message": strip_tags(last_assistant_message),
                    "platformSource": PLATFORM_SOURCE,
                    "cwd": cwd,
                })
        except RequestFailed:
            pass

    def _save_note(self, session: Session, cwd: str, text: str, title: str,
                   metadata: Dict[str, Any]) -> None:
        text = strip_tags(text).strip()
        if session.excluded or self._excluded(cwd) or not text:
            return
        meta = dict(metadata)
        meta["platformSource"] = PLATFORM_SOURCE
        try:
            if self.config.server:
                self.transport.server("POST", "/v1/memories", {
                    "projectId": self.config.project_id,
                    "contentSessionId": session.id,
                    "platformSource": PLATFORM_SOURCE,
                    "content": text,
                    "metadata": dict(meta, project=checkout_project(cwd), **({"title": strip_tags(title)} if title else {})),
                })
            else:
                body: Dict[str, Any] = {"text": text, "cwd": cwd, "metadata": meta}
                if title:
                    body["title"] = strip_tags(title)
                self.transport.worker("POST", "/api/memory/save", body)
        except RequestFailed:
            pass

    # -- reads --------------------------------------------------------------

    def recent_context(self, cwd: str) -> str:
        """Memory for the start of a session: the project's recent work, from
        every agent (no platform filter)."""
        if self._excluded(cwd):
            return ""
        try:
            if self.config.server:
                reply = as_json(self.transport.server("POST", "/v1/context", {
                    "projectId": self.config.project_id, "limit": 10,
                    "folderProjects": [checkout_project(cwd)],
                }, timeout=READ_TIMEOUT_S))
                context = reply.get("context")
                return context if isinstance(context, str) else ""
            return self.transport.worker(
                "GET", "/api/context/inject?cwd=" + urllib.parse.quote(cwd, safe=""),
                timeout=READ_TIMEOUT_S).decode("utf-8", "replace")
        except RequestFailed:
            return ""

    def relevant_notes(self, cwd: str, query: str, limit: int = 5) -> str:
        """Notes that match this prompt, from every agent in this project."""
        query = strip_tags(query).strip()
        if len(query) < 20 or self._excluded(cwd):
            return ""
        try:
            if self.config.server:
                terms = server_query(query)
                if not terms:
                    return ""
                reply = as_json(self.transport.server("POST", "/v1/context", {
                    "projectId": self.config.project_id, "query": terms, "limit": limit,
                    "folderProjects": [checkout_project(cwd)],
                }, timeout=READ_TIMEOUT_S))
            else:
                reply = as_json(self.transport.worker("POST", "/api/context/semantic", {
                    "q": query, "cwd": cwd, "limit": limit,
                }, timeout=READ_TIMEOUT_S))
        except RequestFailed:
            return ""
        context = reply.get("context")
        return context if isinstance(context, str) else ""
