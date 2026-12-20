"""Self-contained, offline snapshot of explicitly selected checkout evidence."""

import json, os, tempfile, time
from pathlib import Path
from knowledge import document
from indexer import HOME
from signals import profile


def snapshot(c, selected):
    projects = []
    for root in sorted(selected, key=lambda r: (str(r) != os.getcwd(), str(r))):
        doc = document(c, root)
        # Integer node IDs keep the full graph compact. No source text in the export.
        files = [
            p
            for (p,) in c.execute(
                "select path from files where root=? order by path", (root,)
            )
        ]
        ids = {path: i for i, path in enumerate(files)}
        doc["paths"] = files
        doc["links"] = [
            [ids[s], ids[t]]
            for s, t in c.execute(
                "select source,target from edges where root=? order by source,target",
                (root,),
            )
            if s in ids and t in ids
        ]
        doc["evidence"] = c.execute(
            "select path,count(distinct event) from experience join files using(root,path,digest) where root=? group by path order by 2 desc,1 limit 24",
            (root,),
        ).fetchall()
        projects.append(doc)
    for i, a in enumerate(projects):
        a["related"] = []
        for j, b in enumerate(projects):
            if i == j:
                continue
            common = sorted(dict(a["imports"]).keys() & dict(b["imports"]).keys())
            if common:
                a["related"].append([j, common])
        a["related"].sort(key=lambda r: -len(r[1]))
    data = dict(
        created=int(time.time()),
        projects=projects,
        developer=profile(c, allowed=set(selected)),
    )
    if not projects:
        raise ValueError("No selected projects have been indexed yet")
    template = Path(__file__).with_name("explorer.html").read_text()
    value = json.dumps(data, ensure_ascii=True, separators=(",", ":")).replace(
        "<", r"\u003c"
    )
    out = HOME / "knowledge.html"
    with tempfile.NamedTemporaryFile(
        mode="w", dir=HOME, delete=False, encoding="utf-8"
    ) as f:
        f.write(template.replace("/*DATA*/", value))
    os.replace(f.name, out)
    return out
