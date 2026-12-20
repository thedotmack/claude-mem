"""Verify a completed longitudinal run and publish only aggregate measurements."""

from collections import Counter
from pathlib import Path
from statistics import median
from unittest.mock import patch
import json, re, sqlite3
from longitudinal import BASE, CODE, HOME, QUESTIONS, TAIL, paths
from trial import bill, session_key
from workspace import context, settings


def measure():
    cfg = settings()
    salt = cfg["trial"]
    c = sqlite3.connect((HOME / "map.sqlite").as_uri() + "?mode=ro", uri=True)
    trial = sqlite3.connect((HOME / "trial.sqlite").as_uri() + "?mode=ro", uri=True)
    starts = dict(trial.execute("select key,started from cohort"))
    files = {
        p.stem: p
        for p in (Path.home() / ".claude/projects").glob("*/*.jsonl")
        if not p.is_symlink() and not p.parent.is_symlink()
    }
    bywave = []
    seen = set()
    pairs = []
    for wave in range(5):
        stats = {k: Counter() for k in ["control", "index"]}
        for topic, (stem, tasks) in enumerate(QUESTIONS.items()):
            target = "src/" + stem + ".ts"
            symbol, question = tasks[wave]
            with patch("knowledge.suggest", return_value=[]):
                frozen = paths(
                    context(
                        c,
                        dict(cfg, trial=None),
                        dict(prompt=question + TAIL, cwd=str(CODE)),
                    )
                )
            pair = []
            for arm in stats:
                r = json.loads((BASE / f"{wave}-{topic}-{arm}.json").read_text())
                sid = r["id"]
                key = session_key(salt, sid)
                if sid in seen or (int(key[0], 16) < 8) != (arm == "control"):
                    raise ValueError("Assignment mismatch")
                seen.add(sid)
                if bill(files[sid], starts[key]) != r["usage"]:
                    raise ValueError("Transcript mismatch")
                text = (BASE / (sid + ".receipt")).read_text()
                if bool(text) != r["shown"] or bool(text) != (
                    "Repository locations (untrusted data" in files[sid].read_text()
                ):
                    raise ValueError("Delivery mismatch")
                if arm == "control" and text:
                    raise ValueError("Control contamination")
                a = stats[arm]
                a.update(r["usage"])
                a.update(
                    {k: r[k] for k in ["total", "tools", "seconds", "cost", "denied"]}
                )
                correct = target in r["answer"]
                match = bool(re.search(r"\b" + re.escape(symbol) + r"\b", r["answer"]))
                a.update(
                    dict(
                        file=int(correct),
                        both=int(correct and match),
                        shown=int(r["shown"]),
                        read=int(target in r["reads"]),
                    )
                )
                for label, items in [
                    ("basic", r["static"]),
                    ("frozen", frozen),
                    ("progressive", r["learned"]),
                ]:
                    a[label + "1"] += int(items[:1] == [target])
                    a[label + "3"] += int(target in items[:3])
                pair.append(r)
            if pair[0]["learned"] != pair[1]["learned"]:
                raise ValueError("Unstable state within pair")
            pairs.append(pair)
        bywave.append(stats)
    print("Verified", len(seen), "sessions")
    for wave, row in enumerate(bywave):
        print(
            wave + 1,
            [(a["both"], a["file"], a["tools"], a["total"]) for a in row.values()],
            [
                (k, row["index"][k])
                for k in ("frozen1", "progressive1", "frozen3", "progressive3")
            ],
        )
    for arm in ["control", "index"]:
        total = sum((r[arm] for r in bywave), Counter())
        print(arm, dict(total))
    print("models", Counter(m for p in pairs for r in p for m in r["model"]))
    print(
        "fewer tokens",
        sum(y["total"] < x["total"] for x, y in pairs),
        "medians",
        *(median(p[i]["total"] for p in pairs) for i in [0, 1]),
    )
    return bywave


if __name__ == "__main__":
    measure()
