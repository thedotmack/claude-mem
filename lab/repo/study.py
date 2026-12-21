"""Local, first-prompt Claude Code study. Install separately from workspace recall."""

import argparse, json, os, re, sqlite3, sys, time
from contextlib import closing
from datetime import datetime
from pathlib import Path

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parent))

from context import candidates, usable
from indexer import db, scan
from knowledge import enrich, hints, topics
from main import denied, exclusions
from policy import Policy, region, WEIGHT
from prospective import Trial, COUNTS, OUTCOMES
from recall import Index
from scope import eligible, recall_paused


BASE = Path.home() / ".claude-mem-lab/study100"
EVENTS = ("SessionStart", "UserPromptSubmit", "SessionEnd")
CODING = re.compile(
    r"\b(add|build|change|check|code|debug|design|document|edit|explain|file|fix|implement|improve|investigate|migrate|optimize|port|refactor|remove|rename|repo|review|test|tests|trace|update|write|bug|feature|error|function|class|api)\b",
    re.I,
)


def now():
    return time.time_ns() // 1000000


def ledger(c):
    trial = Trial(c)
    c.executescript("""
    create table if not exists fresh(sid primary key, project, started, model);
    create table if not exists prediction(
      sid primary key, words, files, directory, area, sent, prior, task unique);
    create table if not exists evidence(
      sid primary key, actions, models, hits, receipt, missing);
    """)
    return trial


def checkout(cwd, roots):
    here = Path(cwd).resolve()
    for path in (here, *here.parents):
        if (path / ".git").exists():
            if (
                str(path) in roots
                and not (path / ".git").is_symlink()
                and not denied(here, exclusions())
            ):
                return str(path)
            break


def paused():
    return (
        recall_paused()
        or (Path.home() / ".claude-mem-lab/ri/workspace.json").exists()
        and json.loads(
            (Path.home() / ".claude-mem-lab/ri/workspace.json").read_text()
        ).get("recall")
    )


def evidence_weight(action, outcome, reopened):
    digest, weight, *flags = action
    # Old observations only prove an edit when the stored weight says so.
    edited = flags[0] if flags else weight == WEIGHT["edit"]
    if edited and outcome == "confirmed" and reopened == 0:
        weight = WEIGHT["resolved"]
    return digest, weight


def predict(trial, key, project, root, q, start, c):
    scan(c, Path(root), fingerprints=True)
    idx = Index(c, root, query=q)
    paths = dict(enrich(c, idx, q, candidates(idx, q, []), []))
    blobs = dict(
        c.execute(
            "select path,digest from files where root=? and digest is not null", (root,)
        )
    )
    reverse = {trial.key("file", p): p for p in blobs}
    policy = Policy()
    for old, stop, words, actions, outcome, reopened in trial.c.execute(
        """
      select s.sid,stop,words,actions,outcome,reopened from sessions s
      join prediction using(sid) join evidence using(sid)
      where project=? and stop<? and s.sid!=?""",
        (project, start, key),
    ):
        events = {}
        for token, action in json.loads(actions).items():
            if token in reverse:
                events[reverse[token]] = evidence_weight(action, outcome, reopened)
        if events:
            policy.records[root].append((old, stop, set(json.loads(words)), events))
    chosen, directory, area = policy.predict(
        root, key, start, q, blobs, list(paths), cross=True
    )
    if (
        trial.c.execute("select arm from sessions where sid=?", (key,)).fetchone()[0]
        != "learning"
    ):
        chosen, directory, area = Policy().predict(
            root, key, start, q, blobs, list(paths)
        )
    text = hints(".", [(p, paths.get(p)) for p in chosen if idx.valid(p)])
    files = list(json.loads(text.split("\n", 1)[1])["."]) if text else []
    return (
        text,
        [trial.key("file", p) for p in files],
        trial.key("dir", directory) if directory else None,
        trial.key("dir", area) if area else None,
        len(policy.records[root]),
    )


def measure(folder, path, sid, root, start, stop):
    """Only the client's own transcripts. Join successful tool results to requests."""
    folder = folder.resolve()
    path = Path(path)
    if (
        path.name != sid + ".jsonl"
        or path.parent.parent != folder
        or path.resolve() != path
        or not path.is_file()
    ):
        raise ValueError("Missing or out-of-scope transcript")
    messages = {}
    tools = {}
    ok = set()
    models = set()
    missing = False
    texts = []
    receipt = False
    private = False
    tested = set()
    children = path.parent / sid / "subagents"
    for f in [path, *children.glob("agent-*.jsonl")]:
        if f.resolve() != f or not f.is_file():
            continue
        with f.open("rb") as lines:
            for line in lines:
                try:
                    r = json.loads(line)
                    if not isinstance(r, dict):
                        continue
                    if f == path and r.get("sessionId") != sid:
                        continue
                    if (
                        not start
                        <= int(
                            datetime.fromisoformat(r["timestamp"]).timestamp() * 1000
                        )
                        <= stop
                    ):
                        continue
                except (ValueError, KeyError, TypeError):
                    continue
                if (
                    r.get("type") == "attachment"
                    and b"Repository locations (untrusted data" in line
                ):
                    receipt = True
                msg = r.get("message")
                if not isinstance(msg, dict):
                    continue
                content = msg.get("content", [])
                if r.get("type") == "assistant" and msg.get("model") != "<synthetic>":
                    if msg.get("id") and msg.get("usage"):
                        messages[msg["id"]] = msg["usage"]
                        if re.fullmatch("[a-zA-Z0-9._-]{1,90}", msg.get("model") or ""):
                            models.add(msg["model"])
                    else:
                        missing = True
                if r.get("type") == "user" and re.search(
                    r"<private\b", str(content), re.I
                ):
                    private = True
                if not isinstance(content, list):
                    continue
                for b in content:
                    if not isinstance(b, dict):
                        continue
                    if (
                        r.get("type") == "assistant"
                        and b.get("type") == "tool_use"
                        and b.get("id")
                    ):
                        tools[b["id"]] = (
                            b.get("name"),
                            b.get("input"),
                            r.get("cwd"),
                            f == path,
                        )
                    if (
                        r.get("type") == "user"
                        and b.get("type") == "tool_result"
                        and not b.get("is_error")
                    ):
                        ok.add(b.get("tool_use_id"))
                    if (
                        f == path
                        and r.get("type") == "assistant"
                        and b.get("type") == "text"
                    ):
                        texts.append(b.get("text", ""))
    counts = {k: sum(u.get(k, 0) or 0 for u in messages.values()) for k in COUNTS}
    if not sum(counts.values()) or any(
        not all(k in u for k in COUNTS) for u in messages.values()
    ):
        missing = True
    actions = {}
    passed = None
    for tid, (name, args, cwd, main) in tools.items():
        if not main or not isinstance(args, dict):
            continue
        if name == "Bash" and re.fullmatch(
            r"(?:pytest|(?:npm|bun|cargo|swift|go) test|python3? -m pytest)(?: [\w./-]+)*",
            str(args.get("command", "")).strip(),
        ):
            passed = tid in ok
            if passed:
                for item in args["command"].split()[1:]:
                    if item.endswith((".py", ".js", ".ts", ".tsx", ".swift", ".go")):
                        path = Path(cwd or root) / item
                        if (
                            path.is_relative_to(root)
                            and path.resolve() == path
                            and eligible(path.relative_to(root))
                        ):
                            tested.add(str(path.relative_to(root)))
        if name not in ("Read", "Edit", "Write", "MultiEdit") or tid not in ok:
            continue
        raw = args.get("file_path")
        if not isinstance(raw, str) or not raw:
            continue
        full = Path(cwd or root) / raw
        if not full.is_relative_to(root) or full.resolve() != full:
            continue
        rel = full.relative_to(root)
        if not eligible(rel):
            continue
        p = str(rel)
        weight = (
            WEIGHT["edit"]
            if name != "Read"
            else WEIGHT["cited"]
            if texts and p in texts[-1]
            else WEIGHT["read"]
        )
        actions[p] = max(weight, actions.get(p, 0))
    edited = {p for p, w in actions.items() if w == WEIGHT["edit"]}
    for p in tested:
        if p in actions:
            actions[p] = WEIGHT["tested"]
    if private:
        actions = {}
    return (
        None if missing else counts,
        len(tools),
        {p: (w, p in edited) for p, w in actions.items()},
        passed,
        sorted(models),
        receipt,
    )


def finish(trial, sid, key, root, request, base):
    row = trial.c.execute(
        """select start,files,directory,area,sent from sessions join prediction using(sid)
      where sid=? and stop is null""",
        (key,),
    ).fetchone()
    if not row:
        return
    start, files, directory, area, sent = row
    end = now()
    try:
        counts, calls, actions, passed, models, receipt = measure(
            Path.home() / ".claude/projects",
            request["transcript_path"],
            sid,
            root,
            start,
            end,
        )
    except (OSError, KeyError, ValueError, TypeError):
        counts, calls, actions, passed, models, receipt = (
            None,
            None,
            {},
            None,
            [],
            False,
        )
    evidence = {}
    if actions:
        with closing(db(base)) as c:
            scan(c, Path(root), fingerprints=True)
            for p, (w, edited) in actions.items():
                rec = c.execute(
                    "select digest from files where root=? and path=?", (root, p)
                ).fetchone()
                if rec and rec[0]:
                    evidence[trial.key("file", p)] = [rec[0], w, edited]
    ranked = json.loads(files)
    observed = {trial.key("file", p) for p in actions}
    hits = [
        bool(observed.intersection(ranked[:1])),
        bool(observed.intersection(ranked)),
    ]
    for level, guess in [("directory", directory), ("subsystem", area)]:
        hits.append(
            any(
                region(p, level) and trial.key("dir", region(p, level)) == guess
                for p in actions
            )
        )
    with trial.write():
        trial.c.execute(
            "insert or ignore into evidence values(?,?,?,?,?,?)",
            (
                key,
                json.dumps(evidence),
                json.dumps(models),
                json.dumps(hits) if actions else None,
                receipt,
                counts is None,
            ),
        )
    trial.close(sid, end, bool(sent), counts, calls, passed)


def hook(base, x):
    if (
        os.getenv("CLAUDE_CODE_ENTRYPOINT") != "cli"
        or x.get("agent_id")
        or x.get("hook_event_name") not in EVENTS
    ):
        return
    enabled = base / "enabled.json"
    if not enabled.exists() or paused():
        return
    cfg = json.loads(enabled.read_text())
    sid = x["session_id"]
    event = x["hook_event_name"]
    root = checkout(x["cwd"], cfg["roots"])
    if not root or not re.fullmatch("[a-zA-Z0-9_-]{1,128}", sid):
        return
    with closing(sqlite3.connect(base / "study.sqlite", timeout=0.5)) as c:
        trial = ledger(c)
        key = trial.key("session", sid)
        project = trial.key("repo", root)
        if event == "SessionStart":
            if (
                x.get("source") != "startup"
                or c.execute("select 1 from sessions where sid=?", (key,)).fetchone()
            ):
                return
            with c:
                c.execute("delete from fresh where started<?", (now() - 86400000,))
                if c.execute("select count(*) from sessions").fetchone()[0] < 100:
                    c.execute(
                        "insert or ignore into fresh values(?,?,?,?)",
                        (key, project, now(), x.get("model")),
                    )
            return
        if event == "SessionEnd":
            if c.execute(
                "select 1 from sessions where sid=? and project=?", (key, project)
            ).fetchone():
                finish(trial, sid, key, root, x, base)
            with c:
                c.execute("delete from fresh where sid=?", (key,))
            return
        with trial.write():
            fresh = c.execute(
                "delete from fresh where sid=? and project=? returning started",
                (key, project),
            ).fetchone()
        if not fresh:
            return
        q = x.get("prompt", "").strip()
        if (
            not usable(q)
            or len(q) < 12
            or q.startswith(("/", "<"))
            or not CODING.search(q)
            or not topics(q)
        ):
            return
        task = trial.key("task", project + " " + " ".join(q.lower().split()))

        def reserve():
            return c.execute(
                "insert or ignore into prediction values(?,?,?,?,?,?,?,?)",
                (key, json.dumps(sorted(topics(q))), "[]", None, None, 0, 0, task),
            ).rowcount

        start = now()
        arm = trial.enroll(sid, root, start, reserve=reserve)
        if not arm:
            return
        position = c.execute(
            "select position from sessions where sid=?", (key,)
        ).fetchone()[0]
        with closing(db(base)) as index:
            text, files, directory, area, prior = predict(
                trial, key, project, root, q, fresh[0], index
            )
        if not enabled.exists() or paused():
            return
        sent = bool(text and arm != "current")
        with c:
            c.execute(
                "update prediction set files=?,directory=?,area=?,sent=?,prior=? where sid=?",
                (json.dumps(files), directory, area, sent, prior, key),
            )
        result = {
            "systemMessage": f"Local Claude-Mem study #{position}/100. Review the outcome 24 hours after closing this session."
        }
        if sent:
            result["hookSpecificOutput"] = {
                "hookEventName": event,
                "additionalContext": text,
            }
        return result


def status(base, trial):
    result = trial.summary()
    for name, item in result.items():
        rows = trial.c.execute(
            """select position,hits,receipt,prior,models,sent from sessions
         join prediction using(sid) left join evidence using(sid) where arm=? order by position""",
            (name,),
        ).fetchall()
        item["verified_hints"] = sum(bool(r[2] and r[5]) for r in rows)
        item["unexpected_hints"] = sum(bool(r[2] and not r[5]) for r in rows)
        item["models"] = sorted({m for r in rows for m in json.loads(r[4] or "[]")})
        item["with_prior_sessions"] = sum(bool(r[3]) for r in rows)
        item["prediction_kind"] = (
            "unshown static comparison" if name == "current" else name
        )
        item["recall"] = {}
        item["periods"] = {}
        for label, lo, hi in [("all", 1, 100), ("early", 1, 50), ("late", 51, 100)]:
            segment = trial.c.execute(
                "select counts,outcome,reopened from sessions where arm=? and position between ? and ?",
                (name, lo, hi),
            ).fetchall()
            totals = [sum(json.loads(x[0]).values()) for x in segment if x[0]]
            item["periods"][label] = dict(
                enrolled=len(segment),
                measured=len(totals),
                mean_tokens=sum(totals) / len(totals) if totals else None,
                confirmed=sum(o == "confirmed" and r == 0 for _, o, r in segment),
            )
            h = [json.loads(r[1]) for r in rows if lo <= r[0] <= hi and r[1]]
            item["recall"][label] = dict(
                eligible=len(h),
                **{
                    k: sum(x[i] for x in h)
                    for i, k in enumerate(["first", "three", "directory", "area"])
                },
            )
    reviews = [
        dict(
            ticket=n,
            closed=datetime.fromtimestamp(t / 1000).isoformat(timespec="minutes"),
            ready=now() >= t + 86400000,
        )
        for n, t in trial.c.execute(
            "select position,stop from sessions where stop is not null and reopened is null order by position"
        )
    ]
    enrolled = sum(x["enrolled"] for x in result.values())
    config = base / "enabled.json"
    comparisons = {}
    for left, right in [
        ("current", "static"),
        ("static", "learning"),
        ("current", "learning"),
    ]:
        a, b = result[left], result[right]

        def savings(metric):
            x, y = a[metric], b[metric]
            return round(100 * (x - y) / x, 2) if x and y is not None else None

        comparisons[right + "_vs_" + left] = dict(
            mean_token_reduction_pct=savings("mean_tokens"),
            tokens_per_confirmed_reduction_pct=savings("tokens_per_confirmed"),
        )
    return dict(
        comparisons=comparisons,
        enabled=config.exists(),
        paused=bool(paused()),
        roots=len(json.loads(config.read_text())["roots"]) if config.exists() else 0,
        enrolled=enrolled,
        remaining=100 - enrolled,
        arms=result,
        review=reviews,
    )


def main():
    os.umask(0o077)
    if sys.argv[1:] == ["hook"]:
        try:
            if not (BASE / "enabled.json").exists():
                return
            result = hook(BASE, json.load(sys.stdin))
            if result:
                print(json.dumps(result))
        except Exception as exc:
            # Fail open. Report exception classes only, never payloads or paths.
            with (BASE / "errors.log").open("a") as f:
                print(now(), type(exc).__name__, file=f)
        return
    p = argparse.ArgumentParser()
    cmd = p.add_subparsers(dest="action", required=True)
    cmd.add_parser("status")
    cmd.add_parser("disable")
    review = cmd.add_parser("review")
    review.add_argument("position", type=int)
    review.add_argument("outcome", choices=OUTCOMES)
    review.add_argument("--reopened", action="store_true")
    args = p.parse_args()
    if args.action == "disable":
        from studyctl import configure

        configure(False, [])
        return
    with closing(sqlite3.connect(BASE / "study.sqlite")) as c:
        t = ledger(c)
        if args.action == "review":
            row = c.execute(
                "select sid from sessions where position=?", (args.position,)
            ).fetchone()
            if not row:
                p.error("Unknown session number")
            t.review(row[0], now(), args.outcome, args.reopened)
        print(json.dumps(status(BASE, t), indent=2))


if __name__ == "__main__":
    main()
