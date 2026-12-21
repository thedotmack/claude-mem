"""Closed vocabulary of user-reviewable suggestions. No free text becomes an instruction."""

import re
from dataclasses import dataclass


@dataclass(frozen=True)
class Practice:
    phrase: str
    opposite: str
    relevant: str
    suggestion: str
    intent: str
    example: str


PRACTICES = {
    "Local implementation": Practice(
        r"\b(locally|local build|local version|on my (?:mac|machine))\b",
        r"\b(cloud only|remote only|skip (?:the )?local build)\b",
        r"\b(implement|onboarding|prototype|build|install|setup|upgrade|migration)\b",
        "Start with a locally testable version and include a way to verify it.",
        r"\b(implement|create|set up|install|build|migrate|upgrade|prototype)\b",
        "Build a new prototype",
    ),
    "Empirical validation": Practice(
        r"\b(benchmarks?|benchmarking|run (?:the |an? )?experiment|measure (?:the|how)|compare against)\b",
        r"\b(skip|stop|avoid) (?:the )?(?:tests?|benchmarks?|experiment)\b",
        r"\b(improve|optimi[zs]e|faster|slow|performance|efficiency|recall|latency|compare|regression)\b",
        "Establish a baseline, then report the measured change and the limits of the comparison.",
        r"\b(improve|optimi[sz]e|speed up|reduce|compare|evaluate|diagnose|measure|investigate)\b",
        "Compare query latency",
    ),
    "Visual review": Practice(
        r"\b(screenshots?|visuali[sz](?:e|ations?)|mockups?|show me (?:a |the )?(?:preview|design)|what (?:it|this) looks like)\b",
        r"\b(?:text only|skip (?:the )?(?:screenshots?|preview))\b",
        r"\b(layout|interface|page|viewer|visual|ui|ux|screen|design|dashboard|onboarding)\b",
        "For interface changes, include an inspectable preview and verify narrow screens.",
        r"\b(design|redesign|build|create|implement|fix|modify|adjust|improve|update|change|restyle|add)\b",
        "Adjust the dashboard layout",
    ),
    "Continuing independently": Practice(
        r"\b(go ahead|keep going|continue working|without (?:asking|stopping)|persistent mode)\b",
        r"\b(ask (?:me )?(?:first|before)|wait for (?:my )?(approval|confirmation)|stop here)\b",
        r"\b(finish|continue|resume|complete|implement)\b",
        "Carry an agreed change through verification. Ask before irreversible actions.",
        r"\b(finish|complete|implement|continue|resume)\s+(?:the|this|that|our|it|with|working|building)\b",
        "Finish the change",
    ),
    "Pull request follow-through": Practice(
        r"\b(?:update|open|create|submit|prepare|push|make|raise|merge)\b.{0,38}\b(?:pr|pull request)\b",
        r"\b(?:skip|hold off on) (?:the )?(?:pull request|pr)\b",
        r"\b(commit|branch|merge|ship|land|publish|changelog)\b",
        "Check whether an existing pull request covers the change before proposing another.",
        r"\b(commit|ship|land|publish|push|merge|prepare|create|start|open|cut)\b",
        "Prepare a branch for this change",
    ),
    "Review before changing": Practice(
        r"\b(think through|before (?:we|you) (?:build|implement|change)|walk me through|let.s explore)\b",
        r"\b(skip (?:the )?(?:discussion|review)|just implement)\b",
        r"\b(why|would|should|recommend|approach|alternatives?|explore)\b",
        "For exploratory questions, explain tradeoffs before changing the implementation.",
        r"\b(should|recommend|approach|alternatives?|explore|tradeoffs?)\b",
        "Which approach would work?",
    ),
    "Concise explanations": Practice(
        r"\b(keep (?:this|it|the answer) (?:short|brief|concise)|summari[zs]e (?:this|it)|in (?:one|two|three) sentences?|tldr|tl;dr)\b",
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
PRIVATE = re.compile(
    r"(?i)<(?:private|system|claude-mem-context)\b|\b(?:bearer |authorization:|password|private key|secret|api.?key|credential|access token)\b|\b(?:gh[pousr]_|sk-|AKIA)\w{8,}|[\w-]{64,}"
)


def signals(text):
    """A negative signal can block an inference, never establish its inverse."""
    if not isinstance(text, str) or not text.strip() or PRIVATE.search(text):
        return {}
    result = {}
    for label, practice in PRACTICES.items():
        match = re.search(practice.phrase, text, re.IGNORECASE)
        if re.search(practice.opposite, text, re.IGNORECASE) or (
            match and NEGATION.search(text[: match.start()])
        ):
            result[label] = -1
        elif match:
            result[label] = 1
    return result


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
