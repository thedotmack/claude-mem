"""Paired fresh Claude sessions on a pinned public source snapshot. Explicit opt-in only."""

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import subprocess, json, sys, os, random, time, shlex, uuid, sqlite3
from trial import session_key
from indexer import HOME, db
from workspace import context, settings
from knowledge import learn

BASE = HOME.parent
CODE = BASE / "code"
HERE = Path(__file__).resolve()
QUESTIONS = json.loads(HERE.with_name("questions.json").read_text())
ROOT = str(CODE)
TAIL = " Inspect source using read-only tools. Give a single relative source path and the exact function name, then one brief sentence explaining its behavior. No other output."


def hook():
    r = json.load(sys.stdin)
    sid = str(uuid.UUID(r["session_id"]))
    with sqlite3.connect((HOME / "map.sqlite").as_uri() + "?mode=ro", uri=True) as c:
        text = context(
            c, settings(), dict(cwd=r["cwd"], prompt=r["prompt"], sessionId=sid)
        )
    (BASE / (sid + ".receipt")).write_text(text)
    if text:
        print(
            json.dumps(
                dict(
                    hookSpecificOutput=dict(
                        hookEventName="UserPromptSubmit", additionalContext=text
                    )
                )
            )
        )


def paths(text):
    return list(json.loads(text.split("\n", 1)[1])["."]) if text else []


def session(job):
    wave, topic, group, query, static, learned = job
    file = BASE / f"{wave}-{topic}-{group}.json"
    if file.exists():
        return json.loads(file.read_text())
    salt = settings()["trial"]
    sid = str(uuid.uuid4())
    while (int(session_key(salt, sid)[0], 16) < 8) != (group == "control"):
        sid = str(uuid.uuid4())
    command = shlex.join(
        ["env", "CMEM_REPO_HOME=" + str(HOME), sys.executable, str(HERE), "hook"]
    )
    params = {
        "hooks": {
            "UserPromptSubmit": [
                {"hooks": [{"type": "command", "command": command, "timeout": 4}]}
            ]
        }
    }
    args = [
        "claude",
        "-p",
        "--restricted",
        "--strict-mcp-config",
        "--disable-slash-commands",
        "--tools",
        "Read,Grep,Glob",
        "--allowedTools",
        "Read,Grep,Glob",
        "--max-budget-usd",
        "0.18",
        "--model",
        "haiku",
        "--session-id",
        sid,
        "--settings",
        json.dumps(params),
        "--output-format",
        "stream-json",
        "--verbose",
        query,
    ]
    start = time.monotonic()
    proc = subprocess.run(args, cwd=CODE, capture_output=True, text=True, timeout=120)
    events = [json.loads(l) for l in proc.stdout.splitlines() if l.startswith("{")]
    result = next((r for r in reversed(events) if r.get("type") == "result"), {})
    if proc.returncode or result.get("is_error") or not result:
        raise RuntimeError(
            (
                wave,
                topic,
                group,
                proc.returncode,
                proc.stderr[:150],
                str(result.get("result", ""))[:150],
            )
        )
    shown = (BASE / (sid + ".receipt")).read_text()
    if shown != ("" if group == "control" else learned):
        raise RuntimeError("Context mismatch")
    calls = {}
    success = set()
    for event in events:
        content = event.get("message", {}).get("content", [])
        if not isinstance(content, list):
            continue
        for block in content:
            if block.get("type") == "tool_use":
                calls[block["id"]] = block
            if block.get("type") == "tool_result" and not block.get("is_error"):
                success.add(block["tool_use_id"])
    reads = []
    for k, b in calls.items():
        if k in success and b["name"] == "Read":
            p = (CODE / b["input"]["file_path"]).resolve()
            if p.is_relative_to(CODE):
                reads.append(str(p.relative_to(CODE)))
    usage = {
        k: result["usage"].get(k, 0)
        for k in (
            "input_tokens",
            "cache_read_input_tokens",
            "cache_creation_input_tokens",
            "output_tokens",
        )
    }
    row = dict(
        wave=wave,
        topic=topic,
        arm=group,
        id=sid,
        answer=result["result"],
        reads=reads,
        tools=len(calls),
        usage=usage,
        total=sum(usage.values()),
        seconds=round(time.monotonic() - start, 2),
        cost=result["total_cost_usd"],
        model=list(result["modelUsage"]),
        denied=len(result.get("permission_denials", [])),
        static=paths(static),
        learned=paths(learned),
        shown=bool(shown),
    )
    file.write_text(json.dumps(row))
    print(wave, topic, group, row["total"], row["tools"], flush=True)
    return row


def run():
    cfg = settings()
    if (
        cfg["folders"] != [ROOT]
        or not cfg["trial"]
        or not cfg["learn"]
        or cfg["memory"]
        or cfg["watch"]
    ):
        raise ValueError("Expected an isolated trial")

    def git(*args):
        return subprocess.check_output(["git", "-C", ROOT, *args]).decode().strip()

    if (
        git("write-tree", "--prefix=src/") != "9847318278f8df9f24ae3152c2bd88e9eb3baee0"
        or git("diff", "--name-only")
        or git("ls-files", "--others")
    ):
        raise ValueError("Expected clean public fixture")
    c = db()
    salt = cfg["trial"]
    cfg = dict(cfg, trial=False)
    entries = list(QUESTIONS.items())
    for stem, tasks in entries:
        src = (CODE / "src" / (stem + ".ts")).read_text()
        for symbol, q in tasks:
            if "function " + symbol not in src:
                raise ValueError(symbol)
    for wave in range(5):
        if (BASE / f"wave-{wave}.done").exists():
            continue
        jobs = []
        for topic, (_, tasks) in enumerate(entries):
            q = tasks[wave][1] + TAIL
            request = dict(cwd=ROOT, prompt=q)
            static = context(c, dict(cfg, learn=False), request)
            learned = context(c, cfg, request)
            for group in ["control", "index"]:
                jobs.append((wave, topic, group, q, static, learned))
        random.Random(137 + wave).shuffle(jobs)
        with ThreadPoolExecutor(max_workers=4) as pool:
            rows = list(pool.map(session, jobs))
        # Update only after a full wave. Never give the retriever the answer key.
        with c:
            for r in rows:
                if r["arm"] != "index":
                    continue
                query = entries[r["topic"]][1][wave][1]
                evidence = [p for p in r["reads"] if p in r["answer"]]
                learn(
                    c,
                    ROOT,
                    session_key(salt, r["id"]),
                    query,
                    evidence,
                    "read-and-cited",
                )
        (BASE / f"wave-{wave}.done").touch()
        print(
            "wave completed",
            wave,
            c.execute("select count(distinct event) from experience").fetchone()[0],
            flush=True,
        )


if __name__ == "__main__":
    os.umask(0o077)
    if sys.argv[1:] == ["hook"]:
        hook()
    elif sys.argv[1:] == ["--run-100"]:
        run()
    else:
        raise SystemExit("Use --run-100 to launch model sessions")
