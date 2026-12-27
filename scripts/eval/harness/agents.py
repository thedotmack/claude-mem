"""The harnesses as Harbor runs them, without and with Claude-Mem.

Harbor starts a new agent session for every step of a task, in the same box,
so what a harness (or Claude-Mem) keeps on disk is all that session 2 can know
about session 1. Both arms run from the same class; the only difference is
that Claude-Mem is installed.

run.py builds the images, with both harnesses at the newest version and
Claude-Mem installed by its own installer, and passes HARNESS_METER.
"""
from __future__ import annotations

import asyncio
import json
import os
import shlex
import time

from harbor.agents.installed.claude_code import ClaudeCode
from harbor.agents.installed.codex import Codex

# Where a person has the settings, plugins and hooks of both, and where the images keep Claude-Mem's data.
CLAUDE_HOME = "/root/.claude"
CODEX_HOME = "/root/.codex"
CODEX_EXTRA = "/opt/harness/codex-config.toml"
MEMORY_DATA = "/opt/harness/claude-mem"
MEMORY_ENV = {"CLAUDE_MEM_DATA_DIR": MEMORY_DATA, "CLAUDE_MEM_TELEMETRY": "0", "DO_NOT_TRACK": "1"}
MEMORY_PATH = 'export PATH="$HOME/.local/bin:$HOME/.bun/bin:$PATH"; '
# The memory writer works after the agent has stopped. Session 2 starts when it is done, as it would on another day.
WAIT_FOR_MEMORY = MEMORY_PATH + r"""
port=$(node -p 'try { JSON.parse(require("fs").readFileSync(process.env.CLAUDE_MEM_DATA_DIR + "/worker.pid")).port } catch { "" }')
quiet=0
for i in $(seq 1 180); do
  state=$(curl -s -m 5 "http://127.0.0.1:$port/api/processing-status")
  case "$state" in *'"isProcessing":false,"queueDepth":0'*) quiet=$((quiet + 1)) ;; *) quiet=0 ;; esac
  [ "$quiet" -ge 5 ] && break
  sleep 1
done
echo "$state"
curl -s -m 5 "http://127.0.0.1:$port/api/stats"
"""


# What a box remembers is Claude-Mem's data and the harness's own memory. The rest a session leaves behind, such as its
# prompt in a temporary file or its transcript, goes, for both arms. Otherwise session 2 could stumble on session 1.
NOTE_WHAT_IS_THERE = "mkdir -p /opt/harness/kept; for d in /tmp {home}; do ls -A $d > /opt/harness/kept/$(basename $d); done"
REMOVE_WHAT_IS_NEW = ("for d in /tmp {home}; do ls -A $d | grep -vxF -f /opt/harness/kept/$(basename $d) | grep -v '^memories' "
                      "| while read -r name; do rm -rf \"$d/$name\"; done; done; true")
# Matches the harness and not the command that holds this pattern.
STOP_THE_HARNESS = "pkill -f '[c]odex exec|[c]laude --verbose'; sleep 1; pkill -9 -f '[c]odex exec|[c]laude --verbose'; true"


class TwoSessions:
    """What both harnesses share. `memory` is the only thing that differs between the arms."""

    memory = False
    home = ""

    def __init__(self, logs_dir, *args, extra_env=None, **kwargs):
        meter = f"{os.environ['HARNESS_METER']}/{logs_dir.parent.name}"
        self._memory_url = f"{meter}/memory"
        super().__init__(logs_dir, *args, skip_install=True, **kwargs,
                         extra_env={**(extra_env or {}), **self.model_env(f"{meter}/agent"), **(MEMORY_ENV if self.memory else {})})

    @staticmethod
    def model_env(url: str) -> dict[str, str]:
        raise NotImplementedError

    async def configure(self, environment):
        await super().configure(environment)
        if self.memory:
            settings = {
                "CLAUDE_MEM_PROVIDER": "openrouter", "CLAUDE_MEM_OPENROUTER_API_KEY": "held-by-the-meter",
                "CLAUDE_MEM_OPENROUTER_BASE_URL": f"{self._memory_url}/v1/chat/completions", "CLAUDE_MEM_OPENROUTER_MODEL": "set-by-the-meter",
            }
            script = ("const fs = require('fs'), file = process.env.CLAUDE_MEM_DATA_DIR + '/settings.json';"
                      f"fs.writeFileSync(file, JSON.stringify({{...JSON.parse(fs.readFileSync(file)), ...{json.dumps(settings)}}}, null, 2))")
            await self.exec_as_agent(environment, f"node -e {shlex.quote(script)} && {MEMORY_PATH} claude-mem start",
                                     # What Claude-Mem asks through Claude Code itself is its own spending too.
                                     env={**MEMORY_ENV, "ANTHROPIC_BASE_URL": self._memory_url})

    async def run(self, instruction, environment, context):
        await self.before_session(environment)
        await self.exec_as_agent(environment, NOTE_WHAT_IS_THERE.format(home=self.home))
        started = time.monotonic()
        try:
            # Only the agent's own time counts. The wait for the memory writer comes after it.
            async with asyncio.timeout(float(os.environ["HARNESS_SESSION_SECONDS"])):
                await super().run(instruction, environment, context)
        except TimeoutError:
            # The agent's own doing: what it has by now is checked.
            await self.exec_as_agent(environment, STOP_THE_HARNESS)
        finally:
            (self.logs_dir / "agent-seconds.txt").write_text(str(round(time.monotonic() - started, 1)))
            await self.after_session(environment)
            if self.memory:
                log = f"{self.environment_logs_dir.as_posix()}/claude-mem"
                await self.exec_as_agent(environment, f"mkdir -p {log}; ({WAIT_FOR_MEMORY}) > {log}/status.txt 2>&1; "
                                                      f"cp {MEMORY_DATA}/logs/*.log {log}/ 2>/dev/null; true", env=MEMORY_ENV)
            await self.exec_as_agent(environment, REMOVE_WHAT_IS_NEW.format(home=self.home))

    async def before_session(self, environment):
        pass

    async def after_session(self, environment):
        pass


class PlainClaudeCode(TwoSessions, ClaudeCode):
    home = CLAUDE_HOME

    @staticmethod
    def model_env(url):
        return {"ANTHROPIC_BASE_URL": url, "ANTHROPIC_API_KEY": "held-by-the-meter"}

    # Harbor gives every session an empty Claude config folder. A person's stays, so put it back: the plugins, and
    # Claude Code's own memory of the project, which the plain arm may use as well.
    async def before_session(self, environment):
        config = f"{self.environment_logs_dir.as_posix()}/sessions"
        await self.exec_as_agent(environment, (
            f"mkdir -p {config}/projects {CLAUDE_HOME}/projects; cd {CLAUDE_HOME}; "
            f"[ -f settings.json ] && cp settings.json {config}/; [ -d plugins ] && ln -sfn {CLAUDE_HOME}/plugins {config}/plugins; "
            f"cp -a projects/. {config}/projects/"))

    async def after_session(self, environment):
        config = f"{self.environment_logs_dir.as_posix()}/sessions"
        await self.exec_as_agent(environment, (
            f"rm -f {config}/plugins; cd {config}/projects && "
            f"for memory in */memory; do [ -d \"$memory\" ] && mkdir -p \"{CLAUDE_HOME}/projects/$memory\" && "
            f"cp -a \"$memory/.\" \"{CLAUDE_HOME}/projects/$memory/\"; done; true"))


class ClaudeCodeWithClaudeMem(PlainClaudeCode):
    memory = True


class PlainCodex(TwoSessions, Codex):
    home = CODEX_HOME

    @staticmethod
    def model_env(url):
        return {"OPENAI_BASE_URL": f"{url}/v1", "OPENAI_API_KEY": "held-by-the-meter"}

    # Harbor deletes Codex's home after every session. With a link it deletes the link, and the home stays, as a person's does.
    async def before_session(self, environment):
        home = self._REMOTE_CODEX_HOME.as_posix()
        await self.exec_as_agent(environment, f"mkdir -p {CODEX_HOME} && rm -rf {home} && ln -s {CODEX_HOME} {home}")


class CodexWithClaudeMem(PlainCodex):
    memory = True

    def __init__(self, *args, **kwargs):
        # A person trusts the hooks once, in Codex. Nobody is there to do it in a box.
        super().__init__(*args, dangerously_bypass_hook_trust=True, **kwargs)

    async def _upload_effective_config(self, environment, config, remote_path):
        await super()._upload_effective_config(environment, config, remote_path)
        await self.exec_as_agent(environment, f"printf '\\n' >> {remote_path}; cat {CODEX_EXTRA} >> {remote_path}")
