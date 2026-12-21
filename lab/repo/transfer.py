"""Transfer evidence between explicitly shared checkouts without emitting peer paths."""

import json
import math
from collections import Counter, defaultdict
from pathlib import Path

from knowledge import enrich, hints
from postings import terms

COMMON = {
    "main",
    "index",
    "app",
    "client",
    "server",
    "components",
    "package",
    "swift",
    "tests",
    "test",
    "spec",
    "utils",
    "lib",
    "config",
    "model",
    "view",
    "service",
    "data",
    "types",
    "core",
    "helper",
    "shared",
}


def concepts(path):
    return frozenset(
        t for t in terms(Path(path).stem) if len(t) >= 4 and t not in COMMON
    )


class Portfolio:
    """Each peer casts at most one vote per concept or fingerprint."""

    def __init__(self):
        self.words = defaultdict(set)
        self.blobs = defaultdict(set)

    def add(self, peer, path, digest=None):
        if digest:
            self.blobs[digest].add(peer)
        for word in concepts(path):
            self.words[word].add(peer)

    def evidence(self, path, digest):
        exact = len(self.blobs.get(digest, ()))
        counts = Counter(peer for t in concepts(path) for peer in self.words.get(t, ()))
        return exact, sum(n >= 2 for n in counts.values()), len(counts)


def activity(rows):
    """Weight edits over reads, deduplicating observations within a session."""
    events = Counter()
    for path, session, edited in rows:
        if session:
            events[path, session] = max(events[path, session], 3 if edited else 1)
    scores = Counter()
    for (path, _), weight in events.items():
        scores[path] += weight
    return scores


def observations(m, links):
    for path, absolute, oid in links:
        row = m.execute(
            "select memory_session_id,files_modified from observations where id=?",
            (oid,),
        ).fetchone()
        if row:
            try:
                changed = json.loads(row[1] or "[]")
            except ValueError:
                changed = []
            yield (
                path,
                row[0],
                isinstance(changed, list) and (path in changed or absolute in changed),
            )


def select(idx, query, rows, graph=None, behavior=None):
    """Reorder only validated local matches. Preserve literal symbol hits."""
    ranked = []
    for pos, row in enumerate(rows):
        path, loc = row
        literal = bool(
            loc
            and query.strip().casefold()
            in {loc[0].casefold(), loc[0].rsplit(".", 1)[-1].casefold()}
        )
        score = 1 / (1 + pos)
        if graph:
            digest = idx.c.execute(
                "select digest from files where root=? and path=?", (idx.root, path)
            ).fetchone()[0]
            exact, multi, any_peer = graph.evidence(path, digest)
            score += min(1, exact) + 0.45 * min(1, multi) + 0.12 * min(3, any_peer)
        if behavior:
            score += 0.3 * math.log2(1 + min(15, behavior.get(path, 0)))
        ranked.append((literal, score, -pos, row))
    return [x[-1] for x in sorted(ranked, reverse=True)]


def render(idx, label, query, rows, graph=None, behavior=None):
    order = select(idx, query, rows, graph, behavior)
    return hints(label, enrich(idx.c, idx, query, order, []))


def local_graph(c, roots, idx, rows):
    """Look up only candidate stems and blobs via existing SQLite indexes."""
    graph = Portfolio()
    if not roots:
        return graph
    words = {w for path, _ in rows for w in concepts(path)}
    for word in words:
        for peer, path in c.execute(
            """select f.root,f.path from pathterms t join names n on n.ident=t.ident
            join files f on f.path=n.path where t.term=? and t.weight=4""",
            (word,),
        ):
            if peer in roots and word in concepts(path):
                graph.words[word].add(peer)
    for path, _ in rows:
        for peer, digest in c.execute(
            """select b.root,b.digest from files a join files b on a.digest=b.digest
            where a.root=? and a.path=?""",
            (idx.root, path),
        ):
            if peer in roots:
                graph.blobs[digest].add(peer)
    return graph


def linked_activity(c, m, root, rows):
    links = (
        (path, str(Path(root) / path), oid)
        for path, _ in rows
        for (oid,) in c.execute(
            "select obs from memories where root=? and path=? order by obs desc limit 100",
            (root, path),
        )
    )
    return activity(observations(m, links))


def related(c, root, allowed):
    """Return local evidence for shared code and declared skills, without source."""
    if root not in allowed:
        return []

    def collect(repo):
        files = {}
        skills = set()
        for path, digest in c.execute(
            "select path,digest from files where root=? order by path", (repo,)
        ):
            if digest:
                files.setdefault(digest, path)
            if path.endswith("/SKILL.md"):
                skills.add(Path(path).parent.name)
        return files, skills

    here, skills = collect(root)
    result = []
    for other in sorted(allowed - {root}):
        there, available = collect(other)
        overlap = here.keys() & there.keys()
        common = sorted(skills & available)
        if overlap or common:
            examples = sorted((here[d], there[d]) for d in overlap)[:10]
            result.append(
                {
                    "checkout": other,
                    "matching_blobs": len(overlap),
                    "examples": examples,
                    "shared_skill_folders": common,
                }
            )
    return sorted(
        result, key=lambda x: (-x["matching_blobs"], -len(x["shared_skill_folders"]))
    )
