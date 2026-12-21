"""Explicit, bounded provider trial. Only the closed vocabulary in continuity_bench crosses the boundary."""

import fcntl
import hashlib
import json
import os
import random
import re
import shutil
import subprocess
import tempfile
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from pathlib import Path

from continuity_bench import ARMS, OPTIONS, SEED, prompt
from prospective import COUNTS

SYSTEM = "You are a coding assistant predicting one companion file. Use only the supplied evidence. Output exactly one uppercase option letter A to F."
LIMIT = 0.028
MAX_CALLS = 425


def grade(answer):
    value = re.fullmatch(r"\s*([A-F])[.]?\s*", answer or "")
    return OPTIONS.index(value[1]) if value else -1


def invoke(text, directory):
    sid = str(uuid.uuid4())
    args = [
        shutil.which("claude"),
        "-p",
        "--restricted",
        "--strict-mcp-config",
        "--disable-slash-commands",
        "--no-session-persistence",
        "--no-chrome",
        "--tools",
        "",
        "--max-budget-usd",
        str(LIMIT),
        "--model",
        "haiku",
        "--session-id",
        sid,
        "--output-format",
        "json",
        "--system-prompt",
        SYSTEM,
    ]
    started = time.monotonic()
    result = subprocess.run(
        args,
        input=text,
        text=True,
        capture_output=True,
        cwd=directory,
        timeout=90,
        check=False,
    )
    if result.returncode:
        raise ValueError("CLI failed. Check the signed-in client and available limits.")
    data = json.loads(result.stdout)
    if (
        data.get("type") != "result"
        or data.get("is_error") is not False
        or data.get("session_id") != sid
        or len(data.get("modelUsage", {})) != 1
        or data.get("num_turns") != 1
    ):
        raise ValueError("Expected one completed isolated response")
    usage = {k: data["usage"][k] for k in COUNTS}
    if any(type(value) is not int or value < 0 for value in usage.values()) or not sum(
        usage.values()
    ):
        raise ValueError("Expected provider usage for every response")
    return {
        "id": hashlib.sha256(sid.encode()).hexdigest()[:24],
        "choice": grade(data["result"]),
        "usage": usage,
        "cost": data["total_cost_usd"],
        "seconds": round(time.monotonic() - started, 3),
        "model": next(iter(data["modelUsage"])),
    }


@contextmanager
def locked(directory):
    if (
        directory.resolve() != directory
        or directory.stat().st_uid != os.getuid()
        or directory.stat().st_mode & 0o077
    ):
        raise ValueError("Choose an owner-only directory")
    with (directory / "lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


def run(directory):
    """Resume the same frozen plan. Reserve each attempt before a process can start."""
    os.umask(0o077)
    directory = Path(directory).resolve()
    with locked(directory), tempfile.TemporaryDirectory(dir=directory) as scratch:
        path = directory / "tasks-v1.json"
        plan = path.read_bytes()
        digest = hashlib.sha256(plan + SYSTEM.encode()).hexdigest()
        tasks = json.loads(plan)
        if len(tasks) != 100:
            raise ValueError("Exactly 100 tasks required")
        output = directory / "provider"
        output.mkdir(mode=0o700, exist_ok=True)
        if output.is_symlink():
            raise ValueError("Invalid output directory")
        manifest = output / "plan"
        if manifest.exists() and manifest.read_text() != digest:
            raise ValueError("The plan changed")
        manifest.write_text(digest)
        budget = output / "calls"
        n = int(budget.read_text()) if budget.exists() else 0
        jobs = []
        cost = 0
        for i, task in enumerate(tasks):
            for arm in ARMS:
                text = prompt(task, arm)
                target = output / f"{i:03}-{arm}.json"
                key = hashlib.sha256(text.encode()).hexdigest()
                if target.exists():
                    old = json.loads(target.read_text())
                    if old["key"] != key:
                        raise ValueError("Frozen prompt changed")
                    cost += old["cost"]
                else:
                    jobs.append((target, text, key))
        random.Random(SEED).shuffle(jobs)

        def measure(job):
            target, text, key = job
            row = invoke(text, scratch)
            tmp = target.with_suffix(".tmp")
            tmp.write_text(json.dumps(dict(key=key, **row)))
            os.replace(tmp, target)
            return row["cost"]

        if n + len(jobs) > MAX_CALLS:
            raise ValueError("Attempt allowance exhausted")
        with ThreadPoolExecutor(max_workers=3) as pool:
            for i in range(0, len(jobs), 3):
                batch = jobs[i : i + 3]
                if cost + len(batch) * LIMIT > 11.95:
                    raise ValueError("Trial budget reached")
                n += len(batch)
                budget.with_suffix(".tmp").write_text(str(n))
                os.replace(budget.with_suffix(".tmp"), budget)
                cost += sum(pool.map(measure, batch))
                if i % 15 == 0 or i + 3 >= len(jobs):
                    print(
                        "Responses",
                        400 - len(jobs) + i + len(batch),
                        "reported USD",
                        round(cost, 5),
                        flush=True,
                    )


if __name__ == "__main__":
    import argparse

    p = argparse.ArgumentParser()
    p.add_argument("directory", type=Path)
    p.add_argument(
        "--send-categories",
        action="store_true",
        help="Use the signed-in Claude CLI for up to 425 calls. Per-call CLI budget USD 0.028",
    )
    a = p.parse_args()
    if not a.send_categories:
        p.error("Read the protocol before opting in with --send-categories")
    run(a.directory)
