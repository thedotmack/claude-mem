"""Tests for corpus classification, query stemming, reviewed decisions, and structural code trace."""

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
import main
import postings
import workspace
from recall import Index


def init_git(repo, files):
    repo.mkdir(parents=True, exist_ok=True)
    for rel, body in files.items():
        target = repo / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(body, encoding="utf-8")
    env = {
        **os.environ,
        "GIT_AUTHOR_NAME": "Test",
        "GIT_AUTHOR_EMAIL": "test@example.com",
        "GIT_COMMITTER_NAME": "Test",
        "GIT_COMMITTER_EMAIL": "test@example.com",
    }
    for args in (["init", "-b", "main"], ["add", "."], ["commit", "-m", "init"]):
        subprocess.run(
            ["git", *args], cwd=repo, env=env, check=True, stdout=subprocess.DEVNULL
        )


class CorpusTraceDecisionTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()
        self.home = self.root / "home"
        self.home.mkdir(mode=0o700)
        self.data_dir = self.home / ".claude-mem"
        self.data_dir.mkdir(mode=0o700)
        self.ri_home = self.home / ".claude-mem-lab" / "ri"
        self.env_patch = patch.dict(
            os.environ,
            {
                "HOME": str(self.home),
                "CLAUDE_MEM_DATA_DIR": str(self.data_dir),
                "CMEM_REPO_HOME": str(self.ri_home),
            },
            clear=False,
        )
        self.env_patch.start()
        self.addCleanup(self.env_patch.stop)
        for mod in (indexer, main, workspace):
            p = patch.object(mod, "HOME", self.ri_home)
            p.start()
            self.addCleanup(p.stop)

    def test_classification_stemming_and_census(self):
        self.assertEqual(corpus.classify_file("src/auth.ts"), ("code", None))
        self.assertEqual(corpus.classify_file("tests/auth.test.ts"), ("test", None))
        self.assertEqual(corpus.classify_file("gen/api.generated.ts"), ("generated", None))
        self.assertEqual(corpus.classify_file("proto/user_pb2.py"), ("generated", None))
        self.assertEqual(
            corpus.classify_file("tests/__fixtures__/sample.ts"),
            ("fixture", "**/__fixtures__/"),
        )
        self.assertLess(corpus.role_weight("gen/api.generated.ts"), 1.0)
        self.assertLess(corpus.role_weight("tests/__fixtures__/sample.ts"), 1.0)

        self.assertIn("cache", postings.stem_variants("caching"))
        self.assertIn("evict", postings.stem_variants("eviction"))
        self.assertIn("retry", postings.stem_variants("retries"))

        repo = self.root / "work" / "acme-billing"
        init_git(
            repo,
            {
                "package.json": json.dumps({"name": "@acme/billing-engine"}),
                "src/cache.ts": "export function cacheRecord(id: string) { return id; }\n",
                "src/cache.generated.ts": "export function cacheRecord(id: string) { return id; }\n",
                "tests/__fixtures__/cache.ts": "export function cacheRecord(id: string) { return id; }\n",
                "tests/cache.test.ts": "export function testCache() { return true; }\n",
            },
        )
        tokens = corpus.derive_project_name_tokens(repo)
        self.assertIn("billing", tokens)

        report = corpus.census_repo(repo)
        self.assertEqual(report["by_role"]["generated"], 1)
        self.assertEqual(report["by_role"]["fixture"], 1)
        self.assertEqual(report["by_role"]["test"], 1)
        self.assertEqual(report["recommended_excludes"][0]["pattern"], "**/__fixtures__/")

        buf = io.StringIO()
        with redirect_stdout(buf):
            workspace.cli(["census", str(repo)])
        cli_report = json.loads(buf.getvalue())
        self.assertEqual(cli_report["by_role"]["fixture"], 1)

        # Stemming matches `caching` to `cache.ts` and ranks hand-written code first
        with closing(indexer.db()) as c:
            indexer.scan(c, repo, fingerprints=True)
            rows = Index(c, str(repo), query="caching").rank("caching", expand=False)
        self.assertTrue(rows)
        self.assertEqual(rows[0][0], "src/cache.ts")

    def test_reviewed_decisions_supersede_and_track_file_changes(self):
        repo = self.root / "work" / "ledger-app"
        init_git(
            repo,
            {
                "src/ledger.ts": "export function writeLedgerEntry(n: number) { return n * 100; }\n",
                "docs/policy.md": "# Ledger policy\nAlways store integer cents.\n",
            },
        )
        workspace.cli(["enable", str(repo), "--recall", "--no-watch"])

        prev = os.getcwd()
        os.chdir(repo)
        try:
            buf1 = io.StringIO()
            with redirect_stdout(buf1):
                workspace.cli(
                    [
                        "decision",
                        "src/ledger.ts",
                        "--approach",
                        "Store ledger amounts as decimal strings",
                        "--reason",
                        "Initial billing prototype convention",
                        "--evidence",
                        "Early spike review",
                    ]
                )
            first = json.loads(buf1.getvalue())
            self.assertEqual(first["status"], "current")

            buf2 = io.StringIO()
            with redirect_stdout(buf2):
                workspace.cli(
                    [
                        "decision",
                        "src/ledger.ts",
                        "--approach",
                        "Store ledger amounts in integer cents only",
                        "--reason",
                        "Avoid floating point rounding drift",
                        "--evidence",
                        "Billing audit signoff",
                    ]
                )
            second = json.loads(buf2.getvalue())
            self.assertGreater(second["id"], first["id"])

            # Decisions also work on non-parsed fingerprinted files like markdown
            buf3 = io.StringIO()
            with redirect_stdout(buf3):
                workspace.cli(
                    [
                        "decision",
                        "docs/policy.md",
                        "--approach",
                        "Keep integer cents rule documented",
                        "--reason",
                        "Shared source of truth for onboarding",
                        "--evidence",
                        "Team review signoff",
                    ]
                )
            self.assertEqual(json.loads(buf3.getvalue())["path"], "docs/policy.md")

            listed_buf = io.StringIO()
            with redirect_stdout(listed_buf):
                workspace.cli(["decisions", "src/ledger.ts"])
            rows = json.loads(listed_buf.getvalue())
            self.assertEqual(len(rows), 2)
            self.assertEqual(rows[0]["status"], "current")
            self.assertEqual(rows[0]["approach"], "Store ledger amounts in integer cents only")
            self.assertEqual(rows[1]["status"], "superseded")
        finally:
            os.chdir(prev)

        # Editing the file + refreshing marks the old fingerprint as changed
        (repo / "src/ledger.ts").write_text(
            "export function writeLedgerEntry(n: number) { return Math.round(n * 100); }\n",
            encoding="utf-8",
        )
        workspace.cli(["refresh"])
        with closing(indexer.db()) as c:
            after = list(lessons.entries(c, str(repo), "src/ledger.ts"))
        self.assertEqual(after[0]["status"], "changed")

    def test_graph_trace_blast_radius_staleness_decisions_and_mcp_boundaries(self):
        repo = self.root / "work" / "payments"
        init_git(
            repo,
            {
                "src/money.ts": "export function toCents(n: number) { return Math.round(n * 100); }\n",
                "src/ledger.ts": (
                    "import { toCents } from './money';\n"
                    "export function writeLedgerEntry(n: number) {\n"
                    "  return toCents(n);\n"
                    "}\n"
                ),
                "src/checkout.ts": (
                    "import { writeLedgerEntry } from './ledger';\n"
                    "export function completeCheckout(n: number) {\n"
                    "  return writeLedgerEntry(n);\n"
                    "}\n"
                ),
                "src/api.ts": (
                    "import { completeCheckout } from './checkout';\n"
                    "export function postOrder(n: number) {\n"
                    "  return completeCheckout(n);\n"
                    "}\n"
                ),
            },
        )
        # Opted in without recall -> trace_mcp stays disabled
        workspace.cli(["enable", str(repo), "--no-watch"])
        disabled = workspace.trace_mcp({"cwd": str(repo), "query": "writeLedgerEntry"})
        self.assertEqual(disabled["status"], "disabled")

        # Enable recall and record a reviewed decision
        workspace.cli(["enable", str(repo), "--recall", "--no-watch"])
        with closing(indexer.db()) as c:
            lessons.record(
                c,
                str(repo),
                "src/ledger.ts",
                "decision",
                {
                    "approach": "Store ledger amounts in integer cents only",
                    "reason": "Avoid floating point rounding drift",
                    "evidence": "Billing audit signoff",
                },
                share=True,
                at=1766300000000,
            )
            res = graph_trace.trace(c, str(repo), "writeLedgerEntry", max_depth=2)

        self.assertEqual(res["entry_points"][0]["path"], "src/ledger.ts")
        dep_paths = [(d["path"], d["depth"]) for d in res["blast_radius"]]
        self.assertIn(("src/checkout.ts", 1), dep_paths)
        self.assertIn(("src/api.ts", 2), dep_paths)
        self.assertEqual(res["dependencies"][0]["path"], "src/money.ts")
        self.assertEqual(len(res["reviewed_decisions"]), 1)
        self.assertEqual(res["reviewed_decisions"][0]["date"], "2025-12-21")
        self.assertTrue(res["snippets"])
        self.assertIn("export function writeLedgerEntry", res["snippets"][0]["content"])

        # MCP trace succeeds and renders Markdown with decisions, blast radius, and code
        ok = workspace.trace_mcp({"cwd": str(repo), "query": "writeLedgerEntry", "depth": 2})
        self.assertEqual(ok["status"], "ok")
        self.assertIn("### Reviewed Checkout Decisions", ok["text"])
        self.assertIn("Store ledger amounts in integer cents only", ok["text"])
        self.assertIn("### Blast Radius (Dependents)", ok["text"])
        self.assertIn("src/checkout.ts", ok["text"])
        self.assertIn("src/api.ts", ok["text"])

        # Modifying a neighbor flags ONLY the drifted file as stale
        (repo / "src/checkout.ts").write_text(
            "import { writeLedgerEntry } from './ledger';\nexport function completeCheckout(n: number) { return writeLedgerEntry(n + 1); }\n",
            encoding="utf-8",
        )
        drifted = workspace.trace_mcp({"cwd": str(repo), "query": "writeLedgerEntry"})
        self.assertEqual(drifted["status"], "ok")
        self.assertIn("### Modified Since Last Index", drifted["text"])
        self.assertIn("`src/checkout.ts`", drifted["text"])

        # Unenrolled directory returns non-error not_enrolled guidance
        other = self.root / "outside"
        other.mkdir()
        unenrolled = workspace.trace_mcp({"cwd": str(other), "query": "writeLedgerEntry"})
        self.assertEqual(unenrolled["status"], "not_enrolled")

        # Private query is refused cleanly
        private_res = workspace.trace_mcp(
            {"cwd": str(repo), "query": "<private>writeLedgerEntry</private>"}
        )
        self.assertEqual(private_res["status"], "not_enrolled")

        # Pause switch disables trace_mcp immediately
        (self.data_dir / "settings.json").write_text(
            json.dumps({"env": {"CLAUDE_MEM_REPO_RECALL_PAUSED": "true"}}),
            encoding="utf-8",
        )
        paused = workspace.trace_mcp({"cwd": str(repo), "query": "writeLedgerEntry"})
        self.assertEqual(paused["status"], "disabled")


if __name__ == "__main__":
    unittest.main()
