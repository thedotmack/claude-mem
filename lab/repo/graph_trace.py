"""One-shot structural code trace: entry points, BFS blast radius, snippets, staleness, and reviewed decisions.

Level-batched BFS traversal, per-file staleness reporting, and compact Markdown
formatting adapted from Google LLC's SpannerCG (cloudspannerecosystem/spannercg):
  - src/graph/traversal.ts
  - src/context/formatter.ts
  - src/mcp/tools.ts
Licensed under the MIT License (Copyright 2026 Google LLC).
"""

import json
import re
import sqlite3
from collections import deque
from pathlib import Path

from corpus import classify_file, is_generated_file
from indexer import safe
from lessons import (
    DECISION_PRIORITY,
    PRIVATE,
    format_date,
)
from lessons import eligible as eligible_note
from lessons import entries as lesson_entries
from recall import Index
from scope import denied, private_config

MAX_SNIPPET_LINES = 35
MAX_FILE_BYTES = 512 * 1024
SENSITIVE = re.compile(
    r"(?i)(?:^|/)\.(?:env|npmrc|netrc|pypirc|aws|ssh|gnupg|kube)(?:$|[/.])|"
    r"(?:^|/)(?:secrets?|credentials?|id_rsa|id_ed25519)(?:\.|$)"
)


def _safe_visible(root, path, patterns):
    if (
        not isinstance(path, str)
        or not path
        or not path.isprintable()
        or len(path) > 220
        or private_config(Path(path))
        or SENSITIVE.search(path)
        or PRIVATE.search(path)
        or (patterns and denied(Path(root, path), patterns))
    ):
        return False
    return safe(Path(root), Path(path))


def bfs_neighbors(c, root, seeds, *, direction="incoming", max_depth=2, limit=24):
    """Level-batched BFS over the import graph (one SQL query per frontier depth)."""
    visited = set(seeds)
    frontier = list(dict.fromkeys(seeds))
    results = []
    for depth in range(1, max_depth + 1):
        if not frontier or len(results) >= limit:
            break
        placeholders = ",".join("?" for _ in frontier)
        if direction == "incoming":
            sql = (
                f"select distinct target, source from edges "
                f"where root=? and target in ({placeholders}) order by source"
            )
        else:
            sql = (
                f"select distinct source, target from edges "
                f"where root=? and source in ({placeholders}) order by target"
            )
        rows = c.execute(sql, (root, *frontier)).fetchall()
        next_frontier = []
        for via, neighbor in rows:
            if neighbor in visited:
                continue
            visited.add(neighbor)
            next_frontier.append(neighbor)
            results.append({"path": neighbor, "depth": depth, "via": via})
            if len(results) >= limit:
                break
        frontier = next_frontier
    return results


def shortest_import_path(c, root, start, goal, *, max_depth=4):
    """Shortest undirected import chain connecting two files, or [] if unconnected."""
    if start == goal:
        return [start]
    seen = {start}
    queue = deque([[start]])
    while queue:
        chain = queue.popleft()
        if len(chain) > max_depth:
            continue
        cur = chain[-1]
        neighbors = [
            p
            for (p,) in c.execute(
                "select target from edges where root=? and source=? "
                "union select source from edges where root=? and target=?",
                (root, cur, root, cur),
            )
        ]
        for nxt in sorted(neighbors):
            if nxt == goal:
                return [*chain, nxt]
            if nxt not in seen:
                seen.add(nxt)
                queue.append([*chain, nxt])
    return []


def _symbol_span(c, root, path, symbol_name, start_line):
    row = c.execute(
        "select lang, symbols from files left join facts using(digest) where root=? and path=?",
        (root, path),
    ).fetchone()
    if not row:
        return "", start_line, start_line + MAX_SNIPPET_LINES - 1
    lang = row[0] or ""
    for name, s_line, e_line in json.loads(row[1] or "[]"):
        if name == symbol_name and s_line == start_line:
            return lang, s_line, min(e_line, s_line + MAX_SNIPPET_LINES - 1)
    return lang, start_line, start_line + MAX_SNIPPET_LINES - 1


def _read_numbered_snippet(root, path, start_line, end_line):
    target = Path(root) / path
    try:
        st = target.stat()
        if st.st_size > MAX_FILE_BYTES:
            return None
        lines = target.read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return None
    if not lines:
        return None
    lo = max(1, start_line)
    hi = min(len(lines), max(lo, end_line))
    return "\n".join(f"{i:4d} | {lines[i - 1]}" for i in range(lo, hi + 1))


def trace(
    c,
    root,
    query,
    *,
    max_depth=2,
    max_chars=12000,
    include_code=True,
    patterns=(),
):
    """One-shot structural trace combining graph traversal with reviewed checkout decisions."""
    idx = Index(c, root, query=query)
    raw_rows = idx.rank(query, expand=False, include_stale=True)

    entry_points = []
    stale_files = []
    seen_stale = set()
    for path, loc in raw_rows:
        if not _safe_visible(root, path, patterns):
            continue
        is_current = idx.valid(path)
        if not is_current and (Path(root) / path).is_file() and path not in seen_stale:
            stale_files.append(path)
            seen_stale.add(path)
        role, _ = classify_file(path)
        entry_points.append(
            {
                "path": path,
                "symbol": loc[0] if loc else None,
                "line": loc[1] if loc else None,
                "role": role,
                "stale": not is_current,
            }
        )

    # Sort hand-written code ahead of generated/fixture entries.
    entry_points.sort(
        key=lambda e: (1 if e["role"] in ("generated", "fixture") else 0)
    )
    seeds = [e["path"] for e in entry_points[:3]]

    dependents = [
        item
        for item in bfs_neighbors(
            c, root, seeds, direction="incoming", max_depth=max_depth, limit=24
        )
        if _safe_visible(root, item["path"], patterns)
        and not is_generated_file(item["path"])
    ][:12]

    dependencies = [
        item
        for item in bfs_neighbors(
            c, root, seeds, direction="outgoing", max_depth=max_depth, limit=24
        )
        if _safe_visible(root, item["path"], patterns)
        and not is_generated_file(item["path"])
    ][:12]

    # Flag any modified neighbor files too so the caller only re-reads drifted paths.
    for item in (*dependents, *dependencies):
        p = item["path"]
        if not idx.valid(p) and (Path(root) / p).is_file() and p not in seen_stale:
            stale_files.append(p)
            seen_stale.add(p)

    connection = (
        shortest_import_path(c, root, seeds[0], seeds[1]) if len(seeds) >= 2 else []
    )

    # Attach current reviewed checkout decisions for top matched files.
    decisions = []
    for p in seeds:
        try:
            rows = list(lesson_entries(c, root, p))
        except sqlite3.Error:
            rows = []
        for row in rows:
            if row.get("kind") != "decision" or row.get("status") != "current":
                continue
            text = " | ".join(row[k] for k in ("approach", "reason", "evidence"))
            if not eligible_note(text):
                continue
            item = {
                "path": p,
                "rule": text,
                "share": bool(row.get("share")),
                "priority": DECISION_PRIORITY,
            }
            day = format_date(row.get("at"))
            if day:
                item["date"] = day
            decisions.append(item)
            break

    snippets = []
    if include_code:
        budget = max_chars
        for ep in entry_points[:3]:
            if ep["stale"] or budget <= 400:
                continue
            lang, lo, hi = _symbol_span(
                c, root, ep["path"], ep["symbol"], ep["line"] or 1
            )
            body = _read_numbered_snippet(root, ep["path"], lo, hi)
            if not body:
                continue
            if len(body) > budget:
                body = body[: max(200, budget - 20)] + "\n... (truncated)"
            snippets.append(
                {
                    "path": ep["path"],
                    "symbol": ep["symbol"],
                    "language": lang,
                    "start_line": lo,
                    "end_line": hi,
                    "content": body,
                }
            )
            budget -= len(body)

    return {
        "query": query,
        "reviewed_decisions": decisions,
        "stale_files": stale_files,
        "entry_points": entry_points,
        "connection": connection,
        "blast_radius": dependents,
        "dependencies": dependencies,
        "snippets": snippets,
    }


def format_trace_markdown(result):
    """Render a compact, agent-ready Markdown summary."""
    lines = [f"## Code Trace: {result['query']}", ""]
    if result["reviewed_decisions"]:
        lines.append("### Reviewed Checkout Decisions")
        for d in result["reviewed_decisions"]:
            day = f" ({d['date']})" if d.get("date") else ""
            lines.append(f"- **`{d['path']}`{day}:** {d['rule']}")
            lines.append(f"  _{d['priority']}_")
        lines.append("")
    if result["stale_files"]:
        lines.append("### Modified Since Last Index")
        lines.append(
            "Read these drifted files directly from disk; other indexed files below are current:"
        )
        for p in result["stale_files"]:
            lines.append(f"- `{p}`")
        lines.append("")
    if result["entry_points"]:
        lines.append("### Entry Points")
        for ep in result["entry_points"]:
            loc = f":{ep['line']}" if ep.get("line") else ""
            sym = f" — `{ep['symbol']}`" if ep.get("symbol") else ""
            flags = []
            if ep.get("stale"):
                flags.append("drifted")
            if ep.get("role") in ("generated", "fixture"):
                flags.append(ep["role"])
            suffix = f" ({', '.join(flags)})" if flags else ""
            lines.append(f"- `{ep['path']}{loc}`{sym}{suffix}")
        lines.append("")
    if len(result["connection"]) >= 2:
        lines.append("### Import Path")
        lines.append(" -> ".join(f"`{p}`" for p in result["connection"]))
        lines.append("")
    if result["blast_radius"]:
        lines.append("### Blast Radius (Dependents)")
        for item in result["blast_radius"]:
            lines.append(
                f"- depth {item['depth']}: `{item['path']}` (imports `{item['via']}`)"
            )
        lines.append("")
    if result["dependencies"]:
        lines.append("### Dependencies")
        for item in result["dependencies"]:
            lines.append(
                f"- depth {item['depth']}: `{item['path']}` (imported by `{item['via']}`)"
            )
        lines.append("")
    if result["snippets"]:
        lines.append("### Code")
        for s in result["snippets"]:
            title = (
                f"{s['symbol']} (`{s['path']}:{s['start_line']}`)"
                if s["symbol"]
                else f"`{s['path']}:{s['start_line']}`"
            )
            lines.append(f"#### {title}")
            lines.append(f"```{s['language']}")
            lines.append(s["content"])
            lines.append("```")
            lines.append("")
    return "\n".join(lines).rstrip() + "\n"
