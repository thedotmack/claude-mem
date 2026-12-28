"""Exercise the built Claude-Mem launcher and real Codex plugin discovery on POSIX."""
import argparse
import errno
import fcntl
import json
import os
import pathlib
import pty
import select
import shutil
import signal
import struct
import subprocess
import tempfile
import termios
import time

REPO = pathlib.Path(__file__).resolve().parent.parent
CLI = REPO / "dist/npx-cli/index.js"
# This whole script takes 1 to 5 seconds on the CI runners, so one wait for Codex to
# answer that lasts this long is stuck, not slow.
CODEX_WAIT_SECONDS = 20


def stop_child(child):
    if child.poll() is None:
        os.killpg(child.pid, signal.SIGTERM)
        try:
            # Bound fixture cleanup even if the child stops responding.
            child.wait(timeout=5)
        except subprocess.TimeoutExpired:
            os.killpg(child.pid, signal.SIGKILL)
            child.wait(timeout=5)


def run_terminal(cwd, env):
    master, slave = pty.openpty()
    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 30, 110, 0, 0))
    with subprocess.Popen(
        ["node", str(CLI), "codex"], stdin=slave, stdout=slave, stderr=slave,
        cwd=cwd, env=env, start_new_session=True,
    ) as child:
        os.close(slave)
        output = bytearray()
        # A clean Codex home shows login. An app-bundled binary can show its
        # normal TUI if the desktop account is already available via the OS.
        ready_markers = (b"OpenAI Codex", b"Sign in with ChatGPT", b"Welcome to Codex")
        answered = 0
        try:
            deadline = time.monotonic() + CODEX_WAIT_SECONDS
            while time.monotonic() < deadline:
                if not select.select([master], [], [], .25)[0]:
                    continue
                try:
                    output.extend(os.read(master, 65536))
                except OSError as error:
                    if error.errno == errno.EIO:
                        break
                    raise
                requests = output.count(b"\x1b[6n")
                if requests > answered:
                    os.write(master, b"\x1b[1;1R" * (requests - answered))
                    answered = requests
                if any(marker in output for marker in ready_markers):
                    break
        finally:
            stop_child(child)
            os.close(master)
    if b"Claude-Mem" not in output or b"\x1b[38;2;216;100;65m" not in output:
        raise RuntimeError("Claude-Mem did not render the shared brand mark in an interactive terminal")
    if not any(marker in output for marker in ready_markers):
        raise RuntimeError("The actual Codex terminal did not open after the startup card")
    print("PASS: Claude-Mem banner and Codex rendered in the same terminal")


def read_onboarding(binary, env):
    with subprocess.Popen(
        [binary, "app-server", "--stdio"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
        env=env, start_new_session=True,
    ) as server:
        buffer = bytearray()

        def request(method, params, request_id=None):
            value = {"method": method, "params": params}
            if request_id is not None:
                value["id"] = request_id
            server.stdin.write(json.dumps(value).encode() + b"\n")
            server.stdin.flush()
            if request_id is None:
                return None
            deadline = time.monotonic() + CODEX_WAIT_SECONDS
            while time.monotonic() < deadline:
                while b"\n" in buffer:
                    line, _, tail = buffer.partition(b"\n")
                    buffer[:] = tail
                    message = json.loads(line)
                    if message.get("id") == request_id:
                        if "error" in message:
                            raise RuntimeError(f"{method} failed: {message['error']}")
                        return message["result"]
                if select.select([server.stdout], [], [], .25)[0]:
                    data = os.read(server.stdout.fileno(), 65536)
                    if not data:
                        break
                    buffer.extend(data)
            raise RuntimeError(f"No app-server response for {method}")

        try:
            request("initialize", {"clientInfo": {"name": "cmem-experience-smoke", "version": "1"}}, 1)
            request("initialized", {})
            return request("plugin/read", {
                "pluginName": "claude-mem",
                "marketplacePath": str(REPO / ".agents/plugins/marketplace.json"),
            }, 2)["plugin"]
        finally:
            stop_child(server)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--codex", default="codex", help="Codex binary named codex, such as the Desktop-bundled wrapper")
    args = parser.parse_args()
    binary = shutil.which(args.codex)
    if not binary or pathlib.Path(binary).name != "codex":
        parser.error("Provide an installed Codex executable named codex")
    if not CLI.is_file():
        parser.error("Run npm run build first")
    # Preserve the wrapper path because the Desktop wrapper locates its
    # embedded runtime relative to that path.
    binary = os.path.abspath(binary)
    with tempfile.TemporaryDirectory(prefix="cmem-codex-experience-") as folder:
        root = pathlib.Path(folder)
        profile = root / "profile"
        profile.mkdir()
        # The terminal otherwise starts a background app server that outlives it, with its
        # own copy of Codex in this profile, so neither would go away after the run.
        (profile / "config.toml").write_text("[features]\ndaemon_auto_start = false\n")
        env = dict(os.environ, CODEX_HOME=str(profile), DO_NOT_TRACK="1", TERM="xterm-256color")
        env["PATH"] = os.pathsep.join((str(pathlib.Path(binary).parent), env.get("PATH", "")))
        for name in ("CI", "NO_COLOR", "CLAUDE_MEM_NO_BANNER"):
            env.pop(name, None)
        run_terminal(root, env)

        # Bound the subprocess so CI can surface a stalled launcher or install.
        subprocess.run([binary, "plugin", "marketplace", "add", str(REPO), "--json"],
                       env=env, check=True, stdout=subprocess.DEVNULL, timeout=45)
        # Bound the subprocess so CI can surface a stalled launcher or install.
        installation = subprocess.run([binary, "plugin", "add", "claude-mem@claude-mem-local", "--json"],
                                      env=env, check=True, capture_output=True, text=True, timeout=45)
        checker = pathlib.Path(json.loads(installation.stdout)["installedPath"]) / "scripts/codex-capture.cjs"
        # Exercise the installed checker before any request to the worker.
        # Bound the subprocess so CI can surface a stalled launcher or install.
        invalid_request = subprocess.run(["node", str(checker), "--file", "fixture.md"], env=env,
                                         capture_output=True, text=True, timeout=10)
        if invalid_request.returncode != 1 or "Use --file and --fact" not in invalid_request.stderr:
            raise RuntimeError(f"The installed plugin could not run its receipt checker: {invalid_request.stderr}")
        plugin = read_onboarding(binary, env)
        onboarding = plugin.get("onboardingSkill") or {}
        if not onboarding.get("enabled") or not onboarding.get("name", "").endswith(":codex-setup"):
            raise RuntimeError("Codex did not resolve the Desktop onboarding entry point")
        interface = plugin["summary"]["interface"]
        if interface.get("displayName") != "claude-mem":
            raise RuntimeError("Codex did not resolve the Claude-Mem display name")
        if not all(pathlib.Path(interface.get(field) or "").name == "claude-mem-logo-stylized.png"
                   for field in ("logo", "composerIcon")):
            raise RuntimeError("Codex did not resolve the branded plugin assets")
        print("PASS: Codex resolved the installed plugin, branded assets and Desktop onboarding entry point")


if __name__ == "__main__":
    main()
