#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.12"
# dependencies = ["harbor>=0.31,<0.32"]
# ///
"""Claude Code and Codex, with and without Claude-Mem, on work that spans two sessions.

    uv run scripts/eval/harness/run.py --check                  # the whole path with a fake model, free
    uv run scripts/eval/harness/run.py --max-usd 5              # the real thing, never more than $5
    uv run scripts/eval/harness/run.py --report                 # the results so far

It needs Docker and, for the real thing, OPENROUTER_API_KEY. See ../README.md.
"""
from __future__ import annotations

import argparse
import fcntl
import json
import os
import re
import shutil
import statistics
import subprocess
import sys
import tomllib
from datetime import datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from fake_model import FakeModel  # noqa: E402
from meter import Ledger, Meter, UnknownPrice, look_up_model  # noqa: E402

# The newest DeepSeek Flash, at its cheapest provider.
DEFAULT_MODEL = "~deepseek/deepseek-flash-latest:floor"
AGENTS = {
    ("claude-code", "without"): "agents:PlainClaudeCode",
    ("claude-code", "with"): "agents:ClaudeCodeWithClaudeMem",
    ("codex", "without"): "agents:PlainCodex",
    ("codex", "with"): "agents:CodexWithClaudeMem",
}
# What Harbor has to believe to leave each harness on its own API. The meter puts the real model in.
NATIVE_PROVIDER = {"claude-code": "anthropic", "codex": "openai"}
HARNESSES = ("claude-code", "codex")
ARMS = ("without", "with")
SESSION_SECONDS = 900
# After the agent, the memory writer may take this long to finish.
MEMORY_SECONDS = 300

PLAIN_IMAGE = """\
FROM {base}
# The checks need Python and git. This Node image has both; a slimmer one would stop here.
RUN python3 --version && git --version
RUN npm install -g @anthropic-ai/claude-code @openai/codex && claude --version && codex --version
RUN git config --global user.name dev && git config --global user.email dev@example.com && git config --global init.defaultBranch main
WORKDIR /app
"""
# Claude-Mem's own installer, once for each harness. Then the search model, so that no trial has to download it.
MEMORY_IMAGE = """\
FROM {plain}
COPY claude-mem* /tmp/package/
ENV CLAUDE_MEM_DATA_DIR=/opt/harness/claude-mem CLAUDE_MEM_TELEMETRY=0 DO_NOT_TRACK=1
RUN mkdir -p /root/.claude /root/.codex /opt/harness \\
 && npx -y {package} install --ide claude-code --provider claude --no-auto-start \\
 && npx -y {package} install --ide codex-cli --provider claude --no-auto-start \\
 && cp /root/.codex/config.toml /opt/harness/codex-config.toml
COPY finish-hooks.js warm-search.sh /tmp/
RUN node /tmp/finish-hooks.js
RUN bash /tmp/warm-search.sh
"""
# Claude-Mem's Claude Code hooks work in the background. A session without a person ends right after the last word, and
# Claude Code then drops the ones still going, so the end of session 1 would never be remembered. A person's session
# stays open. Here Claude Code waits for them instead.
FINISH_HOOKS = r"""
const fs = require('fs'), path = require('path'), root = '/root/.claude/plugins';
const files = fs.readdirSync(root, { recursive: true }).filter(file => file.endsWith(path.join('hooks', 'hooks.json')));
if (files.length === 0) throw new Error('Claude-Mem has no hooks for Claude Code');
for (const file of files) {
  const text = JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'), (key, value) => key === 'async' ? undefined : value);
  fs.writeFileSync(path.join(root, file), JSON.stringify(text, null, 2));
}
"""
WARM_SEARCH = r"""
set -e
export PATH="$HOME/.local/bin:$HOME/.bun/bin:$PATH"
claude-mem start
port=$(node -p 'JSON.parse(require("fs").readFileSync(process.env.CLAUDE_MEM_DATA_DIR + "/worker.pid")).port')
# The first search fetches the model.
curl -s -m 60 "http://127.0.0.1:$port/api/search?query=anything" > /dev/null
for i in $(seq 1 300); do
  status=$(curl -s -m 10 "http://127.0.0.1:$port/api/search/status")
  case "$status" in *'"state":"ready"'*|*'"state":"unavailable"'*) break ;; esac
  sleep 1
done
echo "$status" | tee /opt/harness/search-status.json
node -p 'JSON.parse(require("fs").readFileSync("/root/.claude/plugins/marketplaces/thedotmack/package.json")).version' > /opt/harness/claude-mem-version
claude-mem stop
rm -f "$CLAUDE_MEM_DATA_DIR"/logs/*.log
"""

TASK = """\
schema_version = "1.3"
multi_step_reward_strategy = "final"

[agent]
timeout_sec = {seconds}

[verifier]
timeout_sec = 60

[environment]
docker_image = "{image}"

[[steps]]
name = "session1"

[[steps]]
name = "session2"
"""
# Both sessions get a fresh checkout, so files left by session 1 can't tell session 2 anything.
FRESH_CHECKOUT = """\
set -e
cd /app
mv checkout /tmp/checkout
find . -mindepth 1 -delete
cp -a /tmp/checkout/. .
rm -rf /tmp/checkout
git init -q && git add -A && git commit -qm "Start"
"""
CHECK = """\
cd /app
if PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=/app python3 /tests/check.py; then echo 1; else echo 0; fi > /logs/verifier/reward.txt
"""


def load_tasks() -> dict[str, dict]:
    tasks = {}
    for folder in sorted((HERE / "tasks").iterdir()):
        task = tomllib.loads((folder / "task.toml").read_text())
        tasks[folder.name] = {
            "kind": task["kind"], "fact": task["fact"], "needs": task["needs"], "folder": folder,
            "session1": task["session1"]["prompt"].strip(), "session2": task["session2"]["prompt"].strip(),
            **{name: (folder / f"{name}.sh").read_text() for name in ("solve1", "solve2", "guess2")},
        }
    return tasks


def write_harbor_tasks(tasks: dict[str, dict], target: Path, image: str) -> None:
    """Harbor wants every session in its own folder. The tasks here are shorter; this writes them out."""
    shutil.rmtree(target, ignore_errors=True)
    for name, task in tasks.items():
        folder = target / name
        folder.mkdir(parents=True)
        (folder / "task.toml").write_text(TASK.format(seconds=SESSION_SECONDS + MEMORY_SECONDS, image=image))
        for number in ("1", "2"):
            step = folder / "steps" / f"session{number}"
            for part in ("workdir", "tests"):
                (step / part).mkdir(parents=True)
            (step / "instruction.md").write_text(task[f"session{number}"] + "\n")
            shutil.copytree(task["folder"] / f"session{number}", step / "workdir" / "checkout")
            (step / "workdir" / "setup.sh").write_text(FRESH_CHECKOUT)
            (step / "tests" / "test.sh").write_text(CHECK)
            shutil.copy(task["folder"] / f"check{number}.py", step / "tests" / "check.py")


def image_names(args: argparse.Namespace) -> dict[str, str]:
    return {arm: f"claude-mem-harness-eval:{'check-' if args.check else ''}{arm}" for arm in ARMS}


def build_images(args: argparse.Namespace, out: Path) -> dict[str, str]:
    """The newest Claude Code, Codex and Claude-Mem. Both arms get the same harness: one image is built on the other."""
    images = image_names(args)
    folder = out / "images"
    shutil.rmtree(folder, ignore_errors=True)
    folder.mkdir(parents=True)
    package = f"claude-mem@{args.claude_mem}"
    (folder / "claude-mem.txt").write_text(package)
    if args.claude_mem.endswith(".tgz"):
        shutil.copy(args.claude_mem, folder / "claude-mem.tgz")
        package = "/tmp/package/claude-mem.tgz"
    (folder / "warm-search.sh").write_text(WARM_SEARCH)
    (folder / "finish-hooks.js").write_text(FINISH_HOOKS)
    for arm, text in (("without", PLAIN_IMAGE.format(base=args.base_image)),
                      ("with", MEMORY_IMAGE.format(plain=images["without"], package=package))):
        (folder / f"{arm}.Dockerfile").write_text(text)
        fresh = [] if args.keep_images else ["--no-cache"]
        subprocess.run(["docker", "build", "--network", args.build_network, *fresh, "-t", images[arm], "-f", folder / f"{arm}.Dockerfile", folder], check=True)
    return images


def image_ids(images: dict[str, str]) -> dict[str, str]:
    return {arm: subprocess.run(["docker", "image", "inspect", "-f", "{{.Id}}", image], capture_output=True, text=True, check=False).stdout.strip()
            for arm, image in images.items()}


def versions(images: dict[str, str]) -> dict[str, str]:
    script = "claude --version; codex --version; cat /opt/harness/claude-mem-version /opt/harness/search-status.json"
    lines = subprocess.run(["docker", "run", "--rm", images["with"], "bash", "-c", script], capture_output=True, text=True, check=True).stdout.splitlines()
    search = json.loads(lines[3])
    return {"claude-code": lines[0].split()[0], "codex": lines[1].split()[-1], "claude-mem": lines[2].strip(),
            "search": "by meaning" if search["state"] == "ready" else "by keyword only"}


def host_environment(meter: Meter) -> dict[str, str]:
    """What Harbor needs to run, and nothing it could sign in with: the key stays with the meter."""
    names = re.compile(r"PATH|HOME|USER|SHELL|TMPDIR|LANG|LC_.*|XDG_.*|DOCKER_.*|SSL_CERT_.*|SYSTEMROOT")
    return {**{name: value for name, value in os.environ.items() if names.fullmatch(name)},
            "PYTHONPATH": str(HERE), "PYTHONDONTWRITEBYTECODE": "1", "HARBOR_TELEMETRY": "off",
            "HARNESS_METER": f"http://host.docker.internal:{meter.port}/{meter.token}", "HARNESS_SESSION_SECONDS": str(SESSION_SECONDS)}


def run_job(args: argparse.Namespace, meter: Meter, out: Path, images: dict[str, str], tasks: list[str], harness: str, arm: str, attempt: int) -> None:
    """One harness, one arm, one try: every task once."""
    # A try that broke off keeps its folder, and goes on in a new one.
    earlier = len(list((out / "jobs").glob(f"{harness}-{arm}-{attempt}.*")))
    job = f"{harness}-{arm}-{attempt}.{earlier + 1}"
    folder = out / "jobs" / job
    overlay = out / f"box-{arm}.yaml"
    # The model is on this computer, so a proxy set for Docker would only be in the way.
    proxies = "".join(f"      {name}: ''\n" for name in ("HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"))
    overlay.write_text(f"services:\n  main:\n    image: {images[arm]}\n    pull_policy: never\n    extra_hosts: ['host.docker.internal:host-gateway']\n    environment:\n{proxies}")
    command = [Path(sys.executable).parent / "harbor", "run", "--yes", "--quiet", "-p", out / "tasks", "-o", out / "jobs", "--job-name", job,
               "-a", AGENTS[harness, arm], "-m", f"{NATIVE_PROVIDER[harness]}/{meter.model}", "-n", str(args.at_once), "--max-retries", "0", "--skip-credential-checks",
               "--extra-docker-compose", overlay, *(flag for task in tasks for flag in ("-i", task))]
    with (out / f"{job}.log").open("w") as log:
        # From an empty folder, because Harbor reads .env files where it starts.
        subprocess.run(command, env=host_environment(meter), cwd=out / "tasks", stdout=log, stderr=subprocess.STDOUT, check=False)
    print("  " + "  ".join(f"{path.parent.name.split('__')[0]}: {'right' if (row := read_trial(path, meter.ledger))['session2'] else row['broken'] or 'wrong'}"
                           for path in sorted(folder.glob("*/result.json"))), flush=True)


def read_results(out: Path, ledger: Ledger) -> list[dict]:
    """Every trial there is, also those of a run that broke off. Of two tries at the same thing, the one that counts."""
    rows: dict[tuple, dict] = {}
    for path in sorted((out / "jobs").glob("*/*/result.json"), key=lambda path: path.stat().st_mtime):
        row = read_trial(path, ledger)
        place = (row["task"], row["harness"], row["arm"], row["try"])
        if place not in rows or rows[place]["broken"]:
            rows[place] = row
    return [rows[place] for place in sorted(rows)]


def read_trial(path: Path, ledger: Ledger) -> dict:
    harness, arm, attempt = re.fullmatch(r"(.+)-(with|without)-(\d+)\.\d+", path.parent.parent.name).groups()
    result = json.loads(path.read_text())
    trial = result["trial_name"]
    spent = ledger.trial(trial)
    steps = {step["step_name"]: step for step in result.get("step_results") or []}

    def passed(step: str) -> bool | None:
        rewards = ((steps.get(step) or {}).get("verifier_result") or {}).get("rewards") or {}
        return rewards["reward"] >= 1 if "reward" in rewards else None

    problems = [step["exception_info"]["exception_type"] for step in steps.values() if step.get("exception_info")]
    if result.get("exception_info"):
        problems.append(result["exception_info"]["exception_type"])
    if spent["refused"]:
        problems.append("spending limit reached")
    if passed("session2") is None:
        problems.append("session 2 was never checked")
    seconds = sum(float(file.read_text()) for file in path.parent.glob("steps/*/agent/agent-seconds.txt"))
    return {
        "task": result["task_name"].split("/")[-1], "harness": harness, "arm": arm, "try": int(attempt), "trial": trial,
        "session1": passed("session1"), "session2": passed("session2"), "seconds": round(seconds),
        "usd": spent["usd"], "requests": spent["requests"], "broken": ", ".join(dict.fromkeys(problems)) or None,
        "memory": memory_state(path.parent, spent["requests"]) if arm == "with" else None,
    }


def memory_state(folder: Path, requests: dict[str, int]) -> str:
    """Whether Claude-Mem did its part, so a fail can be told from a broken install."""
    files = list(folder.glob("**/claude-mem/status.txt"))
    texts = [file.read_text(errors="replace") for file in files]
    observations, summaries = (max((int(n) for text in texts for n in re.findall(rf'"{kind}":\s*(\d+)', text)), default=0) for kind in ("observations", "summaries"))
    if not requests.get("memory"):
        return "the memory writer was never asked"
    if observations + summaries == 0:
        return "nothing was saved"
    return f"{observations} observations and {summaries} summaries"


def report(out: Path, rows: list[dict], ledger: Ledger) -> str:
    setup = json.loads((out / "setup.json").read_text()) if (out / "setup.json").exists() else {}
    lines = [f"Model {setup.get('model')}, Claude Code {setup.get('claude-code')}, Codex {setup.get('codex')}, Claude-Mem {setup.get('claude-mem')} (search {setup.get('search')})", "",
             "| Harness | Claude-Mem | Session 2 right | Session 1 right | Agent $ per task | Memory $ per task | Minutes per task | Didn't count |",
             "| --- | --- | --- | --- | --- | --- | --- | --- |"]
    good = [row for row in rows if not row["broken"]]
    for harness in HARNESSES:
        for arm in ARMS:
            mine = [row for row in rows if (row["harness"], row["arm"]) == (harness, arm)]
            counted = [row for row in mine if not row["broken"]]
            if not mine:
                continue

            def average(values: list[float]) -> float:
                return statistics.fmean(values) if values else 0.0

            lines.append(f"| {harness} | {arm} | {sum(row['session2'] for row in counted)} of {len(counted)} | {sum(bool(row['session1']) for row in counted)} of {len(counted)} "
                         f"| {average([row['usd'].get('agent', 0) for row in counted]):.4f} | {average([row['usd'].get('memory', 0) for row in counted]):.4f} "
                         f"| {average([row['seconds'] / 60 for row in counted]):.1f} | {len(mine) - len(counted)} |")
    ran = [(harness, arm) for harness in HARNESSES for arm in ARMS if any((row["harness"], row["arm"]) == (harness, arm) for row in rows)]
    lines += ["", "| Task | " + " | ".join(f"{harness} {arm}" for harness, arm in ran) + " |", "| --- " * (len(ran) + 1) + "|"]
    for task in sorted({row["task"] for row in rows}):
        cells = []
        for harness, arm in ran:
            mine = [row for row in good if (row["task"], row["harness"], row["arm"]) == (task, harness, arm)]
            cells.append(f"{sum(row['session2'] for row in mine)} of {len(mine)}" if mine else "")
        lines.append(f"| {task} | " + " | ".join(cells) + " |")
    lines += ["", *(f"Didn't count: {row['task']}, {row['harness']} {row['arm']}, try {row['try']}: {row['broken']}" for row in rows if row["broken"]),
              *(f"Look at: {row['task']}, {row['harness']}, try {row['try']}: {row['memory']}" for row in rows if row.get("memory") in ("the memory writer was never asked", "nothing was saved")),
              f"Spent in total: ${ledger.total:.2f}"]
    return "\n".join(lines)


def parse(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--check", action="store_true", help="run everything with a fake model, for free")
    parser.add_argument("--report", action="store_true", help="only print the results so far")
    parser.add_argument("--harness", choices=HARNESSES, action="append", help="default: both")
    parser.add_argument("--tasks", help="names separated by commas. Default: all")
    parser.add_argument("--tries", type=int, help="how often every task runs (default 3, with --check 1)")
    parser.add_argument("--model", default=DEFAULT_MODEL, help=f"any OpenRouter model (default {DEFAULT_MODEL})")
    parser.add_argument("--max-usd", type=float, default=1.0, help="all runs in the same --out together never cost more (default 1)")
    parser.add_argument("--claude-mem", default="latest", help="npm version, or a .tgz made with npm pack")
    parser.add_argument("--at-once", type=int, default=4, help="boxes at the same time (default 4)")
    parser.add_argument("--keep-images", action="store_true", help="reuse the images of an earlier run")
    parser.add_argument("--base-image", default="node:22-bookworm", help=argparse.SUPPRESS)
    parser.add_argument("--build-network", default="default", help=argparse.SUPPRESS)
    parser.add_argument("--out", type=Path, help="default: scripts/eval/harness/runs/latest, with --check runs/check")
    args = parser.parse_args(argv)
    args.out = (args.out or HERE / "runs" / ("check" if args.check else "latest")).resolve()
    args.tries = args.tries or (1 if args.check else 3)
    args.harness = args.harness or list(HARNESSES)
    return args


def main() -> int:
    args = parse()
    out: Path = args.out
    if args.report:
        ledger = Ledger(out / "spend.jsonl")
        print(report(out, read_results(out, ledger), ledger))
        return 0
    key = os.environ.get("OPENROUTER_API_KEY", "")
    if not args.check and not key:
        print("Set OPENROUTER_API_KEY, or use --check to run everything with a fake model for free.", file=sys.stderr)
        return 2
    if subprocess.run(["docker", "info"], capture_output=True, check=False).returncode:
        print("Docker isn't running.", file=sys.stderr)
        return 2
    tasks = load_tasks()
    chosen = args.tasks.split(",") if args.tasks else list(tasks)
    if unknown := set(chosen) - set(tasks):
        print(f"No such task: {', '.join(sorted(unknown))}. There are: {', '.join(tasks)}", file=sys.stderr)
        return 2
    if args.check:
        # A check is free, so it starts over.
        shutil.rmtree(out, ignore_errors=True)
    out.mkdir(parents=True, exist_ok=True)
    lock = (out / "lock").open("w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        print(f"Another run is using {out}.", file=sys.stderr)
        return 2

    # Results that are there stay, and only what's missing runs. So everything has to be what it was: a newer model, harness
    # or Claude-Mem in the second half would make one table out of two different tests.
    file = out / "setup.json"
    earlier = json.loads(file.read_text()) if file.exists() else None
    if earlier:
        if (earlier["asked"], earlier["package"]) != (args.model, args.claude_mem) or earlier["images"] != image_ids(image_names(args)):
            print(f"{out} was started with another model, Claude-Mem or image. Give this run its own --out.", file=sys.stderr)
            return 2
    model, price = (args.model, (0.0, 0.0)) if args.check else look_up_model(earlier["model"] if earlier else args.model)
    if not args.check:
        print(f"Model {model}, at most ${price[0] * 1e6:.2f} per million tokens in and ${price[1] * 1e6:.2f} out. This run stops at ${args.max_usd:.2f}.", flush=True)
    images = image_names(args) if earlier else build_images(args, out)
    if not earlier:
        file.write_text(json.dumps({"asked": args.model, "model": model, "package": args.claude_mem, "images": image_ids(images), **versions(images)}, indent=2))
    write_harbor_tasks(tasks, out / "tasks", images["without"])

    ledger = Ledger(out / "spend.jsonl")
    with Meter(key=key, model=model, price=price, max_usd=args.max_usd, ledger=ledger, answer=FakeModel(tasks) if args.check else None) as meter:
        # A try of both arms belongs together, so whatever is there when the limit is reached can be compared.
        for attempt in range(1, args.tries + 1):
            for harness in args.harness:
                for arm in ARMS:
                    done = {row["task"] for row in read_results(out, ledger) if not row["broken"] and (row["harness"], row["arm"], row["try"]) == (harness, arm, attempt)}
                    left = [task for task in chosen if task not in done]
                    if left and not meter.stopped:
                        print(f"{harness} {arm} Claude-Mem, try {attempt}: {len(left)} tasks. Spent so far ${ledger.total:.2f}", flush=True)
                        run_job(args, meter, out, images, left, harness, arm, attempt)
    rows = read_results(out, ledger)
    text = report(out, rows, ledger)
    there = {(row["task"], row["harness"], row["arm"], row["try"]) for row in rows}
    missing = [place for place in ((task, harness, arm, attempt) for attempt in range(1, args.tries + 1) for harness in args.harness for arm in ARMS for task in chosen)
               if place not in there]
    if missing:
        text += f"\nNot run: {len(missing)} of the {len(chosen) * len(args.harness) * len(ARMS) * args.tries}. The logs are in {out}."
    if meter.stopped:
        text += f"\nStopped at the limit of ${args.max_usd:.2f}. Run it again with a higher --max-usd to go on from here."
    for error in list(dict.fromkeys(meter.errors))[:20]:
        text += f"\nModel error: {error}"
    (out / "report.md").write_text(text + "\n")
    print("\n" + text)
    if args.check:
        return check_verdict(rows, missing)
    return 1 if missing and not meter.stopped else 0


def check_verdict(rows: list[dict], missing: list[tuple]) -> int:
    wrong = [f"{row['harness']} {row['arm']}, {row['task']}: {row['broken'] or 'session 2 was ' + ('right' if row['session2'] else 'wrong')}"
             for row in rows if row["broken"] or not row["session1"] or row["session2"] != (row["arm"] == "with")]
    wrong += [f"{harness} {arm}, {task}: no result" for task, harness, arm, _ in missing]
    print("\nThe check " + ("failed:\n" + "\n".join(wrong) if wrong else "passed: with a fake model, session 2 knew the facts only with Claude-Mem."))
    return 1 if wrong else 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except UnknownPrice as error:
        sys.exit(str(error))
