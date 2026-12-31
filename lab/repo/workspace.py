"""Opt-in local workspace enrollment, indexing, and bounded prompt-time recall."""

import argparse
import fcntl
import json
import os
import re
import signal
import subprocess
import sys
import tempfile
import time
from contextlib import closing
from pathlib import Path

from context import candidates, checkout_for, payload, usable, valid_query
from corpus import census_repo
from graph_trace import format_trace_markdown
from graph_trace import trace as run_trace
from indexer import HOME, db, scan
from lessons import DECISION_PRIORITY, format_date
from lessons import eligible as eligible_note
from lessons import entries as lesson_entries
from lessons import record as record_lesson
from main import forget, roots, watch
from recall import Index
from scope import denied, discover, exclusions, priority_allowed, recall_paused

RUN = Path(__file__).resolve().with_name("run")


def config_path():
    return HOME / "workspace.json"


def pid_path():
    return HOME / "watch.pid"


def settings():
    path = config_path()
    try:
        st = path.lstat()
        if (
            not path.is_file()
            or path.is_symlink()
            or st.st_uid != os.getuid()
            or st.st_mode & 0o077
            or st.st_size > 65536
        ):
            return {}
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def save_settings(cfg):
    os.umask(0o077)
    HOME.mkdir(parents=True, exist_ok=True, mode=0o700)
    target = config_path()
    if target.is_symlink():
        raise ValueError("Refusing to overwrite symlinked workspace configuration")
    with tempfile.NamedTemporaryFile(
        mode="w", encoding="utf-8", dir=HOME, prefix="workspace.", delete=False
    ) as tmp:
        os.fchmod(tmp.fileno(), 0o600)
        json.dump(cfg, tmp, indent=2)
        tmp.write("\n")
        tmp.flush()
        os.fsync(tmp.fileno())
        temp_name = Path(tmp.name)
    try:
        os.replace(temp_name, target)
    finally:
        temp_name.unlink(missing_ok=True)


def watch_lock_held():
    lock_file = HOME / "watch.lock"
    if not lock_file.is_file() or lock_file.is_symlink():
        return False
    try:
        with lock_file.open("r+") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            fcntl.flock(lock, fcntl.LOCK_UN)
            return False
    except BlockingIOError:
        return True
    except OSError:
        return False


def is_watcher_process(pid):
    """Confirm pid belongs to this repo-index watcher before signaling it."""
    if not isinstance(pid, int) or pid <= 1:
        return False
    proc_cmd = Path(f"/proc/{pid}/cmdline")
    if proc_cmd.is_file():
        try:
            argv = [
                part
                for part in proc_cmd.read_bytes().decode(errors="replace").split("\x00")
                if part
            ]
            return "repo-index" in argv and "watch" in argv
        except OSError:
            return False
    try:
        out = subprocess.check_output(
            ["ps", "-o", "command=", "-p", str(pid)],
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=2,
        ).strip()
    except (OSError, subprocess.SubprocessError):
        return False
    tokens = out.split()
    return "repo-index" in tokens and "watch" in tokens


def watcher_pid():
    path = pid_path()
    if not watch_lock_held():
        path.unlink(missing_ok=True)
        return None
    try:
        st = path.lstat()
        if path.is_symlink() or st.st_uid != os.getuid() or st.st_mode & 0o077:
            return None
        pid = int(path.read_text().strip())
        if pid <= 1 or not is_watcher_process(pid):
            return None
        os.kill(pid, 0)
        return pid
    except (OSError, ValueError):
        return None


def stop_watcher(wait_seconds=2.0):
    pid = watcher_pid()
    if pid:
        try:
            os.kill(pid, signal.SIGTERM)
        except OSError:
            pass
        deadline = time.monotonic() + wait_seconds
        while watch_lock_held() and time.monotonic() < deadline:
            time.sleep(0.05)
    if not watch_lock_held():
        pid_path().unlink(missing_ok=True)


def launch_watcher():
    if watcher_pid():
        return
    env = {**os.environ, "CMEM_REPO_HOME": str(HOME)}
    subprocess.Popen(
        [str(RUN), "repo-index", "watch"],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        start_new_session=True,
        env=env,
    )


def enrolled_roots(c, cfg, patterns):
    folders = [Path(f).resolve() for f in cfg.get("folders", []) if isinstance(f, str)]
    allowed = set()
    for r in roots(c):
        p = Path(r)
        if denied(p, patterns):
            continue
        if any(p.is_relative_to(folder) for folder in folders):
            allowed.add(r)
    return allowed


def sync_workspace(cfg):
    HOME.mkdir(parents=True, exist_ok=True, mode=0o700)
    folders = [Path(f).resolve() for f in cfg.get("folders", []) if isinstance(f, str)]
    patterns = exclusions()
    scanned = 0
    errors = 0
    with (HOME / "workspace.lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        with closing(db()) as c:
            for existing in list(roots(c)):
                p = Path(existing)
                if (
                    denied(p, patterns)
                    or not p.is_dir()
                    or not any(p.is_relative_to(f) for f in folders)
                ):
                    forget(c, existing)
            targets = []
            seen = set()
            priority = next(
                (
                    d
                    for d in (Path.cwd().resolve(), *Path.cwd().resolve().parents)
                    if (d / ".git").exists()
                ),
                None,
            )
            if (
                priority
                and priority_allowed(priority, folders)
                and not denied(priority, patterns)
            ):
                targets.append(priority)
                seen.add(priority)
            for candidate in discover(
                folders, deny=lambda d: denied(d, patterns) if patterns else False
            ):
                if candidate not in seen:
                    targets.append(candidate)
                    seen.add(candidate)
            for repo in targets:
                if denied(repo, patterns):
                    continue
                try:
                    scan(c, repo, fingerprints=True)
                    scanned += 1
                except (OSError, subprocess.SubprocessError, ValueError):
                    errors += 1
    return scanned, errors


def current_shared_decision(c, root, matches, idx):
    """Return the top matched file's current shared reviewed decision, or None."""
    for path, _ in matches:
        if not idx.valid(path):
            continue
        for row in lesson_entries(c, root, path):
            if (
                row.get("kind") != "decision"
                or row.get("status") != "current"
                or not row.get("share")
            ):
                continue
            rule = " | ".join(row[k] for k in ("approach", "reason", "evidence"))
            if not eligible_note(rule):
                continue
            item = {
                "path": path,
                "rule": rule,
                "priority": DECISION_PRIORITY,
            }
            day = format_date(row.get("at"))
            if day:
                item["date"] = day
            return item
    return None


def build_packet(request, *, require_opt_in=True):
    cfg = settings()
    if not cfg or not cfg.get("folders"):
        return ""
    if require_opt_in and (not cfg.get("recall") or recall_paused()):
        return ""
    prompt = request.get("prompt", "")
    cwd = request.get("cwd", "")
    if not cwd or not usable(prompt):
        return ""
    patterns = exclusions()
    if denied(cwd, patterns):
        return ""
    with closing(db()) as c:
        allowed = enrolled_roots(c, cfg, patterns)
        root = checkout_for(cwd, allowed)
        if not root or denied(root, patterns):
            return ""
        idx = Index(c, root, query=prompt)
        matches = candidates(idx, prompt, seen=request.get("seen") or ())
        if not matches:
            return ""
        decision = current_shared_decision(c, root, matches, idx)
        return payload([(".", matches)], limit=800, decision=decision)


MAX_UI_FILES = 150
MAX_UI_DECISIONS = 50


def ui_state():
    """Read-only workspace snapshot for the localhost viewer (no source bodies)."""
    cfg = settings()
    patterns = exclusions()
    checkouts = []
    if cfg.get("folders") and (HOME / "map.sqlite").is_file():
        with closing(db()) as c:
            allowed = sorted(enrolled_roots(c, cfg, patterns))
            for root in allowed:
                if denied(root, patterns):
                    continue
                total_files = c.execute(
                    "select count(*) from files where root=?", (root,)
                ).fetchone()[0]
                file_rows = [
                    p
                    for (p,) in c.execute(
                        "select path from files where root=? order by path limit ?",
                        (root, MAX_UI_FILES),
                    )
                    if not (patterns and denied(Path(root, p), patterns))
                ]
                decisions = []
                decision_count = 0
                for row in lesson_entries(c, root):
                    if patterns and denied(Path(root, row["path"]), patterns):
                        continue
                    decision_count += 1
                    if len(decisions) < MAX_UI_DECISIONS:
                        decisions.append(
                            {
                                "id": row["id"],
                                "path": row["path"],
                                "kind": row["kind"],
                                "approach": row["approach"],
                                "reason": row["reason"],
                                "evidence": row["evidence"],
                                "share": bool(row["share"]),
                                "date": format_date(row.get("at")),
                                "status": row["status"],
                            }
                        )
                checkouts.append(
                    {
                        "root": root,
                        "name": Path(root).name,
                        "fileCount": total_files,
                        "files": file_rows,
                        "decisionCount": decision_count,
                        "decisionsTruncated": decision_count > len(decisions),
                        "decisions": decisions,
                    }
                )
    return {
        "enabled": bool(cfg.get("folders")),
        "folders": cfg.get("folders", []),
        "recall": cfg.get("recall") is True,
        "paused": recall_paused(),
        "watch": cfg.get("watch") is True,
        "watcherRunning": watcher_pid() is not None,
        "capabilities": cfg.get("capabilities", []),
        "checkouts": checkouts,
    }


def record_decision_request(req):
    """Record a checkout decision from a validated stdin JSON request."""
    if not isinstance(req, dict):
        return {"ok": False, "error": "Expected a JSON request object"}
    cfg = settings()
    if not cfg.get("folders"):
        return {"ok": False, "error": "No enrolled workspace"}
    patterns = exclusions()
    raw_root = req.get("root", "")
    raw_path = req.get("path", "")
    kind = req.get("kind", "decision")
    share = req.get("share", True) is not False
    if not isinstance(raw_root, str) or not isinstance(raw_path, str) or not raw_path.strip():
        return {"ok": False, "error": "Choose an enrolled checkout and file path"}
    entry = {
        "approach": req.get("approach", ""),
        "reason": req.get("reason", ""),
        "evidence": req.get("evidence", ""),
    }
    with closing(db()) as c:
        allowed = enrolled_roots(c, cfg, patterns)
        root = str(Path(raw_root).resolve())
        if root not in allowed or denied(root, patterns):
            return {"ok": False, "error": "Checkout is not enrolled or is excluded"}
        rel_path = Path(raw_path.strip())
        if rel_path.is_absolute() or ".." in rel_path.parts:
            return {"ok": False, "error": "Use a repo-relative file path"}
        rel = rel_path.as_posix()
        if denied(Path(root, rel), patterns):
            return {"ok": False, "error": "File path is excluded"}
        try:
            row_id = record_lesson(c, root, rel, kind, entry, share=share)
        except ValueError as err:
            return {"ok": False, "error": str(err)}
    return {
        "ok": True,
        "id": row_id,
        "root": root,
        "path": rel,
        "kind": kind,
        "share": share,
        "status": "current",
    }


def preview_request(req):
    """Run a local-only recall preview for an enrolled checkout from stdin JSON."""
    if not isinstance(req, dict):
        return {"ok": False, "error": "Expected a JSON request object"}
    cfg = settings()
    if not cfg.get("folders"):
        return {"ok": False, "error": "No enrolled workspace"}
    patterns = exclusions()
    raw_root = req.get("root", "")
    prompt = req.get("prompt", "")
    if not isinstance(raw_root, str) or not isinstance(prompt, str):
        return {"ok": False, "error": "Choose an enrolled checkout and prompt"}
    with closing(db()) as c:
        allowed = enrolled_roots(c, cfg, patterns)
        root = str(Path(raw_root).resolve())
        if root not in allowed or denied(root, patterns):
            return {"ok": False, "error": "Checkout is not enrolled or is excluded"}
    text = build_packet({"cwd": root, "prompt": prompt}, require_opt_in=False)
    return {"ok": True, "text": text}


MAX_CANDIDATES = 12
MAX_COMBINED_DECISION_CHARS = 220
DECISION_SEPARATOR_CHARS = 6


def _parse_json_strings(raw):
    if isinstance(raw, list):
        return [v.strip() for v in raw if isinstance(v, str) and v.strip()]
    if not isinstance(raw, str) or not raw.strip():
        return []
    try:
        parsed = json.loads(raw)
    except ValueError:
        return []
    if not isinstance(parsed, list):
        return []
    return [v.strip() for v in parsed if isinstance(v, str) and v.strip()]


def _utf16_len(text):
    return len(text.encode("utf-16-le")) // 2


def _clean_snippet(raw, max_len):
    if not isinstance(raw, str):
        return ""
    collapsed = re.sub(r"\s+", " ", raw).strip()
    if _utf16_len(collapsed) <= max_len:
        return collapsed
    budget = max(8, max_len - 1)
    out = []
    used = 0
    for ch in collapsed:
        units = _utf16_len(ch)
        if used + units > budget:
            break
        out.append(ch)
        used += units
    return "".join(out).rstrip() + "…"


def _format_obs_date(epoch):
    if not isinstance(epoch, (int, float)) or isinstance(epoch, bool) or epoch <= 0:
        return None
    ms = int(epoch) if epoch > 1e11 else int(epoch * 1000)
    return format_date(ms)


def _resolve_indexed_candidate_path(root_path, raw_path, fingerprinted, idx, patterns):
    trimmed = raw_path.strip().replace("\\", "/")
    if not trimmed or len(trimmed) > 240:
        return None
    p = Path(trimmed)
    if p.is_absolute():
        try:
            if p.is_symlink():
                return None
            rel_path = p.resolve().relative_to(root_path)
        except (OSError, ValueError):
            return None
    else:
        rel_str = trimmed.removeprefix("./")
        rel_path = Path(rel_str)
        if not rel_str or rel_path.is_absolute() or ".." in rel_path.parts:
            return None
    rel = rel_path.as_posix()
    full = root_path / rel
    if patterns and denied(full, patterns):
        return None
    try:
        if full.is_symlink() or not full.is_file():
            return None
        verified = full.resolve().relative_to(root_path).as_posix()
    except (OSError, ValueError):
        return None
    if patterns and denied(root_path / verified, patterns):
        return None
    if verified not in fingerprinted or not idx.valid(verified):
        return None
    return verified


def filter_candidates_request(req):
    """Filter raw Memory decision rows against indexed files, lesson rules, and all current decisions."""
    if not isinstance(req, dict):
        return {"ok": False, "error": "Expected a JSON request object"}
    cfg = settings()
    if not cfg.get("folders"):
        return {"ok": False, "error": "No enrolled workspace"}
    patterns = exclusions()
    raw_root = req.get("root", "")
    observations = req.get("observations")
    if not isinstance(raw_root, str) or not raw_root.strip() or not isinstance(observations, list):
        return {"ok": False, "error": "Choose an enrolled checkout and observations list"}
    with closing(db()) as c:
        allowed = enrolled_roots(c, cfg, patterns)
        root_path = Path(raw_root).resolve()
        root = str(root_path)
        if root not in allowed or denied(root, patterns):
            return {"ok": False, "error": "Checkout is not enrolled or is excluded"}
        idx = Index(c, root, query="")
        fingerprinted = {
            p
            for (p,) in c.execute(
                "select f.path from files f join projects p using(root) where f.root=? and f.digest is not null",
                (root,),
            )
        }
        current_keys = {
            (row["path"], row["approach"].strip().casefold())
            for row in lesson_entries(c, root)
            if row.get("kind") == "decision" and row.get("status") == "current"
        }
        seen = set()
        results = []
        already_current_ids = []
        for row in observations[:100]:
            if len(results) >= MAX_CANDIDATES:
                break
            if not isinstance(row, dict):
                continue
            obs_id = row.get("id")
            if not isinstance(obs_id, int) or isinstance(obs_id, bool) or obs_id <= 0:
                continue
            raw_files = _parse_json_strings(row.get("files_modified")) + _parse_json_strings(
                row.get("files_read")
            )
            if not raw_files:
                continue
            matched_path = None
            for raw_file in raw_files:
                candidate = _resolve_indexed_candidate_path(
                    root_path, raw_file, fingerprinted, idx, patterns
                )
                if candidate:
                    matched_path = candidate
                    break
            if not matched_path:
                continue

            evidence = f"Memory observation #{obs_id}"
            approach = _clean_snippet(row.get("title"), 96)
            if not eligible_note(approach) or not eligible_note(evidence):
                continue

            remaining = (
                MAX_COMBINED_DECISION_CHARS
                - DECISION_SEPARATOR_CHARS
                - _utf16_len(evidence)
                - _utf16_len(approach)
            )
            if remaining < 8:
                continue

            facts = _parse_json_strings(row.get("facts"))
            reason = None
            for source in (row.get("subtitle"), facts[0] if facts else None, "Recorded during session work"):
                cleaned = _clean_snippet(source, remaining)
                if eligible_note(cleaned):
                    reason = cleaned
                    break
            if not reason:
                continue

            combined = f"{approach} | {reason} | {evidence}"
            if not eligible_note(combined) or _utf16_len(combined) > MAX_COMBINED_DECISION_CHARS:
                continue

            dedup_key = (matched_path, approach.casefold())
            if dedup_key in current_keys:
                already_current_ids.append(obs_id)
                continue
            if dedup_key in seen:
                continue
            seen.add(dedup_key)

            results.append(
                {
                    "observationId": obs_id,
                    "path": matched_path,
                    "title": approach,
                    "approach": approach,
                    "reason": reason,
                    "evidence": evidence,
                    "date": _format_obs_date(row.get("created_at_epoch")),
                }
            )
    return {"ok": True, "candidates": results, "alreadyCurrentIds": already_current_ids}


def enroll_request(req):
    """Add a single local Git repository to the opt-in workspace from stdin JSON."""
    if not isinstance(req, dict):
        return {"ok": False, "error": "Expected a JSON request object"}
    raw_root = req.get("root", "")
    if not isinstance(raw_root, str) or not raw_root.strip():
        return {"ok": False, "error": "Choose an existing Git repository folder"}
    patterns = exclusions()
    try:
        target = Path(raw_root.strip()).expanduser().resolve()
    except OSError:
        return {"ok": False, "error": "Choose an existing Git repository folder"}
    home_dir = Path.home().resolve()
    if (
        not target.is_dir()
        or str(target) == "/"
        or target == home_dir
        or not (target / ".git").exists()
        or denied(target, patterns)
    ):
        return {"ok": False, "error": "Choose an existing, non-excluded Git repository folder"}

    target_str = str(target)
    HOME.mkdir(parents=True, exist_ok=True, mode=0o700)
    with (HOME / "workspace.lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        # Scan only the newly enrolled repository BEFORE touching workspace.json or the watcher,
        # so a slow/interrupted scan never corrupts saved settings or stops automatic updates.
        scanned = 0
        errors = 0
        with closing(db()) as c:
            try:
                scan(c, target, fingerprints=True)
                scanned = 1
            except (OSError, subprocess.SubprocessError, ValueError):
                errors = 1
                return {"ok": False, "error": "Could not index this repository right now."}

        existing = settings()
        folders = []
        for folder in existing.get("folders", []):
            if not isinstance(folder, str) or not folder.strip():
                continue
            try:
                resolved = str(Path(folder).expanduser().resolve())
            except OSError:
                continue
            if resolved not in folders and not denied(resolved, patterns):
                folders.append(resolved)
        if target_str not in folders:
            folders.append(target_str)

        has_existing = bool(existing.get("folders"))
        if has_existing:
            recall = existing.get("recall") is True
            watch_enabled = existing.get("watch", True) is not False
        else:
            recall = req["recall"] if isinstance(req.get("recall"), bool) else False
            watch_enabled = req["watch"] if isinstance(req.get("watch"), bool) else True

        cfg = {
            "runner": str(RUN),
            "folders": folders,
            "recall": recall,
            "watch": watch_enabled,
            "capabilities": ["recall", "trace", "ui", "candidates", "manage"],
            "generation": time.time_ns(),
        }
        save_settings(cfg)
        stop_watcher()
        if cfg["watch"]:
            launch_watcher()
    return {
        "ok": True,
        "root": target_str,
        "folders": folders,
        "recall": recall,
        "watch": watch_enabled,
        "scanned": scanned,
        "errors": errors,
    }


def unenroll_request(req):
    """Remove one repository or disable the local workspace from stdin JSON."""
    if not isinstance(req, dict):
        return {"ok": False, "error": "Expected a JSON request object"}
    forget_index = req.get("forget") is True
    HOME.mkdir(parents=True, exist_ok=True, mode=0o700)
    with (HOME / "workspace.lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        cfg = settings()
        if not cfg.get("folders"):
            if forget_index:
                for suffix in ("map.sqlite", "map.sqlite-wal", "map.sqlite-shm"):
                    (HOME / suffix).unlink(missing_ok=True)
            return {"ok": True, "disabled": True, "folders": []}

        if req.get("disableAll") is True:
            stop_watcher()
            config_path().unlink(missing_ok=True)
            if forget_index:
                for suffix in ("map.sqlite", "map.sqlite-wal", "map.sqlite-shm"):
                    (HOME / suffix).unlink(missing_ok=True)
            return {"ok": True, "disabled": True, "folders": []}

        raw_root = req.get("root", "")
        if not isinstance(raw_root, str) or not raw_root.strip():
            return {"ok": False, "error": "Choose an enrolled repository to remove"}
        try:
            target = str(Path(raw_root.strip()).expanduser().resolve())
        except OSError:
            return {"ok": False, "error": "Choose an enrolled repository to remove"}

        current_folders = []
        for folder in cfg.get("folders", []):
            if isinstance(folder, str) and folder.strip():
                try:
                    current_folders.append(str(Path(folder).expanduser().resolve()))
                except OSError:
                    continue
        remaining = [f for f in current_folders if f != target]
        # An explicitly selected checkout may also be covered by a different
        # selected parent. Removing its own entry would leave it enrolled while
        # forget() discards its index and reviewed decisions.
        if target not in current_folders or any(
            Path(target).is_relative_to(folder) for folder in remaining
        ):
            return {
                "ok": False,
                "error": "This checkout is covered by a parent folder enrollment. Disable all or update folders in setup.",
            }

        stop_watcher()
        if not remaining:
            config_path().unlink(missing_ok=True)
            if forget_index:
                for suffix in ("map.sqlite", "map.sqlite-wal", "map.sqlite-shm"):
                    (HOME / suffix).unlink(missing_ok=True)
            elif (HOME / "map.sqlite").is_file():
                with closing(db()) as c:
                    forget(c, target)
            return {"ok": True, "disabled": True, "folders": []}

        new_cfg = {
            **cfg,
            "runner": str(RUN),
            "folders": remaining,
            "capabilities": ["recall", "trace", "ui", "candidates", "manage"],
            "generation": time.time_ns(),
        }
        save_settings(new_cfg)
        if (HOME / "map.sqlite").is_file():
            with closing(db()) as c:
                forget(c, target)
        if new_cfg.get("watch") is True:
            launch_watcher()
        return {"ok": True, "disabled": False, "folders": remaining}


def trace_mcp(request):
    """Run an opt-in one-shot structural trace for the MCP server (never raises)."""
    cfg = settings()
    if not cfg or not cfg.get("folders") or not cfg.get("recall") or recall_paused():
        return {
            "status": "disabled",
            "text": (
                "Local repository trace is opt-in and currently disabled or paused. "
                "Run `npx claude-mem repo-index setup` with recall enabled to turn it on, "
                "or use built-in Read/Grep/Glob tools."
            ),
        }
    cwd = request.get("cwd", "")
    query = request.get("query", "")
    if not isinstance(cwd, str) or not cwd or not valid_query(query):
        return {
            "status": "not_enrolled",
            "text": "Supply a non-private query of 1-2000 characters, or fall back to built-in file tools.",
        }
    patterns = exclusions()
    if denied(cwd, patterns):
        return {
            "status": "not_enrolled",
            "text": (
                "Current directory is excluded from local repository indexing. "
                "Skip repo_index_trace for this repo and use built-in Read/Grep/Glob tools."
            ),
        }
    depth = request.get("depth", 2)
    depth = max(1, min(3, depth)) if isinstance(depth, int) else 2
    include_code = request.get("include_code", True) is not False
    with closing(db()) as c:
        allowed = enrolled_roots(c, cfg, patterns)
        root = checkout_for(cwd, allowed)
        if not root or denied(root, patterns):
            return {
                "status": "not_enrolled",
                "text": (
                    "Current directory is not in an enrolled local repository checkout. "
                    "Skip repo_index_trace for this repo and use built-in Read/Grep/Glob tools."
                ),
            }
        result = run_trace(
            c,
            root,
            query.strip(),
            max_depth=depth,
            include_code=include_code,
            patterns=patterns,
            shared_only=True,
        )
    if not result["entry_points"]:
        return {
            "status": "no_match",
            "text": (
                f"No indexed code matches for '{query.strip()}' in this checkout. "
                "Use built-in Read/Grep/Glob tools directly."
            ),
        }
    return {"status": "ok", "text": format_trace_markdown(result)}


def _current_checkout(c, cfg, patterns):
    allowed = enrolled_roots(c, cfg, patterns)
    root = checkout_for(os.getcwd(), allowed)
    if not root or denied(root, patterns):
        raise SystemExit(
            "Current directory is not in an enrolled checkout. Run claude-mem repo-index setup first."
        )
    return root


def run_watch():
    cfg = settings()
    if not cfg.get("watch") or not cfg.get("folders"):
        return
    HOME.mkdir(parents=True, exist_ok=True, mode=0o700)
    with (HOME / "watch.lock").open("w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            return
        pid_path().write_text(f"{os.getpid()}\n", encoding="utf-8")
        os.chmod(pid_path(), 0o600)
        try:
            sync_workspace(cfg)
            with closing(db()) as c:
                patterns = exclusions()
                selected = enrolled_roots(c, cfg, patterns)

                def refresh_tick():
                    current = settings()
                    if not current.get("folders"):
                        return
                    sync_workspace(current)
                    updated = enrolled_roots(c, current, exclusions())
                    selected.clear()
                    selected.update(updated)

                watch(
                    c,
                    selected,
                    active=lambda: settings().get("generation") == cfg.get("generation")
                    and settings().get("watch") is True,
                    refresh_root=lambda root: scan(c, root, fingerprints=True),
                    tick=refresh_tick,
                )
        finally:
            pid_path().unlink(missing_ok=True)


def cli(args=None):
    parser = argparse.ArgumentParser(prog="claude-mem repo-index")
    parser.add_argument(
        "action",
        choices=[
            "setup",
            "enable",
            "disable",
            "enroll",
            "unenroll",
            "status",
            "state",
            "refresh",
            "recall",
            "preview",
            "filter-candidates",
            "census",
            "trace",
            "decision",
            "decisions",
            "watch",
        ],
    )
    parser.add_argument("folders", nargs="*")
    parser.add_argument(
        "--recall",
        action="store_true",
        help="Opt in to adding matched local file paths and symbols to model prompts",
    )
    parser.add_argument(
        "--no-watch",
        action="store_true",
        help="Do not start a background file watcher after indexing",
    )
    parser.add_argument(
        "--forget",
        action="store_true",
        help="With disable, also delete the local repository index database",
    )
    parser.add_argument(
        "--mcp",
        action="store_true",
        help="With trace, read a JSON request from stdin and emit a JSON envelope for MCP",
    )
    parser.add_argument(
        "--depth",
        type=int,
        default=2,
        help="With trace, import graph traversal depth (1-3)",
    )
    parser.add_argument(
        "--no-code",
        action="store_true",
        help="With trace, omit verbatim code snippets",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        help="With trace, print structured JSON instead of Markdown",
    )
    parser.add_argument("--approach", help="With decision, the chosen rule or approach")
    parser.add_argument("--reason", help="With decision, why this approach was chosen")
    parser.add_argument("--evidence", help="With decision, supporting test or review evidence")
    parser.add_argument(
        "--kind",
        choices=["decision", "success", "failure"],
        default="decision",
        help="With decision, record kind (default: decision)",
    )
    parser.add_argument(
        "--local-only",
        action="store_true",
        help="With decision, keep the record local without marking share=1",
    )
    parser.add_argument(
        "--json-request",
        action="store_true",
        help="With decision or preview, read a structured JSON request from stdin",
    )
    a = parser.parse_args(args)

    if a.action == "watch":
        return run_watch()

    if a.action == "state":
        print(json.dumps(ui_state()))
        return

    if a.action == "filter-candidates":
        raw = sys.stdin.read().strip()
        try:
            req = json.loads(raw) if raw else {}
        except ValueError:
            req = None
        print(json.dumps(filter_candidates_request(req)))
        return

    if a.action == "enroll":
        raw = sys.stdin.read().strip()
        try:
            req = json.loads(raw) if raw else {}
        except ValueError:
            req = None
        print(json.dumps(enroll_request(req)))
        return

    if a.action == "unenroll":
        raw = sys.stdin.read().strip()
        try:
            req = json.loads(raw) if raw else {}
        except ValueError:
            req = None
        print(json.dumps(unenroll_request(req)))
        return

    if a.action == "census":
        target = Path(a.folders[0]).expanduser().resolve() if a.folders else Path.cwd().resolve()
        patterns = exclusions()
        if not target.is_dir() or denied(target, patterns):
            parser.error("Choose an existing, non-excluded repository folder")
        print(json.dumps(census_repo(target, patterns), indent=2))
        return

    if a.action == "trace":
        if a.mcp:
            raw = sys.stdin.read().strip()
            try:
                req = json.loads(raw) if raw else {}
            except ValueError:
                req = {}
            print(json.dumps(trace_mcp(req if isinstance(req, dict) else {})))
            return
        query = " ".join(a.folders).strip() or sys.stdin.read().strip()
        if not valid_query(query):
            parser.error("Supply a non-private trace query")
        cfg = settings()
        patterns = exclusions()
        with closing(db()) as c:
            root = _current_checkout(c, cfg, patterns)
            result = run_trace(
                c,
                root,
                query,
                max_depth=max(1, min(3, a.depth)),
                include_code=not a.no_code,
                patterns=patterns,
            )
        if a.json:
            print(json.dumps(result, indent=2))
        else:
            print(format_trace_markdown(result), end="")
        return

    if a.action == "decision":
        if a.json_request:
            raw = sys.stdin.read().strip()
            try:
                req = json.loads(raw) if raw else {}
            except ValueError:
                req = None
            print(json.dumps(record_decision_request(req)))
            return
        if not a.folders:
            parser.error("Specify a repo-relative file path for decision")
        cfg = settings()
        patterns = exclusions()
        if a.approach or a.reason or a.evidence:
            entry = {
                "approach": a.approach or "",
                "reason": a.reason or "",
                "evidence": a.evidence or "",
            }
        else:
            raw = sys.stdin.read().strip()
            try:
                entry = json.loads(raw)
            except ValueError as err:
                parser.error(f"Expected JSON on stdin or --approach/--reason/--evidence: {err}")
        with closing(db()) as c:
            root = _current_checkout(c, cfg, patterns)
            rel = a.folders[0]
            p = Path(rel)
            if p.is_absolute():
                try:
                    rel = p.resolve().relative_to(Path(root)).as_posix()
                except ValueError:
                    parser.error("File path must be inside the current checkout")
            try:
                row_id = record_lesson(
                    c, root, rel, a.kind, entry, share=not a.local_only
                )
            except ValueError as err:
                parser.error(str(err))
        print(json.dumps({"id": row_id, "path": rel, "kind": a.kind, "status": "current"}))
        return

    if a.action == "decisions":
        cfg = settings()
        patterns = exclusions()
        target_path = a.folders[0] if a.folders else None
        with closing(db()) as c:
            root = _current_checkout(c, cfg, patterns)
            rows = list(lesson_entries(c, root, target_path))
        print(json.dumps(rows, indent=2))
        return

    if a.action == "recall":
        raw = sys.stdin.read().strip()
        if not raw:
            return
        try:
            req = json.loads(raw)
        except ValueError:
            return
        out = build_packet(req, require_opt_in=True)
        if out:
            print(out)
        return

    if a.action == "preview":
        if a.json_request:
            raw = sys.stdin.read().strip()
            try:
                req = json.loads(raw) if raw else {}
            except ValueError:
                req = None
            print(json.dumps(preview_request(req)))
            return
        prompt = sys.stdin.read().strip()
        out = build_packet({"cwd": os.getcwd(), "prompt": prompt}, require_opt_in=False)
        print(out or "No additional context.")
        return

    if a.action == "status":
        cfg = settings()
        patterns = exclusions()
        projects = files = 0
        if (HOME / "map.sqlite").is_file():
            with closing(db()) as c:
                allowed = enrolled_roots(c, cfg, patterns) if cfg else set()
                projects = len(allowed)
                if allowed:
                    files = sum(
                        c.execute(
                            "select count(*) from files where root=?", (r,)
                        ).fetchone()[0]
                        for r in allowed
                    )
        print(
            json.dumps(
                {
                    "enabled": bool(cfg.get("folders")),
                    "folders": cfg.get("folders", []),
                    "recall": cfg.get("recall") is True,
                    "paused": recall_paused(),
                    "watch": cfg.get("watch") is True,
                    "watcher_running": watcher_pid() is not None,
                    "projects": projects,
                    "files": files,
                },
                indent=2,
            )
        )
        return

    if a.action == "disable":
        stop_watcher()
        config_path().unlink(missing_ok=True)
        if a.forget:
            for suffix in ("map.sqlite", "map.sqlite-wal", "map.sqlite-shm"):
                (HOME / suffix).unlink(missing_ok=True)
        print("Disabled local repository pilot.")
        return

    if a.action == "refresh":
        cfg = settings()
        if not cfg.get("folders"):
            raise SystemExit("No enrolled workspace. Run claude-mem repo-index setup first.")
        scanned, errors = sync_workspace(cfg)
        print(json.dumps({"scanned": scanned, "errors": errors}))
        return

    if a.action == "setup":
        folder = input("Folder to index (blank skips setup): ").strip()
        if not folder:
            return
        a.folders = [folder]
        a.recall = (
            input(
                "Include matched file paths and line numbers in agent prompts sent to your model provider? [y/N] "
            )
            .strip()
            .lower()
            == "y"
        )
        a.no_watch = (
            input("Maintain the index in the background? [Y/n] ").strip().lower() == "n"
        )

    folders = [str(Path(f).expanduser().resolve()) for f in a.folders or [os.getcwd()]]
    patterns = exclusions()
    if any(not Path(d).is_dir() or d == "/" or denied(d, patterns) for d in folders):
        parser.error("Choose an existing, non-excluded workspace folder")
    cfg = {
        "runner": str(RUN),
        "folders": folders,
        "recall": bool(a.recall),
        "watch": not a.no_watch,
        "capabilities": ["recall", "trace", "ui", "candidates", "manage"],
        "generation": time.time_ns(),
    }
    stop_watcher()
    save_settings(cfg)
    scanned, errors = sync_workspace(cfg)
    if cfg["watch"]:
        launch_watcher()
    print(json.dumps({"folders": folders, "recall": cfg["recall"], "scanned": scanned, "errors": errors}))
