"""Corpus classification, generated-file detection, project-name de-biasing, and census.

Portions adapted from Google LLC's SpannerCG (cloudspannerecosystem/spannercg):
  - src/extraction/generated-detection.ts
  - src/census/census.ts
  - src/search/query-utils.ts (deriveProjectNameTokens)
Licensed under the MIT License (Copyright 2026 Google LLC).
"""

import json
import os
import re
import subprocess
from collections import Counter
from pathlib import Path

from scope import SKIP, denied, eligible

# Pure path-based generated-file detector consulted at disambiguation/ranking time.
# Generated files stay indexed and reachable, but rank behind hand-written code.
GENERATED_PATTERNS = tuple(
    re.compile(p)
    for p in (
        # Go — protobuf / gRPC / pulsar / mockgen
        r"\.pb\.go$",
        r"\.pulsar\.go$",
        r"_grpc\.pb\.go$",
        r"_mock\.go$",
        r"_mocks\.go$",
        r"(?:^|/)mock_[^/]+\.go$",
        # TypeScript / JavaScript — codegen & vendored minified bundles
        r"\.generated\.[jt]sx?$",
        r"\.gen\.[jt]sx?$",
        r"\.pb\.[jt]s$",
        r"_pb\.[jt]s$",
        r"_grpc_pb\.[jt]s$",
        r"\.min\.m?js$",
        # Python — protobuf / gRPC
        r"_pb2(_grpc)?\.py$",
        r"_pb2\.pyi$",
        # C++ — protobuf
        r"\.pb\.(?:cc|h)$",
        # C# — protobuf / gRPC
        r"\.g\.cs$",
        r"Grpc\.cs$",
        # Java — protobuf / gRPC
        r"OuterClass\.java$",
        r"Grpc\.java$",
        # Swift — protobuf
        r"\.pb\.swift$",
        # Dart — build_runner / freezed / protobuf / chopper
        r"\.g\.dart$",
        r"\.freezed\.dart$",
        r"\.pb\.dart$",
        r"\.pbgrpc\.dart$",
        r"\.chopper\.dart$",
        # Rust — in-tree generated sources
        r"\.generated\.rs$",
    )
)

# High-confidence test-fixture directories (snippet/data trees, not real tests).
FIXTURE_DIR_SEGMENTS = (
    ("testdata", "**/testData/", True),
    ("__fixtures__", "**/__fixtures__/", False),
    ("__snapshots__", "**/__snapshots__/", False),
    ("__mocks__", "**/__mocks__/", False),
    ("fixtures", "**/fixtures/", False),
    ("testfixtures", "**/testFixtures/", True),
)

TEST_FILE_RE = re.compile(
    r"(?:\.(?:test|spec)\.[a-z0-9]+$|^test_[^/]+\.py$|_test\.(?:py|go)$)",
    re.IGNORECASE,
)

ROLE_WEIGHTS = {
    "code": 1.0,
    "test": 1.0,
    "generated": 0.35,
    "fixture": 0.25,
}


def is_generated_file(rel_path):
    """Return True when rel_path matches a known codegen or minified-bundle suffix."""
    norm = rel_path.replace("\\", "/")
    return any(pattern.search(norm) for pattern in GENERATED_PATTERNS)


def classify_file(rel_path):
    """Classify a repo-relative path into (role, fixture_pattern).

    Precedence: fixture dir > generated > test > code.
    """
    norm = rel_path.replace("\\", "/")
    segs = norm.split("/")
    lower_segs = [s.lower() for s in segs]
    for seg, pattern, case_insensitive in FIXTURE_DIR_SEGMENTS:
        hit = seg in lower_segs if case_insensitive else seg in segs
        if hit:
            return "fixture", pattern
    if is_generated_file(norm):
        return "generated", None
    if TEST_FILE_RE.search(segs[-1] if segs else ""):
        return "test", None
    return "code", None


def role_weight(rel_path):
    """Ranking multiplier that keeps real code ahead of generated stubs and fixtures."""
    role, _ = classify_file(rel_path)
    return ROLE_WEIGHTS[role]


def major_dir(rel_path):
    """Roll a repo-relative path up to its first two directory segments."""
    parts = rel_path.replace("\\", "/").split("/")[:-1]
    return "/".join(parts[:2]) if parts else "(root)"


def _normalize_token(raw):
    return re.sub(r"[^a-z0-9]", "", raw.lower())


def derive_project_name_tokens(root):
    """Tokens that name the project as a whole (length >= 5) for lexical de-biasing."""
    folder = Path(root)
    tokens = set()

    def add(raw):
        if not isinstance(raw, str) or not raw:
            return
        norm = _normalize_token(raw)
        if len(norm) >= 5:
            tokens.add(norm)
        for part in re.findall(
            r"[a-z0-9]{5,}", re.sub(r"([a-z0-9])([A-Z])", r"\1 \2", raw).lower()
        ):
            tokens.add(part)

    gomod = folder / "go.mod"
    if gomod.is_file():
        try:
            m = re.search(
                r"^\s*module\s+(\S+)",
                gomod.read_text(encoding="utf-8", errors="ignore")[:4096],
                re.MULTILINE,
            )
            if m:
                add(m.group(1).split("/")[-1])
        except OSError:
            pass

    pkg_json = folder / "package.json"
    if pkg_json.is_file():
        try:
            pkg = json.loads(
                pkg_json.read_text(encoding="utf-8", errors="ignore")[:16384]
            )
            name = pkg.get("name") if isinstance(pkg, dict) else None
            if isinstance(name, str):
                add(re.sub(r"^@[^/]+/", "", name))
        except (OSError, ValueError):
            pass

    pyproject = folder / "pyproject.toml"
    if pyproject.is_file():
        try:
            text = pyproject.read_text(encoding="utf-8", errors="ignore")[:8192]
            m = re.search(r'^\s*name\s*=\s*["\']([^"\']+)["\']', text, re.MULTILINE)
            if m:
                add(m.group(1))
        except OSError:
            pass

    add(folder.resolve().name)
    return tokens


def _list_repo_files(root, patterns=()):
    folder = Path(root).resolve()
    if (folder / ".git").exists():
        try:
            raw = subprocess.check_output(
                [
                    "git",
                    "--no-optional-locks",
                    "-c",
                    "core.fsmonitor=false",
                    "-c",
                    "core.hooksPath=/dev/null",
                    "-c",
                    "log.showSignature=false",
                    "-C",
                    str(folder),
                    "ls-files",
                    "-z",
                    "-co",
                    "--exclude-standard",
                ],
                stderr=subprocess.DEVNULL,
                timeout=20,
                env={
                    **os.environ,
                    "GIT_NO_LAZY_FETCH": "1",
                    "GIT_TERMINAL_PROMPT": "0",
                },
            )
            names = [n for n in raw.decode(errors="replace").split("\0") if n]
            # A conflicted path appears once per merge stage in the Git index.
            return [
                n
                for n in dict.fromkeys(names)
                if eligible(Path(n))
                and not (patterns and denied(folder / n, patterns))
                and (folder / n).is_file()
            ]
        except (OSError, subprocess.SubprocessError):
            pass
    found = []
    for cur, dirs, files in os.walk(folder):
        dirs[:] = [
            d
            for d in dirs
            if d not in SKIP
            and not d.startswith(".")
            and not (patterns and denied(Path(cur, d), patterns))
        ]
        for name in files:
            full = Path(cur, name)
            rel = full.relative_to(folder)
            if eligible(rel) and not (patterns and denied(full, patterns)):
                found.append(rel.as_posix())
    return found


def census_repo(root, patterns=()):
    """Read-only corpus report classifying code, tests, fixtures, and generated files."""
    folder = Path(root).resolve()
    files = _list_repo_files(folder, patterns)
    by_role = Counter()
    by_lang = Counter()
    fixture_hits = Counter()
    top_dirs = Counter()

    for rel in files:
        role, fix_pat = classify_file(rel)
        by_role[role] += 1
        ext = Path(rel).suffix.lstrip(".").lower() or "other"
        by_lang[ext] += 1
        if fix_pat:
            fixture_hits[fix_pat] += 1
        else:
            top_dirs[major_dir(rel)] += 1

    recommended = [
        {
            "pattern": pat,
            "files": count,
            "reason": "Test fixture or snapshot directory that can dilute symbol search",
        }
        for pat, count in fixture_hits.most_common()
    ]
    return {
        "repo": folder.name,
        "total_files": len(files),
        "indexable_files": len(files) - by_role["fixture"],
        "by_role": {
            "code": by_role["code"],
            "test": by_role["test"],
            "fixture": by_role["fixture"],
            "generated": by_role["generated"],
        },
        "languages": [
            {"ext": ext, "files": count} for ext, count in by_lang.most_common(10)
        ],
        "top_dirs": [
            {"dir": d, "files": count} for d, count in top_dirs.most_common(10)
        ],
        "recommended_excludes": recommended,
    }
