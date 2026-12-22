"""Shared fixtures for claude-mem-antigravity SDK tests."""

from __future__ import annotations

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import threading
from typing import Any

import pytest


class StubWorker:
    """In-process HTTP stub recording local worker and Cloud Sync calls."""

    def __init__(
        self,
        context_text: str = "- [obs-1] Use pytest-asyncio\n- [obs-2] Keep hooks fail-open",
    ) -> None:
        self.requests: list[dict[str, Any]] = []
        self.context_text = context_text
        self.lock = threading.Lock()

        parent = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args: Any) -> None:
                return

            def do_GET(self) -> None:
                length = int(self.headers.get("Content-Length", "0"))
                _ = self.rfile.read(length) if length else b""
                with parent.lock:
                    parent.requests.append(
                        {
                            "method": "GET",
                            "path": self.path,
                            "headers": {k.lower(): v for k, v in self.headers.items()},
                            "body": None,
                        }
                    )
                if self.path.startswith("/api/health"):
                    body = json.dumps({"status": "ok"}).encode("utf-8")
                    self.send_response(200)
                elif self.path.startswith("/api/context/inject"):
                    body = json.dumps({"context": parent.context_text}).encode("utf-8")
                    self.send_response(200)
                else:
                    body = b"{}"
                    self.send_response(404)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_POST(self) -> None:
                length = int(self.headers.get("Content-Length", "0"))
                raw = self.rfile.read(length) if length else b"{}"
                parsed = json.loads(raw.decode("utf-8"))
                with parent.lock:
                    parent.requests.append(
                        {
                            "method": "POST",
                            "path": self.path,
                            "headers": {k.lower(): v for k, v in self.headers.items()},
                            "body": parsed,
                        }
                    )
                if self.path == "/v1/context":
                    resp = json.dumps({"context": parent.context_text}).encode("utf-8")
                else:
                    resp = json.dumps({"ok": True}).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(resp)))
                self.end_headers()
                self.wfile.write(resp)

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.port = self._server.server_address[1]
        self.base_url = f"http://127.0.0.1:{self.port}"
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        self._thread.start()

    def close(self) -> None:
        self._server.shutdown()
        self._server.server_close()


@pytest.fixture
def stub_worker() -> Any:
    worker = StubWorker()
    try:
        yield worker
    finally:
        worker.close()
