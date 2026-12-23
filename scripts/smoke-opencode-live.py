"""Run the installed OpenCode CLI against a disposable Claude-Mem worker and model."""
import argparse
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import socket
import subprocess
import tempfile
import threading
import time
from urllib.request import urlopen
from urllib.parse import urlencode

REPO = Path(__file__).resolve().parent.parent
MODEL = "fixture/local"
CAPTURE = "Capture the fixture ledger identifier"
AUTO = "Recall the fixture note using supplied context"
EXPLICIT = "Search the memory index for the fixture note"
SEMANTIC_HEADER = "Relevant Past Work (semantic match)"
RECALL_IN_USER_TURN = "recall-in-user-turn"
# The whole OpenCode 2 run, with worker startup and five turns, takes 13 seconds on the
# CI runner, so one wait on the local worker that lasts this long is stuck, not slow.
WORKER_WAIT_SECONDS = 40


def local_model(project, automatic, query, detail, model_log):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            messages = body["messages"]
            user = str(next((m["content"] for m in reversed(messages) if m["role"] == "user"), ""))
            tool_results = [str(m["content"]) for m in messages if m["role"] == "tool"]
            tools = [tool["function"]["name"] for tool in body.get("tools", []) if "function" in tool]
            native_tools = {name.replace("-", "_"): name for name in tools}
            call = None

            if self.path.startswith("/observer/"):
                answer = (
                    "<observation><type>discovery</type>"
                    f"<title>{query} {automatic}</title>"
                    f"<narrative>Fixture observation detail: {detail}</narrative>"
                    "<concepts><concept>how-it-works</concept></concepts>"
                    "</observation>"
                ) if "<what_happened>Read</what_happened>" in user else '<skip_summary reason="fixture" />'
                if not body.get("stream"):
                    result = {"choices": [{"message": {"role": "assistant", "content": answer}, "finish_reason": "stop"}],
                              "usage": {"prompt_tokens": 10, "completion_tokens": 10, "total_tokens": 20}}
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.end_headers()
                    self.wfile.write(json.dumps(result).encode())
                    return
            elif not tools and AUTO not in user:
                # Some releases issue a separate title-generation request.
                answer = "Fixture smoke test"
            elif query in user:
                # Per-prompt recall rides on the user turn; the system prompt stays the same across turns.
                system = " ".join(str(m["content"]) for m in messages if m["role"] in {"system", "developer"})
                answer = (RECALL_IN_USER_TURN if SEMANTIC_HEADER in user and automatic in user
                          and SEMANTIC_HEADER not in system else "RECALL-MISSING")
            elif CAPTURE in user:
                answer = "Fixture read complete"
                if not tool_results and "read" in tools:
                    call = ("read", {"filePath": str(project / "README.md")})
            elif AUTO in user:
                context = " ".join(str(m["content"]) for m in messages if m["role"] in {"system", "developer"})
                answer = automatic if automatic in context else "UNKNOWN"
            elif EXPLICIT in user:
                answer = "UNKNOWN"
                search = next((name for key, name in native_tools.items() if key.endswith("claude_mem_search")), None)
                get = next((name for key, name in native_tools.items() if key.endswith("claude_mem_get_observations")), None)
                if not tool_results and search:
                    call = (search, {"query": query})
                elif len(tool_results) == 1 and get:
                    match = next((parsed for line in tool_results[0].splitlines()
                                  if query in line and (parsed := re.match(r"\|\s*#(\d+)\s*\|", line))), None)
                    if match:
                        call = (get, {"ids": [int(match[1])]})
                elif any(detail in result for result in tool_results):
                    answer = detail
                with model_log.open("a") as tracer:
                    print(json.dumps({"tools": tools, "results": tool_results, "call": call}), file=tracer)
            else:
                answer = "Fixture smoke test"

            if call:
                name, args = call
                delta = {"tool_calls": [{"index": 0, "id": "call_fixture", "type": "function",
                                         "function": {"name": name, "arguments": json.dumps(args)}}]}
            else:
                delta = {"content": answer}

            def chunk(value, finish):
                return {"id": "chatcmpl-local", "object": "chat.completion.chunk", "created": 1,
                        "model": body["model"], "choices": [{"index": 0, "delta": value, "finish_reason": finish}]}

            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.end_headers()
            first = chunk({"role": "assistant", **delta}, None)
            last = chunk({}, "tool_calls" if call else "stop")
            self.wfile.write(f"data: {json.dumps(first)}\n\ndata: {json.dumps(last)}\n\ndata: [DONE]\n\n".encode())

    return Handler


@contextmanager
def start_model(handler):
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}/v1"
        finally:
            server.shutdown()
            thread.join()


def clean_env(root, port):
    # Start from an allowlist so real keys and local Claude-Mem/Hermes profiles
    # cannot leak into the synthetic worker or the host under test.
    env = {key: os.environ[key] for key in ("PATH", "SYSTEMROOT", "WINDIR", "COMSPEC", "LANG") if key in os.environ}
    env.update(
        HOME=str(root), USERPROFILE=str(root), APPDATA=str(root / "appdata"), LOCALAPPDATA=str(root / "localappdata"),
        XDG_CONFIG_HOME=str(root / "config"), XDG_DATA_HOME=str(root / "data"), XDG_CACHE_HOME=str(root / "cache"),
        XDG_STATE_HOME=str(root / "state"), OPENCODE_CONFIG_DIR=str(root / "config/opencode"),
        CLAUDE_CONFIG_DIR=str(root / "claude"), CLAUDE_PLUGIN_ROOT=str(REPO),
        CLAUDE_MEM_DATA_DIR=str(root / "worker"), CLAUDE_MEM_WORKER_PORT=str(port),
        CLAUDE_MEM_WORKER_HOST="127.0.0.1", CLAUDE_MEM_WORKER_AUTOSTART="false",
        CLAUDE_MEM_SEARCH_BY_MEANING="false", CLAUDE_MEM_OBSERVER_ENABLED="true",
        CLAUDE_MEM_PROVIDER="openai-compatible",
        CLAUDE_MEM_OPENAI_COMPAT_API_KEY="fixture",
        CLAUDE_MEM_OPENAI_COMPAT_MODEL="fixture",
        CLAUDE_MEM_RUNTIME="worker", CI="1", DO_NOT_TRACK="1", OPENCODE_DISABLE_AUTOUPDATE="true",
        OPENCODE_DISABLE_DEFAULT_PLUGINS="true", OPENCODE_DISABLE_MODELS_FETCH="true",
    )
    return env


def eventually(check, description):
    until = time.monotonic() + WORKER_WAIT_SECONDS
    while time.monotonic() < until:
        result = check()
        if result:
            return result
        time.sleep(0.25)
    raise RuntimeError(f"Timed out waiting for {description}")


def boot_ready(base, worker):
    if worker.poll() is not None:
        raise RuntimeError(f"Fixture worker exited with status {worker.returncode}")
    try:
        with urlopen(f"{base}/api/readiness", timeout=WORKER_WAIT_SECONDS) as response:
            return response.status == 200
    except OSError:
        return False


def worker_json(base, route):
    with urlopen(base + route, timeout=WORKER_WAIT_SECONDS) as response:
        return json.load(response)


# Bound each host subprocess so failed fixture turns leave time for diagnostic output.
def run_checked(args, cwd, env, timeout=90):
    try:
        result = subprocess.run(args, cwd=cwd, env=env, capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired as error:
        # Python exposes partially captured output as bytes even with text=True.
        stdout = (error.stdout or b"").decode(errors="replace")
        stderr = (error.stderr or b"").decode(errors="replace")
        raise RuntimeError(
            f"{Path(args[0]).name} timed out after {timeout}s:\n{stdout}\n{stderr}"
        ) from error
    if result.returncode != 0:
        raise RuntimeError(f"{Path(args[0]).name} exited {result.returncode}:\n{result.stdout}\n{result.stderr}")
    return result.stdout


def run_smoke(binary, root):
    worker_bundle = REPO / "plugin/scripts/worker-service.cjs"
    if not worker_bundle.is_file() or not (REPO / "dist/opencode-plugin/index.js").is_file():
        raise RuntimeError("Build Claude-Mem before running this smoke test: npm run build")

    with socket.socket() as address:
        address.bind(("127.0.0.1", 0))
        port = address.getsockname()[1]
    env = clean_env(root, port)
    project = root / "fixture-project"
    control = root / "unrelated-project"
    for directory in (project, control):
        directory.mkdir()
        run_checked(["git", "init", "-q"], directory, env)
    (project / "README.md").write_text("Disposable test file.\n")
    version_text = run_checked([binary, "--version"], root, env).strip()
    version = re.search(r"\bv?([12]\.\d+\.\d+)\b", version_text)
    if not version:
        raise RuntimeError(f"Expected OpenCode v1 or v2, got {version_text!r}")
    major, minor, patch = map(int, version[1].split("."))
    identifier = f"capture-{secrets.token_hex(6)}"
    query = f"fixtureledger{secrets.token_hex(6)}"
    automatic = "automatic-" + secrets.token_hex(6)
    detail = "precise-" + secrets.token_hex(6)
    config = Path(env["OPENCODE_CONFIG_DIR"]) / "opencode.json"
    config.parent.mkdir(parents=True, exist_ok=True)
    base = f"http://127.0.0.1:{port}"

    model_log = root / "model.log"
    with start_model(local_model(project, automatic, query, detail, model_log)) as model_url, (root / "worker.log").open("w") as log:
        try:
            env["CLAUDE_MEM_OPENAI_COMPAT_BASE_URL"] = model_url.removesuffix("/v1") + "/observer/v1"
            if major == 1:
                provider = {"provider": {"fixture": {"npm": "@ai-sdk/openai-compatible",
                            "options": {"baseURL": model_url, "apiKey": "fixture"},
                            "models": {"local": {"name": "Fixture"}}}}, "enabled_providers": ["fixture"],
                            "permission": {"*": "deny", "read": "allow", "external_directory": {str(project / "*"): "allow"},
                                           "claude_mem_*": "allow"}}
            else:
                provider = {"providers": {"fixture": {"package": "@opencode/ai/providers/openai-compatible",
                            "settings": {"baseURL": model_url, "apiKey": "fixture"},
                            "models": {"local": {"name": "Fixture", "capabilities": {"tools": True}}}}},
                            "permissions": [{"action": "execute", "resource": "*", "effect": "deny"}]}
            config.write_text(json.dumps({"model": MODEL, **provider}))
            run_checked(["bun", "-e",
                         "import { installOpenCodePlugin } from './src/services/integrations/OpenCodeInstaller.ts';"
                         f"process.exit(installOpenCodePlugin([{major}, {minor}, {patch}]));"], REPO, env)
            # Verify the native plugin's search, with no MCP fallback that could hide a broken plugin.
            installed = json.loads(config.read_text())
            installed.pop("mcp", None)
            config.write_text(json.dumps(installed))
            with subprocess.Popen(["bun", str(worker_bundle), "--daemon"], cwd=REPO, env=env,
                                  stdout=log, stderr=subprocess.STDOUT) as worker:
                try:
                    eventually(lambda: boot_ready(base, worker), "worker readiness")
                    standalone = ["--standalone", "--auto"] if major == 2 else []

                    def turn(prompt, checkout=project, timeout=90):
                        return run_checked([binary, "run", *standalone, "--model", MODEL, prompt], checkout, env, timeout)

                    # The first v1 turn resolves the provider and plugin packages into its
                    # intentionally empty profile. Warm turns retain the normal deadline.
                    # OpenCode 1 can take longer to initialize its fixture provider on a cold runner.
                    turn(f"{CAPTURE} {identifier} and read README.md.", timeout=180 if major == 1 else 90)
                    captured = eventually(lambda: [
                        row for row in worker_json(base, "/api/prompts?limit=40")["items"]
                        if identifier in row["prompt_text"] and row["platform_source"] == "opencode"
                        and row["project"] == project.name
                    ], "the captured OpenCode prompt")
                    if len(captured) != 1:
                        raise RuntimeError("The OpenCode prompt was captured more than once")
                    tools = eventually(lambda: worker_json(base, "/api/tool-uses?platformSource=opencode"
                                                           f"&contentSessionId={captured[0]['content_session_id']}")["toolUses"],
                                       "the observed OpenCode Read")
                    if not any(str(row.get("tool_name", row.get("toolName", ""))).lower() == "read" for row in tools):
                        raise RuntimeError("OpenCode did not capture the fixture Read")
                    receipt_query = urlencode({"project": project.name, "platformSource": "opencode", "since": 0,
                                               "contentSessionId": captured[0]["content_session_id"]})
                    def observed_receipt():
                        receipt = worker_json(base, f"/api/connections/capture?{receipt_query}")
                        return receipt if receipt["observation"] else None

                    receipt = eventually(observed_receipt, "the OpenCode observation receipt")
                    if (receipt["prompt"]["id"] != captured[0]["id"]
                            or not any(row["id"] == receipt["tool"]["id"] for row in tools)):
                        raise RuntimeError("OpenCode connection receipt did not identify the stored prompt and Read")

                    if automatic not in turn(AUTO):
                        raise RuntimeError("Fresh OpenCode session did not receive automatic context")
                    if "UNKNOWN" not in turn(AUTO, control):
                        raise RuntimeError("Another checkout was given the fixture observation")
                    if detail not in turn(EXPLICIT):
                        raise RuntimeError("Fresh OpenCode session did not retrieve the exact detail")
                    # Opt in to per-prompt recall for the last turn only; the plugin reads it at startup.
                    settings = Path(env["CLAUDE_MEM_DATA_DIR"]) / "settings.json"
                    current = json.loads(settings.read_text()) if settings.is_file() else {}
                    settings.write_text(json.dumps({**current, "CLAUDE_MEM_SEMANTIC_INJECT": "true"}))
                    if RECALL_IN_USER_TURN not in turn(query):
                        raise RuntimeError("Per-prompt recall did not reach the user turn, or it reached the system prompt")
                    print(f"OpenCode {version[1]} passed capture, automatic context, project isolation, native search, "
                          "and per-prompt recall on the user turn.")
                finally:
                    worker.terminate()
                    try:
                        # Allow graceful shutdown before the cleanup path kills the worker.
                        worker.wait(timeout=WORKER_WAIT_SECONDS)
                    except subprocess.TimeoutExpired:
                        worker.kill()
        except Exception:
            log.flush()
            print((root / "worker.log").read_text(errors="replace"))
            worker_logs = sorted((root / "worker/logs").glob("claude-mem-*.log"))
            if worker_logs:
                print(worker_logs[-1].read_text(errors="replace"))
            if model_log.exists():
                print(model_log.read_text(errors="replace"))
            raise


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", help="Path or command name of an installed OpenCode v1 or v2 CLI")
    args = parser.parse_args()
    executable = shutil.which(args.binary)
    if not executable:
        parser.error("OpenCode executable was not found")
    with tempfile.TemporaryDirectory(prefix="cmem-opencode-smoke-") as temporary:
        run_smoke(str(Path(executable).resolve()), Path(temporary).resolve())
