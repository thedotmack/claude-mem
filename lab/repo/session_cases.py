"""Local evidence for observed coding turns. Read only permitted prompt and event columns."""

import json
import os
from collections import Counter
from contextlib import closing
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

from attribution import evaluation, registered
from episodes import SENSITIVE, paths
from main import denied, exclusions
from personal import HOME, inventory, read, short_request
from personal import SENSITIVE as PROFILE
from practice import PRIVATE
from profile_graph import identifier
from scope import eligible, recorded_path
from signals import locate, memory

CLIENTS = {"claude", "codex", "devin", "antigravity-cli", "windsurf"}
KINDS = {"decision", "change", "feature", "bugfix", "refactor", "discovery"}


class Scope:
    """Use the same authorized roots and exclusions as the private report."""

    def __init__(self, c, patterns):
        rows, groups, self.blocked, _ = inventory(c, patterns)
        self.patterns = patterns
        self.safe = lru_cache(maxsize=30000)(self.safe)
        self.checkout = lru_cache(maxsize=30000)(self.checkout)
        self.roots = {r: k for k, g in groups.items() for _, _, r in g}
        self.private = {k for k in groups if rows[k].get("private")}
        # Model consent to specific indexed roots only. A verified worktree
        # alias can identify labels without automatically becoming a share.
        self.shareable = set(self.roots)
        self.roots.update(
            registered(c, self.roots, self.blocked, lambda p: not self.safe(p))
        )
        self.known = set(self.roots) | self.blocked
        self.representative = {k: max(g)[2] for k, g in groups.items() if g}

    def safe(self, s):
        return not (
            denied(s or "", self.patterns)
            or PROFILE.search(s or "")
            or SENSITIVE.search(s or "")
        )

    def checkout(self, cwd):
        if not cwd or not self.safe(cwd) or evaluation("", cwd):
            return None
        return self.roots.get(locate(cwd, self.known))

    def location(self, cwd, name):
        path = recorded_path(cwd, name)
        if not path or len(name) > 640:
            return
        key = self.checkout(path)
        if not key or PRIVATE.search(path):
            return
        r = locate(path, self.known)
        rel = Path(os.path.relpath(path, r))
        if not rel.suffix or not eligible(rel) or len(str(rel)) > 240:
            return
        return key, str(rel)

    def allowed(self, cwd, name):
        return (
            self.safe(cwd)
            and self.safe(name)
            and not evaluation(name, cwd)
            and locate(cwd, self.known) not in self.blocked
        )


@dataclass(frozen=True)
class Turn:
    session: str
    scope: str
    cwd: str
    text: str
    start: int
    target: tuple
    first: bool
    source: str

    @property
    def projects(self):
        return {k for k, path, role in self.target}

    @property
    def files(self):
        return {(k, path) for k, path, role in self.target}

    @property
    def edited(self):
        return {(k, path) for k, path, role in self.target if role == "edit"}


def turn_checks(m):
    """SQL expressions for historical screens, including pre-v77 stores.

    The first visible row can be a follow-up to a fully private request.
    A subsequent private turn ends the window for attributing file activity.
    """
    columns = {row[1] for row in m.execute("pragma table_info(user_prompts)")}
    first = "user_prompts.prompt_number=1" if "prompt_number" in columns else "1"
    if not m.execute("pragma table_info(private_prompt_turns)").fetchone():
        return first, "null"
    when = """(case when p.created_at_epoch<1000000000000
        then p.created_at_epoch*1000 else p.created_at_epoch end)"""
    before = f"""not exists (select 1 from private_prompt_turns p
        where p.session_db_id=user_prompts.session_db_id
        and {when}<=user_prompts.created_at_epoch)"""
    stop = f"""(select min({when}) from private_prompt_turns p
        where p.session_db_id=user_prompts.session_db_id
        and {when}>=user_prompts.created_at_epoch)"""
    return f"({first} and {before})", stop


def cmem_turns(m, scope, cutoff):
    """Ground truth needs the same session, same prompt number, and a later file event before the next prompt."""
    active = {}
    mids = {}
    sessions = {}
    for sid, mid, uid, project, cwd, client in m.execute(
        "select id,memory_session_id,content_session_id,project,cwd,platform_source from sdk_sessions"
    ):
        if (
            not uid
            or not cwd
            or client not in CLIENTS
            or not scope.allowed(cwd, project)
        ):
            continue
        sessions[sid] = (uid, project, cwd)
        if mid:
            mids[mid] = None if mid in mids else sid
    turns = {}
    order = Counter()
    opener, private_stop = turn_checks(m)
    for sid, n, t, text, agent, opening, boundary in m.execute(
        f"""select session_db_id,prompt_number,created_at_epoch,substr(prompt_text,1,601),
        submitted_by_agent_id,{opener},{private_stop} from user_prompts
        where session_db_id in (select value from json_each(?))
        and created_at_epoch<? order by created_at_epoch,id""",
        (json.dumps(list(sessions)), cutoff),
    ):
        if sid not in sessions or not t or t < 10**12:
            continue
        if sid in active:
            previous = turns[active.pop(sid)]
            previous["stop"] = min(previous["stop"], t)
        order[sid] += 1
        if (
            agent not in (None, "")
            or not short_request(text)
            or len(text) < 10
            or not n
        ):
            continue
        if (sid, n) in turns:
            turns[(sid, n)]["skip"] = True
            continue
        active[sid] = (sid, n)
        turns[sid, n] = {
            "q": text,
            "start": t,
            "stop": min(cutoff, boundary) if boundary is not None else cutoff,
            "targets": set(),
            "first": order[sid] == 1 and bool(opening),
        }

    def add(sid, n, t, names, kind, cwd=None):
        item = turns.get((sid, n))
        if not (
            item
            and names
            and t
            and item["start"] < t < min(item["stop"], item["start"] + 3600000)
        ):
            return
        for name in names:
            value = scope.location(cwd or sessions[sid][2], name)
            if value:
                item["targets"].add((*value, kind))

    eligible_ids = {k[0] for k in turns}
    ids = json.dumps([mid for mid, sid in mids.items() if sid in eligible_ids])
    for mid, n, t, rd, ed, kind, project in m.execute(
        """select memory_session_id,prompt_number,created_at_epoch,files_read,files_modified,type,project from observations where memory_session_id in (select value from json_each(?))""",
        (ids,),
    ):
        sid = mids.get(mid)
        if sid and kind in KINDS and scope.safe(project) and not evaluation(project):
            add(sid, n, t, paths(ed), "edit")
            add(sid, n, t, paths(rd), "read")
    # Tool requests are weaker than observed file edits. Record the distinction.
    for sid, n, t, cwd, name, path in m.execute(
        """select session_db_id,prompt_number,created_at_epoch,cwd,tool_name,
        case when json_valid(tool_input) then coalesce(json_extract(tool_input,'$.file_path'),json_extract(tool_input,'$.path')) end
        from tool_uses where session_db_id in (select value from json_each(?)) and tool_name in ('Read','Edit','Write','MultiEdit','read_file')""",
        (json.dumps(list({k[0] for k in turns})),),
    ):
        if scope.allowed(cwd, ""):
            add(sid, n, t, [path], "tool target", cwd)
    result = []
    for (sid, n), item in turns.items():
        uid, project, cwd = sessions[sid]
        if item["targets"] and not item.get("skip"):
            result.append(
                Turn(
                    identifier("session", uid),
                    project,
                    cwd,
                    item["q"],
                    item["start"],
                    tuple(sorted(item["targets"])),
                    item["first"],
                    "memory",
                )
            )
    return result


def codex_turns(scope, cutoff, home):
    """Optional local diagnostic. Use only first user text and later completed read/edit paths.
    Never load command strings, responses, generated prose, or other event types.
    """
    state, history = [home / f for f in ("state_5.sqlite", "thread_history_1.sqlite")]
    if not all(p.is_file() and p.resolve() == p for p in (state, history)):
        return []
    with closing(read(state)) as db:
        sessions = {
            sid: cwd
            for sid, cwd in db.execute(
                "select id,cwd from threads where source='vscode'"
            )
            if cwd and scope.allowed(cwd, "")
        }
    with closing(read(history)) as db:
        db.execute("begin")
        turns = {}
        seen = set()
        for sid, tid, ms, stamp, end, ordinal, raw in db.execute(
            """
           select t.thread_id,t.turn_id,i.created_at_ms,t.started_at,t.completed_at,i.rollout_ordinal,json_extract(i.item_json,'$.content')
           from thread_turns t join thread_items i on t.thread_id=i.thread_id and t.turn_id=i.turn_id and i.item_id=t.first_user_item_id
           where i.item_type='userMessage' and t.status='completed' and t.completed_at*1000<? and t.thread_id in (select value from json_each(?))
           order by t.started_at,t.rollout_ordinal""",
            (cutoff, json.dumps(list(sessions))),
        ):
            if not raw or not stamp or not end:
                continue
            first = sid not in seen
            seen.add(sid)
            parts = json.loads(raw)
            if not isinstance(parts, list) or any(
                u.get("type") != "text" for u in parts
            ):
                continue
            text = " ".join(
                t["text"] for t in parts if isinstance(t.get("text"), str)
            ).strip()
            if not short_request(text) or len(text) < 10:
                continue
            turns[sid, tid] = (
                text,
                min(t for t in (stamp * 1000, ms) if t),
                first,
                ordinal,
                set(),
            )
        for sid, tid, kind, cwd, ordinal, path in db.execute(
            """
          select thread_id,turn_id,item_type,json_extract(item_json,'$.cwd'),rollout_ordinal,json_extract(j.value,'$.path')
          from thread_items as i join json_each(i.item_json,case when item_type='fileChange' then '$.changes' else '$.commandActions' end) as j
          where item_type in ('commandExecution','fileChange') and json_extract(item_json,'$.status')='completed'
          and i.thread_id in (select value from json_each(?)) and
          (item_type='fileChange' or (json_extract(item_json,'$.exitCode')=0 and json_extract(j.value,'$.type')='read'))""",
            (json.dumps(list(sessions)),),
        ):
            turn = turns.get((sid, tid))
            if not turn or ordinal <= turn[3] or not scope.allowed(cwd, ""):
                continue
            pair = scope.location(cwd or sessions[sid], path)
            if pair:
                turn[4].add((*pair, "edit" if kind == "fileChange" else "read"))
        return [
            Turn(
                identifier("session", sid),
                "",
                sessions[sid],
                text,
                start,
                tuple(sorted(paths)),
                first,
                "codex",
            )
            for (sid, tid), (text, start, first, ordinal, paths) in turns.items()
            if paths
        ]


def independent(turns):
    """One earliest labeled prompt per thread and deduplicate repeated instructions."""
    ids = set()
    prompts = set()
    result = []
    for turn in sorted(turns, key=lambda a: (a.start, a.source)):
        text = " ".join(turn.text.casefold().split())
        if text in prompts or turn.session in ids:
            continue
        ids.add(turn.session)
        prompts.add(text)
        result.append(turn)
    return result


def counts(rows, scope):
    return {
        "rows": len(rows),
        "sessions": len({r.session for r in rows}),
        "projects": len(set().union(*(r.projects for r in rows))),
        "private": sum(bool(r.projects & scope.private) for r in rows),
        "single": sum(len(r.projects) == 1 for r in rows),
        "first": sum(r.first for r in rows),
        "same": sum(scope.checkout(r.cwd) in r.projects for r in rows),
        "ambiguous": sum(scope.checkout(r.cwd) is None for r in rows),
        "edits": sum(bool(r.edited) for r in rows),
    }


def sources():
    with closing(read(HOME / "map.sqlite")) as c:
        return Scope(c, exclusions())


if __name__ == "__main__":
    import argparse

    p = argparse.ArgumentParser()
    p.add_argument("--codex", action="store_true")
    p.add_argument("--before-ms", required=True, type=int)
    a = p.parse_args()
    scope = sources()
    with closing(memory()) as m:
        m.execute("begin")
        cases = cmem_turns(m, scope, a.before_ms)
        if a.codex:
            extra = codex_turns(scope, a.before_ms, Path.home() / ".codex")
            print("codex", counts(extra, scope))
            cases.extend(extra)
        print(counts(cases, scope))
        print(counts(independent(cases), scope))
