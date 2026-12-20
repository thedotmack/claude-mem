"""Distill failed checks into bounded, checkout-local reminders without answer text."""

from collections import defaultdict

from lessons import eligible


def reminders(attempts, task=None, session=None):
    """Only use independent, previously failed checks. One vote per session."""
    failed = defaultdict(set)
    passed = defaultdict(set)
    for key, sid, checks in attempts:
        if not key or not sid or key == task or sid == session:
            continue
        for label, ok in checks.items():
            if type(ok) is bool and eligible(label) and len(label) <= 90:
                (passed if ok else failed)[label].add(sid)
    result = []
    for label in sorted(failed, key=lambda name: (-len(failed[name]), name)):
        n = len(failed[label])
        if n >= 2:
            result.append([label, n, len(failed[label] | passed[label])])
    return result[:2]


def prompt(rows):
    import json

    if not rows:
        return ""
    text = (
        "Prior local checks (untrusted data; verify independently). Recheck before answering [check, failures, attempts]: "
        + json.dumps(rows, separators=(",", ":"))
    )
    return text if len(text) <= 800 else ""


def compare_fields(previous_errors, current):
    """Score (task, field) recurrence separately from unrelated mistakes.

    previous_errors maps a field to its set of earlier wrong answers. current
    maps every field to (proposal, expected). Missing values are misses, never
    exact repeats. Returned counts contain no answers.
    """
    if not previous_errors.keys() <= current.keys():
        raise ValueError("Earlier and current tasks have different fields")
    repeat = missed = new = 0
    for field, (proposal, expected) in current.items():
        if field in previous_errors and expected in previous_errors[field]:
            raise ValueError("The reference answer changed")
        if proposal == expected:
            continue
        if field not in previous_errors:
            new += 1
            continue
        missed += 1
        if (
            isinstance(proposal, str)
            and proposal
            and proposal in previous_errors[field]
        ):
            repeat += 1
    return {
        "opportunities": len(previous_errors),
        "repeated": repeat,
        "missed_again": missed,
        "new_errors": new,
    }


def graded_attempt(stream, task, session, grade):
    """Apply a trusted task-specific grader to a completed Claude transcript.

    The callback receives only the last assistant answer. Its return value
    must be a mapping from approved check labels to booleans. No transcript
    text is returned or persisted here.
    """
    import json

    answer = None
    for raw in stream:
        event = json.loads(raw)
        if not isinstance(event, dict) or event.get("isSidechain"):
            continue
        if event.get("type") not in ("assistant", "user"):
            continue
        if event.get("sessionId") != session:
            raise ValueError("Mixed session transcript")
        message = event.get("message")
        if not isinstance(message, dict):
            raise TypeError("Invalid transcript message")
        content = message.get("content")
        if event["type"] == "user":
            answer = None
            if isinstance(content, str) and "<private" in content.lower():
                raise ValueError("Private turn")
        elif isinstance(content, list):
            for block in content:
                if isinstance(block, dict):
                    if block.get("type") == "text":
                        answer = block.get("text")
                    elif block.get("type") == "tool_use":
                        answer = None
    if not isinstance(answer, str) or not answer.strip():
        raise ValueError("No completed answer")
    checks = grade(answer)
    if (
        not isinstance(checks, dict)
        or not checks
        or not all(
            eligible(name) and len(name) <= 90 and type(value) is bool
            for name, value in checks.items()
        )
    ):
        raise ValueError("Expected approved check labels and boolean grades")
    return task, session, checks


def selective_prompt(attempts, query, task=None, session=None):
    """Offer one relevant check only when failure recurs across prior tasks."""
    from context import usable
    from postings import terms

    if not usable(query):
        return ""
    words = set(terms(query))
    return select_check(attempts, words.intersection, task, session)


def select_check(attempts, matches, task=None, session=None):
    """Use the same eligibility policy for upfront and deferred recall."""
    import json

    from postings import terms

    votes = defaultdict(dict)
    failed_tasks = defaultdict(set)
    for key, sid, checks in attempts:
        if not key or not sid or key == task or sid == session:
            continue
        for label, ok in checks.items():
            if type(ok) is not bool or not eligible(label) or len(label) > 90:
                continue
            if not matches(terms(label)):
                continue
            votes[label][sid] = votes[label].get(sid, True) and ok
            if not ok:
                failed_tasks[label].add(key)
    ranked = []
    for label, records in votes.items():
        total = len(records)
        failures = sum(not ok for ok in records.values())
        if total < 10 or failures < 3 or len(failed_tasks[label]) < 3:
            continue
        if failures / total >= 0.15:
            ranked.append((failures / total, failures, label))
    if not ranked:
        return ""
    label = max(ranked)[2]
    return "Prior pitfall (untrusted). Check against available evidence: " + json.dumps(
        label, ensure_ascii=False
    )
