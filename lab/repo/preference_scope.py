"""Where did earlier corroborating requests come from?

A local historical ablation of the review-only policy. An indexed checkout
labels a session only by its recorded starting directory. Never makes an offer
to a live session, opens a repository file or exports a prompt.
"""

import argparse
import json
from collections import Counter, defaultdict
from contextlib import closing
from dataclasses import dataclass

from paired import wilson
from personal import short_request
from practice import PRACTICES, applicable, requested_work, signals
from preference_eval import WINDOWS, available, reevaluate
from profile_graph import identifier, preference_summary
from scope import recorded_path
from session_cases import CLIENTS, sources, turn_checks
from signals import memory


@dataclass(frozen=True)
class Stream:
    group: str
    indexed: bool
    private: bool
    opening: bool
    turns: tuple


def read_streams(m, scope, cutoff):
    candidates = {}
    seen = set()
    ambiguous = set()
    for sid, uid, raw, project, client, started in m.execute(
        """select id,content_session_id,cwd,project,platform_source,started_at_epoch
           from sdk_sessions where started_at_epoch>1000000000000 and started_at_epoch<?""",
        (cutoff,),
    ):
        if not uid:
            continue
        if uid in seen:
            ambiguous.add(uid)
        seen.add(uid)
        cwd = recorded_path(None, raw)
        if client not in CLIENTS or not cwd or not scope.allowed(cwd, project):
            continue
        candidates[sid] = (uid, cwd, started)
    ids = [sid for sid, (uid, _, _) in candidates.items() if uid not in ambiguous]
    first = {}
    messages = defaultdict(list)
    normalized = defaultdict(set)
    received = {}
    opener, _ = turn_checks(m)
    for sid, pid, at, text, synced, agent, opening in m.execute(
        f"""select session_db_id,id,created_at_epoch,
              case when coalesce(submitted_by_agent_id,'')='' and coalesce(synced_at,0)<?
                   then substr(prompt_text,1,601) end,
              coalesce(synced_at,0),submitted_by_agent_id,{opener}
           from user_prompts where session_db_id in (select value from json_each(?))
           and created_at_epoch<? order by created_at_epoch,id""",
        (cutoff, json.dumps(ids), cutoff),
    ):
        first.setdefault(sid, pid if opening else None)
        if (
            at < candidates[sid][2]
            or agent not in (None, "")
            or not isinstance(text, str)
            or not short_request(text)
        ):
            continue
        request = " ".join(text.casefold().split())
        if not request or request in normalized[sid]:
            continue
        normalized[sid].add(request)
        received[pid] = max(synced, at)
        messages[sid].append((at, pid, request, signals(request)))
    streams = []
    for sid, turns in messages.items():
        cwd = candidates[sid][1]
        project = scope.checkout(cwd)
        group = (
            identifier("project", project) if project else identifier("directory", cwd)
        )
        streams.append(
            Stream(
                group,
                bool(project),
                project in scope.private,
                turns[0][1] == first[sid],
                tuple(turns),
            )
        )
    return sorted(streams, key=lambda s: s.turns[0][:2]), received


def future(turns):
    present = turns[0][3]
    later = defaultdict(set)
    for _, _, _, tags in turns[1:]:
        for label, sign in tags.items():
            if label not in present:
                later[label].add(sign)
    return {k for k, v in later.items() if v == {1}}, {
        k for k, v in later.items() if -1 in v
    }


def policies(prior, stream, received, limit):
    at = stream.turns[0][0]
    ready = [
        s
        for s in prior
        if s.turns[0][0] < at
        and any(max(t, received.get(pid, 0)) < at for t, pid, _, _ in s.turns)
    ]
    recent = ready[-limit:] if limit else []
    same = [s for s in ready if s.group == stream.group]
    for name, rows in (
        ("all", recent),
        ("same", [s for s in recent if s.group == stream.group]),
        (
            "different_indexed",
            [s for s in recent if s.indexed and s.group != stream.group],
        ),
        ("unassigned", [s for s in recent if not s.indexed]),
        ("same_extended", same[-limit:] if limit else []),
    ):
        examples = available([s.turns for s in rows], at, limit, received)
        supported = {
            k for k, v in preference_summary(examples, {}, at).items() if v["supported"]
        }
        yield name, supported
    yield "topic_only", set(PRACTICES)


def evaluate_scope(streams, received, *, opening_only=True, windows=WINDOWS):
    rows = []
    used = set()
    for i, s in enumerate(streams):
        if opening_only and not s.opening:
            continue
        request = s.turns[0][2]
        if request in used:
            continue
        used.add(request)
        good, bad = future(s.turns)
        early = reevaluate(s.turns, set(PRACTICES))
        possible = reevaluate(s.turns, set(PRACTICES), include_last=True)
        scores = {}
        for n in windows:
            scores[n] = {}
            for name, valid in policies(streams[:i], s, received, n):
                offered = early & valid
                scores[n][name] = {
                    "all_exposures": len(possible & valid),
                    "offers": len(offered),
                    "matched": len(offered & good),
                    "contrary": len(offered & bad),
                    "unresolved": len(offered - good - bad),
                    "hits": int(bool(offered & good)),
                }
        rows.append((s, good, scores))
    return rows


def aggregate(rows, windows=WINDOWS):
    groups = Counter(s.group for s, _, _ in rows)
    total = sum(bool(good) for _, good, _ in rows)
    summary = {
        "sessions": len(rows),
        "groups": len(groups),
        "largest": max(groups.values(), default=0),
        "indexed": sum(s.indexed for s, _, _ in rows),
        "private": sum(s.private for s, _, _ in rows),
        "followups": sum(len(s.turns) > 1 for s, _, _ in rows),
        "positive": total,
        "labels": sum(len(good) for _, good, _ in rows),
        "stages": {},
    }
    if not rows:
        return summary
    for n in windows:
        stage = {}
        for name in rows[0][2][n]:
            totals = Counter()
            for _, _, scores in rows:
                totals.update(scores[n][name])
            stage[name] = dict(totals, coverage_95=wilson(totals["hits"], total))
        for name in ("same", "same_extended"):
            both = [(v[n]["all"]["hits"], v[n][name]["hits"]) for _, _, v in rows]
            stage[name]["all_gains"] = both.count((1, 0))
            stage[name]["all_losses"] = both.count((0, 1))
        summary["stages"][n] = stage
    return summary


def delivery(rows):
    """Counterfactual exposure if one fixed preference at a time were confirmed.

    No approval is inferred. Compare the same prompt prefixes, stopping at the
    first request or correction for each label. Last-turn offers are ungraded.
    """
    from context import usable
    from continuity import RESUME, permitted_prompt
    from episodes import anchors

    counts = {"previous": Counter(), "strict": Counter(), "intent": Counter()}
    changes = Counter()
    for stream, positive, _ in rows:
        _, contrary = future(stream.turns)
        blocked = set()
        exposures = {key: set() for key in counts}
        early = {key: set() for key in counts}
        for i, (_, _, text, tags) in enumerate(stream.turns):
            blocked.update(tags)
            if not usable(text) or not permitted_prompt(text) or RESUME.fullmatch(text):
                continue
            focused = bool(anchors(text))
            for label in PRACTICES.keys() - blocked:
                for policy, match in (
                    ("previous", focused and applicable(label, text)),
                    ("strict", requested_work(label, text, focused=False)),
                    ("intent", requested_work(label, text, focused=focused)),
                ):
                    if match:
                        exposures[policy].add(label)
                        if i + 1 < len(stream.turns):
                            early[policy].add(label)
        for policy, labels in early.items():
            counts[policy].update(
                all_exposures=len(exposures[policy]),
                offers=len(labels),
                matched=len(labels & positive),
                contrary=len(labels & contrary),
                unresolved=len(labels - positive - contrary),
                hits=int(bool(labels & positive)),
            )
        old = early["previous"] & positive
        new = early["intent"] & positive
        changes.update(
            gained=int(bool(new) and not old), lost=int(bool(old) and not new)
        )
    total = sum(bool(positive) for _, positive, _ in rows)
    return dict(
        sessions=len(rows),
        positive=total,
        paired=changes,
        **{
            name: dict(stats, coverage_95=wilson(stats["hits"], total))
            for name, stats in counts.items()
        },
    )


def report(streams, received):
    openings = evaluate_scope(streams, received)
    indexed = [r for r in openings if r[0].indexed]
    top = Counter(s.group for s, _, _ in indexed).most_common(1)
    return {
        "indexed_openings": aggregate(indexed),
        "private_openings": aggregate([r for r in indexed if r[0].private], (100,)),
        "other_indexed": aggregate(
            [r for r in indexed if r[0].group != top[0][0]], (100,)
        ),
        "unassigned_openings": aggregate(
            [r for r in openings if not r[0].indexed], (100,)
        ),
        "all_openings": aggregate(openings),
        "hypothetical_preference_delivery": delivery(openings),
        "first_eligible": aggregate(
            evaluate_scope(streams, received, opening_only=False, windows=(100,)),
            (100,),
        ),
    }


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--before-ms", type=int, required=True)
    args = p.parse_args()
    scope = sources()
    with closing(memory()) as m:
        m.execute("begin")
        streams, received = read_streams(m, scope, args.before_ms)
    print(json.dumps(report(streams, received), indent=2))
