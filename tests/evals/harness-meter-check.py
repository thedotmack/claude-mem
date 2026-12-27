"""Run by harness-eval.test.ts: the meter against a provider on this computer. Nothing leaves it."""
import json
import sys
import tempfile
import threading
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, sys.argv[1])
from meter import Ledger, Meter, UnknownPrice, look_up_model  # noqa: E402

received = []


class Provider(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def send(self, status, text, length=None):
        self.send_response(status)
        self.send_header("Content-Length", str(length or len(text)))
        self.end_headers()
        self.wfile.write(text.encode())

    def do_GET(self):
        self.send(200, json.dumps({
            "/models": {"data": [{"id": "~maker/latest", "alias_target": {"slug": "maker/flash-2"}}, {"id": "maker/flash-2"}, {"id": "maker/gone"}]},
            "/models/maker/flash-2/endpoints": {"data": {"endpoints": [
                {"pricing": {"prompt": "0.000001", "completion": "0.000001"}}, {"pricing": {"prompt": "0.0000005", "completion": "0.000002"}}]}},
        }.get(self.path, {"data": {"endpoints": []}})))

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        received.append((self.path, self.headers["Authorization"], body))
        say = body.get("say")
        if say == "refuse":
            return self.send(429, '{"error": "busy"}')
        if say == "tokens only":
            return self.send(200, '{"usage": {"input_tokens": 1000, "output_tokens": 100}}')
        if say == "own key":
            return self.send(200, '{"usage": {"cost": 0.001, "is_byok": true, "cost_details": {"upstream_inference_cost": 0.02}}}')
        if say == "cut off":
            return self.send(200, 'data: {"text": "half"}', length=1000)
        self.send(200, 'data: {"usage": {"cost": 0.001}}\n\ndata: {"usage": {"cost": 0.004}}\n\n')


provider = ThreadingHTTPServer(("127.0.0.1", 0), Provider)
threading.Thread(target=provider.serve_forever, daemon=True).start()
upstream = f"http://127.0.0.1:{provider.server_address[1]}/"
file = Path(tempfile.mkdtemp()) / "spend.jsonl"
# This check never goes through a proxy.
urllib.request.install_opener(urllib.request.build_opener(urllib.request.ProxyHandler({})))


def equal(actual, expected):
    if actual != expected:
        raise SystemExit(f"{actual!r} is not {expected!r}")


def near(actual, expected):
    if abs(actual - expected) > 1e-4:
        raise SystemExit(f"{actual!r} is not about {expected!r}")


model, price = look_up_model("~maker/latest:floor", upstream)
equal((model, price), ("maker/flash-2:floor", (0.000001, 0.000002)))
for unknown in ("maker/gone", "maker/never-was"):
    try:
        look_up_model(unknown, upstream)
        raise SystemExit(f"{unknown} got a price")
    except UnknownPrice:
        pass


def meter(limit):
    return Meter(key="secret", model=model, price=price, max_usd=limit, ledger=Ledger(file), upstream=upstream)


def ask(to, path, token=None, **body):
    request = urllib.request.Request(f"http://127.0.0.1:{to.port}/{token or to.token}/{path}", data=json.dumps({"model": "the box's choice", **body}).encode())
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            return response.status, response.read().decode()
    except urllib.error.HTTPError as error:
        return error.code, error.read().decode()


# 16,000 tokens of answer at $2 per million: the most any request can cost here is a little over $0.032.
MOST = 0.032
with meter(0.15) as first:
    equal(ask(first, "one/agent/v1/messages", max_tokens=64_000, thinking={"type": "enabled", "budget_tokens": 40_000},
              tools=[{"name": "Bash"}, {"type": "web_search_20250305", "name": "web_search"}])[0], 200)
    path, authorization, body = received[-1]
    equal((path, authorization, body["model"], body["max_tokens"], body["thinking"]["budget_tokens"], body["tools"]),
          ("/messages", "Bearer secret", model, 16_000, 8_000, [{"name": "Bash"}]))
    near(first.ledger.total, 0.004)  # The bill of the last part counts.
    equal(ask(first, "one/agent/v1/responses")[0], 200)
    equal(received[-1][2]["max_output_tokens"], 16_000)
    near(first.ledger.total, 0.008)
    equal(ask(first, "one/memory/v1/chat/completions", say="tokens only", max_tokens=500)[0], 200)
    equal(received[-1][2]["max_tokens"], 500)
    near(first.ledger.total, 0.0092)
    equal(ask(first, "one/memory/v1/chat/completions", say="own key")[0], 200)
    near(first.ledger.total, 0.0302)
    equal(ask(first, "one/agent/v1/responses", say="refuse")[0], 429)
    near(first.ledger.total, 0.0302)
    equal(ask(first, "one/agent/v1/messages", token="wrong")[0], 404)
    equal(ask(first, "one/agent/v1/models")[0], 404)
    ask(first, "one/agent/v1/messages", say="cut off")
    near(first.ledger.total, 0.0302 + MOST)  # Nobody knows what it cost, so it counts as the most it can have.
    equal(first.ledger.trial("one")["requests"], {"agent": 4, "memory": 2})
    near(first.ledger.trial("one")["usd"]["memory"], 0.0222)
    equal((first.stopped, first.ledger.trial("one")["refused"]), (False, False))

# The next run in the same folder starts from what was spent, and nothing that could pass the limit leaves.
with meter(0.09) as second:
    near(second.ledger.total, 0.0302 + MOST)
    sent = len(received)
    status, text = ask(second, "two/agent/v1/messages", max_tokens=10)
    equal((status, "limit of this run" in text, len(received) - sent), (402, True, 0))
    equal((second.stopped, second.ledger.trial("two")["refused"]), (True, True))

# Many at once can't get past it together either.
with meter(0.2) as third:
    sent = len(received)
    askers = [threading.Thread(target=ask, args=(third, f"many{n}/agent/v1/messages")) for n in range(30)]
    for asker in askers:
        asker.start()
    for asker in askers:
        asker.join()
    if third.ledger.total > 0.2 or len(received) == sent:
        raise SystemExit(f"{len(received) - sent} requests brought it to {third.ledger.total}")
print("ok")
