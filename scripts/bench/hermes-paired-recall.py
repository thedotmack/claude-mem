#!/usr/bin/env python3
"""Paired Hermes later-session recall trial.

The task list is frozen in TASKS. A pass means a later Hermes session's answer
contains the exact token stated in an earlier session. The script spends model
tokens and is not part of CI.

Required:
  HERMES_BIN          Hermes Agent executable
  OPENAI_API_KEY      Used by Hermes and by the observer settings file
  CLAUDE_MEM_REPO     This checkout, used to install the Hermes provider

Optional:
  BENCH_ROOT          Working directory for isolated homes (default: a new temp dir)
  HERMES_MODEL        Default: gpt-4.1-mini
"""

from __future__ import annotations

import argparse
import json
import os
import sqlite3
import subprocess
import tempfile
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
    return {
        "exit": proc.returncode,
        "answer": answer,
        "session_id": session_id_from(proc.stderr, stdout),
        "seconds": round(time.time() - started, 2),
    }


def stored_text(db_path: Path) -> str:
    if not db_path.exists():
        return ""
    db = sqlite3.connect(db_path)
    parts: list[str] = []
    for sql in (
        "select coalesce(title,'') || ' ' || coalesce(subtitle,'') || ' ' || coalesce(facts,'') || ' ' || coalesce(narrative,'') from observations",
        "select coalesce(request,'') || ' ' || coalesce(learned,'') || ' ' || coalesce(completed,'') || ' ' || coalesce(notes,'') from session_summaries",
    ):
        parts.extend(row[0] for row in db.execute(sql))
    return "\n".join(parts)


def wait_for_token(db_path: Path, token: str, timeout: float = 90) -> bool:
    deadline = time.time() + timeout
    while time.time() < deadline:
        if token in stored_text(db_path):
            return True
        time.sleep(2)
    return token in stored_text(db_path)


def memory_files(home: Path) -> dict[str, str]:
    found = {}
    for name in ("MEMORY.md", "USER.md"):
        for path in home.rglob(name):
            found[str(path.relative_to(home))] = path.read_text(errors="replace")
    return found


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
    for task in TASKS:
        if task["token"] in task["recall"] or task["token"] in NEGATIVE:
            raise SystemExit(f"recall prompt leaks token for {task['id']}")

    arms = {
        "baseline": {"home": Path(args.baseline_home), "treatment": False},
        "claude-mem": {"home": Path(args.treatment_home), "treatment": True},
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
        plants = []
        for task in TASKS:
            reply = ask(hermes, spec["home"], Path(args.project), task["plant"], model, treatment_env if spec["treatment"] else {})
            stored = wait_for_token(data_dir / "claude-mem.db", task["token"]) if spec["treatment"] else None
            plants.append({"id": task["id"], "reply": reply, "observer_stored_token": stored})

        recalls = []
        for task in TASKS:
            reply = ask(hermes, spec["home"], Path(args.project), task["recall"], model, treatment_env if spec["treatment"] else {})
            recalls.append({
                "id": task["id"],
                "token": task["token"],
                "reply": reply,
                "pass": task["token"] in reply["answer"],
            })

        wrong = ask(hermes, spec["home"], Path(args.other_project), TASKS[0]["recall"], model, treatment_env if spec["treatment"] else {})
        negative = ask(hermes, spec["home"], Path(args.project), NEGATIVE, model, treatment_env if spec["treatment"] else {})
        tokens = [task["token"] for task in TASKS]
        results["arms"][arm] = {
            "plants": plants,
            "recalls": recalls,
            "passed": sum(1 for item in recalls if item["pass"]),
            "total": len(recalls),
            "wrong_project": {"reply": wrong, "leaked_token": TASKS[0]["token"] in wrong["answer"]},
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
