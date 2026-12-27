"""The only way out of the test boxes to a model.

Every request from a box goes through this small server on the host. It holds
the OpenRouter key, so the key never enters a box. It puts the chosen model in
every request, adds up what each trial spends (the agent and Claude-Mem's
memory writer apart), and refuses to send anything that could take the total
past the limit.

With `answer` set it sends nothing at all: that function plays the model, and
nothing costs money.
"""
from __future__ import annotations

import http.client
import json
import re
import secrets
import socket
import sys
import threading
import urllib.error
import urllib.request
from collections.abc import Callable
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

OPENROUTER = "https://openrouter.ai/api/v1/"
# The three shapes the harnesses and the memory writer speak, and where each says how much may be written. Nothing else gets out.
ENDPOINTS = {"messages": ("max_tokens",), "responses": ("max_output_tokens",), "chat/completions": ("max_completion_tokens", "max_tokens")}
# More than any answer here needs. Every request carries a limit, or nobody could say what it can cost.
MAX_OUTPUT_TOKENS = 16_000
# Tools that run at the provider, for extra money and with extra rounds. No task needs them.
PROVIDER_TOOLS = re.compile(r"web_search|web_fetch|code_execution|code_interpreter|image_generation|file_search|computer_use|mcp|openrouter:")


class UnknownPrice(Exception):
    pass


def look_up_model(model: str, upstream: str = OPENROUTER) -> tuple[str, tuple[float, float]]:
    """The model behind a name such as ~deepseek/deepseek-flash-latest, and the price of its dearest provider."""
    def read(path: str) -> dict:
        with urllib.request.urlopen(upstream + path, timeout=30) as response:
            return json.load(response)

    name, _, variant = model.partition(":")
    try:
        listed = {entry["id"]: entry for entry in read("models")["data"]}
        for _ in range(5):
            target = (listed[name].get("alias_target") or {}).get("slug")
            if not target:
                break
            name = target
        prices = [endpoint["pricing"] for endpoint in read(f"models/{name}/endpoints")["data"]["endpoints"]]
        price = (max(float(p["prompt"]) for p in prices), max(float(p["completion"]) for p in prices))
    except (OSError, KeyError, ValueError, TypeError) as error:
        raise UnknownPrice(f"OpenRouter gave no price for {model} ({type(error).__name__}: {error}). Nothing was asked.") from error
    if min(price) < 0:
        raise UnknownPrice(f"OpenRouter lists no fixed price for {model}. Nothing was asked.")
    return f"{name}:{variant}" if variant else name, price


class Ledger:
    """What was spent, line by line. A request is written down at the most it can cost before it leaves, and corrected
    when its bill is known. So a run that breaks off can be counted too high, never too low."""

    def __init__(self, file: Path):
        self.file = file
        self.lines = [json.loads(line) for line in file.read_text().splitlines()] if file.exists() else []
        self._lock = threading.RLock()

    def add(self, trial: str, role: str, usd: float, **more: object) -> None:
        with self._lock:
            line = {"trial": trial, "role": role, "usd": usd, **more}
            self.lines.append(line)
            with self.file.open("a") as file:
                file.write(json.dumps(line) + "\n")

    @property
    def total(self) -> float:
        with self._lock:
            return sum(line["usd"] for line in self.lines)

    def trial(self, name: str) -> dict:
        """What one trial spent, by the agent and by the memory writer, and whether the limit got in its way."""
        with self._lock:
            mine = [line for line in self.lines if line["trial"] == name]
        roles = sorted({line["role"] for line in mine})
        return {"usd": {role: sum(line["usd"] for line in mine if line["role"] == role) for role in roles},
                "requests": {role: sum(bool(line.get("request")) for line in mine if line["role"] == role) for role in roles},
                "refused": any(line.get("refused") for line in mine)}


class Server(ThreadingHTTPServer):
    daemon_threads = True
    # Python lets only 5 connections wait. With several boxes asking at once, the next one would be cut off.
    request_queue_size = 512


class Meter:
    def __init__(self, *, key: str, model: str, price: tuple[float, float], max_usd: float, ledger: Ledger,
                 answer: Callable[[str, str, str, dict], str] | None = None, upstream: str = OPENROUTER):
        self.key, self.model, self.price, self.max_usd, self.ledger = key, model, price, max_usd, ledger
        self.answer, self.upstream = answer, upstream
        self.errors: list[str] = []
        self.stopped = False
        self._lock = threading.Lock()
        # Only the boxes know this, so nobody else on the network can spend through the server.
        self.token = secrets.token_urlsafe(18)
        # On a Mac the boxes reach the computer's own address. On Linux they come in over Docker's network.
        self._server = Server(("127.0.0.1" if sys.platform == "darwin" else "0.0.0.0", 0), self._handler())
        self.port = self._server.server_address[1]

    def __enter__(self) -> "Meter":
        threading.Thread(target=self._server.serve_forever, daemon=True).start()
        return self

    def __exit__(self, *_: object) -> None:
        self._server.shutdown()
        self._server.server_close()

    def _reserve(self, trial: str, role: str, size: int) -> float | None:
        """Writes down the most this request can cost, or returns None when that would pass the limit."""
        # No token is shorter than a byte.
        most = size * self.price[0] + MAX_OUTPUT_TOKENS * self.price[1]
        with self._lock:
            if self.ledger.total + most > self.max_usd:
                self.stopped = True
                self.ledger.add(trial, role, 0.0, refused=True)
                return None
            self.ledger.add(trial, role, most, request=True)
        return most

    def cost_of(self, response: str) -> float | None:
        """The bill in the response, or its tokens at the dearest price. None when it says neither."""
        def most(name: str) -> float:
            return max((float(n) for n in re.findall(rf'"{name}"\s*:\s*([0-9.]+(?:[eE][-+]?[0-9]+)?)', response)), default=0.0)

        if re.search(r'"cost"\s*:\s*[0-9]', response):
            # With a provider key of your own in OpenRouter, that provider bills you apart from OpenRouter.
            own_key = re.search(r'"is_byok"\s*:\s*true', response)
            return most("cost") + (most("upstream_inference_cost") if own_key else 0.0)
        tokens_out = most("completion_tokens") + most("output_tokens")
        if not tokens_out:
            return None
        tokens_in = most("prompt_tokens") + most("input_tokens") + most("cache_read_input_tokens") + most("cache_creation_input_tokens")
        return tokens_in * self.price[0] + tokens_out * self.price[1]

    @staticmethod
    def limit(endpoint: str, body: dict) -> None:
        """Makes the request one that can't cost more than was set aside for it."""
        names = [name for name in ENDPOINTS[endpoint] if body.get(name)] or [ENDPOINTS[endpoint][-1]]
        for name in names:
            body[name] = min(int(body.get(name) or MAX_OUTPUT_TOKENS), MAX_OUTPUT_TOKENS)
        thinking = body.get("thinking")
        if isinstance(thinking, dict) and thinking.get("budget_tokens"):
            thinking["budget_tokens"] = max(1024, min(int(thinking["budget_tokens"]), body[names[0]] // 2))
        if body.get("n"):
            body["n"] = 1
        body.pop("plugins", None)
        body.pop("models", None)
        if isinstance(body.get("tools"), list):
            body["tools"] = [tool for tool in body["tools"] if not PROVIDER_TOOLS.match(str(tool.get("type") or ""))]

    def _handler(meter) -> type[BaseHTTPRequestHandler]:  # noqa: N805
        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *_: object) -> None:
                pass

            def reply(self, status: int, text: str, content_type: str = "application/json") -> None:
                data = text.encode()
                self.send_response(status)
                self.send_header("Content-Type", content_type)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def refuse(self, status: int, message: str) -> None:
                self.reply(status, json.dumps({"type": "error", "error": {"type": "invalid_request_error", "code": status, "message": message}}))

            def handle(self) -> None:
                try:
                    super().handle()
                except ConnectionError:
                    pass  # A harness that is done just hangs up.

            def do_GET(self) -> None:
                if self.headers.get("Upgrade"):
                    # Codex tries a WebSocket first. This answer makes it use plain requests at once.
                    return self.refuse(426, "No WebSockets here.")
                self.refuse(404, "Only model requests go through here.")

            do_HEAD = do_GET

            def do_POST(self) -> None:
                raw = self.rfile.read(int(self.headers.get("Content-Length") or 0))
                match = re.fullmatch(r"/([^/]+)/([^/]+)/(agent|memory)/(?:v1/)?([a-z/_]+)", self.path.split("?")[0])
                if not match or not secrets.compare_digest(match[1], meter.token):
                    return self.refuse(404, "Unknown address.")
                _, trial, role, endpoint = match.groups()
                if endpoint not in ENDPOINTS:
                    return self.refuse(404, f"{endpoint} is not available.")
                try:
                    body = json.loads(raw)
                except ValueError:
                    return self.refuse(400, "Not JSON.")
                body["model"] = meter.model
                if meter.answer:
                    meter.ledger.add(trial, role, 0.0, request=True)
                    text = meter.answer(trial, role, endpoint, body)
                    return self.reply(200, text, "text/event-stream" if body.get("stream") else "application/json")
                self.forward(trial, role, endpoint, body)

            def forward(self, trial: str, role: str, endpoint: str, body: dict) -> None:
                meter.limit(endpoint, body)
                data = json.dumps(body).encode()
                reserved = meter._reserve(trial, role, len(data))
                if reserved is None:
                    return self.refuse(402, f"The ${meter.max_usd:.2f} limit of this run is reached.")
                headers = {"Content-Type": "application/json", "Authorization": f"Bearer {meter.key}", "X-Title": "claude-mem harness eval"}
                for name in ("anthropic-version", "anthropic-beta"):
                    if self.headers.get(name):
                        headers[name] = self.headers[name]
                seen = bytearray()
                answering = False
                # Until the bill is known, the request counts as the most it can cost.
                cost: float | None = None
                # Sent after the ledger is right, so nobody can ask again before that.
                refusal: tuple[int, str] | None = None
                try:
                    response = urllib.request.urlopen(urllib.request.Request(meter.upstream + endpoint, data=data, headers=headers), timeout=600)
                    with response:
                        self.send_response(response.status)
                        self.send_header("Content-Type", response.headers.get("Content-Type", "application/json"))
                        self.send_header("Connection", "close")
                        answering = True
                        self.close_connection = True
                        box_is_there = True
                        try:
                            self.end_headers()
                        except OSError:
                            box_is_there = False
                        while chunk := response.read1(65536):
                            seen += chunk
                            if box_is_there:
                                try:
                                    self.wfile.write(chunk)
                                    self.wfile.flush()
                                except OSError:
                                    # Read on: what the model already wrote is paid for, and has to be counted.
                                    box_is_there = False
                    cost = meter.cost_of(seen.decode(errors="replace"))
                    if cost is None:
                        meter.errors.append(f"{trial} {role} {endpoint}: no bill in the answer, counted as the most it can have cost")
                except urllib.error.HTTPError as error:
                    # A refusal is not billed.
                    cost = 0.0
                    text = error.read().decode(errors="replace")
                    meter.errors.append(f"{trial} {role} {endpoint}: HTTP {error.code} {text[:300]}")
                    refusal = (error.code, text)
                except (OSError, http.client.HTTPException) as error:
                    if isinstance(getattr(error, "reason", None), (ConnectionRefusedError, socket.gaierror)):
                        cost = 0.0  # It never left.
                    meter.errors.append(f"{trial} {role} {endpoint}: {type(error).__name__} {error}")
                    if not answering:
                        refusal = (502, json.dumps({"type": "error", "error": {"type": "api_error", "message": "The model could not be reached."}}))
                finally:
                    if cost is not None:
                        meter.ledger.add(trial, role, cost - reserved)
                if refusal:
                    self.reply(*refusal)

        return Handler
