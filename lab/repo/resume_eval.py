"""Local diagnostic for starting a fresh session with only a checkout and no pin.

Output is aggregate only. This deliberately does not load today's Git tree,
generate context, reveal paths or treat file references as task completion.
"""

import argparse
import json
from collections import Counter, defaultdict
from contextlib import closing
from dataclasses import dataclass, replace
from pathlib import PurePosixPath

from continuity import RESUME, permitted_prompt
from episodes import MAX_AGE, links, records
from paired import wilson
from personal import short_request
from profile_graph import DAY, identifier
from session_cases import CLIENTS, sources, turn_checks
from signals import locate, memory

WINDOWS = (0, 10, 25, 50, 100)
HOUR = 3_600_000
ORDER = {"edit": 0, "decision": 1, "reference": 2}


@dataclass(frozen=True)
class Thread:
    uid: str
    start: int
    root: str
    group: str
    private: bool
    prompt_at: int = 0
    resume: bool = False


@dataclass(frozen=True)
class Event:
    uid: str
    ref: int
    at: int
    available: int
    files: tuple[tuple[str, str], ...]


def load(m, scope, cutoff):
    sessions = {}
    threads = {}
    duplicates = set()
    seen = set()
    for sid, uid, cwd, project, client, start in m.execute(
        """select id,content_session_id,cwd,project,platform_source,started_at_epoch
           from sdk_sessions where started_at_epoch>1000000000000 and started_at_epoch<?""",
        (cutoff,),
    ):
        if not uid:
            continue
        key = identifier("session", uid)
        if key in seen:
            duplicates.add(key)
        seen.add(key)
        if not cwd or client not in CLIENTS or not scope.allowed(cwd, project):
            continue
        root = locate(cwd, scope.known)
        group = scope.roots.get(root)
        if group:
            sessions[sid] = key
            threads[key] = Thread(key, start, root, group, group in scope.private)
    for key in duplicates:
        threads.pop(key, None)
    clocks = dict(
        m.execute(
            """select id,coalesce(synced_at,0) from observations
               where created_at_epoch<? and coalesce(occurrence_count,1)<=1
               and coalesce(agent_id,'')='' """,
            (cutoff,),
        )
    )
    history = defaultdict(list)
    for row in records(
        m, cutoff, scope.known, scope.safe, selected=set(scope.roots), historical=True
    ):
        root, oid, _, uid, at, *_ = row
        thread = threads.get(uid)
        if not thread or thread.root != root or at <= thread.start or oid not in clocks:
            continue
        available = max(at, clocks[oid])
        if available >= cutoff:
            continue
        fields = links(row, scope.known, scope.safe, distinguish_edits=True)
        if fields:
            history[root].append(
                Event(uid, oid, at, available, tuple(sorted(fields.items())))
            )
    # Only examine the first submission from an eligible thread with a
    # recorded event. Never treat the next prompt as an opening if the first
    # came from a subagent, was filtered, or was still waiting for sync.
    observed = {event.uid for events in history.values() for event in events}
    ids = [sid for sid, key in sessions.items() if key in observed]
    opener, _ = turn_checks(m)
    for sid, stamp, text in m.execute(
        f"""with opening as (
              select id,row_number() over (
                partition by session_db_id order by created_at_epoch,id
              ) as position from user_prompts
              where session_db_id in (select value from json_each(?)) and created_at_epoch<?
            )
            select session_db_id,created_at_epoch,substr(prompt_text,1,601)
            from user_prompts where id in (select id from opening where position=1)
            and {opener} and coalesce(submitted_by_agent_id,'')='' and coalesce(synced_at,0)<?""",
        (json.dumps(ids), cutoff, cutoff),
    ):
        if isinstance(text, str) and short_request(text) and permitted_prompt(text):
            key = sessions[sid]
            threads[key] = replace(
                threads[key], prompt_at=stamp, resume=bool(RESUME.fullmatch(text))
            )
    return threads, history


def suggestions(prior, limit):
    ordered = sorted(prior, key=lambda e: (e.at, e.ref), reverse=True)
    chosen = set()
    edits = set()
    last = last_edit = None
    for event in ordered:
        if event.uid not in chosen and len(chosen) >= limit:
            continue
        chosen.add(event.uid)
        for path, role in sorted(
            event.files, key=lambda item: (ORDER[item[1]], item[0])
        ):
            last = last or path
            if role == "edit":
                last_edit = last_edit or path
            if role in ("edit", "decision"):
                edits.add((event.uid, path))
    votes = Counter(path for _, path in edits)
    leaders = votes.most_common(2)
    recurring = None
    if (
        leaders
        and leaders[0][1] >= 2
        and (len(leaders) < 2 or leaders[0][1] > leaders[1][1])
    ):
        recurring = leaders[0][0]
    return {"recent": last, "last_edit": last_edit, "recurring": recurring}


def replay(threads, history, cutoff):
    """The only target inputs used to rank are the folder and the starting clock."""
    results = []
    for root, events in history.items():
        by_uid = defaultdict(list)
        for event in events:
            by_uid[event.uid].append(event)
        for uid, rows in by_uid.items():
            t = threads[uid]
            if (
                t.root != root
                or t.start + HOUR >= cutoff
                or t.start < cutoff - MAX_AGE + 14 * DAY
            ):
                continue
            hour = [
                r
                for r in rows
                if t.start < r.at < t.start + HOUR and r.available < cutoff
            ]
            if not hour:
                continue
            prior = [
                r
                for r in events
                if r.uid != uid
                and threads[r.uid].root == root
                and threads[r.uid].start < t.start
                and t.start - 14 * DAY < r.at < t.start
                and r.available < t.start
            ]
            guesses = {n: suggestions(prior, n) for n in WINDOWS}
            first = min(r.at for r in hour)
            initial = {p for r in hour if r.at == first for p, _ in r.files}
            directories = {PurePosixPath(path).parent for path in initial} - {
                PurePosixPath(".")
            }
            files = {p for r in hour for p, _ in r.files}
            edited = {p for r in hour for p, role in r.files if role == "edit"}
            prompted = t.start <= t.prompt_at < first
            results.append(
                {
                    "thread": t,
                    "first": frozenset(initial),
                    "prompted": prompted,
                    "resume": prompted and t.resume,
                    "edited": bool(edited),
                    "prior": len({r.uid for r in prior}),
                    "scores": {
                        n: {
                            name: {
                                "offer": int(bool(path)),
                                "first_file": int(path in initial),
                                "first_directory": int(
                                    bool(path)
                                    and PurePosixPath(path).parent in directories
                                ),
                                "first_hour": int(path in files),
                                "edit": int(path in edited),
                            }
                            for name, path in choices.items()
                        }
                        for n, choices in guesses.items()
                    },
                }
            )
    return sorted(results, key=lambda r: (r["thread"].start, r["thread"].uid))


def summarize(rows, windows=WINDOWS):
    groups = Counter(r["thread"].group for r in rows)
    output = {
        "threads": len(rows),
        "projects": len(groups),
        "largest": max(groups.values(), default=0),
        "with_prior": sum(bool(r["prior"]) for r in rows),
        "prompted": sum(r["prompted"] for r in rows),
        "resume": sum(r["resume"] for r in rows),
        "with_edit": sum(r["edited"] for r in rows),
        "private": sum(r["thread"].private for r in rows),
        "stages": {},
    }
    if not rows:
        return output
    for n in windows:
        scores = {}
        for name in rows[0]["scores"][n]:
            totals = Counter()
            for r in rows:
                totals.update(r["scores"][n][name])
            scores[name] = {
                **totals,
                "first_file_at_offer_95": wilson(totals["first_file"], totals["offer"]),
            }
        output["stages"][n] = scores
    return output


def report(rows):
    top = Counter(r["thread"].group for r in rows).most_common(1)
    unique = {}
    for r in rows:
        unique.setdefault((r["thread"].root, r["first"]), r)
    return {
        "all": summarize(rows),
        "short_opening": summarize([r for r in rows if r["prompted"]]),
        "generic_continue": summarize([r for r in rows if r["resume"]], [100]),
        "private": summarize([r for r in rows if r["thread"].private], [100]),
        "unique_first_set": summarize(list(unique.values()), [100]),
        "other_projects": summarize(
            [r for r in rows if top and r["thread"].group != top[0][0]], [100]
        ),
    }


def run(cutoff):
    scope = sources()
    with closing(memory()) as m:
        m.execute("begin")
        threads, history = load(m, scope, cutoff)
    results = replay(threads, history, cutoff)
    return report(results)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--before-ms", required=True, type=int)
    print(json.dumps(run(parser.parse_args().before_ms), indent=2))
