"""Verify an npm package through a disposable Claude Code marketplace and a loopback model."""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
SKILL = Path("skills/2026")
NAME = "claude-mem@thedotmack"
SENTINELS = ("CANARY-", "fictional observatory", "fixture.invalid", "11454817-4321-4972-b3dd-1f2ab0b6cc11")


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def tree(root):
    return {str(p.relative_to(root)): sha(p) for p in root.rglob("*") if p.is_file()}


class Model(BaseHTTPRequestHandler):
    """Only call an exact preapproved renderer command actually supplied by the host."""
    def log_message(self, *args):
        pass

    def do_POST(self):
        data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if self.path.startswith("/v1/messages/count_tokens"):
            return self.respond({"input_tokens": 10})
        if not self.path.startswith("/v1/messages"):
            return self.respond({})
        user = [m["content"] for m in data["messages"] if m["role"] == "user"]
        message = json.dumps(user)
        self.server.personal |= "PERSONAL-COMMAND-MARKER" in message
        # The host supplies the renderer and documents the literal opt-in
        # flag separately. Never approve arbitrary arguments from a prompt.
        matched = [x for x in self.server.allowed
                   if json.dumps(x.removesuffix(" --with-titles"))[1:-1] in message
                   and (not x.endswith(" --with-titles") or "`--with-titles`" in message)]
        command = matched[0] if len(matched) == 1 and not self.server.command else None
        text = "No renderer requested."
        if command:
            self.server.command = command
            part = {"type": "tool_use", "id": "toolu_report", "name": "Bash", "input": {"command": command}}
        else:
            for block in user[-1] if user and isinstance(user[-1], list) else []:
                if block.get("type") == "tool_result":
                    text = block["content"]
                    if isinstance(text, list):
                        text = "".join(x.get("text", "") for x in text)
            part = {"type": "text", "text": text}
        out = {"id": "msg_fixture", "type": "message", "role": "assistant", "model": data["model"],
               "stop_reason": "tool_use" if command else "end_turn", "stop_sequence": None,
               "usage": {"input_tokens": 10, "output_tokens": 5}, "content": [part]}
        if not data.get("stream"):
            return self.respond(out)
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()

        def emit(event, **kwargs):
            payload = json.dumps({"type": event, **kwargs})
            self.wfile.write(f"event: {event}\ndata: {payload}\n\n".encode())

        emit("message_start", message={**out, "content": [], "stop_reason": None})
        if command:
            emit("content_block_start", index=0, content_block={**part, "input": {}})
            emit("content_block_delta", index=0, delta={"type": "input_json_delta", "partial_json": json.dumps(part["input"])})
        else:
            emit("content_block_start", index=0, content_block={"type": "text", "text": ""})
            emit("content_block_delta", index=0, delta={"type": "text_delta", "text": text})
        emit("content_block_stop", index=0)
        emit("message_delta", delta={"stop_reason": out["stop_reason"], "stop_sequence": None}, usage=out["usage"])
        emit("message_stop")

    def respond(self, data):
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps(data).encode())


def unpack(archive, root):
    with tarfile.open(archive) as bundle:
        for item in bundle:
            assert item.name.startswith("package/") and (item.isfile() or item.isdir())
            assert (root / item.name).resolve().is_relative_to(root / "package")
            bundle.extract(item, root, filter="data")
    package = root / "package"
    manifest = json.loads((package / ".claude-plugin/marketplace.json").read_text())
    item = next(p for p in manifest["plugins"] if p["name"] == "claude-mem")
    assert manifest["name"] == "thedotmack" and item["source"] == "./plugin"
    plugin = package / "plugin"
    assert (plugin / "hooks/hooks.json").exists() and (plugin / ".mcp.json").exists()
    assert tree(plugin / SKILL) == tree(REPO / "plugin" / SKILL)
    assert (plugin / SKILL / "scripts/open.cjs").is_file()
    return package, item["version"]


def original_version(package):
    # Same plugin and marketplace layout before the new command was added.
    shutil.rmtree(package / "plugin" / SKILL)
    for name in (".claude-plugin/marketplace.json", "plugin/.claude-plugin/plugin.json"):
        file = package / name
        data = json.loads(file.read_text())
        target = data["plugins"][0] if "plugins" in data else data
        assert target["name"] == "claude-mem"
        target["version"] = "0.0.1"
        file.write_text(json.dumps(data))


def exercise(archive, root, server, evidence, transfer=None):
    home, work = root / "test home", root / "isolated project"
    config = home / ".claude"
    data = home / "first"
    for p in (work, config, home / "tmp"):
        p.mkdir(parents=True)
    (home / ".review-test").write_text("disposable")
    settings = config / "settings.json"
    settings.write_text(json.dumps({"disableAllHooks": True}))
    programs = {key: shutil.which(key) for key in ("claude", "bun", "node")}
    assert all(programs.values()), "Claude Code, Node and Bun must be on PATH"
    env = {
        "HOME": str(home), "TMPDIR": str(home / "tmp"), "CLAUDE_CONFIG_DIR": str(config),
        "PATH": os.pathsep.join([str(Path(programs[k]).parent) for k in ("node", "bun")] + ["/usr/bin", "/bin"]),
        "CLAUDE_MEM_DATA_DIR": str(data), "CMEM_REVIEW_NO_OPEN": "1", "SHELL": "/bin/bash",
        "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1", "DISABLE_AUTOUPDATER": "1",
        "CLAUDE_CODE_DISABLE_AUTO_MEMORY": "1", "CLAUDE_MEM_FORBID_REAL_AUTO_UPDATE": "1",
        "CLAUDE_MEM_SEARCH_BY_MEANING": "false", "CLAUDE_MEM_TELEMETRY_ENABLED": "false",
        "ANTHROPIC_BASE_URL": f"http://127.0.0.1:{server.server_port}", "ANTHROPIC_API_KEY": "loopback-fixture",
        "HTTP_PROXY": "http://127.0.0.1:1", "HTTPS_PROXY": "http://127.0.0.1:1", "NO_PROXY": "127.0.0.1,localhost",
        "TZ": "America/Los_Angeles", "LANG": "en_US.UTF-8", "USER": "fixture",
    }
    prefix = []
    if sys.platform == "darwin":
        policy = f'(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:{server.server_port}"))'
        prefix = ["/usr/bin/sandbox-exec", "-p", policy]

    def run(binary, *args):
        proc = subprocess.run([*prefix, programs[binary], *args], cwd=work, env=env,
                              capture_output=True, text=True, timeout=45)
        assert proc.returncode == 0, (binary, args[:3], proc.stderr[-450:], proc.stdout[-450:])
        return proc.stdout

    def installed():
        return [x for x in json.loads(run("claude", "plugin", "list", "--json")) if x["id"] == NAME]

    def invoke(command, allow=()):
        assert json.loads(settings.read_text())["disableAllHooks"] is True
        server.allowed, server.command, server.personal = allow, None, False
        tools = ["--tools", "Bash", "--allowedTools", *[f"Bash({x})" for x in allow]] if allow else ["--tools", ""]
        text = run("claude", "--setting-sources", "user", "--no-session-persistence", "--strict-mcp-config",
                   "--permission-mode", "dontAsk", "--include-hook-events", "--output-format", "stream-json",
                   "--verbose", *tools, "-p", command)
        rows = [json.loads(x) for x in text.splitlines() if x.startswith("{")]
        assert not [r for r in rows if r.get("subtype", "").startswith("hook_")]
        assert not any(r.get("mcp_servers") for r in rows)
        calls = [p for x in rows if x.get("type") == "assistant"
                 for p in x["message"]["content"] if p.get("type") == "tool_use"]
        assert [p["input"]["command"] for p in calls] == ([server.command] if allow else []), (command, server.command)
        if allow:
            result = next(x["result"] for x in rows if x.get("type") == "result")
            assert server.command in allow and "Claude-Mem-2026.html" in result, result[:250]
            return result
        return rows

    package, version = unpack(archive, root)
    original_version(package)
    assert not installed()
    run("claude", "plugin", "marketplace", "add", str(package))
    run("claude", "plugin", "install", NAME)
    old, = installed()
    assert old["version"] == "0.0.1" and old["enabled"]
    before = invoke("/2026")
    assert not any("2026" in x for r in before for x in r.get("slash_commands", []))
    print("PASS isolated local marketplace before upgrade", flush=True)
    unpack(archive, root)
    run("claude", "plugin", "marketplace", "update", "thedotmack")
    run("claude", "plugin", "update", NAME)
    current, = installed()
    assert current["version"] == version and current["enabled"], current
    folder = Path(current["installPath"]).resolve()
    assert folder.is_relative_to(home)
    assert tree(folder / SKILL) == tree(package / "plugin" / SKILL)
    print(f"PASS {NAME} {version} • {len(tree(folder / SKILL))} skill files match the archive", flush=True)
    commands = [f'node "{p / SKILL / "scripts/open.cjs"}"' for p in (folder, package / "plugin")]
    run("bun", "--no-env-file", str(HERE / "profile.mjs"), "seed")

    def review(label, expected, alias=False, second=False, titles=False):
        profile = home / "second" if second else data
        db = profile / "claude-mem.db"
        report = profile / "year-in-review/Claude-Mem-2026.html"
        env["CLAUDE_MEM_DATA_DIR"] = str(profile)
        old_hash = sha(db)
        report.unlink(missing_ok=True)
        command = "/claude-mem:2026" if alias else "/2026"
        flag = " --with-titles" if titles else ""
        reply = invoke(command + flag, [x + flag for x in commands])
        assert sha(db) == old_hash
        assert report.as_uri() in reply, reply[:250]
        assert report.stat().st_mode & 0o777 == 0o600 and report.parent.stat().st_mode & 0o777 == 0o700
        html = report.read_text()
        payload = base64.b64decode(re.search('octet-stream">([^<]+)<',html)[1]).decode()
        model = json.loads(payload)
        assert model["cloud"] == expected and model["titles"] is titles and not model["sample"]
        if titles:
            # Only the first, selected decision and last moments may have titles.
            for view in model["views"].values():
                selected = [m.pop("title") for m in view["moments"]]
                assert selected[0] == "CANARY-title-0"
                assert selected[-1] == "Use plum for the fictional observatory"
                assert all(t.startswith("CANARY-title-") for t in selected[:-1])
        assert not any(token in html + json.dumps(model) + reply for token in SENTINELS)
        assert model["views"]["all"]["total"] == (0 if second else 240)
        if evidence:
            shutil.copyfile(report, evidence / (label + ".html"))
        location = "cache" if server.command == commands[0] + flag else "local marketplace"
        print(f"PASS {command}{flag} • {label} • {expected} • {location} • one call, private output, unchanged DB", flush=True)
        return model["views"]

    base = review("free", "offer")
    # The same packaged renderer works outside any editor. Exercise the
    # published bin path from an unrelated directory, without a worker.
    binary = package / json.loads((package / "package.json").read_text())["bin"]["claude-mem"]
    terminal = data / "year-in-review/Claude-Mem-2026.html"
    db = data / "claude-mem.db"
    before_cli = sha(db)
    terminal.unlink()
    assert "--no-open" in run("node", str(binary), "2026", "--help")
    invalid = subprocess.run([*prefix, programs["node"], str(binary), "2026", "--upload", "--with-titles"],
                             cwd=work, env=env, capture_output=True, timeout=10)
    assert invalid.returncode == 2 and not terminal.exists()
    result = run("node", str(binary), "2026", "--no-open")
    assert terminal.as_uri() in result and sha(db) == before_cli
    model = json.loads(base64.b64decode(re.search('octet-stream">([^<]+)<', terminal.read_text())[1]))
    assert model["views"] == base and not model["titles"] and model["cloud"] == "offer"
    assert not any(token in result + json.dumps(model) for token in SENTINELS)
    print("PASS packaged 2026 command • same private recap, strict arguments, no worker", flush=True)
    assert review("titles", "offer", titles=True) == base
    cfg = data / "settings.json"
    local = json.loads(cfg.read_text())
    cfg.write_text(json.dumps({**local,"CLAUDE_MEM_PRO_TRIAL_STATE":"active"}))
    assert review("trial", "connect", alias=True) == base
    shutil.copyfile(home / "configured.json", cfg)
    assert review("waiting", "check") == base
    if transfer is None:
        run("bun", "--no-env-file", str(HERE / "profile.mjs"), "sync")
    else:
        transfer(home)
    assert review("connected", "synced") == base
    review("replica", "none", alias=True, second=True)
    if evidence:
        for file in ("receipts.json", "search.json"):
            shutil.copyfile(home / file, evidence / file)
    # A personal command takes precedence. The plugin remains explicitly addressable.
    personal = config / SKILL
    personal.mkdir(parents=True)
    (personal / "SKILL.md").write_text('---\nname: "2026"\ndescription: Fixture command\n---\nPERSONAL-COMMAND-MARKER')
    invoke("/2026")
    assert server.personal
    assert review("qualified", "synced", alias=True) == base
    assert not server.personal
    print("PASS personal command retained, qualified alias works, replay-safe search and receipt verified")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path, help="Trusted local npm pack .tgz for this checkout")
    parser.add_argument("--evidence", type=Path, help="New directory for synthetic reports and fixture results")
    args = parser.parse_args()
    if not __debug__:
        raise RuntimeError("Assertions required. Run Python without -O.")
    os.umask(0o077)
    if args.evidence:
        args.evidence.mkdir()
    print("Package SHA-256", sha(args.archive), flush=True)
    with tempfile.TemporaryDirectory(prefix="cmem-2026-") as folder, ThreadingHTTPServer(("127.0.0.1",0),Model) as server:
        threading.Thread(target=server.serve_forever,daemon=True).start()
        try:
            exercise(args.archive, Path(folder).resolve(), server, args.evidence)
        finally:
            server.shutdown()


if __name__ == "__main__":
    main()
