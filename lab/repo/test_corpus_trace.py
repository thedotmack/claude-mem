"""Tests for SpannerCG-adapted corpus classification, stem/de-bias ranking, census, and BFS trace."""

import io
import json
import os
import subprocess
import tempfile
import unittest
from contextlib import closing, redirect_stdout
from pathlib import Path
from unittest.mock import patch

import corpus
import graph_trace
import indexer
import lessons
import postings
import workspace
from recall import Index


def init_repo(path, files):
    path.mkdir(parents=True, exist_ok=True)
    for rel, body in files.items():
        target = path / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(body, encoding="utf-8")
    env = {
        **os.environ,
        "GIT_AUTHOR_NAME": "Tester",
        "GIT_AUTHOR_EMAIL": "tester@example.invalid",
        "GIT_COMMITTER_NAME": "Tester",
        "GIT_COMMITTER_EMAIL": "tester@example.invalid",
    }
    for args in (
        ["init", "-q", "-b", "main"],
        ["add", "."],
        ["commit", "-q", "-m", "init"],
    ):
        subprocess.run(["git", *args], cwd=path, env=env, check=True)


class CorpusAndTraceTests(unittest.TestCase):
    def test_generated_and_fixture_classification(self):
        self.assertTrue(corpus.is_generated_file("proto/billing.pb.go"))
        self.assertTrue(corpus.is_generated_file("src/schema.generated.ts"))
        self.assertTrue(corpus.is_generated_file("api/service_pb2.py"))
        self.assertFalse(corpus.is_generated_file("src/billing.ts"))

        self.assertEqual(
            corpus.classify_file("tests/__fixtures__/billing.ts"),
            ("fixture", "**/__fixtures__/"),
        )
        self.assertEqual(
            corpus.classify_file("src/schema.generated.ts"), ("generated", None)
        )
        self.assertEqual(
            corpus.classify_file("src/billing.test.ts"), ("test", None)
        )
        self.assertEqual(corpus.classify_file("src/billing.ts"), ("code", None))

    def test_stem_variants_and_ranking_demotes_generated_fixtures_and_project_name(self):
        self.assertIn("cache", postings.stem_variants("caching"))
        self.assertIn("evict", postings.stem_variants("eviction"))
        self.assertIn("retry", postings.stem_variants("retries"))
        self.assertIn("entry", postings.stem_variants("entries"))

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            repo = root / "acmesuite"
            init_repo(
                repo,
                {
                    "package.json": json.dumps({"name": "@acme/acmesuite"}),
                    "src/cache.ts": "export function evictCacheEntry(key: string) { return key; }\n",
                    "src/cache.generated.ts": "export function evictCacheEntry(key: string) { return key; }\n",
                    "tests/__fixtures__/cache.ts": "export function evictCacheEntry(key: string) { return key; }\n",
                    "src/acmesuite_banner.ts": "export function renderAcmesuiteBanner() { return 'hi'; }\n",
                },
            )
            with closing(indexer.db(root / "idx")) as c:
                indexer.scan(c, repo)

                # Exact symbol disambiguation puts real code ahead of generated & fixtures
                idx = Index(c, str(repo), query="evictCacheEntry")
                ranked = [p for p, _ in idx.rank("evictCacheEntry")]
                self.assertEqual(ranked[0], "src/cache.ts")

                # Stem expansion finds cache.ts from natural-language inflections
                idx2 = Index(c, str(repo), query="acmesuite caching eviction entries")
                ranked2 = [p for p, _ in idx2.rank("acmesuite caching eviction entries")]
                self.assertEqual(ranked2[0], "src/cache.ts")

                # Census recommends excluding __fixtures__ while counting code vs generated
                report = corpus.census_repo(repo)
                self.assertEqual(report["by_role"]["fixture"], 1)
                self.assertEqual(report["by_role"]["generated"], 1)
                self.assertEqual(
                    report["recommended_excludes"][0]["pattern"], "**/__fixtures__/"
                )

    def test_trace_bfs_blast_radius_staleness_and_reviewed_decisions(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            repo = root / "payments"
            init_repo(
                repo,
                {
                    "src/ledger.ts": "export function writeLedgerEntry(amount: number) {\n  return amount * 100;\n}\n",
                    "src/checkout.ts": "import { writeLedgerEntry } from './ledger';\nexport function submitPayment(n: number) {\n  return writeLedgerEntry(n);\n}\n",
                    "src/api.ts": "import { submitPayment } from './checkout';\nexport function handleCheckout(n: number) {\n  return submitPayment(n);\n}\n",
                    "src/secret_notes.ts": "export function writeLedgerEntry() { return 0; }\n",
                },
            )
            ri = root / "ri"
            with closing(indexer.db(ri)) as c:
                indexer.scan(c, repo, fingerprints=True)
                lessons.record(
                    c,
                    str(repo),
                    "src/ledger.ts",
                    "decision",
                    {
                        "approach": "Store ledger amounts in integer cents only",
                        "reason": "Avoid floating point rounding drift across currencies",
                        "evidence": "Billing audit signoff",
                    },
                    share=True,
                    at=1_766_300_000_000,
                )
                # Modify checkout.ts on disk without rescanning to test per-file staleness
                (repo / "src/checkout.ts").write_text(
                    "import { writeLedgerEntry } from './ledger';\nexport function submitPayment(n: number) { return writeLedgerEntry(n + 1); }\n",
                    encoding="utf-8",
                )
                res = graph_trace.trace(
                    c,
                    str(repo),
                    "writeLedgerEntry",
                    max_depth=2,
                    patterns=[str(repo / "src/secret_notes.ts")],
                )
                self.assertEqual(res["entry_points"][0]["path"], "src/ledger.ts")
                self.assertNotIn(
                    "src/secret_notes.ts", [e["path"] for e in res["entry_points"]]
                )
                # Blast radius reaches checkout.ts (depth 1) and api.ts (depth 2)
                blast = {(b["path"], b["depth"]) for b in res["blast_radius"]}
                self.assertIn(("src/checkout.ts", 1), blast)
                self.assertIn(("src/api.ts", 2), blast)
                # Per-file staleness flags ONLY modified checkout.ts while keeping ledger.ts snippet
                self.assertEqual(res["stale_files"], ["src/checkout.ts"])
                self.assertEqual(res["snippets"][0]["path"], "src/ledger.ts")
                self.assertIn("   1 | export function writeLedgerEntry", res["snippets"][0]["content"])
                # Reviewed decision surfaces right at the top with date + priority
                self.assertEqual(len(res["reviewed_decisions"]), 1)
                self.assertEqual(res["reviewed_decisions"][0]["date"], "2025-12-21")
                self.assertIn("supersedes", res["reviewed_decisions"][0]["priority"])

                md = graph_trace.format_trace_markdown(res)
                self.assertIn("### Reviewed Checkout Decisions", md)
                self.assertIn("### Modified Since Last Index", md)
                self.assertIn("### Blast Radius (Dependents)", md)
                self.assertIn("`src/api.ts`", md)

            # Verify CLI census runs read-only without prior enrollment
            buf = io.StringIO()
            with (
                patch.object(workspace, "HOME", ri),
                patch.object(indexer, "HOME", ri),
                redirect_stdout(buf),
            ):
                workspace.cli(["census", str(repo)])
            census_out = json.loads(buf.getvalue())
            self.assertEqual(census_out["repo"], "payments")
            self.assertGreaterEqual(census_out["total_files"], 4)

    def test_mcp_trace_stdin_roundtrip_respects_opt_in_pause_and_unenrolled(self):
        import sys

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            repo = root / "payments"
            other = root / "other"
            other.mkdir()
            init_repo(
                repo,
                {
                    "src/ledger.ts": "export function writeLedgerEntry(n: number) {\n  return n * 100;\n}\n",
                    "src/checkout.ts": "import { writeLedgerEntry } from './ledger';\nexport function pay(n: number) { return writeLedgerEntry(n); }\n",
                },
            )
            ri = root / "ri"
            ri.mkdir(mode=0o700)
            mem = root / ".claude-mem"
            mem.mkdir(mode=0o700)
            with closing(indexer.db(ri)) as c:
                indexer.scan(c, repo, fingerprints=True)
            os.chmod(ri / "map.sqlite", 0o600)
            main_py = str(Path(__file__).with_name("main.py").resolve())

            def call_mcp(payload, *, extra_env=None):
                env = {
                    **os.environ,
                    "HOME": str(root),
                    "CMEM_REPO_HOME": str(ri),
                    "CLAUDE_MEM_DATA_DIR": str(mem),
                    **(extra_env or {}),
                }
                proc = subprocess.run(
                    [sys.executable, "-I", main_py, "deepwiki", "trace", "--mcp"],
                    input=json.dumps(payload),
                    env=env,
                    cwd=root,
                    capture_output=True,
                    text=True,
                    timeout=15,
                    check=True,
                )
                return json.loads(proc.stdout)

            # Disabled when workspace.json lacks recall=true
            (ri / "workspace.json").write_text(
                json.dumps({"folders": [str(repo)], "recall": False})
            )
            os.chmod(ri / "workspace.json", 0o600)
            self.assertEqual(
                call_mcp({"cwd": str(repo), "query": "writeLedgerEntry"})["status"],
                "disabled",
            )

            # Enabled -> returns ok trace with blast radius and snippet
            (ri / "workspace.json").write_text(
                json.dumps({"folders": [str(repo)], "recall": True})
            )
            os.chmod(ri / "workspace.json", 0o600)
            ok = call_mcp({"cwd": str(repo), "query": "writeLedgerEntry"})
            self.assertEqual(ok["status"], "ok")
            self.assertIn("src/checkout.ts", ok["text"])
            self.assertIn("writeLedgerEntry", ok["text"])

            # Paused -> disabled cleanly
            paused = call_mcp(
                {"cwd": str(repo), "query": "writeLedgerEntry"},
                extra_env={"CLAUDE_MEM_REPO_RECALL_PAUSED": "true"},
            )
            self.assertEqual(paused["status"], "disabled")

            # Unenrolled dir -> not_enrolled cleanly
            unenrolled = call_mcp({"cwd": str(other), "query": "writeLedgerEntry"})
            self.assertEqual(unenrolled["status"], "not_enrolled")


if __name__ == "__main__":
    unittest.main()
