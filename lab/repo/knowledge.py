"""Private, checkout-scoped links from earlier work. No prompt bodies are retained."""

import hashlib
import json
import math
import os
import time
from collections import Counter

from postings import terms
from context import PREFIX


def schema(c):
    c.executescript("""
    create table if not exists experience(
      root text,path text,digest text,event text,topic text,source text,
      primary key(root,event,path,topic)) without rowid;
    create index if not exists experience_topics on experience(root,topic);
    create table if not exists architecture(root text primary key,document text);
    create table if not exists lessons(
      id integer primary key,root text,path text,digest text,revision text,kind text,
      approach text,reason text,evidence text,share integer,at integer);
    create index if not exists lesson_path on lessons(root,path,id);
    create table if not exists check_sources(
        root text, session text, stamp text, primary key(root,session)) without rowid;
    create table if not exists session_checks(
      root text,session text,path text,label text,status text,
      primary key(root,path,session,label)) without rowid;
    create table if not exists lesson_checks(
      root text,session text,path text,task text,checks text,primary key(root,session)) without rowid;
    create table if not exists lesson_history(root text primary key,head text,records text);
    create table if not exists decisions(
      id integer primary key,root text,path text,digest text,revision text,
      created integer,reason text,previous integer);
    """)
    cols = {r[1] for r in c.execute("pragma table_info(lessons)")}
    if "at" not in cols:
        c.execute("alter table lessons add column at integer")


def topics(q):
    return {hashlib.sha256(t.encode()).hexdigest() for t in terms(q) if len(t) >= 4}


def learn(c, root, event, q, paths, source="confirmed", *, original_digest=None):
    from context import usable

    if not usable(q):
        return
    words = sorted(topics(q))[:40]
    for path in dict.fromkeys(paths):
        row = c.execute(
            "select digest from files where root=? and path=?", (root, path)
        ).fetchone()
        if not row or not row[0]:
            continue
        c.executemany(
            "insert or ignore into experience values(?,?,?,?,?,?)",
            ((root, path, original_digest or row[0], event, t, source) for t in words),
        )


def suggest(c, root, q, include_memory=True, include_citations=True):
    words = sorted(topics(q))[:40]
    if not words:
        return []
    # Ignore stale blobs and single-token coincidences. Count each session once per path.
    rows = c.execute(
        """select e.path,e.event,count(distinct e.topic) from experience e
    join files f on f.root=e.root and f.path=e.path and f.digest=e.digest
    where e.root=? and (? or e.source!='memory') and (? or e.source!='citation') and e.topic in ("""
        + ",".join("?" for _ in words)
        + """)
    group by e.path,e.event having count(distinct e.topic)>=2""",
        (root, include_memory, include_citations, *words),
    )
    # Require a match within one turn. Use only its strongest score per
    # transcript and path even if the user asked about it repeatedly.
    per_session = Counter()
    for path, event, n in rows:
        session = event.partition(":")[0] if event.startswith("read-") else event
        per_session[path, session] = max(per_session[path, session], n)
    scores = Counter()
    for (path, _), n in per_session.items():
        scores[path] += n * n
    return sorted(scores, key=lambda p: (-scores[p], p))[:3]


def enrich(c, idx, q, rows, learned):
    """Return up to three evidence-backed paths and a matching declaration when available."""
    root = idx.root
    names = dict(rows)
    ranked = list(dict.fromkeys(learned + [p for p, _ in rows]))
    matches = []
    query = set(terms(q))
    for p in ranked:
        if p not in idx.stamps or not idx.valid(p):
            continue
        blob = c.execute(
            "select symbols from files join facts using(digest) where root=? and path=?",
            (root, p),
        ).fetchone()
        symbols = json.loads(blob[0]) if blob else []
        best = None
        weight = 0
        for name, line, _ in symbols:
            words = set(terms(name))
            common = len(words & query)
            score = common / math.sqrt(len(words) or 1)
            if name.lower() == q.strip().lower():
                score += 100
            if score > weight:
                best = (name, line)
                weight = score
        if not best and p not in learned and not query.intersection(terms(p)):
            continue
        matches.append((p, best or names.get(p)))
    matches.sort(
        key=lambda r: not (r[1] and r[1][0].casefold() == q.strip().casefold())
    )
    return matches[:3]


def hints(label, rows):
    prefix = PREFIX
    result = {}
    for p, loc in rows:
        if not p.isprintable():
            continue
        value = [loc[1], loc[0]] if loc and len(loc[0]) <= 90 else None
        new = {**result, p: value}
        text = prefix + json.dumps({label: new}, separators=(",", ":"))
        if len(text) <= 800:
            result = new
    return prefix + json.dumps({label: result}, separators=(",", ":")) if result else ""


def absorb(c, m, selected):
    """Reconcile eligible past edits from local memory without copying the prompts."""
    from context import usable
    from scope import recorded_path
    from signals import locate

    updates = []
    for oid, q, cwd, modified in m.execute("""
        select o.id,u.prompt_text,s.cwd,o.files_modified
        from observations o join sdk_sessions s on s.memory_session_id=o.memory_session_id
        join user_prompts u on u.content_session_id=s.content_session_id and u.prompt_number=o.prompt_number
        where json_valid(o.files_modified) and json_array_length(o.files_modified)>0
        and length(u.prompt_text) between 4 and 2000 and u.created_at_epoch<=o.created_at_epoch"""):
        if not usable(q):
            continue
        for file in json.loads(modified):
            if not isinstance(file, str) or not file:
                continue
            full = recorded_path(cwd, file)
            root = locate(full, selected)
            if root:
                updates.append((root, str(oid), q, os.path.relpath(full, root)))
    reconcile_links(c, selected, updates, "memory")


def reconcile_links(c, selected, updates, source):
    with c:
        existing = {
            (r, e, p): digest
            for r, e, p, digest in c.execute(
                "select distinct root,event,path,digest from experience where source=?",
                (source,),
            )
            if r in selected
        }
        live = {(r, e, p) for r, e, q, p in updates}
        c.executemany(
            "delete from experience where root=? and event=? and path=? and source=?",
            ((r, e, p, source) for r, e, p in existing.keys() - live),
        )
        # Never attach an old event to a new version of a file.
        for root, event, q, path in updates:
            if (root, event, path) not in existing:
                # Older citation rows had a shared transcript id. On the first
                # migration preserve that digest instead of rebinding old reads.
                previous = (
                    existing.get((root, event.partition(":")[0], path))
                    if source == "citation"
                    else None
                )
                learn(c, root, event, q, [path], source, original_digest=previous)


def note(c, root, path, text):
    from context import usable
    from recall import Index

    if not usable(text) or not Index(c, root, query="").valid(path):
        raise ValueError(
            "Choose a current indexed file and a non-private explanation of 1–2000 characters"
        )
    digest, revision = c.execute(
        "select digest,head from files join projects using(root) where root=? and path=?",
        (root, path),
    ).fetchone()
    if not digest:
        raise ValueError("Decisions require a parsed source file")
    with c:
        prev = c.execute(
            "select max(id) from decisions where root=? and path=?", (root, path)
        ).fetchone()[0]
        ident = c.execute(
            "insert into decisions(root,path,digest,revision,created,reason,previous) values(?,?,?,?,?,?,?)",
            (root, path, digest, revision, int(time.time()), text, prev),
        ).lastrowid
        c.execute(
            "delete from experience where root=? and path=? and source='decision'",
            (root, path),
        )
        learn(c, root, "note-" + str(ident), text, [path], "decision")
    return ident


def timeline(c, root):
    return [
        dict(
            id=i,
            path=p,
            revision=rev[:12],
            created=ts,
            reason=why,
            previous=prev,
            status=status,
        )
        for i, p, rev, ts, why, prev, status in c.execute(
            """
        select d.id,d.path,d.revision,d.created,d.reason,d.previous,
        case when exists(select 1 from decisions n where n.previous=d.id) then 'superseded'
        when f.digest is null then 'removed' when f.digest!=d.digest then 'changed' else 'current' end
        from decisions d left join files f on f.root=d.root and f.path=d.path where d.root=? order by d.id desc""",
            (root,),
        )
    ]


def summarize(c, root):
    import re
    from pathlib import Path

    from indexer import safe

    base = Path(root)
    head, latest, history, checked = c.execute(
        "select head,latest,history,checked from projects where root=?", (root,)
    ).fetchone()
    langs = Counter()
    dirs = Counter()
    imports = Counter()
    writes = []
    files = set()
    entries = []
    skills = []
    symbols = 0
    parsed = 0
    for path, lang, declarations, deps, outputs in c.execute(
        "select path,lang,symbols,imports,writes from files left join facts using(digest) where root=? order by path",
        (root,),
    ):
        files.add(path)
        langs[lang or "other"] += 1
        dirs["/".join(path.split("/")[:2]) if "/" in path else "(root)"] += 1
        if Path(path).stem in ("main", "cli", "server", "index", "app", "__main__"):
            entries.append(path)
        if path.endswith("SKILL.md"):
            skills.append(path)
        if not declarations:
            continue
        parsed += 1
        symbols += len(json.loads(declarations))
        for dep in json.loads(deps):
            if not re.fullmatch(r"[@a-zA-Z0-9][\w@./:-]{0,99}", dep):
                continue
            key = (
                dep.split(".")[0]
                if lang == "py"
                else "/".join(dep.split("/")[:2])
                if dep.startswith("@")
                else dep.split("/")[0]
            )
            imports[key] += 1
        for fn, line, dest in json.loads(outputs):
            if dest != "<runtime>" and len(writes) < 60:
                writes.append([path, line, fn, dest])
    purpose = ""
    if "package.json" in files and safe(base, Path("package.json")):
        try:
            with (base / "package.json").open("rb") as f:
                desc = json.loads(f.read(262144)).get("description")
            if isinstance(desc, str):
                purpose = desc.strip()[:360]
        except (ValueError, AttributeError, OSError):
            pass
    hubs = c.execute(
        "select target,count(*) from edges where root=? group by target order by 2 desc,1 limit 18",
        (root,),
    ).fetchall()
    links = c.execute(
        "select source,target from edges where root=? order by source,target", (root,)
    ).fetchall()
    doc = dict(
        name=base.name,
        root=root,
        purpose=purpose,
        head=head[:12],
        latest=latest,
        checked=checked,
        files=len(files),
        parsed=parsed,
        symbols=symbols,
        edges=len(links),
        history=json.loads(history),
        layout=dirs.most_common(15),
        languages=langs.most_common(12),
        imports=imports.most_common(30),
        hubs=hubs,
        entries=sorted(entries, key=lambda p: (p.count("/"), p))[:24],
        skills=skills[:50],
        writes=writes,
        examples={
            hub: [src for src, dst in links if dst == hub][:6] for hub, _ in hubs
        },
    )
    c.execute(
        "insert or replace into architecture values(?,?)", (root, json.dumps(doc))
    )


def document(c, root):
    from signals import profile

    row = c.execute(
        "select document from architecture where root=?", (root,)
    ).fetchone()
    if not row:
        with c:
            summarize(c, root)
        row = c.execute(
            "select document from architecture where root=?", (root,)
        ).fetchone()
    data = json.loads(row[0])
    data["checked"] = c.execute(
        "select checked from projects where root=?", (root,)
    ).fetchone()[0]
    brief = []
    if data["hubs"]:
        hub, total = data["hubs"][0]
        brief.append(
            f"{total} files import {hub} directly. Check those callers when changing its interface."
        )
    if data["history"]:
        week = max(data["history"])
        activity = data["history"][week]
        items = [area for area in activity if area != "#commits"]
        if items:
            brief.append(
                f"The most frequently touched area in {week} was {items[0]} with {activity[items[0]]} file changes."
            )
    if data["writes"]:
        path, line, fn, dest = data["writes"][0]
        brief.append(
            f"At {path} line {line}, {fn} references {dest}. Verify the runtime destination before moving data."
        )
    data.update(
        brief=brief,
        decisions=timeline(c, root),
        profile=profile(c, root),
        learned=c.execute(
            """select count(distinct case when source='citation' and instr(event,':')>0
               then substr(event,1,instr(event,':')-1) else event end)
               from experience e join files f using(root,path,digest) where root=?""",
            (root,),
        ).fetchone()[0],
        memories=c.execute(
            "select count(distinct obs) from memories where root=?", (root,)
        ).fetchone()[0],
    )
    return data
