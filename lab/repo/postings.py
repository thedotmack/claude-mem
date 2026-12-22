"""Shared word indexes for identical paths and source blobs across worktrees.

Query stem-variant rules adapted from Google LLC's SpannerCG
(cloudspannerecosystem/spannercg, src/search/query-utils.ts, MIT License).
"""

import json
import re
from pathlib import Path

STOP = {
    "all", "and", "are", "but", "can", "this", "that", "for", "from", "your",
    "you", "please", "how", "what", "does", "would", "like", "just", "need",
    "was", "the", "our", "they", "where", "want", "could", "with", "have",
    "into", "will", "work", "about", "here", "make", "now", "there", "some",
    "more", "out", "get", "see", "use", "which", "when", "should", "has",
    "these", "let", "using", "also", "going", "then", "one", "don", "why",
    "know", "not", "look", "find", "change", "code", "file", "files", "ts",
    "js", "src",
}


def terms(text):
    return [
        t
        for t in re.findall(
            "[a-z0-9]{3,}", re.sub("([a-z0-9])([A-Z])", r"\1 \2", text).lower()
        )
        if t not in STOP
    ]


def stem_variants(term):
    """Lightweight suffix stems so queries like caching/eviction/retries match base symbols."""
    t = term.lower()
    variants = set()
    if t.endswith("ing") and len(t) > 5:
        base = t[:-3]
        variants.add(base)
        variants.add(base + "e")
        if len(base) >= 2 and base[-1] == base[-2]:
            variants.add(base[:-1])
    if t.endswith(("tion", "sion")) and len(t) > 5:
        variants.add(t[:-3])
        variants.add(t[:-3] + "e")
    if t.endswith("ment") and len(t) > 6:
        variants.add(t[:-4])
    if t.endswith("ies") and len(t) > 4:
        variants.add(t[:-3] + "y")
    elif t.endswith("ed") and len(t) > 4:
        base = t[:-2]
        variants.add(base)
        variants.add(base + "e")
        if len(base) >= 2 and base[-1] == base[-2]:
            variants.add(base[:-1])
    elif t.endswith("es") and len(t) > 4:
        variants.add(t[:-2])
        variants.add(t[:-1])
    elif t.endswith("s") and not t.endswith("ss") and len(t) > 4:
        variants.add(t[:-1])
    variants.discard(t)
    return sorted(v for v in variants if len(v) >= 3 and v not in STOP)


def add_path(c, path):
    if not c.execute("insert or ignore into names(path) values(?)", (path,)).rowcount:
        return
    weights = {t: 1 for t in terms(path)}
    weights.update({t: 4 for t in terms(Path(path).stem)})
    ident = c.execute("select rowid from names where path=?", (path,)).fetchone()[0]
    c.executemany(
        "insert into pathterms values(?,?,?)",
        ((t, ident, w) for t, w in weights.items()),
    )


def add_symbols(c, digest, syms):
    ident = c.execute("select rowid from facts where digest=?", (digest,)).fetchone()[0]
    values = {}
    for name, line, _ in json.loads(syms):
        short = name.split(".")[-1]
        values["=" + short.lower()] = (name, line)
        for t in terms(short):
            values.setdefault(t, (name, line))
    c.executemany(
        "insert or replace into symterms values(?,?,?,?)",
        ((t, ident, n, l) for t, (n, l) in values.items()),
    )


def rebuild(c):
    with c:
        for (path,) in c.execute("select distinct path from files"):
            add_path(c, path)
        for digest, syms in c.execute("select digest,symbols from facts"):
            add_symbols(c, digest, syms)


def lookup(idx, q):
    c = idx.c
    base_terms = set(terms(q))
    expanded = {v for t in base_terms for v in stem_variants(t)}
    for t in sorted(base_terms | expanded | {"=" + q.strip().lower()}):
        for p, w in c.execute(
            "select path,weight from pathterms join names on names.rowid=pathterms.ident join files using(path) where term=? and root=?",
            (t, idx.root),
        ):
            if p in idx.stamps:
                idx.post[t][p] = w
        for p, name, line in c.execute(
            "select path,name,line from symterms join facts on facts.rowid=symterms.ident join files using(digest) where term=? and root=?",
            (t, idx.root),
        ):
            if p not in idx.stamps:
                continue
            if t.startswith("="):
                idx.exact[t[1:]][p] = (name, line)
            else:
                idx.post[t][p] = max(2, idx.post[t].get(p, 0))
                idx.lines[p, t] = (name, line)


if __name__ == "__main__":
    from indexer import db

    rebuild(db())
