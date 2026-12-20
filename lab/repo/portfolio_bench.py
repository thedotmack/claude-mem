"""Aggregate portfolio coverage and compare identical scoped source subsets."""

from collections import Counter
from contextlib import closing
from pathlib import Path
import fcntl, json, os, random, re, tarfile, tempfile
from bench import baseline, report, score
from gh_index import Snapshot, Bounded, reader, remote_eligible
from portfolio import BASE, PLAN, api_state, reason
from main import exclusions, denied
from gh_index import origins
from indexer import db
from time import perf_counter
from statistics import median
from recall import Index, compact
import gzip, sys


def count(c, root, remote):
    stats = Counter(repos=1)
    idx = (Snapshot if remote else Index)(c, root)
    names = []
    for path, digest, symbols in c.execute(
        "select path,digest,symbols from files left join facts using(digest) where root=? order by path",
        (root,),
    ):
        if not remote_eligible(Path(path)) or not idx.valid(path):
            continue
        stats["files"] += 1
        stats["parsed"] += int(bool(digest))
        for n, line, _ in json.loads(symbols or "[]"):
            stats["symbols"] += 1
            q = n.split(".")[-1]
            if len(q) >= 8 and len(idx.exact[q.lower()]) == 1:
                names.append((q, path, line))
    stats["edges"] = c.execute(
        "select count(*) from edges where root=?", (root,)
    ).fetchone()[0]
    stats["with_files"] = int(bool(stats["files"]))
    stats["with_symbols"] = int(bool(stats["symbols"]))
    for q, p, line in random.Random(42).sample(names, min(5, len(names))):
        rows = idx.rank(q)
        stats["checks"] += 1
        stats["top1"] += int(
            bool(rows and rows[0][0] == p and rows[0][1] and rows[0][1][1] == line)
        )
    return stats


def compare(api, candidates):
    # Select cases independently from plain source at the exact indexed commit.
    cases = []
    results = []
    warm_ms = []
    load_ms = []
    with tempfile.TemporaryDirectory(dir=BASE) as tmp:
        for repo, path in candidates:
            name = repo["full_name"]
            with closing(reader(path)) as c:
                sha = c.execute(
                    "select head from projects where root=?", (name,)
                ).fetchone()[0]
                expected = dict(
                    c.execute("select path,digest from files where digest is not null")
                )
                if not 3 <= len(expected) <= 70 or repo["size"] > 3000:
                    continue
                folder = Path(tmp) / str(int(repo["id"]))
                folder.mkdir()
                labels = []
                with (
                    api.archive(repo, sha) as stream,
                    gzip.GzipFile(fileobj=stream) as gz,
                    tarfile.open(fileobj=Bounded(gz), mode="r|") as tar,
                ):
                    for item in tar:
                        p = item.name.partition("/")[2]
                        if (
                            not item.isfile()
                            or p not in expected
                            or not remote_eligible(Path(p))
                            or item.size > 524288
                        ):
                            continue
                        data = tar.extractfile(item).read()
                        out = folder / p
                        out.parent.mkdir(parents=True, exist_ok=True)
                        out.write_bytes(data)
                        for m in re.finditer(
                            rb"(?m)^(?:export (?:default )?)?(?:async )?(?:def|function|class) ([a-zA-Z_]\w{7,})\b",
                            data,
                        ):
                            labels.append((m[1].decode(), p))
                freq = Counter(q for q, p in labels)
                labels = [(q, p) for q, p in labels if freq[q] == 1]
                if not labels:
                    continue
                t = perf_counter()
                idx = Snapshot(c, name)
                load_ms.append((perf_counter() - t) * 1000)
                for q, p in random.Random(42).sample(labels, min(len(labels), 3)):
                    cases.append(dict(dir=str(folder), q=q, target=p))
                    t = perf_counter()
                    rows = idx.rank(q)
                    warm_ms.append((perf_counter() - t) * 1000)
                    results.append(([p for p, loc in rows], compact(rows)))
                if len(set(r["dir"] for r in cases)) >= 20:
                    break
        print("comparison projects", len(set(r["dir"] for r in cases)), flush=True)
        if not cases:
            return
        old = baseline("portfolio-code", cases)
        print(
            "median ms smart_search, index load, warm rank",
            round(median(r["ms"] for r in old), 2),
            round(median(load_ms), 2),
            round(median(warm_ms), 2),
        )
        for label, items in [
            ("smart_search", [(r["paths"], r["text"]) for r in old]),
            ("indexed", results),
        ]:
            for short in [False, True]:
                report(
                    label + (" paths" if short else " formatted"),
                    [
                        score(
                            paths,
                            {case["target"]},
                            "\n".join(paths[:5]) if short else text,
                        )
                        for case, (paths, text) in zip(cases, items, strict=True)
                    ],
                )


def main():
    api, state, user = api_state()
    cat = api.catalog()
    patterns = exclusions()
    rows = json.loads(PLAN.read_text())
    candidates = []
    scope = set(state["downloads"])
    if not {p.stem for p in BASE.glob("*.sqlite")} <= scope:
        raise ValueError("Out-of-scope snapshot found")
    with closing(db()) as local:
        current = origins(local)
        totals = {"local": Counter(), "remote": Counter()}
        for k, r in rows.items():
            if r["scope"] not in totals:
                continue
            repo = cat[k]
            if (
                repo["full_name"] != r["name"]
                or reason(repo, patterns)
                or repo["owner"]["login"] != user
            ):
                raise ValueError("Review changed scope")
            if r["scope"] == "local":
                roots = [
                    d
                    for d in r["roots"]
                    if d in current.get(r["name"].lower(), [])
                    and not denied(d, patterns)
                ]
                root = max(
                    roots,
                    key=lambda d: (
                        local.execute(
                            "select latest from projects where root=?", (d,)
                        ).fetchone()[0]
                        or 0
                    ),
                )
                stats = count(local, root, False)
            else:
                path = BASE / (k + ".sqlite")
                if k not in scope or not path.exists():
                    continue
                with closing(reader(path)) as c:
                    stats = count(c, r["name"], True)
                if repo["private"]:
                    candidates.append((repo, path))
            stats["private"] = int(repo["private"])
            stats["private_with_files"] = int(repo["private"] and stats["files"] > 0)
            totals[r["scope"]].update(stats)
        print(totals, flush=True)
    compare(api, candidates)


if __name__ == "__main__":
    os.umask(0o077)
    os.environ["PATH"] = (
        str(Path(sys.executable).parent) + os.pathsep + os.environ["PATH"]
    )
    with (BASE / "lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        main()
