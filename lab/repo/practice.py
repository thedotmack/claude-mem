"""Closed vocabulary of user-reviewable suggestions. No free text becomes an instruction."""

import re
from dataclasses import dataclass
from functools import cached_property


@dataclass(frozen=True)
class Practice:
    cues: tuple[tuple[str, str, str], ...]
    opposite: str
    relevant: str
    suggestion: str
    intent: str
    example: str

    @cached_property
    def phrase(self):
        alternatives = "|".join(f"(?P<{key}>{expr})" for key, _, expr in self.cues)
        return rf"\b(?:{alternatives})\b"


PRACTICES = {
    "Local implementation": Practice(
        (
            ("local", "Local work or build", r"locally|local build|local version"),
            ("device", "Work on this device", r"on my (?:mac|machine)"),
        ),
        r"\b(cloud only|remote only|skip (?:the )?local build)\b",
        r"\b(implement|onboarding|prototype|build|install|setup|upgrade|migration)\b",
        "Start with a locally testable version and include a way to verify it.",
        r"\b(implement|create|set up|install|build|migrate|upgrade|prototype)\b",
        "Build a new prototype",
    ),
    "Empirical validation": Practice(
        (
            ("benchmark", "Benchmark", r"benchmarks?|benchmarking"),
            ("experiment", "Run an experiment", r"run (?:the |an? )?experiment"),
            (
                "measure",
                "Measurement or comparison",
                r"measure (?:the|how)|compare against",
            ),
        ),
        r"\b(skip|stop|avoid) (?:the )?(?:tests?|benchmarks?|experiment)\b",
        r"\b(improve|optimi[zs]e|faster|slow|performance|efficiency|recall|latency|compare|regression)\b",
        "Establish a baseline, then report the measured change and the limits of the comparison.",
        r"\b(improve|optimi[sz]e|speed up|reduce|compare|evaluate|diagnose|measure|investigate)\b",
        "Compare query latency",
    ),
    "Visual review": Practice(
        (
            ("capture", "Screenshot", r"screenshots?"),
            ("mockup", "Visualization or mockup", r"visuali[sz](?:e|ations?)|mockups?"),
            (
                "preview",
                "Preview or appearance",
                r"show me (?:a |the )?(?:preview|design)|what (?:it|this) looks like",
            ),
        ),
        r"\b(?:text only|skip (?:the )?(?:screenshots?|preview))\b",
        r"\b(layout|interface|page|viewer|visual|ui|ux|screen|design|dashboard|onboarding)\b",
        "For interface changes, include an inspectable preview and verify narrow screens.",
        r"\b(design|redesign|build|create|implement|fix|modify|adjust|improve|update|change|restyle|add)\b",
        "Adjust the dashboard layout",
    ),
    "Continuing independently": Practice(
        (
            ("proceed", "Go ahead", r"go ahead"),
            (
                "continue_work",
                "Keep going or continue working",
                r"keep going|continue working",
            ),
            (
                "persist",
                "Persistence or fewer interruptions",
                r"without (?:asking|stopping)|persistent mode",
            ),
        ),
        r"\b(ask (?:me )?(?:first|before)|wait for (?:my )?(approval|confirmation)|stop here)\b",
        r"\b(finish|continue|resume|complete|implement)\b",
        "Carry an agreed change through verification. Ask before irreversible actions.",
        r"\b(finish|complete|implement|continue|resume)\s+(?:the|this|that|our|it|with|working|building)\b",
        "Finish the change",
    ),
    "Pull request follow-through": Practice(
        (
            (
                "update",
                "Update or push a pull request",
                r"(?:update|push)\b.{0,38}\b(?:pr|pull request)",
            ),
            (
                "prepare",
                "Prepare or open a pull request",
                r"(?:open|create|submit|prepare|make|raise)\b.{0,38}\b(?:pr|pull request)",
            ),
            ("merge", "Merge a pull request", r"merge\b.{0,38}\b(?:pr|pull request)"),
        ),
        r"\b(?:skip|hold off on) (?:the )?(?:pull request|pr)\b",
        r"\b(commit|branch|merge|ship|land|publish|changelog)\b",
        "Check whether an existing pull request covers the change before proposing another.",
        r"\b(commit|ship|land|publish|push|merge|prepare|create|start|open|cut)\b",
        "Prepare a branch for this change",
    ),
    "Review before changing": Practice(
        (
            (
                "discuss",
                "Discussion or walkthrough",
                r"think through|walk me through|let.s explore",
            ),
            (
                "before",
                "Before implementation",
                r"before (?:we|you) (?:build|implement|change)",
            ),
        ),
        r"\b(skip (?:the )?(?:discussion|review)|just implement)\b",
        r"\b(why|would|should|recommend|approach|alternatives?|explore)\b",
        "For exploratory questions, explain tradeoffs before changing the implementation.",
        r"\b(should|recommend|approach|alternatives?|explore|tradeoffs?)\b",
        "Which approach would work?",
    ),
    "Concise explanations": Practice(
        (
            (
                "short",
                "Brevity or sentence limit",
                r"keep (?:this|it|the answer) (?:short|brief|concise)|in (?:one|two|three) sentences?",
            ),
            ("summary", "Summarize this or it", r"summari[zs]e (?:this|it)"),
            ("tldr", "TLDR", r"tldr|tl;dr"),
        ),
        r"\b(explain in depth|in detail|be comprehensive)\b",
        r"\b(explain|overview|progress|status|update|report)\b",
        "Lead with the conclusion and a short explanation. Offer detail on request.",
        r"\b(explain|overview|progress|status|(?:an?|latest|quick|brief) (?:update|report))\b",
        "What is the status?",
    ),
}
NEGATION = re.compile(
    r"\b(?:don['’]?t|do not|never|without|not|no|avoid|skip|stop|instead of)\b[^.?!;]{0,40}$",
    re.IGNORECASE,
)
# On a subsequent match require a direct veto. Distant negations in another
# clause can refer to unrelated work in a multi-part request.
DIRECT_VETO = re.compile(
    r"\b(?:don['’]?t|do not|never|without|not|no|avoid|skip|stop|instead of)\s+"
    r"(?:(?:run|use|take|make|include|send|show|do)\s+)?(?:(?:the|an?|any|more)\s+)?$",
    re.IGNORECASE,
)
PRIVATE = re.compile(
    r"(?i)<(?:private|system|claude-mem-context)\b|\b(?:bearer |authorization:|password|private key|secret|api.?key|credential|access token)\b|\b(?:gh[pousr]_|sk-|AKIA)\w{8,}|[\w-]{64,}"
)


def signals(text):
    """A negative signal can block an inference, never establish its inverse."""
    if not isinstance(text, str) or not text.strip() or PRIVATE.search(text):
        return {}
    result = {}
    for label, practice in PRACTICES.items():
        matches = re.finditer(practice.phrase, text, re.IGNORECASE)
        match = next(matches, None)
        if (
            re.search(practice.opposite, text, re.IGNORECASE)
            or (match and NEGATION.search(text[: match.start()]))
            or any(DIRECT_VETO.search(text[: m.start()]) for m in matches)
        ):
            result[label] = -1
        elif match:
            result[label] = 1
    return result


def request_basis(label, sign, text, legacy):
    """Record only fixed rule identifiers. A regex can span arbitrary private text."""
    origin = "legacy" if legacy else "main"
    if sign < 0:
        return f"wording/{origin}/contrary"
    spec = PRACTICES[label]
    cues = {
        m.lastgroup
        for m in re.finditer(spec.phrase, text, re.IGNORECASE)
        if not NEGATION.search(text[: m.start()])
    }
    return f"wording/{origin}/" + ",".join(sorted(cues))


def request_detail(label, sign, basis):
    """Decode known rules only. Older graphs have no per-request attribution."""
    parts = (basis or "").split("/")
    if len(parts) != 3 or parts[0] != "wording" or parts[1] not in ("legacy", "main"):
        return None
    if label not in PRACTICES:
        return None
    if sign < 0:
        return [parts[1], []] if parts[2] == "contrary" else None
    names = {key: name for key, name, _ in PRACTICES[label].cues}
    keys = parts[2].split(",")
    if not set(keys) <= names.keys():
        return None
    return [parts[1], [names[key] for key in keys]]


def applicable(label, prompt):
    spec = PRACTICES[label]
    return bool(
        re.search(spec.relevant, prompt, re.IGNORECASE)
        and label not in signals(prompt)
        and not re.search(
            r"\b(?:no|stop|avoid|skip|only|don't|do not|wait|instead|never)\b",
            prompt,
            re.IGNORECASE,
        )
    )


# A prompt without a specific topic needs a clear request for work.
# These rules are for matching a user choice, never to infer consent.
LOOKUP = re.compile(
    r"^\s*(?:where|when|who|did|does|is|are|has|have|which (?:file|branch)|how (?:many|long))\b",
    re.IGNORECASE,
)


def requested_work(label, prompt, *, focused):
    if not applicable(label, prompt) or LOOKUP.search(prompt):
        return False
    if label == "Continuing independently" and re.match(
        r"^\s*(would|should|why|how|what|which)\b", prompt, re.IGNORECASE
    ):
        return False
    # An imperative such as "update the tests" is not asking for a status
    # update. For other focused requests, requiring a second keyword missed
    # valid questions about specific code, especially follow-ups.
    return bool(
        (focused and label != "Concise explanations")
        or re.search(PRACTICES[label].intent, prompt, re.IGNORECASE)
    )
