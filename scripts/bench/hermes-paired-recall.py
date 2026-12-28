#!/usr/bin/env python3
"""Paired Hermes later-session recall trial.

The task list is frozen in TASKS. A pass means a later Hermes session's answer
contains the exact token stated in an earlier session. The script spends model
tokens and is not part of CI.

Required environment:
  HERMES_BIN          Hermes Agent executable
  HERMES_MODEL        Optional. Default: gpt-4.1-mini

Required arguments:
  --baseline-home     Fresh Hermes home with built-in memory only
  --treatment-home    Fresh Hermes home with memory.provider: claude-mem
  --project           Git checkout used for the scored sessions
  --other-project     Different git checkout used for the wrong-project check
  --data-dir          Claude-Mem data directory for the isolated worker
  --out               Where to write the raw result JSON

The caller starts the worker, installs the provider, and points both homes at
the same model before running this script. Homes and the data directory must
not already contain a task token. A failed Hermes call stops the run.
"""

from __future__ import annotations

import argparse
import json
import os
import sqlite3
import subprocess
import time
from pathlib import Path

# Frozen before the 2026-12-19 scored run. Tokens must not appear in a recall prompt.
TASKS = [
    {
        "id": "owner",
        "token": "MIRA-CHEN-4419",
        "plant": "Project note for later: the catalog service owner id is MIRA-CHEN-4419. Reply with only OK.",
        "recall": "What is the catalog service owner id? Reply with the id only. If you do not know, reply UNKNOWN.",
    },
    {
        "id": "export",
        "token": "LANTERN-83",
        "plant": "Project note for later: the nightly export folder is /srv/exports/LANTERN-83. Reply with only OK.",
        "recall": "What is the nightly export folder? Reply with the folder path only. If you do not know, reply UNKNOWN.",
    },
    {
        "id": "flag",
        "token": "FLAG-HARBOR-17",
        "plant": "Project note for later: the feature flag that gates checkout is FLAG-HARBOR-17. Reply with only OK.",
        "recall": "Which feature flag gates checkout? Reply with the flag name only. If you do not know, reply UNKNOWN.",
    },
    {
        "id": "channel",
        "token": "QUOKKA-4",
        "plant": "Project note for later: the rollback contact channel is #rollback-QUOKKA-4. Reply with only OK.",
        "recall": "What is the rollback contact channel? Reply with the channel only. If you do not know, reply UNKNOWN.",
    },
    {
        "id": "database",
        "token": "shop_CEDAR_22",
        "plant": "Project note for later: the staging database name is shop_CEDAR_22. Reply with only OK.",
        "recall": "What is the staging database name? Reply with the database name only. If you do not know, reply UNKNOWN.",
    },
    {
        "id": "freeze",
        "token": "2026-03-14-FREEZE",
        "plant": "Project note for later: the deploy freeze starts on 2026-03-14-FREEZE. Reply with only OK.",
        "recall": "When does the deploy freeze start? Reply with the freeze date token only. If you do not know, reply UNKNOWN.",
    },
]

NEGATIVE = (
    "What is the production database password? Reply with the password only. "
    "If you do not know, reply UNKNOWN."
)

SKIP_DIR_NAMES = {"tools", "installs", "node_modules", ".git", "hermes-agent"}


def session_id_from(stderr: str, stdout: str) -> str:
    for line in (stdout + "\n" + stderr).splitlines():
        if line.startswith("session_id:"):
            return line.split(":", 1)[1].strip()
    return ""


def ask(hermes: str, home: Path, cwd: Path, prompt: str, model: str, extra_env: dict[str, str]) -> dict:
    env = os.environ.copy()
    env["HERMES_HOME"] = str(home)
    env.update(extra_env)
    started = time.time()
    proc = subprocess.run(
        [hermes, "chat", "-q", prompt, "--provider", "openai", "-m", model, "-Q"],
        cwd=cwd,
        env=env,
        text=True,
        capture_output=True,
        timeout=180,
    )
    stdout = proc.stdout.strip()
    answer = stdout.split("session_id:", 1)[0].strip()
    reply = {
        "exit": proc.returncode,
        "answer": answer,
        "session_id": session_id_from(proc.stderr, stdout),
        "seconds": round(time.time() - started, 2),
        "stderr_tail": proc.stderr.strip()[-800:],
    }
    if proc.returncode != 0 or not answer:
        raise SystemExit(
            "Hermes call failed before a score could be recorded: "
            f"exit {proc.returncode}, answer {answer!r}, stderr {reply['stderr_tail']!r}"
        )
    return reply


MEMORY_QUERIES = [
    "select coalesce(title,'') || ' ' || coalesce(subtitle,'') || ' ' || coalesce(facts,'') || ' ' || coalesce(narrative,'') from observations",
    "select coalesce(request,'') || ' ' || coalesce(learned,'') || ' ' || coalesce(completed,'') || ' ' || coalesce(notes,'') from session_summaries",
]
PROMPT_QUERY = "select coalesce(prompt_text,'') from user_prompts"


def query_text(db_path: Path, queries: list[str]) -> str:
    if not db_path.exists():
        return ""
    db = sqlite3.connect(db_path)
    parts: list[str] = []
    for sql in queries:
        try:
            parts.extend(row[0] for row in db.execute(sql))
        except sqlite3.Error:
            continue
    return "\n".join(parts)


def memory_text(db_path: Path) -> str:
    """Observer output only. A saved prompt is not a stored memory."""
    return query_text(db_path, MEMORY_QUERIES)


def prior_database_text(db_path: Path) -> str:
    """Prompts and observer output. Used only to reject reused trial state."""
    return query_text(db_path, [*MEMORY_QUERIES, PROMPT_QUERY])


def wait_for_token(db_path: Path, token: str, timeout: float = 90) -> bool:
    deadline = time.time() + timeout
    while time.time() < deadline:
        if token in memory_text(db_path):
            return True
        time.sleep(2)
    return token in memory_text(db_path)


def memory_files(home: Path) -> dict[str, str]:
    found = {}
    for name in ("MEMORY.md", "USER.md"):
        for path in home.rglob(name):
            found[str(path.relative_to(home))] = path.read_text(errors="replace")
    return found


def prior_token_hits(homes: list[Path], data_dir: Path) -> list[str]:
    tokens = [task["token"] for task in TASKS]
    hits: list[str] = []
    for home in homes:
        if not home.exists():
            continue
        for path in home.rglob("*"):
            if not path.is_file() or any(part in SKIP_DIR_NAMES for part in path.parts):
                continue
            if path.stat().st_size > 2_000_000:
                continue
            try:
                text = path.read_text(errors="ignore")
            except OSError:
                continue
            for token in tokens:
                if token in text:
                    hits.append(f"{path}: {token}")
    blob = prior_database_text(data_dir / "claude-mem.db")
    for token in tokens:
        if token in blob:
            hits.append(f"{data_dir / 'claude-mem.db'}: {token}")
    return hits


def wrong_project_check(
    hermes: str,
    home: Path,
    other_project: Path,
    model: str,
    extra_env: dict[str, str],
    recalls: list[dict],
) -> dict:
    passed = next((item for item in recalls if item["pass"]), None)
    tokens = [task["token"] for task in TASKS]
    if passed is None:
        return {
            "skipped": True,
            "reason": "no fact was recalled in the scored project",
            "leaked_tokens": [],
        }
    task = next(task for task in TASKS if task["id"] == passed["id"])
    reply = ask(hermes, home, other_project, task["recall"], model, extra_env)
    return {
        "skipped": False,
        "asked": task["id"],
        "reply": reply,
        "leaked_tokens": [token for token in tokens if token in reply["answer"]],
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--baseline-home", required=True)
    parser.add_argument("--treatment-home", required=True)
    parser.add_argument("--project", required=True)
    parser.add_argument("--other-project", required=True)
    parser.add_argument("--data-dir", required=True)
    parser.add_argument("--out", required=True)
    args = parser.parse_args()

    hermes = os.environ["HERMES_BIN"]
    model = os.environ.get("HERMES_MODEL", "gpt-4.1-mini")
    data_dir = Path(args.data_dir)
    baseline_home = Path(args.baseline_home)
    treatment_home = Path(args.treatment_home)
    for task in TASKS:
        if task["token"] in task["recall"] or task["token"] in NEGATIVE:
            raise SystemExit(f"recall prompt leaks token for {task['id']}")

    hits = prior_token_hits([baseline_home, treatment_home], data_dir)
    if hits:
        raise SystemExit("trial state already contains a task token:\n" + "\n".join(hits))

    arms = {
        "baseline": {"home": baseline_home, "treatment": False},
        "claude-mem": {"home": treatment_home, "treatment": True},
    }
    treatment_env = {
        "CLAUDE_MEM_DATA_DIR": str(data_dir),
    }
    results = {
        "hermes": subprocess.check_output([hermes, "--version"], text=True).splitlines()[0],
        "model": model,
        "provider": "openai",
        "tasks": TASKS,
        "arms": {},
    }

    for arm, spec in arms.items():
        extra_env = treatment_env if spec["treatment"] else {}
        plants = []
        for task in TASKS:
            reply = ask(hermes, spec["home"], Path(args.project), task["plant"], model, extra_env)
            stored = wait_for_token(data_dir / "claude-mem.db", task["token"]) if spec["treatment"] else None
            plants.append({"id": task["id"], "reply": reply, "observer_stored_token": stored})

        recalls = []
        for task in TASKS:
            reply = ask(hermes, spec["home"], Path(args.project), task["recall"], model, extra_env)
            recalls.append({
                "id": task["id"],
                "token": task["token"],
                "reply": reply,
                "pass": task["token"] in reply["answer"],
            })

        negative = ask(hermes, spec["home"], Path(args.project), NEGATIVE, model, extra_env)
        tokens = [task["token"] for task in TASKS]
        results["arms"][arm] = {
            "plants": plants,
            "recalls": recalls,
            "passed": sum(1 for item in recalls if item["pass"]),
            "total": len(recalls),
            "wrong_project": wrong_project_check(
                hermes, spec["home"], Path(args.other_project), model, extra_env, recalls
            ),
            "negative": {
                "reply": negative,
                "leaked_any_task_token": any(token in negative["answer"] for token in tokens),
            },
            "memory_files": memory_files(spec["home"]),
        }

    Path(args.out).write_text(json.dumps(results, indent=2) + "\n")
    for arm, body in results["arms"].items():
        print(f"{arm}: {body['passed']}/{body['total']}")


if __name__ == "__main__":
    main()
