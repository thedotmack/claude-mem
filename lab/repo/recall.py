import json
import math
import time
from collections import Counter, defaultdict
from pathlib import Path

from corpus import derive_project_name_tokens, role_weight
from indexer import safe
from postings import lookup, stem_variants, terms
from scope import denied, exclusions


def current_file(root, path, stamp):
    try:
        if not safe(Path(root), Path(path)):
            return False
        st = (Path(root) / path).stat()
        return stamp.removesuffix(":v2") == f"{st.st_mtime_ns}:{st.st_size}:{st.st_ino}"
    except OSError:
        return False


class Index:
    def __init__(self, c, root, prefix="", query=None):
        self.root = root
        self.exclusions = exclusions()
        self.c = c
        self.post = defaultdict(dict)
        self.lines = {}
        self.exact = defaultdict(dict)
        self.deps = defaultdict(set)
        self.stamps = {}
        self.project_tokens = derive_project_name_tokens(root)
        self.lazy = query is not None
        if query is not None:
            self.stamps = dict(
                c.execute("select path,stamp from files where root=?", (root,))
            )
            lookup(self, query)
            return
        for path, stamp, syms in c.execute(
            "select path,stamp,symbols from files left join facts using(digest) where root=? and path like ?",
            (root, prefix + "%"),
        ):
            self.stamps[path] = stamp
            weights = {t: 1 for t in terms(path)}
            weights.update({t: 4 for t in terms(Path(path).stem)})
            for name, line, _ in json.loads(syms or "[]"):
                short = name.split(".")[-1]
                self.exact[short.lower()][path] = (name, line)
                for t in terms(short):
                    weights[t] = max(2, weights.get(t, 0))
                    self.lines.setdefault((path, t), (name, line))
            for t, w in weights.items():
                self.post[t][path] = w
        for a, b in c.execute("select source,target from edges where root=?", (root,)):
            if a in self.stamps and b in self.stamps:
                self.deps[a].add(b)
                self.deps[b].add(a)

    def valid(self, path):
        return (
            path in self.stamps
            and not (self.exclusions and denied(Path(self.root, path), self.exclusions))
            and current_file(self.root, path, self.stamps[path])
        )

    def rank(self, q, prior=(), expand=True, *, include_stale=False, allowed=None):
        scores = Counter()
        loc = {}
        exact_terms = sorted(set(terms(q)))
        query_weights = {t: 1.0 for t in exact_terms}
        for t in exact_terms:
            for variant in stem_variants(t):
                if variant not in query_weights:
                    query_weights[variant] = 0.75
        for t, q_mult in sorted(query_weights.items()):
            hits = self.post.get(t, {})
            if not hits:
                continue
            proj_mult = 0.25 if t in self.project_tokens else 1.0
            idf = math.log(1 + len(self.stamps) / (1 + len(hits)))
            for path, w in hits.items():
                score = w * idf * q_mult * proj_mult * role_weight(path)
                scores[path] += score
                if score > loc.get(path, (0,))[0] and (path, t) in self.lines:
                    loc[path] = (score, *self.lines[path, t])
        for path, (name, line) in self.exact.get(q.strip().lower(), {}).items():
            # The compact posting is case-folded. A module can define both
            # Session and session, so recover the exact declaration when needed.
            if name.split(".")[-1] != q.strip():
                row = self.c.execute(
                    "select symbols from files join facts using(digest) where root=? and path=?",
                    (self.root, path),
                ).fetchone()
                if row:
                    for candidate, start, _ in json.loads(row[0]):
                        if candidate.split(".")[-1] == q.strip():
                            name, line = candidate, start
                            break
            exact_score = 1000 * role_weight(path)
            scores[path] += exact_score
            loc[path] = (exact_score, name, line)
        if not include_stale:
            for path, _ in sorted(
                scores.items(), key=lambda pair: (-pair[1], pair[0])
            )[:8]:
                if not self.valid(path):
                    del scores[path]
        if expand:
            for path, s in sorted(scores.items(), key=lambda pair: (-pair[1], pair[0]))[
                :8
            ]:
                if self.lazy:
                    self.deps[path] = {
                        p
                        for (p,) in self.c.execute(
                            "select target from edges where root=? and source=? union select source from edges where root=? and target=?",
                            (self.root, path, self.root, path),
                        )
                    }
                for other in self.deps[path]:
                    scores[other] += (
                        s * 0.25 * role_weight(other) / math.sqrt(len(self.deps[path]))
                    )
        if prior:
            top = max(scores.values(), default=1)
            for i, path in enumerate(prior):
                if path in self.stamps:
                    scores[path] += top * 0.8 * role_weight(path) / (1 + i * 0.3)
        rows = []
        for path, _ in sorted(scores.items(), key=lambda pair: (-pair[1], pair[0])):
            # Filter before the result cap so unavailable trace hits do not
            # displace lower-ranked files that can still be inspected.
            if allowed is not None and not allowed(path):
                continue
            if not include_stale and not self.valid(path):
                continue
            rows.append((path, loc[path][1:] if path in loc else None))
            if len(rows) == 5:
                break
        return rows


def compact(rows):
    return "\n".join(p + (f":{loc[1]} {loc[0]}" if loc else "") for p, loc in rows)


def overview(c, root):
    head, latest, hist, checked = c.execute(
        "select head,latest,history,checked from projects where root=?", (root,)
    ).fetchone()
    print(
        root,
        head[:12],
        "last commit",
        time.ctime(latest) if latest else "none",
        "checked",
        time.ctime(checked),
    )
    dirs = Counter()
    langs = Counter()
    writes = []
    entry = []
    declared = []
    parsed = errors = 0
    for path, lang, wr, err in c.execute(
        "select path,lang,writes,errors from files left join facts using(digest) where root=?",
        (root,),
    ):
        dirs[path.split("/")[0]] += 1
        langs[lang] += 1
        if wr:
            parsed += 1
            errors += err
            for fn, line, dest in json.loads(wr):
                writes.append(f"{path}:{line} {fn} → {dest}")
        if path.endswith("/SKILL.md"):
            declared.append(path)
        if Path(path).stem in ("main", "index", "cli", "__main__", "server", "app"):
            entry.append(path)
    print(
        "Files",
        langs.total(),
        "parsed",
        parsed,
        "with parse errors",
        errors,
        "extensions",
        langs.most_common(8),
    )
    print("Layout", dirs.most_common(8), "entry candidates", sorted(entry, key=len)[:8])
    print("Declared skills", declared[:20])
    print(
        "Most imported",
        c.execute(
            "select target,count(*) from edges where root=? group by target order by 2 desc limit 8",
            (root,),
        ).fetchall(),
    )
    print("Possible writes", writes[:10])
    print(
        "Weekly file touches, last 500 non-merge commits",
        list(json.loads(hist).items())[:6],
    )
