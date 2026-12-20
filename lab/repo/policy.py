"""Ranking experiment. All times in milliseconds. Objects stay in process memory."""

from collections import Counter, defaultdict
from pathlib import PurePosixPath
from knowledge import topics
from math import sqrt

WEIGHT = {"read": 1, "cited": 2, "edit": 3, "tested": 4, "resolved": 6}


def region(p, level):
    parts = PurePosixPath(p).parts[:-1]
    if not parts:
        return None
    if level == "directory":
        return "/".join(parts)
    return "/".join(parts[:2])


class Policy:
    def __init__(self):
        self.records = defaultdict(list)

    def observe(self, root, sid, end, q, kinds, blobs):
        self.records[root].append(
            (
                sid,
                end,
                topics(q),
                {p: (blobs[p], WEIGHT[k]) for p, k in kinds.items() if p in blobs},
            )
        )

    def predict(
        self,
        root,
        sid,
        start,
        q,
        blobs,
        static,
        stable=True,
        weighted=True,
        cross=False,
    ):
        query = topics(q)
        scores = Counter()
        for session, end, words, events in self.records[root]:
            if end >= start or (cross and session == sid):
                continue
            common = len(query & words)
            if common < 2:
                continue
            relevance = (
                common**2
                / sqrt(len(words) * len(query))
                / (1 + (start - end) / 1_209_600_000)
            )
            for p, (blob, w) in events.items():
                if p not in blobs:
                    continue
                same = blobs[p] == blob
                if not same and not stable:
                    continue
                scores[p] += (
                    relevance
                    * (w if weighted else 1)
                    * (1 if same else 0.35)
                    / sqrt(len(events))
                )
        ranked = sorted(scores, key=lambda p: (-scores[p], p))
        # Preserve the static first choice. Reserve at most one slot for prior work.
        extra = next((p for p in ranked if p not in static[:2]), None)
        files = static[:2] + ([extra] if extra else static[2:3])

        def best(level):
            votes = Counter()
            for p in scores:
                r = region(p, level)
                if r:
                    votes[r] += scores[p]
            for i, p in enumerate(static):
                r = region(p, level)
                if r:
                    votes[r] += 1 / (i + 1)
            return min(votes, key=lambda p: (-votes[p], p), default=None)

        return files, best("directory"), best("subsystem")
