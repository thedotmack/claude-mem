"""Measured token usage from Claude Code transcripts (plan Phase 1.4).

Claude Code reader copied verbatim from /workspace/weekly-cost-workflow/parse_transcripts.py:7-38
and the Codex reader from :39-57, then extended (plan 1.4) with `cwd`, `cache_write_5m`
(read directly from cache_creation.ephemeral_5m_input_tokens when present, else
cache_write - cache_write_1h as weekly_report.py:94) and `device = "local"`.

Every transcript is streamed line by line; no file is ever read whole.
"""
import datetime as dt
import glob
import json
import os
import platform
import re

from . import snapshot
from .period import PT, session_block

# copied from parse_transcripts.py:16 and :40 (glob patterns); each tool keeps its transcripts under its own
# config folder variable when that is set
CLAUDE_GLOB = os.path.join(glob.escape(os.environ.get("CLAUDE_CONFIG_DIR") or os.path.join("~", ".claude")), "projects", "**", "*.jsonl")
# Codex moves a session's file to archived_sessions/ when the session is archived.
CODEX_GLOB = tuple(os.path.join(glob.escape(os.environ.get("CODEX_HOME") or os.path.join("~", ".codex")), folder, "**", "*.jsonl")
                   for folder in ("sessions", "archived_sessions"))
CODEX_ID_RE = re.compile(r"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$", re.I)
DEVICE = "local"  # the collector only ever sees the machine it runs on


def host_label():
    """platform.node(); never a device UUID from settings."""
    return platform.node()


# copied from parse_transcripts.py:13-14
def ts(x):
    return dt.datetime.fromisoformat(x.replace("Z", "+00:00"))


def _project_dir(f, pattern):
    """Project dir = path segment after `/.claude/projects/` (parse_transcripts.py:20).
    For a non-default glob root (tests) the first segment relative to the root is the same thing."""
    if "/.claude/projects/" in f:
        return f.split("/.claude/projects/")[1].split("/")[0]  # copied from parse_transcripts.py:20
    root = re.sub(r"\[([*?[])\]", r"\1", os.path.expanduser(pattern).split("**")[0])  # undo glob.escape
    return os.path.relpath(f, root).split(os.sep)[0]


def claude_files(s, pattern=CLAUDE_GLOB):
    """The Claude Code transcript files to read: modified at or after `s` (None = all), without claude-mem's own
    observer sessions. Those are the note-taker's work, priced separately from observations, never agent cost
    (src/services/prompt-import/token-usage.ts leaves them out the same way). Their project folder is the
    observer-sessions dir encoded as Claude Code does, or one of its subfolders."""
    observer = re.sub(r"[^a-zA-Z0-9]", "-", os.path.join(snapshot.data_dir(), "observer-sessions"))
    files = []
    for f in glob.glob(os.path.expanduser(pattern), recursive=True):
        proj = _project_dir(f, pattern)
        if proj == observer or proj.startswith(observer + "-"): continue
        if s is None or dt.datetime.fromtimestamp(os.path.getmtime(f), PT) >= s: files.append(f)
    return files


def assistant_key(event, message, path, line_no):
    """Keep streamed replies together without collapsing unrelated anonymous events."""
    pair = (message.get("id"), event.get("requestId"))
    if any(pair): return pair
    uuid = event.get("uuid")
    if isinstance(uuid, str) and uuid: return ("event:" + uuid, None)
    return (f"line:{path}:{line_no}", None)


def usage_tokens(row):
    """All tokens of one usage record. Records of the same reply can differ: an early block has only the start of the
    output count, and a copy in another session can have its counts set to 0. The largest is the completed usage (the
    same rule as claudeCodeUsage in src/services/prompt-import/token-usage.ts)."""
    return row["input"] + row["output"] + row["cache_write_5m"] + row["cache_write_1h"] + row["cache_read"]


def collect_claude(s, e, session=None, pattern=CLAUDE_GLOB):
    """Claude Code assistant lines in [s, e) deduped by assistant_key, keeping each reply's completed usage.

    s/e: aware datetimes (end exclusive), or None when `session` is given (no period filter,
    plan 1.2). Returns (rows, stats)."""
    rows = {}; dropped = 0
    # copied from parse_transcripts.py:16-17 (mtime prefilter); skipped when there is no window
    files = claude_files(s, pattern)
    for f in files:
        proj = _project_dir(f, pattern)
        with open(f, encoding="utf-8", errors="ignore") as fh:
            # copied from parse_transcripts.py:21-38, with the extensions marked (+)
            for line_no, line in enumerate(fh, 1):
                if '"usage"' not in line: continue
                if session is not None and session not in line: continue  # (+) cheap --session prefilter
                try: d = json.loads(line)
                except Exception: continue
                m = d.get("message") or {}
                u = m.get("usage")
                if d.get("type") != "assistant" or not u or not d.get("timestamp"): continue
                sid = d.get("sessionId") or d.get("session_id")
                if session is not None and sid != session: continue  # (+) --session filter
                t = ts(d["timestamp"])
                if s is not None and not (s <= t < e): continue
                key = assistant_key(d, m, f, line_no)
                cc = u.get("cache_creation") or {}
                cache_write = u.get("cache_creation_input_tokens", 0) or 0
                cache_write_1h = cc.get("ephemeral_1h_input_tokens", 0) or 0
                cw5 = cc.get("ephemeral_5m_input_tokens")  # (+) direct when present
                cache_write_5m = cw5 if cw5 is not None else cache_write - cache_write_1h  # (+) fallback, weekly_report.py:94
                row = dict(src="claude-code", file=f, dir=proj, cwd=d.get("cwd"), session=sid,
                    sidechain=bool(d.get("isSidechain")), model=m.get("model"), ts=t.astimezone(PT).isoformat(),
                    input=u.get("input_tokens", 0) or 0, output=u.get("output_tokens", 0) or 0,
                    cache_write=cache_write, cache_write_1h=cache_write_1h, cache_write_5m=cache_write_5m,
                    cache_read=u.get("cache_read_input_tokens", 0) or 0,
                    cost_usd_reported=d.get("costUSD"), device=DEVICE)
                kept = rows.get(key)
                if kept is not None:
                    dropped += 1
                    if usage_tokens(row) <= usage_tokens(kept): continue
                    row["ts"] = kept["ts"]
                rows[key] = row
    return list(rows.values()), dict(files_seen=len(files), dedup_dropped=dropped)


def codex_session_id(path):
    """The Codex session id, which claude-mem stores as content_session_id: the UUID that ends the rollout file
    name (`rollout-<time>-<uuid>.jsonl`, the same id as the file's session_meta). Other names keep the file name."""
    name = os.path.basename(path); m = CODEX_ID_RE.search(name)
    return m.group(1) if m else name


def codex_fork_id(meta):
    """The rollout's own thread id when it starts with history copied from the session it was forked from
    (the same rule as codexForkThreadId in src/services/prompt-import/readers.ts), else None."""
    v = re.fullmatch(r"(\d+)\.(\d+)\.(\d+)", str(meta.get("cli_version")))
    return meta.get("id") if meta.get("forked_from_id") and v and tuple(map(int, v.groups())) >= (0, 154, 0) else None


def codex_files(s, session=None, pattern=CODEX_GLOB):
    """(files to read, compressed files that can't be read): modified at or after `s` (None = all). A session found in
    both folders is read once, from the first. Codex can compress a file to `.jsonl.zst`, which needs a library the
    standard Python doesn't have, so those are only counted."""
    files = {}; compressed = {}
    for root in (pattern,) if isinstance(pattern, str) else pattern:
        for ext, found in (("", files), (".zst", compressed)):
            for f in glob.glob(os.path.expanduser(root) + ext, recursive=True):
                name = os.path.basename(f)[:-len(ext) or None]
                if s is not None and dt.datetime.fromtimestamp(os.path.getmtime(f), PT) < s: continue
                if session is not None and codex_session_id(name) != session: continue  # (+) --session filter
                found.setdefault(name, f)
    return list(files.values()), len(compressed.keys() - files.keys())


def collect_codex(s, e, session=None, pattern=CODEX_GLOB):
    """Codex: token_count events carry a cumulative total_token_usage per session file (parse_transcripts.py:39-57
    took the last one). Each event becomes one row holding the growth since the previous event, so usage before
    the window is subtracted and every day is charged its own tokens; a session that starts before the window
    contributes only its in-window growth. A fork repeats its parent's events with new timestamps; they only set
    the starting count, because the parent's own file already charges them."""
    rows = []; files, compressed = codex_files(s, session, pattern)
    for f in files:
        sid = codex_session_id(f)
        prev = dict(input_tokens=0, cached_input_tokens=0, output_tokens=0); model = None; meta = None; fork = None
        with open(f, encoding="utf-8", errors="ignore") as fh:
            for line in fh:
                try: d = json.loads(line)
                except Exception: continue
                p = d.get("payload") or {}
                if d.get("type") == "turn_context": model = p.get("model", model)
                if d.get("type") == "session_meta" and meta is None: meta = p; fork = codex_fork_id(p)
                # The fork's own settings event ends the copied history.
                if fork and p.get("type") == "thread_settings_applied" and p.get("thread_id") == fork: fork = None
                if p.get("type") == "token_count" and p.get("info"):
                    u = p["info"].get("total_token_usage")
                    # An event without cumulative usage is not a counter reset.
                    if not isinstance(u, dict) or not any(k in u for k in prev): continue
                    t = ts(d["timestamp"])
                    cur = {k: int(u.get(k, 0) or 0) for k in prev}
                    delta = {k: max(cur[k] - prev[k], 0) for k in prev}; prev = cur       # cumulative counter: growth since the last event
                    if fork or not any(delta.values()) or (s is not None and not (s <= t < e)): continue
                    rows.append(dict(src="codex", file=f, dir="codex", cwd=None, session=sid, sidechain=False, model=model,
                        ts=t.astimezone(PT).isoformat(), input=max(delta["input_tokens"] - delta["cached_input_tokens"], 0),
                        output=delta["output_tokens"], cache_write=0, cache_write_1h=0, cache_write_5m=0, cache_read=delta["cached_input_tokens"],
                        cost_usd_reported=None, device=DEVICE))
    return rows, dict(files_seen=len(files), files_compressed=compressed)


def collect(window=None, session=None, claude_glob=CLAUDE_GLOB, codex_glob=CODEX_GLOB, window_block=None):
    """Run both readers. `window` is a period.Window, or None with `session` set.
    Returns the usage.json document: {window, collector, rows}."""
    if window is None and session is None:
        raise ValueError("collect needs a window or a session id")
    s, e = (window.start, window.end) if window is not None else (None, None)
    claude_rows, cstats = collect_claude(s, e, session=session, pattern=claude_glob)
    codex_rows, xstats = collect_codex(s, e, session=session, pattern=codex_glob)
    rows = claude_rows + codex_rows
    if window_block is None:
        window_block = window.block() if window is not None else session_block(session)
    wblock = window_block
    collector = dict(host_label=host_label(), glob=[claude_glob, *([codex_glob] if isinstance(codex_glob, str) else codex_glob)],
                     files_seen=cstats["files_seen"] + xstats["files_seen"],
                     files_seen_by_src={"claude-code": cstats["files_seen"], "codex": xstats["files_seen"]},
                     codex_files_compressed=xstats["files_compressed"],
                     rows=len(rows), dedup_dropped=cstats["dedup_dropped"], window=wblock)
    return dict(window=wblock, collector=collector, rows=rows)
