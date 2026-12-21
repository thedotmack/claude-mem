"""Offline first-turn attribution for the opt-in start receipts.

Read times, identifiers and file associations. No prompt or tool bodies, no
inference, no edits. Future file evidence is a label only, never a model input.
"""

import json
import os
import sqlite3
import time
from collections import defaultdict
from contextlib import closing
from pathlib import Path
from typing import NamedTuple

import handoff_starts as starts
from attribution import evaluation
from scope import denied, eligible, exclusions, recorded_path
from signals import memory

HOUR = 3600000


def stamp(column):
    # All column names passed here are literals in this module.
    return f"(case when {column}<1000000000000 then {column}*1000 else {column} end)"


def first_request(c, sid, captured, until):
    rows = c.execute(
        f"""select prompt_number,{stamp("created_at_epoch")},submitted_by_agent_id
        from user_prompts where session_db_id=? order by 2,id limit 2""",
        (sid,),
    ).fetchall()
    if not rows:
        return
    number, at, agent = rows[0]
    if (
        agent
        or number != 1
        or not at
        or not captured < at < min(until, captured + 24 * HOUR)
    ):
        return
    stop = min(at + HOUR, until)
    if len(rows) == 2:
        if not rows[1][1] or rows[1][0] == number:
            return
        stop = min(stop, rows[1][1])
    # A fully private turn has no user_prompts row. Its anchor can invalidate
    # the apparent opening or end the first turn before the next public row.
    private_number, private_at = c.execute(
        f"""select min(prompt_number),min({stamp("created_at_epoch")})
        from private_prompt_turns where session_db_id=?""",
        (sid,),
    ).fetchone()
    if private_number is not None:
        if private_number <= number or not private_at or private_at <= at:
            return
        stop = min(stop, private_at)
    prior = c.execute(
        f"""select 1 from tool_uses where session_db_id=?
        and {stamp("created_at_epoch")}<? limit 1""",
        (sid, at),
    ).fetchone()
    if not prior and stop > at:
        return number, at, stop


def target_index(plan, raw, patterns):
    path = recorded_path(None, raw)
    if not path or denied(path, patterns):
        return
    p = Path(path)
    if not any(p.is_relative_to(r[0]) for r in plan["paths"][1:]):
        return
    try:
        if p.is_symlink():
            return
        target = starts.root_index(plan, str(p.parent))
    except (ValueError, OSError, RuntimeError):
        return
    if target and eligible(p.relative_to(plan["paths"][target][0])):
        return target


class Destination(NamedTuple):
    index: int
    relative_files: frozenset[str]


def linked_tools(c, sid, workspace, turn, observations):
    """Require every relative association to have an unambiguous working directory."""
    number, begin, end = turn
    when = stamp("t.created_at_epoch")
    seen = set()
    for position, (oid, same_turn) in enumerate(
        c.execute(
            f"""select t.observation_id,
            (s.cwd=? and t.cwd=s.cwd and t.session_db_id=s.id
             and t.content_session_id=s.content_session_id
             and t.memory_session_id=s.memory_session_id
             and t.project=s.project and o.project=s.project
             and coalesce(t.platform_source,'claude')=coalesce(s.platform_source,'claude')
             and coalesce(t.agent_id,'')='' and t.prompt_number=?
             and {when}>? and {when}<?)
            from tool_uses t join observations o on o.id=t.observation_id
            join sdk_sessions s on s.id=?
            where t.observation_id in (select value from json_each(?)) limit 513""",
            (workspace, number, begin, end, sid, json.dumps(sorted(observations))),
        )
    ):
        if position >= 512 or not same_turn:
            return False
        seen.add(oid)
    return seen == observations


def actual_target(c, mid, turn, plan, patterns, workspace_sid=None):
    """A missing, excluded, ambiguous or out-of-scope association is inconclusive."""
    if (
        not mid
        or c.execute(
            "select count(*) from sdk_sessions where memory_session_id=?", (mid,)
        ).fetchone()[0]
        != 1
    ):
        return
    number, begin, end = turn
    when = stamp("o.created_at_epoch")
    result = None
    workspace = plan["paths"][0][0]
    links, files = set(), set()
    for position, (path, project, oid) in enumerate(
        c.execute(
            f"""select f.path,o.project,o.id from observations o
            join observation_files f on f.observation_id=o.id
            where o.memory_session_id=? and o.prompt_number=?
            and coalesce(o.agent_id,'')='' and coalesce(o.occurrence_count,1)=1
            and {when}>? and {when}<? limit 257""",
            (mid, number, begin, end),
        )
    ):
        if position >= 256 or denied(project or "", patterns) or evaluation(project):
            return
        if not isinstance(path, str) or not path:
            return
        relative = not os.path.isabs(path)
        # Keep the absolute-only check unchanged and report relative leads apart.
        if result and relative != bool(links):
            return
        if relative:
            if workspace_sid is None or str(Path(path)) != path:
                return
            path = recorded_path(workspace, path)
        index = target_index(plan, path, patterns)
        if not index or (result and result != index):
            return
        if relative:
            if not Path(path).is_file():
                return
            links.add(oid)
            files.add(str(Path(path).relative_to(plan["paths"][index][0])))
        result = index
    if not result or (
        links and not linked_tools(c, workspace_sid, workspace, turn, links)
    ):
        return
    return Destination(result, frozenset(files))


def corroborated(root, revision, files):
    """For a relative lead, look for a literal regular file in the earlier tree."""
    raw = starts.git(
        root,
        time.monotonic() + 0.22,
        "--literal-pathspecs",
        "ls-tree",
        "-z",
        "--full-tree",
        revision,
        "--",
        *sorted(files),
    )
    if not raw or not raw.endswith(b"\0"):
        return False
    for entry in raw[:-1].split(b"\0"):
        meta, _, path = entry.partition(b"\t")
        if (
            meta.startswith((b"100644 blob ", b"100755 blob "))
            and os.fsdecode(path) in files
        ):
            return True
    return False


def sessions(c, plan, tickets, patterns):
    matches = defaultdict(list)
    if not tickets:
        return matches
    low = min(row[2] for row in tickets.values()) - HOUR
    high = max(row[3] for row in tickets.values()) + 24 * HOUR
    for sid, uid, mid, root, project, client in c.execute(
        """select id,content_session_id,memory_session_id,cwd,project,coalesce(platform_source,'claude')
        from sdk_sessions where (started_at_epoch>=? and started_at_epoch<?)
            or (started_at_epoch>=? and started_at_epoch<?)""",
        (low, high, low / 1000, high / 1000),
    ):
        if client not in starts.CLIENTS or not isinstance(uid, str) or not uid:
            continue
        ticket = starts.key(plan, client, uid)
        if ticket not in tickets:
            continue
        if (
            client != tickets[ticket][0]
            or not root
            or denied(project or "", patterns)
            or evaluation(project, root)
            or c.execute(
                "select count(*) from sdk_sessions where content_session_id=? and coalesce(platform_source,'claude')=?",
                (uid, client),
            ).fetchone()[0]
            != 1
        ):
            continue
        try:
            if starts.root_index(plan, root) == tickets[ticket][1]:
                matches[ticket].append((sid, mid))
        except (ValueError, OSError, RuntimeError):
            continue
    return matches


def inspect(base=starts.BASE):
    plan, version = starts.selection(base)
    patterns = exclusions()
    until = starts.now()
    output = {
        name: {
            "starts": 0,
            "matched_sessions": 0,
            "first_requests": 0,
            "one_target": 0,
            "with_base": 0,
            "relative_one_target": 0,
            "relative_with_base": 0,
        }
        for name in starts.CLIENTS
    }
    with closing(
        sqlite3.connect((base / starts.LEDGER).as_uri() + "?mode=ro", uri=True)
    ) as c:
        tickets = {
            k: (client, idx, beg, cap, json.loads(raw))
            for k, client, idx, beg, cap, raw in c.execute(
                "select id,client,origin,started,captured,revisions from starts limit ?",
                (starts.LIMIT,),
            )
        }
    if not tickets:
        return output
    with closing(memory()) as c:
        c.execute("begin")
        matches = sessions(c, plan, tickets, patterns)
        for ticket, (client, idx, beg, cap, revisions) in tickets.items():
            if cap < beg or not starts.same(plan["paths"][idx]):
                continue
            totals = output[client]
            totals["starts"] += 1
            if len(matches[ticket]) != 1:
                continue
            sid, mid = matches[ticket][0]
            totals["matched_sessions"] += 1
            turn = first_request(c, sid, cap, until)
            if not turn:
                continue
            totals["first_requests"] += 1
            target = actual_target(
                c, mid, turn, plan, patterns, sid if idx == 0 else None
            )
            if not target:
                continue
            prefix = "relative_" if target.relative_files else ""
            totals[prefix + "one_target"] += 1
            oid = revisions[target.index - 1]
            path = plan["paths"][target.index]
            if (
                isinstance(oid, str)
                and starts.OID.fullmatch(oid.encode())
                and starts.same(path)
                and starts.git(path[0], time.monotonic() + 0.22, "cat-file", "-t", oid)
                == b"commit\n"
                and (
                    not target.relative_files
                    or corroborated(path[0], oid, target.relative_files)
                )
                and starts.same(path)
            ):
                totals[prefix + "with_base"] += 1
    if starts.selection(base)[1] != version or exclusions() != patterns:
        raise ValueError("Selection changed during review")
    return output


if __name__ == "__main__":
    try:
        print(json.dumps(inspect(), indent=2))
    except (
        OSError,
        RuntimeError,
        ValueError,
        TypeError,
        KeyError,
        IndexError,
        sqlite3.Error,
    ):
        raise SystemExit(
            "Check the start receipts, selected folders and local history."
        ) from None
