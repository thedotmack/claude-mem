#!/usr/bin/env python3
"""Goose Open Plugin hook bridge for Claude-Mem.

Reads Goose's HookContext JSON payload from stdin, passively captures
project-scoped observations (with automatic deduplication and fact superseding),
optionally forwards events to a running Claude-Mem HTTP worker, and optionally
refreshes a deterministic Top-of-Mind (`tom`) digest file without busting LLM
prompt caches.

Exit contract with Goose (`crates/goose/src/hooks/mod.rs`):
- Always exits 0 (fail-open; never crashes or blocks the host agent).
- On `SessionStart`: prints `{"banner": "..."}` JSON for `emit_collecting_banners`.
- On `Stop` and all other events: prints nothing on stdout so `emit_blocking`
  classifies the hook as `HookVerdict::Allow`.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sqlite3
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

# Goose's `tom` platform extension enforces MAX_BYTES = 65_536 (`tom.rs`).
GOOSE_TOM_MAX_BYTES = 65_536
DEFAULT_TOM_MAX_BYTES = 8_192

# Canonical engineering topic patterns for automatic superseding.
TOPIC_PATTERNS: list[tuple[str, str, re.Pattern[str]]] = [
    ("database", "architecture", re.compile(r"\b(postgres(?:ql)?|sqlite|mysql|mariadb|mongodb|duckdb|cockroachdb|supabase|database|db)\b", re.I)),
    ("test_runner", "tooling", re.compile(r"\b(pytest|unittest|vitest|jest|mocha|playwright|cargo\s+test|go\s+test|test\s+runner|tests?\s+with)\b", re.I)),
    ("package_manager", "tooling", re.compile(r"\b(pnpm|yarn|npm|bun|uv|poetry|pipenv|pip|cargo|package\s+manager)\b", re.I)),
    ("deploy_branch", "workflow", re.compile(r"\b(deploy(?:ment)?\s+branch|release\s+branch|production\s+branch|deploy(?:s|ing)?\s+from|branch\s+for\s+prod)\b", re.I)),
    ("auth_scheme", "architecture", re.compile(r"\b(jwt|oauth2?|oidc|session\s+cookies?|passkeys?|api\s+keys?|mtls|auth(?:entication)?)\b", re.I)),
    ("api_version", "architecture", re.compile(r"\b(api\s+v\d+|/v\d+/|graphql|grpc|rest\s+api|trpc|api\s+version)\b", re.I)),
    ("server_port", "config", re.compile(r"\b(port\s+\d{2,5}|localhost:\d{2,5}|127\.0\.0\.1:\d{2,5}|listen(?:s|ing)?\s+on\s+\d{2,5})\b", re.I)),
    ("linter_formatter", "tooling", re.compile(r"\b(ruff|black|flake8|eslint|biome|prettier|rustfmt|clippy|gofmt|linter|formatter)\b", re.I)),
    ("ci_provider", "workflow", re.compile(r"\b(github\s+actions|gitlab\s+ci|buildkite|circleci|jenkins|ci\s+pipeline)\b", re.I)),
    ("cache_store", "architecture", re.compile(r"\b(redis|valkey|memcached|in-memory\s+cache|cache\s+store)\b", re.I)),
    ("code_style", "convention", re.compile(r"\b(snake_case|camelCase|PascalCase|tabs|spaces|strict\s+typing|type\s+hints|conventional\s+commits|squashed?\s+commits?)\b", re.I)),
    ("logging", "architecture", re.compile(r"\b(structlog|tracing|pino|winston|zap|json\s+logs?|structured\s+logging)\b", re.I)),
]

# Concept synonym groups for query expansion in deterministic FTS5/BM25 retrieval.
SYNONYM_GROUPS: list[set[str]] = [
    {"db", "database", "postgres", "postgresql", "sqlite", "mysql", "mongodb", "duckdb", "sql", "storage", "datastore"},
    {"test", "tests", "testing", "pytest", "unittest", "vitest", "jest", "playwright", "runner", "suite"},
    {"pkg", "package", "packages", "manager", "pnpm", "npm", "yarn", "bun", "uv", "poetry", "pip", "deps", "dependencies"},
    {"deploy", "deployment", "release", "production", "prod", "branch", "ship", "rollout"},
    {"auth", "authentication", "authorization", "login", "jwt", "oauth", "oauth2", "oidc", "cookie", "cookies", "passkey", "token"},
    {"api", "endpoint", "version", "rest", "graphql", "grpc", "trpc", "schema", "protocol"},
    {"port", "listen", "localhost", "bind", "server", "http", "socket"},
    {"lint", "linter", "format", "formatter", "style", "ruff", "black", "eslint", "biome", "prettier", "clippy"},
    {"ci", "pipeline", "workflow", "actions", "buildkite", "circleci", "gitlab"},
    {"cache", "caching", "redis", "valkey", "memcached", "kv"},
    {"convention", "conventions", "naming", "commits", "typing", "hints", "rules"},
    {"log", "logs", "logging", "telemetry", "structlog", "tracing", "pino", "json"},
]

SYNONYM_LOOKUP: dict[str, set[str]] = {}
for _group in SYNONYM_GROUPS:
    for _term in _group:
        SYNONYM_LOOKUP.setdefault(_term, set()).update(_group)

DECISION_CUE_RE = re.compile(
    r"\b(use|using|uses|prefer|always|never|follow|enforce|require|target|ship|"
    r"switch(?:ed|ing)?\s+to|migrat(?:ed|ing)\s+to|upgrad(?:ed|ing)\s+to|"
    r"moved?\s+to|changed?\s+to|instead\s+of|convention|decision|standard|must|default|"
    r"listen(?:s|ing)?\s+on|deploy(?:s|ing)?\s+from|run(?:s|ning)?\s+on|port\s+\d+)\b",
    re.I,
)

SUPERSEDE_CUE_RE = re.compile(
    r"\b(?:switch(?:ed|ing)?|migrat(?:ed|ing)?|upgrad(?:ed|ing)?|moved?|changed?)\b[^.!?\n]{0,60}\b(?:from|to)\b"
    r"|\b(?:instead\s+of|no\s+longer|replaced?|deprecated|now\s+use(?:s|ing)?|update(?:d)?\s+to)\b",
    re.I,
)

STOPWORDS = {
    "a", "an", "and", "are", "as", "at", "be", "by", "do", "does", "for",
    "from", "how", "i", "in", "is", "it", "of", "on", "or", "our", "should",
    "that", "the", "this", "to", "use", "using", "we", "what", "which", "with",
}


def canonical_project(working_dir: str | None, project: str | None = None) -> str:
    if project and project.strip():
        return project.strip()
    if working_dir and working_dir.strip():
        try:
            resolved = str(Path(working_dir).resolve())
        except OSError:
            resolved = working_dir.strip()
        name = Path(resolved).name or resolved
        # Same-named repositories (e.g. two clones of "web") must not share a
        # memory namespace: suffix a stable hash of the absolute path.
        return f"{name}-{hashlib.sha256(resolved.encode('utf-8')).hexdigest()[:10]}"
    return "default"


def tokenize(text: str) -> list[str]:
    return [t for t in re.findall(r"[a-z0-9_./:-]+", text.lower()) if len(t) > 1]


def infer_topic_and_category(text: str) -> tuple[str, str]:
    for topic, category, pattern in TOPIC_PATTERNS:
        if pattern.search(text):
            return topic, category
    # Fall back to a deterministic slug based on informative tokens.
    tokens = [t for t in tokenize(text) if t not in STOPWORDS][:4]
    slug = "_".join(tokens) if tokens else "general"
    return f"note:{slug}", "note"


def content_hash(project: str, topic_key: str, content: str) -> str:
    normalized = " ".join(content.strip().lower().split())
    return hashlib.sha256(f"{project}\0{topic_key}\0{normalized}".encode("utf-8")).hexdigest()


class ClaudeMemStore:
    """Project-scoped SQLite + FTS5 memory store with superseding and deterministic digests."""

    def __init__(self, db_path: Path | str) -> None:
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self.conn = sqlite3.connect(str(self.db_path))
        self.conn.row_factory = sqlite3.Row
        self._init_schema()

    def _init_schema(self) -> None:
        self.conn.executescript(
            """
            PRAGMA journal_mode=WAL;
            CREATE TABLE IF NOT EXISTS observations (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                project TEXT NOT NULL,
                session_id TEXT NOT NULL,
                source_event TEXT NOT NULL,
                category TEXT NOT NULL,
                topic_key TEXT NOT NULL,
                content TEXT NOT NULL,
                tags TEXT NOT NULL DEFAULT '',
                content_sha TEXT NOT NULL,
                active INTEGER NOT NULL DEFAULT 1,
                superseded_by INTEGER,
                created_at REAL NOT NULL,
                updated_at REAL NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_obs_project_active
                ON observations(project, active, category, topic_key);
            CREATE INDEX IF NOT EXISTS idx_obs_sha
                ON observations(project, content_sha);
            CREATE VIRTUAL TABLE IF NOT EXISTS observations_fts USING fts5(
                content,
                topic_key,
                category,
                tags,
                content='observations',
                content_rowid='id',
                tokenize='porter unicode61'
            );
            CREATE TRIGGER IF NOT EXISTS obs_ai AFTER INSERT ON observations BEGIN
                INSERT INTO observations_fts(rowid, content, topic_key, category, tags)
                VALUES (new.id, new.content, new.topic_key, new.category, new.tags);
            END;
            CREATE TRIGGER IF NOT EXISTS obs_ad AFTER DELETE ON observations BEGIN
                INSERT INTO observations_fts(observations_fts, rowid, content, topic_key, category, tags)
                VALUES ('delete', old.id, old.content, old.topic_key, old.category, old.tags);
            END;
            CREATE TRIGGER IF NOT EXISTS obs_au AFTER UPDATE ON observations BEGIN
                INSERT INTO observations_fts(observations_fts, rowid, content, topic_key, category, tags)
                VALUES ('delete', old.id, old.content, old.topic_key, old.category, old.tags);
                INSERT INTO observations_fts(rowid, content, topic_key, category, tags)
                VALUES (new.id, new.content, new.topic_key, new.category, new.tags);
            END;
            """
        )
        self.conn.commit()

    def close(self) -> None:
        self.conn.close()

    def save_observation(
        self,
        *,
        project: str,
        session_id: str,
        source_event: str,
        content: str,
        topic_key: str | None = None,
        category: str | None = None,
        tags: list[str] | None = None,
        timestamp: float | None = None,
        supersede_same_topic: bool = True,
    ) -> int | None:
        cleaned = " ".join(content.strip().split())
        if not cleaned:
            return None

        inferred_topic, inferred_category = infer_topic_and_category(cleaned)
        topic = topic_key or inferred_topic
        cat = category or inferred_category
        tag_str = " ".join(sorted(set(tags or [])))
        sha = content_hash(project, topic, cleaned)
        now = timestamp if timestamp is not None else time.time()

        # Deduplicate exact active match in the same project.
        existing = self.conn.execute(
            "SELECT id FROM observations WHERE project = ? AND content_sha = ? AND active = 1",
            (project, sha),
        ).fetchone()
        if existing is not None:
            self.conn.execute(
                "UPDATE observations SET updated_at = ? WHERE id = ?",
                (now, existing["id"]),
            )
            self.conn.commit()
            return int(existing["id"])

        cur = self.conn.execute(
            """
            INSERT INTO observations
                (project, session_id, source_event, category, topic_key, content, tags, content_sha, active, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
            """,
            (project, session_id, source_event, cat, topic, cleaned, tag_str, sha, now, now),
        )
        new_id = int(cur.lastrowid)

        # Supersede prior active observations on the same structured topic within the project.
        if supersede_same_topic and not topic.startswith("note:"):
            self.conn.execute(
                """
                UPDATE observations
                SET active = 0, superseded_by = ?, updated_at = ?
                WHERE project = ? AND topic_key = ? AND active = 1 AND id != ?
                """,
                (new_id, now, project, topic, new_id),
            )

        self.conn.commit()
        return new_id

    def active_observations(self, project: str) -> list[dict[str, Any]]:
        rows = self.conn.execute(
            """
            SELECT id, project, session_id, source_event, category, topic_key, content, tags, created_at, updated_at
            FROM observations
            WHERE project = ? AND active = 1
            ORDER BY category ASC, topic_key ASC, id ASC
            """,
            (project,),
        ).fetchall()
        return [dict(r) for r in rows]

    def search(
        self,
        query: str,
        *,
        project: str,
        limit: int = 5,
        include_superseded: bool = False,
    ) -> list[dict[str, Any]]:
        raw_tokens = [t for t in tokenize(query) if t not in STOPWORDS]
        if not raw_tokens:
            return self.active_observations(project)[:limit]

        # Expand query tokens with domain synonyms for semantic recall.
        expanded_terms: set[str] = set(raw_tokens)
        for tok in raw_tokens:
            if tok in SYNONYM_LOOKUP:
                expanded_terms.update(SYNONYM_LOOKUP[tok])

        inferred_topic, _ = infer_topic_and_category(query)

        # Safe FTS5 OR query over expanded terms.
        fts_terms = [f'"{t.replace(chr(34), "")}"' for t in sorted(expanded_terms) if re.match(r"^[a-z0-9_]+$", t)]
        candidates: dict[int, dict[str, Any]] = {}

        active_clause = "" if include_superseded else "AND o.active = 1"

        if fts_terms:
            fts_query = " OR ".join(fts_terms)
            rows = self.conn.execute(
                f"""
                SELECT o.*, bm25(observations_fts) AS bm25_score
                FROM observations_fts
                JOIN observations o ON observations_fts.rowid = o.id
                WHERE observations_fts MATCH ?
                  AND o.project = ?
                  {active_clause}
                ORDER BY bm25_score ASC, o.updated_at DESC
                LIMIT ?
                """,
                (fts_query, project, max(limit * 4, 20)),
            ).fetchall()
            for row in rows:
                d = dict(row)
                candidates[d["id"]] = d

        # Also include direct topic-key matches even if surface wording differs.
        if not inferred_topic.startswith("note:"):
            rows = self.conn.execute(
                f"""
                SELECT o.*, 0.0 AS bm25_score
                FROM observations o
                WHERE o.project = ? AND o.topic_key = ? {active_clause}
                ORDER BY o.updated_at DESC
                LIMIT ?
                """,
                (project, inferred_topic, limit),
            ).fetchall()
            for row in rows:
                d = dict(row)
                candidates.setdefault(d["id"], d)

        scored: list[tuple[float, dict[str, Any]]] = []
        raw_set = set(raw_tokens)
        for item in candidates.values():
            item_tokens = set(tokenize(f"{item['content']} {item['topic_key']} {item['tags']}"))
            exact_hits = len(raw_set & item_tokens)
            synonym_hits = len((expanded_terms - raw_set) & item_tokens)
            topic_bonus = 3.0 if (not inferred_topic.startswith("note:") and item["topic_key"] == inferred_topic) else 0.0
            bm25_component = max(0.0, -float(item.get("bm25_score", 0.0)))
            active_bonus = 2.0 if item.get("active", 1) == 1 else -5.0
            score = topic_bonus + (2.0 * exact_hits) + (0.9 * synonym_hits) + bm25_component + active_bonus
            item["score"] = round(score, 4)
            scored.append((score, item))

        # Deterministic tie-breaking: score DESC, updated_at DESC, id DESC
        scored.sort(key=lambda pair: (-pair[0], -float(pair[1]["updated_at"]), -int(pair[1]["id"])))
        return [item for _, item in scored[:limit]]

    def render_tom_digest(self, project: str, max_bytes: int = DEFAULT_TOM_MAX_BYTES) -> str:
        """Render a canonical, byte-deterministic Top-of-Mind digest for Goose `tom`.

        Guaranteed properties:
        - Sorted strictly by (category, topic_key, id) — never HashMap order.
        - Contains no volatile wall-clock timestamps, so repeated turns/sessions
          produce an identical byte prefix and preserve LLM prompt caches.
        - Strictly bounded to min(max_bytes, GOOSE_TOM_MAX_BYTES) UTF-8 bytes.
        """
        budget = min(max_bytes, GOOSE_TOM_MAX_BYTES)
        obs = self.active_observations(project)
        if not obs:
            return ""

        lines: list[str] = [
            f"# Claude-Mem Project Digest ({project})",
            "Active project conventions, architecture decisions, and current preferences.",
            "Older superseded facts are excluded. Use claude-mem:memory MCP tools for deep history.",
            "",
        ]

        current_category: str | None = None
        for item in obs:
            cat = item["category"]
            if cat != current_category:
                lines.append(f"## {cat}")
                current_category = cat
            lines.append(f"- [{item['topic_key']}] {item['content']}")

        text = "\n".join(lines).rstrip() + "\n"
        encoded = text.encode("utf-8")
        if len(encoded) <= budget:
            return text

        # UTF-8-safe truncation matching Goose's `tom::truncate_utf8`.
        suffix = "\n... (truncated to tom budget)\n"
        cut = max(0, budget - len(suffix.encode("utf-8")))
        truncated = encoded[:cut].decode("utf-8", errors="ignore").rstrip()
        return truncated + suffix


def write_tom_digest_if_changed(tom_path: Path, content: str) -> bool:
    """Atomically update `tom_path` only when bytes actually change."""
    tom_path.parent.mkdir(parents=True, exist_ok=True)
    new_bytes = content.encode("utf-8")
    if tom_path.is_file():
        try:
            if tom_path.read_bytes() == new_bytes:
                return False
        except OSError:
            pass

    fd, tmp_name = tempfile.mkstemp(prefix=".claude-mem-tom-", dir=str(tom_path.parent))
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(new_bytes)
        os.replace(tmp_name, tom_path)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise
    return True


def extract_observations_from_hook(ctx: dict[str, Any]) -> list[dict[str, Any]]:
    """Extract zero or more structured observations from a Goose HookContext."""
    event = ctx.get("event") or ""
    tool_name = ctx.get("tool_name") or ""

    # Avoid self-capture loops from our own MCP server tools.
    if tool_name.startswith("claude-mem:"):
        return []

    extracted: list[dict[str, Any]] = []

    if event == "UserPromptSubmit":
        msg = (ctx.get("message") or "").strip()
        if msg and (DECISION_CUE_RE.search(msg) or SUPERSEDE_CUE_RE.search(msg)):
            # Split multi-sentence updates into individual facts when relevant.
            for sentence in re.split(r"(?<=[.!?])\s+|\n+", msg):
                sentence = sentence.strip()
                if len(sentence) >= 12 and (DECISION_CUE_RE.search(sentence) or SUPERSEDE_CUE_RE.search(sentence)):
                    topic, cat = infer_topic_and_category(sentence)
                    extracted.append({
                        "content": sentence,
                        "topic_key": topic,
                        "category": cat,
                        "tags": ["user-prompt"],
                    })

    elif event == "AfterFileEdit":
        tool_input = ctx.get("tool_input") or {}
        file_path = (
            (tool_input.get("path") if isinstance(tool_input, dict) else None)
            or (tool_input.get("file_path") if isinstance(tool_input, dict) else None)
            or ctx.get("matcher_context")
            or ""
        )
        if file_path:
            extracted.append({
                "content": f"Edited file {file_path}",
                "topic_key": f"file:{Path(file_path).name}",
                "category": "files",
                "tags": ["file-edit"],
                "supersede": True,
            })

    elif event == "AfterShellExecution":
        tool_input = ctx.get("tool_input") or {}
        cmd = (
            (tool_input.get("command") if isinstance(tool_input, dict) else None)
            or ctx.get("matcher_context")
            or ""
        ).strip()
        if cmd and any(k in cmd.lower() for k in ("pytest", "cargo test", "pnpm", "npm", "uv ", "docker", "make ", "just ")):
            topic, cat = infer_topic_and_category(cmd)
            extracted.append({
                "content": f"Executed project command: {cmd[:200]}",
                "topic_key": topic,
                "category": cat,
                "tags": ["shell"],
                "supersede": False,
            })

    elif event == "PostToolUse":
        # Capture explicit decision/config writes from non-memory tools when present.
        output = ctx.get("tool_output")
        output_text = output if isinstance(output, str) else json.dumps(output or "")
        if len(output_text) <= 500 and DECISION_CUE_RE.search(output_text):
            topic, cat = infer_topic_and_category(output_text)
            if not topic.startswith("note:"):
                extracted.append({
                    "content": output_text.strip(),
                    "topic_key": topic,
                    "category": cat,
                    "tags": ["tool-output", tool_name] if tool_name else ["tool-output"],
                })

    elif event == "Stop":
        last_msg = (ctx.get("last_assistant_message") or "").strip()
        if last_msg and (DECISION_CUE_RE.search(last_msg) or SUPERSEDE_CUE_RE.search(last_msg)):
            for sentence in re.split(r"(?<=[.!?])\s+|\n+", last_msg):
                sentence = sentence.strip()
                if len(sentence) >= 15 and SUPERSEDE_CUE_RE.search(sentence):
                    topic, cat = infer_topic_and_category(sentence)
                    if not topic.startswith("note:"):
                        extracted.append({
                            "content": sentence,
                            "topic_key": topic,
                            "category": cat,
                            "tags": ["assistant-summary"],
                        })

    return extracted


def maybe_forward_to_worker(event: str, project: str, ctx: dict[str, Any]) -> None:
    """Optionally forward hook payloads to a running Claude-Mem HTTP worker."""
    if os.environ.get("CLAUDE_MEM_WORKER_SYNC", "0") != "1":
        return
    base_url = os.environ.get("CLAUDE_MEM_WORKER_URL", "http://127.0.0.1:37777").rstrip("/")
    endpoint = f"{base_url}/api/sessions/observations"
    body = json.dumps({
        "client": "goose",
        "event": event,
        "project": project,
        "session_id": ctx.get("session_id", ""),
        "working_dir": ctx.get("working_dir", ""),
        "payload": ctx,
    }).encode("utf-8")
    req = urllib.request.Request(
        endpoint,
        data=body,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=1.0):
            pass
    except (urllib.error.URLError, TimeoutError, OSError):
        # Fail-open: local SQLite store already captured the observation.
        pass


def default_db_path() -> Path:
    env_path = os.environ.get("CLAUDE_MEM_DB_PATH")
    if env_path:
        return Path(os.path.expanduser(env_path))
    return Path.home() / ".claude-mem" / "goose-plugin.db"


def resolve_tom_path(cli_tom_file: str | None) -> Path | None:
    raw = cli_tom_file or os.environ.get("CLAUDE_MEM_TOM_FILE") or os.environ.get("GOOSE_MOIM_MESSAGE_FILE")
    if not raw or not raw.strip():
        return None
    return Path(os.path.expanduser(raw.strip()))


def handle_hook(
    ctx: dict[str, Any],
    *,
    event_override: str | None = None,
    db_path: Path | None = None,
    tom_path: Path | None = None,
    tom_max_bytes: int = DEFAULT_TOM_MAX_BYTES,
) -> dict[str, Any]:
    """Process one Goose HookContext and return structured action metadata."""
    event = event_override or ctx.get("event") or "Unknown"
    ctx = dict(ctx, event=event)
    project = canonical_project(ctx.get("working_dir"), ctx.get("project"))
    session_id = str(ctx.get("session_id") or "unknown")

    store = ClaudeMemStore(db_path or default_db_path())
    try:
        saved_ids: list[int] = []
        for item in extract_observations_from_hook(ctx):
            obs_id = store.save_observation(
                project=project,
                session_id=session_id,
                source_event=event,
                content=item["content"],
                topic_key=item.get("topic_key"),
                category=item.get("category"),
                tags=item.get("tags"),
                supersede_same_topic=item.get("supersede", True),
            )
            if obs_id is not None:
                saved_ids.append(obs_id)

        maybe_forward_to_worker(event, project, ctx)

        tom_updated = False
        if tom_path is not None and event in {"SessionStart", "UserPromptSubmit", "Stop", "SessionEnd"}:
            digest = store.render_tom_digest(project, max_bytes=tom_max_bytes)
            if digest:
                tom_updated = write_tom_digest_if_changed(tom_path, digest)
            elif tom_path.is_file():
                # No active memories for this project: clear a digest we generated so
                # another project's observations are not injected here. Never touch a
                # handwritten file (ours always start with the digest header).
                try:
                    generated = tom_path.read_text(encoding="utf-8", errors="ignore").startswith(
                        "# Claude-Mem Project Digest ("
                    )
                except OSError:
                    generated = False
                if generated:
                    tom_path.unlink()
                    tom_updated = True

        active_count = len(store.active_observations(project))
        banner = None
        if event == "SessionStart":
            banner = f"claude-mem: active for project '{project}' ({active_count} active memories)"

        return {
            "event": event,
            "project": project,
            "saved_ids": saved_ids,
            "active_count": active_count,
            "tom_updated": tom_updated,
            "banner": banner,
        }
    finally:
        store.close()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Goose Open Plugin hook bridge for Claude-Mem")
    parser.add_argument("--event", help="Hook event name override")
    parser.add_argument("--db", help="Override SQLite database path")
    parser.add_argument("--tom-file", help="Override deterministic tom digest file path")
    args = parser.parse_args(argv)

    raw_stdin = sys.stdin.read().strip()
    if raw_stdin:
        try:
            ctx = json.loads(raw_stdin)
            if not isinstance(ctx, dict):
                ctx = {}
        except json.JSONDecodeError:
            ctx = {}
    else:
        ctx = {}

    tom_max_bytes = int(os.environ.get("CLAUDE_MEM_TOM_MAX_BYTES", str(DEFAULT_TOM_MAX_BYTES)))
    try:
        result = handle_hook(
            ctx,
            event_override=args.event,
            db_path=Path(args.db) if args.db else None,
            tom_path=resolve_tom_path(args.tom_file),
            tom_max_bytes=tom_max_bytes,
        )
        # Only SessionStart emits banner JSON (`emit_collecting_banners`).
        # All other events emit empty stdout so `emit_blocking` treats exit 0 as Allow.
        if result["event"] == "SessionStart" and result["banner"]:
            print(json.dumps({"banner": result["banner"]}))
    except Exception:
        # Fail-open contract: never block or crash goose.
        return 0
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
