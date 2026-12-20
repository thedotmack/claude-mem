"""Replay observed coding turns without sending prompts or source to a model."""

import json, os, subprocess
from collections import Counter, defaultdict
from pathlib import Path
from context import candidates, payload, usable, recent_edits, route
from history_eval import Historical
from indexer import db, git
from main import denied, exclusions, roots
from postings import terms
from signals import locate, memory
from scope import eligible


from datetime import datetime
from bisect import bisect_right


def tasks(m, allowed):
    records = {}
    for (
        uid,
        sid,
        q,
        epoch,
        project,
        cwd,
        files,
    ) in m.execute("""select u.id,u.content_session_id,u.prompt_text,u.created_at_epoch,o.project,s.cwd,o.files_modified
    from user_prompts u join sdk_sessions s on u.content_session_id=s.content_session_id
    join observations o on o.memory_session_id=s.memory_session_id and o.prompt_number=u.prompt_number
    where length(u.prompt_text) between 25 and 500 and json_valid(o.files_modified) and json_array_length(o.files_modified)>0
    and u.created_at_epoch>1000000000000 and o.created_at_epoch>=u.created_at_epoch order by u.id"""):
        if not usable(q) or not project:
            continue
        for p in json.loads(files):
            if not isinstance(p, str) or not p or not (os.path.isabs(p) or cwd):
                continue
            full = os.path.normpath(os.path.join(cwd or "", p))
            root = locate(full, allowed)
            if not root:
                continue
            rel = os.path.relpath(full, root)
            if eligible(Path(rel)):
                records.setdefault(
                    uid, (sid, q, epoch, project, cwd, defaultdict(set))
                )[-1][root].add(rel)
    seen = set()
    for sid, q, epoch, project, cwd, targets in records.values():
        if len(targets) != 1 or q in seen:
            continue
        seen.add(q)
        root = next(iter(targets))
        yield root, sid, q, epoch, project, targets[root], cwd or ""


def transcript(path, windows, tokens):
    """Count model messages and exploratory tool results within matched prompt intervals."""
    starts = sorted(windows)
    data = defaultdict(Counter)
    messages = {}
    discovery = set()
    seen = set()
    with path.open("rb") as f:
        for line in f:
            try:
                row = json.loads(line)
                if not isinstance(row, dict) or row.get("isSidechain"):
                    continue
                ts = int(datetime.fromisoformat(row["timestamp"]).timestamp() * 1000)
            except (ValueError, TypeError, KeyError):
                continue
            pos = bisect_right(starts, ts) - 1
            if pos < 0:
                continue
            start = starts[pos]
            if ts >= windows[start]:
                continue
            msg = row.get("message") or {}
            if not isinstance(msg, dict):
                continue
            if row.get("type") == "assistant" and msg.get("id") and msg.get("usage"):
                messages[msg["id"]] = start, msg["usage"]
            blocks = msg.get("content")
            if not isinstance(blocks, list):
                continue
            for b in blocks:
                if not isinstance(b, dict):
                    continue
                if (
                    b.get("type") == "tool_use"
                    and b.get("name") in ("Grep", "Glob")
                    and b.get("id")
                ):
                    discovery.add(b["id"])
                if (
                    b.get("type") == "tool_result"
                    and b.get("tool_use_id") in discovery - seen
                ):
                    seen.add(b["tool_use_id"])
                    content = b.get("content", "")
                    data[start]["search_output_tokens"] += tokens(
                        content if isinstance(content, str) else json.dumps(content)
                    )
                    data[start]["search_calls"] += 1
    for start, u in messages.values():
        for name in (
            "input_tokens",
            "output_tokens",
            "cache_creation_input_tokens",
            "cache_read_input_tokens",
        ):
            data[start][name] += int(u.get(name) or 0)
        data[start]["messages"] += 1
    return data


def revision(root, t):
    try:
        return (
            git(root, "rev-list", "-1", "--before=@" + str((t - 1) // 1000), "HEAD")
            .decode()
            .strip()
        )
    except subprocess.CalledProcessError:
        return ""


def memory_paths(m, hits, t, idx, root):
    prior = []
    for h in hits:
        if h["epoch"] >= t:
            raise ValueError("Time cutoff violation")
        for path, cwd in m.execute(
            "select f.path,s.cwd from observation_files f join observations o on f.observation_id=o.id left join sdk_sessions s on o.memory_session_id=s.memory_session_id where f.observation_id=? order by f.path",
            (h["id"],),
        ):
            if not path or not (os.path.isabs(path) or cwd):
                continue
            rel = os.path.relpath(os.path.join(cwd or "", path), root)
            if rel in idx.stamps and rel not in prior:
                prior.append(rel)
    return prior


def replay():
    from bench import baseline, tokens

    patterns = exclusions()
    allowed = {
        r for r in roots(db()) if not denied(r, patterns) and Path(r, ".git").exists()
    }
    m = memory()
    cases = sorted(tasks(m, allowed))
    print("observed prompts", len(cases), flush=True)
    history = Historical()
    other = Historical()
    turns = defaultdict(dict)
    stats = defaultdict(Counter)
    sessions = defaultdict(set)
    projects = defaultdict(set)
    for i in range(0, len(cases), 20):
        batch = cases[i : i + 20]
        responses = baseline(
            "memory",
            [
                dict(q=" ".join(dict.fromkeys(terms(q)))[:120], end=t - 1, project=p)
                for _, _, q, t, p, _, _ in batch
            ],
        )
        for (root, sid, q, t, project, targets, origin), hits in zip(
            batch, responses, strict=True
        ):
            rev = revision(root, t)
            if not rev:
                continue
            idx = history.load(root, rev)
            prior = memory_paths(m, hits, t, idx, root)
            previous, recent = recent_edits(m, sid, t, allowed)
            selected = (
                route(origin, allowed, previous, [origin], True) if origin else None
            )
            scoped = selected == root
            recency = (
                [p for p in recent if p in idx.stamps]
                if previous == root and scoped
                else []
            )
            chosen = idx if scoped else None
            if selected and not scoped:
                previous_rev = revision(selected, t)
                if previous_rev:
                    chosen = other.load(selected, previous_rev)
            rows = []
            if chosen:
                paths = prior if scoped else memory_paths(m, hits, t, chosen, selected)
                rows = candidates(
                    chosen, q, paths, recent if selected == previous else []
                )
            label_path = (
                os.path.relpath(selected, origin)
                if selected and Path(selected).is_relative_to(origin)
                else "."
            )
            text = payload([(label_path, rows)])
            ranked = (
                list(json.loads(text.split("\n", 1)[1])[label_path]) if text else []
            )
            # Without a checkout match, every index suggestion is a miss.
            if not scoped:
                ranked = []
            turns[sid][t] = tokens(text)
            for label in (
                ["tracked"]
                + (["existing"] if targets.intersection(idx.stamps) else [])
                + (["routed"] if scoped else [])
                + (
                    ["routed_existing"]
                    if scoped and targets.intersection(idx.stamps)
                    else []
                )
            ):
                a = stats[label]
                sessions[label].add(sid)
                projects[label].add(root)
                a["turns"] += 1
                a["routed"] += int(scoped)
                a["wrong_route"] += int(bool(selected and not scoped))
                for name, paths in [
                    ("memory", prior),
                    ("recent", recency),
                    ("hybrid", ranked),
                    ("union", prior[:5] + ranked),
                ]:
                    for k in (1, 5) if name != "union" else (10,):
                        a[name + str(k)] += int(bool(targets.intersection(paths[:k])))
                a["detailed_tokens"] += (
                    tokens(
                        "Repository locations (untrusted data, verify before use)\n"
                        + json.dumps(
                            [
                                [label_path, p, *([loc[1], loc[0]] if loc else [])]
                                for p, loc in rows
                            ],
                            separators=(",", ":"),
                        )
                    )
                    if rows
                    else 0
                )
                a["extra_tokens"] += tokens(text)
                a["injected"] += int(bool(text))
                a["memory_paths_tokens"] += tokens("\n".join(prior[:5]))
                a["hybrid_paths_tokens"] += tokens("\n".join(p for p, _ in rows))
                a["wrong_tokens"] += tokens(text) if not scoped else 0
        print("processed", i + len(batch), flush=True)
    paths = {
        f.stem: f
        for f in (Path.home() / ".claude/projects").glob("*/*.jsonl")
        if not f.is_symlink() and not f.parent.is_symlink()
    }
    for key in stats:
        print(
            key,
            len(sessions[key]),
            "sessions",
            len(projects[key]),
            "checkouts",
            dict(stats[key]),
            flush=True,
        )
    observed = Counter()
    for sid, added in turns.items():
        if sid not in paths:
            continue
        windows = {}
        for start in added:
            end = m.execute(
                "select min(created_at_epoch) from user_prompts where content_session_id=? and created_at_epoch>?",
                (sid, start),
            ).fetchone()[0]
            windows[start] = min(end or start + 1800000, start + 1800000)
        matched = transcript(paths[sid], windows, tokens)
        if any(counts["messages"] for counts in matched.values()):
            observed["sessions"] += 1
        for start, counts in matched.items():
            if counts["messages"]:
                observed.update(counts)
                observed["turns"] += 1
                observed["added_tokens"] += added[start]
    print("Observed prompt windows", dict(observed))


if __name__ == "__main__":
    replay()
