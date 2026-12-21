import json, subprocess, time, statistics, random, os, sys, re
from pathlib import Path
from collections import defaultdict, Counter
from functools import cache
from indexer import db, git
from recall import Index, compact, terms
from signals import memory, locate


@cache
def encoding():
    import tiktoken

    return tiktoken.get_encoding("o200k_base")


def tokens(t):
    return len(encoding().encode_ordinary(t))


def baseline(mode, cases):
    return json.loads(
        subprocess.check_output(
            ["bun", "lab/repo/baseline.ts"],
            input=json.dumps(dict(mode=mode, cases=cases)).encode(),
        )
    )


def report(label, results):
    print(
        label,
        len(results),
        "hits@1",
        sum(r[0] for r in results),
        "hits@5",
        sum(r[1] for r in results),
        "tokens",
        sum(r[2] for r in results),
        "median",
        statistics.median(r[2] for r in results),
        flush=True,
    )


def score(paths, truth, text):
    return (
        bool(truth.intersection(paths[:1])),
        bool(truth.intersection(paths[:5])),
        tokens(text),
    )


def code(c):
    cases = []
    for sub in ["context", "smart-file-read", "sqlite/observations", "worker/search"]:
        d = "src/services/" + sub
        names = []
        for p in sorted(Path(d).rglob("*.ts")):
            for n in re.findall(
                r"^export (?:async )?(?:function|class) (\w+)", p.read_text(), re.M
            ):
                names.append((n, str(p.relative_to(d))))
        for n, p in random.Random(42).sample(names, min(len(names), 6)):
            cases.append(dict(q=n, dir=d, target=p))
    res = baseline("code", cases)
    normal = []
    short = []
    trial = []
    ms = []
    build = []
    cache = {}
    for case, r in zip(cases, res, strict=True):
        d = case["dir"] + "/"
        if d not in cache:
            start = time.perf_counter()
            cache[d] = Index(c, str(Path.cwd()), d)
            build.append((time.perf_counter() - start) * 1000)
        start = time.perf_counter()
        rows = [(p.removeprefix(d), loc) for p, loc in cache[d].rank(case["q"])]
        ms.append(1000 * (time.perf_counter() - start))
        truth = {case["target"]}
        normal.append(score(r["paths"], truth, r["text"]))
        short.append(score(r["paths"], truth, "\n".join(r["paths"][:5])))
        trial.append(score([p for p, _ in rows], truth, compact(rows)))
    report("smart_search", normal)
    report("same paths only", short)
    report("graph", trial)
    print(
        "median ms search, load, warm",
        *[round(statistics.median(v), 2) for v in ([r["ms"] for r in res], build, ms)],
    )


def path_rank(past, prompt, prior):
    from scope import eligible
    import math

    q = set(terms(prompt))
    byterm = defaultdict(dict)
    for p in sorted(past):
        matched = q.intersection(terms(p))
        if not matched or not eligible(Path(p)):
            continue
        stem = terms(Path(p).stem)
        for t in matched:
            byterm[t][p] = 4 if t in stem else 1
    scores = Counter()
    for t, rows in sorted(byterm.items()):
        for p, w in rows.items():
            scores[p] += w * math.log(1 + len(past) / (1 + len(rows)))
    top = max(scores.values(), default=1)
    for i, p in enumerate(prior):
        if p in past:
            scores[p] += top * 0.8 / (1 + i * 0.3)
    return sorted(scores, key=lambda p: (-scores[p], p))[:5]


def replay(c):
    from contextlib import closing
    from history_eval import Historical

    with closing(memory()) as m:
        historical = Historical()
        with closing(historical.c):
            return _replay(c, historical, m)


def _replay(c, historical, m):
    roots = {r for (r,) in c.execute("select root from projects")}
    tasks = {}
    for (
        uid,
        prompt,
        epoch,
        project,
        cwd,
        modified,
    ) in m.execute("""select u.id,u.prompt_text,u.created_at_epoch,o.project,s.cwd,o.files_modified
    from user_prompts u join sdk_sessions s on u.content_session_id=s.content_session_id
    join observations o on o.memory_session_id=s.memory_session_id and o.prompt_number=u.prompt_number
    where length(u.prompt_text) between 25 and 500 and json_array_length(o.files_modified)>0
    and u.created_at_epoch>1000000000000 and o.created_at_epoch>=u.created_at_epoch order by u.id"""):
        if not terms(prompt) or "<system" in prompt or "<private>" in prompt:
            continue
        for p in json.loads(modified):
            if not isinstance(p, str) or not p:
                continue
            if not os.path.isabs(p) and not cwd:
                continue
            full = os.path.normpath(os.path.join(cwd or "", p))
            root = locate(full, roots)
            if not root:
                continue
            path = os.path.relpath(full, root)
            if not c.execute(
                "select 1 from files where root=? and path=?", (root, path)
            ).fetchone():
                continue
            tasks.setdefault(uid, [prompt, epoch, project, defaultdict(set)])[3][
                root
            ].add(path)
    cases = []
    seen = set()
    for uid, (prompt, epoch, project, targets) in tasks.items():
        if len(targets) != 1 or prompt in seen:
            continue
        seen.add(prompt)
        root = next(iter(targets))
        cases.append(
            (
                root,
                targets[root],
                prompt,
                dict(
                    project=project,
                    end=epoch - 1,
                    q=" ".join(dict.fromkeys(terms(prompt)))[:120],
                ),
            )
        )
    print(
        "eligible", len(cases), "checkouts", len(set(t[0] for t in cases)), flush=True
    )
    if not cases:
        print("No eligible history. Recall and latency are unavailable.")
        return
    print(
        "largest checkout share",
        Counter(r for r, *_ in cases).most_common(1)[0][1],
        flush=True,
    )
    cases.sort(key=lambda t: t[0])
    results = defaultdict(list)
    fast_ms = []
    prev = None
    for off in range(0, len(cases), 20):
        chunk = cases[off : off + 20]
        rows = baseline("memory", [case[-1] for case in chunk])
        for (root, truth, prompt, req), hits in zip(chunk, rows, strict=True):
            if root != prev:
                idx = Index(c, root)
                prev = root
            prior = []
            for h in hits:
                assert h["epoch"] <= req["end"]
                prior.extend(
                    p
                    for (p,) in c.execute(
                        "select path from memories where root=? and obs=? order by path",
                        (root, h["id"]),
                    )
                )
            prior = list(dict.fromkeys(prior))
            # Strict control: use only paths tracked on an ancestor dated before the prompt.
            try:
                rev = (
                    git(
                        root,
                        "rev-list",
                        "-1",
                        "--before=@" + str(req["end"] // 1000),
                        "HEAD",
                    )
                    .strip()
                    .decode()
                )
            except subprocess.CalledProcessError:
                rev = ""
            if rev:
                snapshot = historical.load(root, rev)
                past = set(snapshot.stamps)
                oldprior = []
                for h in hits:
                    for file, cwd in m.execute(
                        "select f.path,s.cwd from observation_files f join observations o on f.observation_id=o.id left join sdk_sessions s on o.memory_session_id=s.memory_session_id where f.observation_id=? order by f.path",
                        (h["id"],),
                    ):
                        if not os.path.isabs(file) and not cwd:
                            continue
                        rel = os.path.relpath(os.path.join(cwd or "", file), root)
                        if rel in past and rel not in oldprior:
                            oldprior.append(rel)
                for key, pr, expand in [
                    ("memory", oldprior, False),
                    ("symbols", [], False),
                    ("graph", [], True),
                    ("hybrid", oldprior, True),
                ]:
                    paths = (
                        oldprior[:5]
                        if key == "memory"
                        else [p for p, _ in snapshot.rank(prompt, pr, expand)]
                    )
                    sc = score(paths, truth, chr(10).join(paths))
                    results["tracked " + key].append(sc)
                    if truth.intersection(past):
                        results["existing " + key].append(sc)

                past.discard("")
                ranked = path_rank(past, prompt, prior)
                results["past Git paths + memory"].append(
                    score(ranked, truth, chr(10).join(ranked))
                )
                results["past subset memory"].append(
                    score(prior, truth, chr(10).join(prior[:5]))
                )
                results["past Git paths"].append(
                    score(path_rank(past, prompt, []), truth, "")
                )
                if truth.intersection(past):
                    results["past existing hybrid"].append(
                        score(ranked, truth, chr(10).join(ranked))
                    )
                    results["past existing memory"].append(
                        score(prior, truth, chr(10).join(prior[:5]))
                    )
            results["SessionSearch+paths"].append(
                score(
                    prior,
                    truth,
                    "\n".join(str(h["title"]) for h in hits)
                    + "\n"
                    + "\n".join(prior[:5]),
                )
            )
            results["memory paths only"].append(
                score(prior, truth, "\n".join(prior[:5]))
            )
            for name, p, expand in [
                ("lexical", [], False),
                ("graph", [], True),
                ("hybrid", prior, True),
            ]:
                ranked = idx.rank(prompt, p, expand)
                if name == "hybrid":
                    started = time.perf_counter()
                    fast = Index(c, root, query=prompt).rank(prompt, prior)
                    fast_ms.append((time.perf_counter() - started) * 1000)
                    assert ranked == fast, "persistent ranking differs from reference"
                    paths = [a for a, b in ranked]
                    results["hybrid paths only"].append(
                        score(paths, truth, chr(10).join(paths))
                    )
                    results["same titles + hybrid paths"].append(
                        score(
                            paths,
                            truth,
                            chr(10).join(str(h["title"]) for h in hits)
                            + chr(10)
                            + chr(10).join(paths),
                        )
                    )
                results[name].append(
                    score([a for a, b in ranked], truth, compact(ranked))
                )
    print(
        "persistent ms median, p95",
        round(statistics.median(fast_ms), 2),
        round(sorted(fast_ms)[int(len(fast_ms) * 0.95)], 2),
    )
    for name, v in results.items():
        report(name, v)
    print(
        "hybrid gains/losses",
        Counter(
            int(b[1]) - int(a[1])
            for a, b in zip(results["SessionSearch+paths"], results["hybrid"])
        ),
    )


if __name__ == "__main__":
    (code if sys.argv[1] == "code" else replay)(db())
