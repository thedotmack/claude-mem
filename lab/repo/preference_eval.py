"""Retrospective tests of recurring requests. Scores known future signals, never inferred intent."""

import json
from collections import Counter, defaultdict
from contextlib import closing

from attribution import evaluation
from main import denied, exclusions
from paired import wilson
from personal import SENSITIVE, short_request
from practice import PRACTICES, applicable, signals
from profile_graph import preference_summary
from signals import locate, memory

WINDOWS = (0, 10, 25, 50, 100)
DAY = 86_400_000


def episodes(m, patterns, all_roots, allowed_roots, until=2**62):
    active = {}
    seen = set()
    for sid, uid, project, cwd, client in m.execute("""
        select id,content_session_id,project,cwd,platform_source from sdk_sessions"""):
        if (
            not uid
            or evaluation(project, cwd)
            or SENSITIVE.search(project or "")
            or SENSITIVE.search(cwd or "")
            or denied(project or "", patterns)
            or denied(cwd or "", patterns)
            or client not in ("claude", "codex", "devin", "antigravity-cli", "windsurf")
        ):
            continue
        root = locate(cwd, all_roots)
        if root and root not in allowed_roots:
            continue
        active[sid] = uid
    groups = defaultdict(list)
    for sid, pid, ts, text in m.execute("""
        select session_db_id,id,created_at_epoch,substr(prompt_text,1,601) from user_prompts
        where coalesce(submitted_by_agent_id,'')='' and created_at_epoch>1000000000000
        order by created_at_epoch,id"""):
        if sid not in active or ts >= until or not short_request(text):
            continue
        uid = active[sid]
        normalized = " ".join(text.casefold().split())
        if not normalized or (uid, normalized) in seen:
            continue
        seen.add((uid, normalized))
        groups[uid].append((ts, pid, normalized, signals(normalized)))
    return sorted(groups.values(), key=lambda rows: rows[0][:2])


def available(sessions, at, limit, received=None):
    """Only earlier prompts from different sessions, including partially observed sessions."""
    rows = defaultdict(list)
    if not limit:
        return rows
    received = received or {}
    valid = [
        s
        for s in sessions
        if s[0][0] < at and any(max(t, received.get(pid, 0)) < at for t, pid, _, _ in s)
    ][-limit:]
    for session in valid:
        sid = session[0][1]
        for t, pid, _, signals_in_turn in session:
            if t >= at:
                break
            if received.get(pid, 0) >= at:
                continue
            for label, sign in signals_in_turn.items():
                rows[label].append((sid, t, pid, sign))
    return rows


def reevaluate(rows, history, *, include_last=False):
    """Can a relevant signal be recognized on an earlier turn before it was requested?"""
    issued = set()
    blocked = set()
    # A live policy cannot know which turn is the last. Count additional
    # exposure separately even when there is no way to grade the response.
    for at, _, q, tags in rows if include_last else rows[:-1]:
        blocked.update(tags)
        for label in history - issued - blocked:
            if applicable(label, q):
                issued.add(label)
    return issued


def evaluate(sessions, received=None):
    """One initial eligible request per session. Later requests label that session only."""
    results = {k: Counter() for k in WINDOWS}
    seen = set()
    for i, session in enumerate(sessions):
        at, _, request, initial = session[0]
        if request in seen:
            continue
        seen.add(request)
        later = defaultdict(set)
        for _, _, _, later_signals in session[1:]:
            for label, sign in later_signals.items():
                if label not in initial:
                    later[label].add(sign)
        positive = {k for k, v in later.items() if v == {1}}
        contrary = {k for k, v in later.items() if -1 in v}
        topic_only = reevaluate(session, set(PRACTICES))
        all_topic = reevaluate(session, set(PRACTICES), include_last=True)
        timely = {k for k in PRACTICES if applicable(k, request)}
        for limit in WINDOWS:
            score = results[limit]
            score["sessions"] += 1
            history = available(sessions[:i], at, limit, received)
            supported = {
                k
                for k, v in preference_summary(history, {}, at).items()
                if v["supported"]
            }
            candidate = supported & timely
            score["all_topic_anytime_offers"] += len(all_topic)
            score["all_anytime_offers"] += len(all_topic & supported)
            score["all_opening_offers"] += len(candidate)
            score["opening_without_followup"] += (
                len(candidate) if len(session) < 2 else 0
            )
            score["all_topic_opening_offers"] += len(timely)
            if len(session) < 2:
                continue
            score["topic_opening_with_followup"] += len(timely)
            score["topic_only_candidates"] += len(topic_only)
            score["topic_only_positive"] += len(topic_only & positive)
            score["topic_only_contrary"] += len(topic_only & contrary)
            score["topic_only_unresolved"] += len(topic_only - positive - contrary)
            score["topic_only_sessions"] += bool(topic_only & positive)
            score["followups"] += 1
            score["later_requests"] += len(positive)
            score["later_contrary"] += len(contrary)
            score["covered_if_unfiltered"] += len(supported & positive)
            score["topics_matching_later_requests"] += len(timely & positive)
            delayed = reevaluate(session, supported)
            score["candidate_anytime"] += len(delayed)
            score["later_same_anytime"] += len(delayed & positive)
            score["later_opposite_anytime"] += len(delayed & contrary)
            score["unresolved_anytime"] += len(delayed - positive - contrary)
            score["sessions_with_later_signal"] += bool(positive)
            score["sessions_predicted_anytime"] += bool(delayed & positive)
            score["review_candidates"] += len(candidate)
            score["later_same"] += len(candidate & positive)
            score["later_opposite"] += len(candidate & contrary)
            score["unresolved"] += len(candidate - positive - contrary)
            earlier = [
                s
                for s in sessions[:i]
                if s[-1][0] < at
                and (
                    not received or all(received.get(pid, 0) < at for _, pid, _, _ in s)
                )
            ]
            if len(earlier) >= 100:
                cohort = earlier[-100:][:limit]
                cumulative = available(cohort, at, limit, received)
                valid = {
                    k
                    for k, v in preference_summary(cumulative, {}, at).items()
                    if v["supported"]
                }
                proposed = reevaluate(session, valid)
                score["stable_requests"] += len(positive)
                score["stable_matches"] += len(valid & timely & positive)
                score["stable_reviewed"] += len(proposed)
                score["stable_anytime"] += len(proposed & positive)
                score["stable_contrary"] += len(proposed & contrary)
                score["stable_unknown"] += len(proposed - positive - contrary)
                score["stable_sessions"] += 1
    return {
        str(k): dict(
            v,
            session_coverage_interval=wilson(
                v["sessions_predicted_anytime"], v["sessions_with_later_signal"]
            ),
        )
        for k, v in results.items()
    }


def run(until):
    from personal import HOME, inventory, read

    patterns = exclusions()
    with closing(read(HOME / "map.sqlite")) as c:
        _, groups, blocked, _ = inventory(c, patterns)
        allowed = {r for g in groups.values() for _, _, r in g}
    with closing(memory()) as m:
        m.execute("begin")
        sessions = episodes(m, patterns, allowed | blocked, allowed, until)
        received = dict(
            m.execute(
                "select id,synced_at from user_prompts where synced_at>created_at_epoch"
            )
        )
        print(
            json.dumps(
                {
                    "sessions": len(sessions),
                    "windows": evaluate(sessions),
                    "sync_sensitivity": evaluate(sessions, received),
                }
            )
        )


if __name__ == "__main__":
    import argparse

    p = argparse.ArgumentParser()
    p.add_argument("--before-ms", type=int, default=2**62)
    run(p.parse_args().before_ms)
