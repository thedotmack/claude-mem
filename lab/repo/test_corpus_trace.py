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
    return env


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

    def test_census_counts_a_conflicted_file_once(self):
        repo = self.root / "work" / "conflict"
        env = init_git(
            repo, {"src/price.py": "price = 1\n", "test_price.py": "price = 2\n"}
        )

        def git(*args, check=True):
            return subprocess.run(
                ["git", *args], cwd=repo, env=env, check=check, capture_output=True
            )

        path = repo / "src/price.py"
        git("checkout", "-b", "side")
        path.write_text("price = 3\n", encoding="utf-8")
        git("commit", "-am", "side")
        git("checkout", "main")
        path.write_text("price = 2\n", encoding="utf-8")
        git("commit", "-am", "main")
        expected = corpus.census_repo(repo)
        self.assertEqual(expected["total_files"], 2)

        self.assertEqual(git("merge", "side", check=False).returncode, 1)
        self.assertEqual(len(git("ls-files", "-u").stdout.splitlines()), 3)
        self.assertEqual(corpus.census_repo(repo), expected)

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

    def test_explicit_trace_accepts_exact_symbols_without_keyword_tokens(self):
        repo = self.root / "work" / "exact-symbols"
        symbols = {"id": "short.py", "get": "getter.py", "隔振控制器": "controller.py"}
        init_git(repo, {
            path: f"def {symbol}(): return 1\n"
            for symbol, path in symbols.items()
        })
        workspace.cli(["enable", str(repo), "--recall", "--no-watch"])

        for symbol, path in symbols.items():
            with self.subTest(symbol=symbol):
                # The exact declaration was already indexed, even without word tokens.
                with closing(indexer.db()) as c:
                    trace = graph_trace.trace(c, str(repo), symbol)
                self.assertEqual(trace["entry_points"][0]["symbol"], symbol)

                result = workspace.trace_mcp({"cwd": str(repo), "query": symbol})
                self.assertEqual(result["status"], "ok")
                self.assertIn(f"`{path}:1` — `{symbol}`", result["text"])

                prev = os.getcwd()
                try:
                    os.chdir(repo)
                    out = io.StringIO()
                    with redirect_stdout(out):
                        workspace.cli(["trace", symbol, "--json"])
                finally:
                    os.chdir(prev)
                self.assertEqual(json.loads(out.getvalue())["entry_points"][0]["symbol"], symbol)

                # Passive prompt recall retains its existing keyword gate.
                self.assertEqual(workspace.build_packet({"cwd": str(repo), "prompt": symbol}), "")

        unknown = workspace.trace_mcp({"cwd": str(repo), "query": "不存在"})
        self.assertEqual(unknown["status"], "no_match")

        for query in ("", " ", "<private>id</private>", "<system>get</system>", "a" * 2001):
            with self.subTest(invalid=query[:20]):
                result = workspace.trace_mcp({"cwd": str(repo), "query": query})
                self.assertEqual(result["status"], "not_enrolled")

    def test_explicit_trace_resolves_indexed_file_names_and_paths(self):
        repo = self.root / "work" / "file-trace"
        init_git(repo, {
            "src/file.ts": "export function readValue() { return 1; }\n",
            "tests/file.ts": "export function testValue() { return 2; }\n",
            "src/file-helper.ts": "export function helper() { return 3; }\n",
            "src/隔振控制器.py": "def controller(): return 4\n",
            "src/app.ts": "import { readValue } from './file';\n",
            "src/app-helper.ts": "export function appHelper() { return 5; }\n",
        })
        workspace.cli(["enable", str(repo), "--recall", "--no-watch"])

        with closing(indexer.db()) as c:
            lessons.record(c, str(repo), "src/file.ts", "decision", {
                "approach": "Keep measurement units in SI",
                "reason": "Consistent inputs",
                "evidence": "Reviewed design",
            }, share=True)
            for query, paths in (
                ("file.ts", ["src/file.ts", "tests/file.ts"]),
                ("src/file.ts", ["src/file.ts"]),
                ("./tests/file.ts", ["tests/file.ts"]),
                ("隔振控制器.py", ["src/隔振控制器.py"]),
                ("src/隔振控制器.py", ["src/隔振控制器.py"]),
                ("src/app.ts", ["src/app.ts"]),
            ):
                with self.subTest(query=query):
                    result = graph_trace.trace(c, str(repo), query)
                    self.assertEqual([ep["path"] for ep in result["entry_points"]], paths)

            result = graph_trace.trace(c, str(repo), "src/file.ts")
            self.assertEqual(len(result["reviewed_decisions"]), 1)
            self.assertIn("Keep measurement units in SI", result["reviewed_decisions"][0]["rule"])
            self.assertIn("src/app.ts", [item["path"] for item in result["blast_radius"]])
            self.assertIn("export function readValue", result["snippets"][0]["content"])

        mcp = workspace.trace_mcp({"cwd": str(repo), "query": "隔振控制器.py"})
        self.assertEqual(mcp["status"], "ok")
        self.assertIn("src/隔振控制器.py", mcp["text"])
        self.assertIn("def controller()", mcp["text"])

        prev = os.getcwd()
        try:
            os.chdir(repo)
            out = io.StringIO()
            with redirect_stdout(out):
                workspace.cli(["trace", "src/file.ts", "--json"])
        finally:
            os.chdir(prev)
        self.assertEqual([ep["path"] for ep in json.loads(out.getvalue())["entry_points"]], ["src/file.ts"])
        self.assertEqual(workspace.build_packet({"cwd": str(repo), "prompt": "file.ts"}), "")

        (repo / "src/file.ts").write_text("export function readValue() { return 100; }\n")
        with closing(indexer.db()) as c:
            drifted = graph_trace.trace(c, str(repo), "src/file.ts")
        self.assertEqual(drifted["stale_files"], ["src/file.ts"])
        self.assertTrue(drifted["entry_points"][0]["stale"])
        self.assertEqual(drifted["snippets"], [])

    def test_trace_extensionless_basenames_preserves_symbol_queries(self):
        repo = self.root / "work" / "extensionless"
        init_git(repo, {
            "go": "#!/bin/sh\necho go\n",
            "scripts/启动": "#!/bin/sh\necho start\n",
            "get": "#!/bin/sh\necho get\n",
            "src/reader.py": "def get(): return 1\n",
        })
        workspace.cli(["enable", str(repo), "--recall", "--no-watch"])

        with closing(indexer.db()) as c:
            indexed = {p for (p,) in c.execute(
                "select path from files where root=?", (str(repo),)
            )}
            self.assertTrue({"go", "scripts/启动", "get", "src/reader.py"} <= indexed)
            for query, path, symbol in (
                ("./go", "go", None),
                ("go", "go", None),
                ("scripts/启动", "scripts/启动", None),
                ("启动", "scripts/启动", None),
                ("get", "src/reader.py", "get"),
                ("./get", "get", None),
                ("get", "get", None),
            ):
                with self.subTest(query=query, path=path):
                    patterns = ("src",) if query == "get" and path == "get" else ()
                    result = graph_trace.trace(c, str(repo), query, patterns=patterns)
                    self.assertEqual(
                        [(ep["path"], ep["symbol"]) for ep in result["entry_points"]],
                        [(path, symbol)],
                    )

        result = workspace.trace_mcp({"cwd": str(repo), "query": "启动"})
        self.assertEqual(result["status"], "ok")
        self.assertIn("scripts/启动", result["text"])
        self.assertEqual(workspace.build_packet({"cwd": str(repo), "prompt": "启动"}), "")

    def test_exact_file_trace_filters_and_orders_before_entry_cap(self):
        repo = self.root / "work" / "file-order"
        paths = ["a-policy/file.ts", "b/__fixtures__/file.ts"] + [
            f"{letter}/file.ts" for letter in "cdefgh"
        ]
        init_git(repo, {path: "export function value() { return 1; }\n" for path in paths})
        workspace.cli(["enable", str(repo), "--recall", "--no-watch"])

        with closing(indexer.db()) as c:
            indexed = {p for (p,) in c.execute(
                "select path from files where root=?", (str(repo),)
            )}
            self.assertTrue(set(paths) <= indexed)
            result = graph_trace.trace(c, str(repo), "file.ts", patterns=("a-policy",))
            self.assertEqual(
                [ep["path"] for ep in result["entry_points"]],
                [f"{letter}/file.ts" for letter in "cdefg"],
            )
            excluded = graph_trace.trace(c, str(repo), "a-policy/file.ts", patterns=("a-policy",))
            self.assertEqual(excluded["entry_points"], [])
            fixture = graph_trace.trace(c, str(repo), "b/__fixtures__/file.ts")
            self.assertEqual(
                [(ep["path"], ep["role"]) for ep in fixture["entry_points"]],
                [("b/__fixtures__/file.ts", "fixture")],
            )

    def test_ranked_trace_skips_deleted_files_before_entry_cap(self):
        repo = self.root / "work" / "ranked-deleted"
        paths = [f"src/{letter}.py" for letter in "abcdefghijk"]
        init_git(repo, {path: "def computeWidget(): return 1\n" for path in paths})
        workspace.cli(["enable", str(repo), "--recall", "--no-watch"])

        # A checkout may change before a manual refresh. The first five ranked
        # files no longer exist, but the next six are still available.
        for path in paths[:5]:
            (repo / path).unlink()
        (repo / paths[5]).write_text("def computeWidget(): return 100\n")
        with closing(indexer.db()) as c:
            indexed = {p for (p,) in c.execute(
                "select path from files where root=?", (str(repo),)
            )}
            self.assertEqual(indexed, set(paths))
            for query in ("computeWidget", "compute widget"):
                with self.subTest(query=query):
                    traced = graph_trace.trace(c, str(repo), query)
                    self.assertEqual([ep["path"] for ep in traced["entry_points"]], paths[5:10])
                    self.assertTrue(traced["entry_points"][0]["stale"])
                    self.assertEqual(traced["stale_files"], [paths[5]])
                    self.assertEqual([s["path"] for s in traced["snippets"]], paths[6:8])

        # Both public trace entry points must find a surviving declaration.
        mcp = workspace.trace_mcp({"cwd": str(repo), "query": "computeWidget"})
        with self.subTest(entry_point="MCP"):
            self.assertEqual(mcp["status"], "ok")
            self.assertIn("src/g.py:1", mcp["text"])
            self.assertNotIn("src/a.py", mcp["text"])
        prev = os.getcwd()
        try:
            os.chdir(repo)
            out = io.StringIO()
            with redirect_stdout(out):
                workspace.cli(["trace", "computeWidget", "--json"])
        finally:
            os.chdir(prev)
        self.assertEqual([ep["path"] for ep in json.loads(out.getvalue())["entry_points"]], paths[5:10])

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

    def test_stale_decision_is_marked_changed_and_withheld_without_refresh(self):
        repo = self.root / "work" / "no-watch-stale"
        init_git(
            repo,
            {
                "src/policy.ts": "export function enforceQuota(n: number) { return n <= 10; }\n",
            },
        )
        workspace.cli(["enable", str(repo), "--recall", "--no-watch"])
        with closing(indexer.db()) as c:
            lessons.record(
                c,
                str(repo),
                "src/policy.ts",
                "decision",
                {
                    "approach": "Keep quota ceiling fixed at ten requests",
                    "reason": "Protect downstream billing API",
                    "evidence": "Load test review",
                },
                share=True,
                at=1766300000000,
            )

        # Edit on disk WITHOUT refreshing the index
        (repo / "src/policy.ts").write_text(
            "export function enforceQuota(n: number) { return n <= 50; }\n",
            encoding="utf-8",
        )
        with closing(indexer.db()) as c:
            listed = list(lessons.entries(c, str(repo), "src/policy.ts"))
            traced = graph_trace.trace(c, str(repo), "enforceQuota")
        self.assertEqual(listed[0]["status"], "changed")
        self.assertEqual(traced["reviewed_decisions"], [])
        self.assertIn("src/policy.ts", traced["stale_files"])

    def test_watcher_refresh_preserves_fingerprints_and_markdown_decisions(self):
        repo = self.root / "work" / "watch-fp"
        init_git(
            repo,
            {
                "docs/policy.md": "# Retention\nKeep logs for 30 days.\n",
                "src/app.ts": "export function keepAlive() { return true; }\n",
            },
        )
        workspace.cli(["enable", str(repo), "--recall", "--no-watch"])
        with closing(indexer.db()) as c:
            lessons.record(
                c,
                str(repo),
                "docs/policy.md",
                "decision",
                {
                    "approach": "Keep retention period at thirty days",
                    "reason": "Compliance baseline for audit exports",
                    "evidence": "Security signoff",
                },
                share=True,
                at=1766300000000,
            )

        cfg = workspace.settings()
        cfg["watch"] = True
        workspace.save_settings(cfg)
        self.assertIn("trace", cfg.get("capabilities", []))

        def fake_watch(c, sel, active=None, refresh_root=None, tick=None):
            self.assertIsNotNone(refresh_root)
            refresh_root(str(repo))

        with patch("workspace.watch", side_effect=fake_watch):
            workspace.run_watch()

        with closing(indexer.db()) as c:
            stamp, digest = c.execute(
                "select stamp, digest from files where root=? and path=?",
                (str(repo), "docs/policy.md"),
            ).fetchone()
            listed = list(lessons.entries(c, str(repo), "docs/policy.md"))
        self.assertTrue(stamp.endswith(":v2"))
        self.assertTrue(digest and digest.startswith("content:"))
        self.assertEqual(listed[0]["status"], "current")

    def test_excluded_paths_never_leak_through_connection_or_via(self):
        repo = self.root / "work" / "exclude-leak"
        init_git(
            repo,
            {
                "src/start.ts": (
                    "import { secretBridge } from './secret/mid';\n"
                    "export function startFlow() { return secretBridge(); }\n"
                ),
                "src/secret/mid.ts": (
                    "import { finishFlow } from '../end';\n"
                    "export function secretBridge() { return finishFlow(); }\n"
                ),
                "src/end.ts": "export function finishFlow() { return 'ok'; }\n",
            },
        )
        workspace.cli(["enable", str(repo), "--recall", "--no-watch"])
        patterns = [str(repo / "src" / "secret")]
        with closing(indexer.db()) as c:
            traced = graph_trace.trace(
                c, str(repo), "startFlow finishFlow", max_depth=3, patterns=patterns
            )
        md = graph_trace.format_trace_markdown(traced)
        self.assertNotIn("secret/mid.ts", md)
        self.assertEqual(traced["connection"], [])
        for item in (*traced["blast_radius"], *traced["dependencies"]):
            self.assertNotIn("secret/mid.ts", item["path"])
            self.assertNotIn("secret/mid.ts", item["via"])

    def test_trace_resolves_explicit_node_module_extensions(self):
        repo = self.root / "work" / "node-modules"
        source = "src/entry.mts"
        matches = {
            "./esm.mjs": "src/esm.mts",
            "./common.cjs": "src/common.cts",
            "./actual.mjs": "src/actual.mjs",
            "./actual.cjs": "src/actual.cjs",
            "./types.mjs": "src/types.d.mts",
            "./types.cjs": "src/types.d.cts",
            "./normal.js": "src/normal.ts",
            "./plain": "src/plain.ts",
        }
        specs = (*matches, "./missing.mjs", "./missing.cjs", "./folder.mjs")
        files = {source: "\n".join(f'import "{spec}";' for spec in specs) + "\n"}
        files.update({path: "export {};\n" for path in matches.values()})
        files["src/actual.cjs"] = "module.exports = {};\n"
        # Lookalike files must not steal the module-format-specific edge.
        files.update({
            path: "export {};\n"
            for path in (
                "src/esm.ts", "src/common.ts", "src/esm.d.mts", "src/common.d.cts",
                "src/actual.mts", "src/actual.cts", "src/missing.ts",
                "src/missing.cjs.ts", "src/folder/index.ts",
            )
        })
        init_git(repo, files)
        with closing(indexer.db()) as c:
            indexer.scan(c, repo, fingerprints=True)
            result = graph_trace.trace(c, str(repo), source, max_depth=1)
            targets = {row["path"] for row in result["dependencies"]}
            for spec, target in matches.items():
                with self.subTest(spec=spec):
                    self.assertIn(target, targets)
                    reverse = graph_trace.trace(c, str(repo), target, max_depth=1)
                    self.assertIn(source, {row["path"] for row in reverse["blast_radius"]})
            for unwanted in files.keys() - {source, *matches.values()}:
                with self.subTest(unwanted=unwanted):
                    self.assertNotIn(unwanted, targets)
            self.assertEqual(targets, set(matches.values()))

    def test_refresh_rebuilds_legacy_module_edges_without_reparsing(self):
        repo = self.root / "work" / "legacy-node-modules"
        init_git(
            repo,
            {
                "src/entry.mts": 'import "./mod.mjs";\n',
                "src/mod.mts": "export {};\n",
                "src/mod.ts": "export {};\n",
            },
        )
        root = str(repo)
        with closing(indexer.db()) as c:
            indexer.scan(c, repo, fingerprints=True)
            # An index from before the resolver update has the wrong edge and
            # the legacy exclusion-only policy key (empty when no exclusions).
            with c:
                c.execute("delete from scan_scope where root=?", (root,))
                c.execute("delete from edges where root=?", (root,))
                c.execute(
                    "insert into edges values(?,?,?)",
                    (root, "src/entry.mts", "src/mod.ts"),
                )
            with patch.object(indexer, "rebuild_edges", wraps=indexer.rebuild_edges) as rebuild:
                _, parsed = indexer.scan(c, repo, fingerprints=True)
                self.assertEqual(parsed, 0)
                self.assertEqual(rebuild.call_count, 1)
                result = graph_trace.trace(c, root, "src/entry.mts", max_depth=1)
                self.assertEqual(
                    [row["path"] for row in result["dependencies"]], ["src/mod.mts"]
                )
                indexer.scan(c, repo, fingerprints=True)
                self.assertEqual(rebuild.call_count, 1)

    def test_refresh_prunes_replaced_symbol_facts_but_keeps_shared_ones(self):
        first = self.root / "work" / "first"
        second = self.root / "work" / "second"
        path = "src/calculate.py"
        body = "def originalCalculation(): return 1\n"
        init_git(first, {path: body})
        init_git(second, {path: body})
        with closing(indexer.db()) as c:
            for repo in (first, second):
                indexer.scan(c, repo, fingerprints=True)
            old_digest = c.execute(
                "select digest from files where root=? and path=?", (str(first), path)
            ).fetchone()[0]
            decision_id = lessons.record(
                c, str(first), path, "decision",
                {
                    "approach": "Use integer arithmetic",
                    "reason": "Avoid rounding drift",
                    "evidence": "Reviewed unit tests",
                },
            )

            def assert_only_live_facts():
                self.assertEqual(
                    {row[0] for row in c.execute("select digest from facts")},
                    {row[0] for row in c.execute("select distinct digest from files")},
                )
                self.assertEqual(
                    c.execute(
                        "select count(*) from symterms where ident not in "
                        "(select rowid from facts)"
                    ).fetchone()[0],
                    0,
                )

            # An index created by the old scanner can already contain
            # obsolete facts. The next real replacement should collect them.
            obsolete = indexer.parse("py", b"def obsoleteCalculation(): return 0")
            with c:
                c.execute("insert into facts values(?,?,?,?,?)", ("legacy", *obsolete))
                postings.add_symbols(c, "legacy", obsolete[0])

            for i in range(5):
                (first / path).write_text(
                    f"def calculationRevision{i}(): return {i}\n", encoding="utf-8"
                )
                indexer.scan(c, first, fingerprints=True)
                self.assertIsNotNone(
                    c.execute("select 1 from facts where digest=?", (old_digest,)).fetchone()
                )
                result = graph_trace.trace(c, str(second), "originalCalculation")
                self.assertEqual(result["entry_points"][0]["path"], path)
                assert_only_live_facts()

            (second / path).write_text(
                "def finalCalculation(): return 2\n", encoding="utf-8"
            )
            indexer.scan(c, second, fingerprints=True)
            assert_only_live_facts()
            self.assertIsNone(
                c.execute("select 1 from facts where digest=?", (old_digest,)).fetchone()
            )
            self.assertEqual(
                c.execute("select count(*) from facts").fetchone()[0], 2
            )
            decision = list(lessons.entries(c, str(first), path))[0]
            self.assertEqual((decision["id"], decision["status"]), (decision_id, "changed"))
            self.assertEqual(decision["approach"], "Use integer arithmetic")

            # A timestamp-only touch does not invalidate shared facts or prune.
            st = (first / path).stat()
            os.utime(first / path, ns=(st.st_atime_ns, st.st_mtime_ns + 1_000_000))
            with patch.object(indexer, "prune_facts", wraps=indexer.prune_facts) as prune:
                self.assertEqual(indexer.scan(c, first, fingerprints=True)[1], 0)
                prune.assert_not_called()
            assert_only_live_facts()

            # The path remains, but files beyond the parser limit have no facts.
            (first / path).write_text("#" * (512 * 1024 + 1), encoding="utf-8")
            indexer.scan(c, first, fingerprints=True)
            self.assertEqual(c.execute("select count(*) from facts").fetchone()[0], 1)
            self.assertEqual(c.execute(
                "select count(*) from symterms where ident not in (select rowid from facts)"
            ).fetchone()[0], 0)
            self.assertEqual(list(lessons.entries(c, str(first), path))[0]["id"], decision_id)

    def test_many_generated_importers_do_not_hide_real_callers(self):
        repo = self.root / "work" / "gen-flood"
        files = {
            "src/core.ts": "export function computeRate(x: number) { return x * 2; }\n",
            "src/z_real_caller.ts": (
                "import { computeRate } from './core';\n"
                "export function runBilling(x: number) { return computeRate(x); }\n"
            ),
        }
        for i in range(26):
            files[f"src/a_gen_{i:02d}.generated.ts"] = (
                "import { computeRate } from './core';\n"
                f"export function gen{i}(x: number) {{ return computeRate(x); }}\n"
            )
        init_git(repo, files)
        with closing(indexer.db()) as c:
            indexer.scan(c, repo, fingerprints=True)
            traced = graph_trace.trace(c, str(repo), "computeRate", max_depth=1)
        dep_paths = [d["path"] for d in traced["blast_radius"]]
        self.assertIn("src/z_real_caller.ts", dep_paths)
        self.assertFalse(any(p.endswith(".generated.ts") for p in dep_paths))

    def test_non_dict_package_json_does_not_break_index_or_recall(self):
        for payload in ("null", "[]", '"just-a-string"'):
            repo = self.root / "work" / f"bad-pkg-{abs(hash(payload))}"
            init_git(
                repo,
                {
                    "package.json": payload,
                    "src/widget.ts": "export function buildWidget() { return 1; }\n",
                },
            )
            tokens = corpus.derive_project_name_tokens(repo)
            self.assertIsInstance(tokens, set)
            with closing(indexer.db()) as c:
                indexer.scan(c, repo, fingerprints=True)
                rows = Index(c, str(repo), query="buildWidget").rank("buildWidget")
            self.assertEqual(rows[0][0], "src/widget.ts")

    def test_trace_uses_indexed_physical_line_boundaries(self):
        cases = (
            ("plain-lf", " ", "\n", True),
            ("plain-crlf", " ", "\r\n", True),
            ("plain-no-eof", " ", "\n", False),
            ("unicode-lf", "\u2028", "\n", True),
            ("unicode-crlf", "\u2028", "\r\n", False),
            ("form-feed", "\f", "\n", True),
        )
        for name, separator, newline, final_newline in cases:
            with self.subTest(name=name):
                repo = self.root / "work" / name
                path = "src/measure.py"
                source_lines = [
                    f"# pre{separator}amble",
                    "",
                    "def measure_gain():",
                    f"    return 1  # cal{separator}ibration",
                ]
                source = newline.join(source_lines) + (newline if final_newline else "")
                init_git(repo, {path: source})
                with closing(indexer.db()) as c:
                    indexer.scan(c, repo, fingerprints=True)
                    result = graph_trace.trace(c, str(repo), "measure_gain")
                    whole = graph_trace.trace(c, str(repo), path)
                self.assertEqual(result["entry_points"][0]["line"], 3)
                snippet = result["snippets"][0]
                self.assertEqual((snippet["start_line"], snippet["end_line"]), (3, 4))
                self.assertFalse(snippet["truncated"])
                self.assertEqual(
                    snippet["content"],
                    "\n".join(f"{i:4d} | {line}" for i, line in enumerate(source_lines[2:], 3)),
                )
                all_lines = whole["snippets"][0]
                self.assertEqual((all_lines["start_line"], all_lines["end_line"]), (1, 4))
                self.assertFalse(all_lines["truncated"])
                self.assertEqual(
                    all_lines["content"],
                    "\n".join(f"{i:4d} | {line}" for i, line in enumerate(source_lines, 1)),
                )

    def test_snippet_preserves_final_blank_line_without_phantom_eof_line(self):
        target = self.root / "sample.py"
        for source in (b"# line\n\n", b"# line\r\n\r\n"):
            with self.subTest(source=source):
                target.write_bytes(source)
                body, truncated, lo, hi = graph_trace._read_numbered_snippet(
                    self.root, target.name, 1, 35
                )
                self.assertEqual((lo, hi), (1, 2))
                self.assertFalse(truncated)
                self.assertEqual(body, "   1 | # line\n   2 | ")
        target.write_bytes(b"")
        self.assertEqual(
            graph_trace._read_numbered_snippet(self.root, target.name, 1, 35),
            (None, False, 1, 1),
        )

    def test_long_declaration_snippet_is_explicitly_marked_truncated(self):
        repo = self.root / "work" / "long-fn"
        body_lines = ["export function veryLongWorkflow(x: number) {"]
        for i in range(1, 50):
            body_lines.append(f"  x += {i};")
        body_lines.append("  return x;")
        body_lines.append("}")
        init_git(repo, {"src/long.ts": "\n".join(body_lines) + "\n"})
        with closing(indexer.db()) as c:
            indexer.scan(c, repo, fingerprints=True)
            traced = graph_trace.trace(c, str(repo), "veryLongWorkflow")
        self.assertTrue(traced["snippets"])
        snippet = traced["snippets"][0]
        self.assertTrue(snippet["truncated"])
        self.assertIn("truncated at line 35 of 52", snippet["content"])
        md = graph_trace.format_trace_markdown(traced)
        self.assertIn("(partial)", md)

    def test_character_budget_snippet_reports_only_returned_source_lines(self):
        repo = self.root / "work" / "long-lines"
        body_lines = [
            "// preamble", "", "// declaration starts on line 4",
            "export function wideWorkflow() {",
        ]
        body_lines.extend(f"  // {i:02}: " + "x" * 470 for i in range(50))
        body_lines.append("}")
        init_git(repo, {"src/wide.ts": "\n".join(body_lines) + "\n"})
        with closing(indexer.db()) as c:
            indexer.scan(c, repo, fingerprints=True)
            traced = graph_trace.trace(c, str(repo), "wideWorkflow")

        snippet = traced["snippets"][0]
        self.assertTrue(snippet["truncated"])
        self.assertEqual(snippet["start_line"], 4)
        self.assertLess(snippet["end_line"], 38)  # 35-line cap alone is not enough.
        numbered = snippet["content"].split("\n")[:-1]
        self.assertEqual(
            numbered,
            [
                f"{i:4d} | {body_lines[i - 1]}"
                for i in range(snippet["start_line"], snippet["end_line"] + 1)
            ],
        )
        self.assertLessEqual(len(snippet["content"]), 12000)
        next_line = snippet["end_line"] + 1
        self.assertGreater(
            len(snippet["content"]) + 1 + len(f"{next_line:4d} | {body_lines[next_line - 1]}"),
            12000,
        )
        self.assertIn("character budget", snippet["content"])
        self.assertIn(
            f"`src/wide.ts:4-{snippet['end_line']}` (partial)",
            graph_trace.format_trace_markdown(traced),
        )

    def test_single_oversize_line_is_marked_partial_and_keeps_its_line_number(self):
        repo = self.root / "work" / "one-wide-line"
        body = "export const wideValue = '" + "x" * 13000 + "';"
        init_git(repo, {"src/value.ts": body + "\nexport const end = 1;\n"})
        with closing(indexer.db()) as c:
            indexer.scan(c, repo, fingerprints=True)
            traced = graph_trace.trace(c, str(repo), "src/value.ts")
        snippet = traced["snippets"][0]
        self.assertEqual((snippet["start_line"], snippet["end_line"]), (1, 1))
        self.assertTrue(snippet["truncated"])
        partial, marker = snippet["content"].split("\n")
        self.assertTrue(("   1 | " + body).startswith(partial))
        self.assertLess(len(partial), len(body))
        self.assertIn("within line 1", marker)
        self.assertEqual(len(snippet["content"]), 12000)

    def test_character_budget_is_shared_and_exact_fit_is_not_truncated(self):
        repo = self.root / "work" / "shared-budget"
        a = ["// " + "a" * 350 for _ in range(12)]
        b = ["// " + "b" * 350 for _ in range(30)]
        init_git(
            repo,
            {"a/sample.ts": "\n".join(a) + "\n", "b/sample.ts": "\n".join(b) + "\n"},
        )
        a_numbered = "\n".join(f"{i:4d} | {line}" for i, line in enumerate(a, 1))
        with closing(indexer.db()) as c:
            indexer.scan(c, repo, fingerprints=True)
            exact = graph_trace.trace(
                c, str(repo), "a/sample.ts", max_chars=len(a_numbered)
            )["snippets"][0]
            shared = graph_trace.trace(c, str(repo), "sample.ts")["snippets"]
        self.assertEqual(exact["content"], a_numbered)
        self.assertFalse(exact["truncated"])
        self.assertEqual(exact["end_line"], len(a))
        self.assertEqual(len(shared), 2)
        self.assertEqual(shared[0], exact)
        second = shared[1]
        self.assertTrue(second["truncated"])
        self.assertLess(second["end_line"], len(b))
        self.assertEqual(
            second["content"].split("\n")[:-1],
            [f"{i:4d} | {b[i - 1]}" for i in range(1, second["end_line"] + 1)],
        )
        self.assertLessEqual(sum(len(s["content"]) for s in shared), 12000)

    def test_local_only_decision_stays_local_in_mcp_trace_but_visible_in_cli(self):
        repo = self.root / "work" / "local-only-check"
        init_git(
            repo,
            {
                "src/billing.ts": "export function settleInvoice(n: number) { return n; }\n",
            },
        )
        workspace.cli(["enable", str(repo), "--recall", "--no-watch"])

        prev = os.getcwd()
        os.chdir(repo)
        try:
            buf = io.StringIO()
            with redirect_stdout(buf):
                workspace.cli(
                    [
                        "decision",
                        "src/billing.ts",
                        "--local-only",
                        "--approach",
                        "Keep internal billing note private locally",
                        "--reason",
                        "Should never be sent to an MCP model",
                        "--evidence",
                        "Local developer review",
                    ]
                )
            self.assertEqual(json.loads(buf.getvalue())["status"], "current")

            # Local CLI `decisions` and `trace` keep showing local-only entries
            listed_buf = io.StringIO()
            with redirect_stdout(listed_buf):
                workspace.cli(["decisions", "src/billing.ts"])
            listed = json.loads(listed_buf.getvalue())
            self.assertEqual(listed[0]["share"], 0)
            self.assertEqual(listed[0]["status"], "current")

            cli_trace_buf = io.StringIO()
            with redirect_stdout(cli_trace_buf):
                workspace.cli(["trace", "settleInvoice"])
            self.assertIn(
                "Keep internal billing note private locally", cli_trace_buf.getvalue()
            )
        finally:
            os.chdir(prev)

        # MCP trace must omit `--local-only` decisions so they never reach the model
        mcp_res = workspace.trace_mcp({"cwd": str(repo), "query": "settleInvoice"})
        self.assertEqual(mcp_res["status"], "ok")
        self.assertNotIn("Reviewed Checkout Decisions", mcp_res["text"])
        self.assertNotIn("Keep internal billing note private locally", mcp_res["text"])

    def test_prompt_recall_includes_shared_decision_and_ui_json_helpers(self):
        repo = self.root / "work" / "recall-decision"
        init_git(
            repo,
            {
                "src/retry.ts": "export function computeBackoff(attempt: number) { return attempt * 100; }\n",
                "src/client.ts": (
                    "import { computeBackoff } from './retry';\n"
                    "export function sendRequest(n: number) { return computeBackoff(n); }\n"
                ),
            },
        )
        workspace.cli(["enable", str(repo), "--recall", "--no-watch"])

        # State exposes enrolled checkout and capabilities including `ui`
        st = workspace.ui_state()
        self.assertTrue(st["enabled"])
        self.assertIn("ui", st["capabilities"])
        self.assertEqual(len(st["checkouts"]), 1)
        self.assertIn("src/retry.ts", st["checkouts"][0]["files"])

        # Recording a local-only decision via JSON request must NOT enter prompt recall
        local_save = workspace.record_decision_request(
            {
                "root": str(repo),
                "path": "src/retry.ts",
                "approach": "Private experiment retry cap only",
                "reason": "Testing locally before team signoff",
                "evidence": "Local scratch check",
                "share": False,
            }
        )
        self.assertTrue(local_save["ok"])
        packet_local = workspace.build_packet(
            {"cwd": str(repo), "prompt": "Where is computeBackoff?"}
        )
        self.assertIn("src/retry.ts", packet_local)
        self.assertNotIn("Reviewed decision", packet_local)

        # Recording a shared decision supersedes it and rides along in <= 800-char prompt recall
        shared_save = workspace.record_decision_request(
            {
                "root": str(repo),
                "path": "src/retry.ts",
                "approach": "Cap exponential backoff at five seconds",
                "reason": "Avoid worker timeout cascades",
                "evidence": "Load test signoff",
                "share": True,
            }
        )
        self.assertTrue(shared_save["ok"])
        packet = workspace.build_packet(
            {"cwd": str(repo), "prompt": "Where is computeBackoff?"}
        )
        self.assertLessEqual(len(packet), 800)
        self.assertIn("Reviewed decision", packet)
        self.assertIn("Cap exponential backoff at five seconds", packet)

        # Local preview JSON helper returns the same bounded packet without calling a model
        prev = workspace.preview_request(
            {"root": str(repo), "prompt": "Where is computeBackoff?"}
        )
        self.assertTrue(prev["ok"])
        self.assertIn("Cap exponential backoff at five seconds", prev["text"])

        # Path traversal and unenrolled checkouts are refused cleanly
        bad_path = workspace.record_decision_request(
            {
                "root": str(repo),
                "path": "../escape.ts",
                "approach": "Should never escape checkout",
                "reason": "Security boundary test",
                "evidence": "Unit test",
            }
        )
        self.assertFalse(bad_path["ok"])

        # Editing the file on disk withholds the stale decision from prompt recall
        (repo / "src/retry.ts").write_text(
            "export function computeBackoff(attempt: number) { return attempt * 500; }\n",
            encoding="utf-8",
        )
        packet_stale = workspace.build_packet(
            {"cwd": str(repo), "prompt": "Where is computeBackoff?"}
        )
        self.assertNotIn("Cap exponential backoff at five seconds", packet_stale)

    def test_ui_state_caps_growing_history_and_failure_notes_never_enter_decision_recall(self):
        repo = self.root / "work" / "history-cap"
        init_git(
            repo,
            {
                "src/queue.ts": "export function drainQueue() { return 0; }\n",
            },
        )
        workspace.cli(["enable", str(repo), "--recall", "--no-watch"])

        # A shared failure note must never be surfaced as a reviewed decision in prompt recall
        fail_save = workspace.record_decision_request(
            {
                "root": str(repo),
                "path": "src/queue.ts",
                "kind": "failure",
                "approach": "Tried unbounded parallel queue draining",
                "reason": "Exhausted SQLite lock timeout quickly",
                "evidence": "Observed crash in local test",
                "share": True,
            }
        )
        self.assertTrue(fail_save["ok"])
        packet = workspace.build_packet({"cwd": str(repo), "prompt": "Where is drainQueue?"})
        self.assertIn("src/queue.ts", packet)
        self.assertNotIn("Reviewed decision", packet)

        # Insert 65 entries directly to verify ui_state bounds output to MAX_UI_DECISIONS
        with closing(indexer.db()) as c:
            for i in range(65):
                lessons.record(
                    c,
                    str(repo),
                    "src/queue.ts",
                    "decision",
                    {
                        "approach": f"Keep batch size bounded at step {i:03d}",
                        "reason": "Stay within worker timeout budget",
                        "evidence": f"Benchmark iteration {i:03d}",
                    },
                    share=True,
                )
        st = workspace.ui_state()
        co = st["checkouts"][0]
        self.assertEqual(co["decisionCount"], 66)
        self.assertTrue(co["decisionsTruncated"])
        self.assertEqual(len(co["decisions"]), workspace.MAX_UI_DECISIONS)
        self.assertIn("step 064", co["decisions"][0]["approach"])

    def test_filter_candidates_checks_indexed_files_lesson_rules_and_all_current_decisions(self):
        repo = self.root / "work" / "cand-filter"
        files = {
            "src/ledger.ts": "export function writeLedger(n: number) { return n; }\n",
            "src/old.ts": "export function oldRule(n: number) { return n; }\n",
            "dist/output.js": "export const compiled = 1;\n",
        }
        for i in range(55):
            files[f"src/item_{i:02d}.ts"] = f"export function fn{i}() {{ return {i}; }}\n"
        init_git(repo, files)
        workspace.cli(["enable", str(repo), "--recall", "--no-watch"])

        # Record a current decision on src/old.ts FIRST, then 55 newer current decisions so
        # src/old.ts falls outside ui_state()'s 50-item cap.
        with closing(indexer.db()) as c:
            lessons.record(
                c,
                str(repo),
                "src/old.ts",
                "decision",
                {
                    "approach": "Keep legacy ledger totals in integer cents",
                    "reason": "Avoid floating point drift on old path",
                    "evidence": "Initial audit review",
                },
                share=True,
            )
            for i in range(55):
                lessons.record(
                    c,
                    str(repo),
                    f"src/item_{i:02d}.ts",
                    "decision",
                    {
                        "approach": f"Keep item rule {i:02d} deterministic",
                        "reason": "Ensure stable batch ordering",
                        "evidence": f"Batch test {i:02d}",
                    },
                    share=True,
                )

        st = workspace.ui_state()
        self.assertIn("candidates", st["capabilities"])
        shown_paths = {d["path"] for d in st["checkouts"][0]["decisions"]}
        self.assertNotIn("src/old.ts", shown_paths)

        filtered = workspace.filter_candidates_request(
            {
                "root": str(repo),
                "observations": [
                    # 1. Lists unindexed dist/output.js BEFORE indexed src/ledger.ts -> must skip dist/output.js and pick src/ledger.ts
                    {
                        "id": 201,
                        "title": "Store ledger amounts strictly in integer cents",
                        "subtitle": "Avoids floating point rounding drift",
                        "facts": None,
                        "files_modified": json.dumps(["dist/output.js", "src/ledger.ts"]),
                        "files_read": None,
                        "created_at_epoch": 1766300000,
                    },
                    # 2. Only references unindexed dist/output.js -> must be dropped
                    {
                        "id": 202,
                        "title": "Rebuild compiled output bundle cleanly",
                        "subtitle": "Generated artifact only",
                        "facts": None,
                        "files_modified": json.dumps(["dist/output.js"]),
                        "files_read": None,
                        "created_at_epoch": 1766295000,
                    },
                    # 3. Non-ASCII title with zero usable ASCII terms -> rejected by lessons.eligible()
                    {
                        "id": 203,
                        "title": "データベース接続のタイムアウト設定を統一する",
                        "subtitle": "Avoids random timeout failures",
                        "facts": None,
                        "files_modified": json.dumps(["src/ledger.ts"]),
                        "files_read": None,
                        "created_at_epoch": 1766290000,
                    },
                    # 4. Duplicates the older current decision beyond MAX_UI_DECISIONS (50) -> must be skipped
                    {
                        "id": 204,
                        "title": "Keep legacy ledger totals in integer cents",
                        "subtitle": "Avoid floating point drift on old path",
                        "facts": None,
                        "files_modified": json.dumps(["src/old.ts"]),
                        "files_read": None,
                        "created_at_epoch": 1766285000,
                    },
                ],
            }
        )
        self.assertTrue(filtered["ok"])
        self.assertEqual(len(filtered["candidates"]), 1)
        cand = filtered["candidates"][0]
        self.assertEqual(cand["observationId"], 201)
        self.assertEqual(cand["path"], "src/ledger.ts")

        # Approving the returned candidate must succeed cleanly via record_decision_request
        saved = workspace.record_decision_request(
            {
                "root": str(repo),
                "path": cand["path"],
                "approach": cand["approach"],
                "reason": cand["reason"],
                "evidence": cand["evidence"],
                "kind": "decision",
                "share": True,
            }
        )
        self.assertTrue(saved["ok"])

        # A long title and subtitle are trimmed to fit the 220-character decision limit
        long_res = workspace.filter_candidates_request(
            {
                "root": str(repo),
                "observations": [
                    {
                        "id": 206,
                        "title": "Use deterministic serialization across every single ledger settlement worker path and audit report pipeline without exception",
                        "subtitle": "Ensures bit-for-bit reproducible checksums across macOS and Linux runners during nightly reconciliation checks and compliance audits",
                        "files_modified": json.dumps(["dist/output.js", "src/ledger.ts"]),
                    }
                ],
            }
        )
        self.assertEqual([c["observationId"] for c in long_res["candidates"]], [206])
        lc = long_res["candidates"][0]
        self.assertEqual(lc["path"], "src/ledger.ts")
        self.assertLessEqual(len(f"{lc['approach']} | {lc['reason']} | {lc['evidence']}"), 220)

        # Emoji/astral characters count as 2 UTF-16 code units in JS; bounded candidates stay <= 220 UTF-16 units
        emoji_res = workspace.filter_candidates_request(
            {
                "root": str(repo),
                "observations": [
                    {
                        "id": 205,
                        "title": "🚀🔥✨ Keep ledger retries bounded cleanly 🚀🔥✨",
                        "subtitle": "Avoids cascading timeout failures during heavy settlement spikes across every single worker shard and nightly batch reconciliation job in production",
                        "facts": None,
                        "files_modified": json.dumps(["src/ledger.ts"]),
                        "files_read": None,
                        "created_at_epoch": 1766300000,
                    }
                ],
            }
        )
        self.assertTrue(emoji_res["ok"])
        self.assertEqual(len(emoji_res["candidates"]), 1)
        ec = emoji_res["candidates"][0]
        combined_emoji = f"{ec['approach']} | {ec['reason']} | {ec['evidence']}"
        self.assertLessEqual(len(combined_emoji.encode("utf-16-le")) // 2, 220)

        # Already-current observation IDs are reported in alreadyCurrentIds
        self.assertIn(204, filtered["alreadyCurrentIds"])

    def test_unenroll_preserves_decisions_when_parent_folder_still_covers_checkout(self):
        parent = self.root / "work" / "repos"
        checkout = parent / "nested"
        sibling = self.root / "work" / "repos-other"
        init_git(checkout, {"src/a.ts": "export const alpha = 1;\n"})
        init_git(sibling, {"src/b.ts": "export const beta = 2;\n"})

        # CLI enable can explicitly select both a directory and its child checkout.
        workspace.cli(
            ["enable", str(parent), str(checkout), str(sibling), "--no-watch"]
        )
        saved = workspace.record_decision_request(
            {
                "root": str(checkout),
                "path": "src/a.ts",
                "approach": "Keep the declaration stable",
                "reason": "Preserve callers",
                "evidence": "Reviewed regression",
                "share": False,
            }
        )
        self.assertTrue(saved["ok"])
        before = workspace.settings()
        state_before = workspace.ui_state()

        # Removing a checkout still covered by another selected folder cannot
        # unenroll it. Do not discard its reviewed decisions in the process.
        output = io.StringIO()
        with (
            patch("sys.stdin", io.StringIO(json.dumps({"root": str(checkout)}))),
            redirect_stdout(output),
        ):
            workspace.cli(["unenroll", "--json-request"])
        result = json.loads(output.getvalue())
        self.assertFalse(result["ok"])
        self.assertIn("parent folder", result["error"])
        self.assertEqual(workspace.settings(), before)
        self.assertEqual(workspace.ui_state(), state_before)
        self.assertEqual(workspace.sync_workspace(before), (2, 0))
        self.assertIn(
            saved["id"],
            [
                decision["id"]
                for item in workspace.ui_state()["checkouts"]
                if item["root"] == str(checkout)
                for decision in item["decisions"]
            ],
        )

        # A similarly named sibling directory is not a descendant.
        removed = workspace.unenroll_request({"root": str(sibling)})
        self.assertTrue(removed["ok"])
        self.assertEqual(removed["folders"], [str(parent), str(checkout)])
        # Removing the covering parent first keeps the explicit child enrollment.
        self.assertTrue(workspace.unenroll_request({"root": str(parent)})["ok"])
        self.assertEqual(workspace.settings()["folders"], [str(checkout)])
        self.assertEqual(
            workspace.ui_state()["checkouts"][0]["decisions"][0]["id"], saved["id"]
        )
        self.assertTrue(workspace.unenroll_request({"root": str(checkout)})["disabled"])

    def test_enroll_and_unenroll_manage_individual_repositories_cleanly(self):
        repo_a = self.root / "work" / "repo-alpha"
        repo_b = self.root / "work" / "repo-beta"
        not_git = self.root / "work" / "plain-dir"
        not_git.mkdir(parents=True)
        init_git(repo_a, {"src/a.ts": "export const alpha = 1;\n"})
        init_git(repo_b, {"src/b.ts": "export const beta = 2;\n"})

        # Non-git directory must be rejected
        bad = workspace.enroll_request({"root": str(not_git), "recall": True, "watch": False})
        self.assertFalse(bad["ok"])

        # Enroll first repository with recall=False, watch=False
        first = workspace.enroll_request({"root": str(repo_a), "recall": False, "watch": False})
        self.assertTrue(first["ok"])
        self.assertEqual(first["folders"], [str(repo_a.resolve())])
        self.assertFalse(first["recall"])
        self.assertFalse(first["watch"])
        st1 = workspace.ui_state()
        self.assertTrue(st1["enabled"])
        self.assertIn("manage", st1["capabilities"])
        self.assertEqual([c["root"] for c in st1["checkouts"]], [str(repo_a.resolve())])

        # Enrolling a second repository preserves the first AND preserves existing recall/watch choices
        second = workspace.enroll_request({"root": str(repo_b), "recall": True, "watch": True})
        self.assertTrue(second["ok"])
        self.assertEqual(
            second["folders"],
            [str(repo_a.resolve()), str(repo_b.resolve())],
        )
        self.assertFalse(second["recall"])
        self.assertFalse(second["watch"])

        # Unenrolling only repo_a drops repo_a and keeps repo_b active
        removed = workspace.unenroll_request({"root": str(repo_a)})
        self.assertTrue(removed["ok"])
        self.assertFalse(removed["disabled"])
        self.assertEqual(removed["folders"], [str(repo_b.resolve())])
        st2 = workspace.ui_state()
        self.assertEqual([c["root"] for c in st2["checkouts"]], [str(repo_b.resolve())])

        # Disable all turns off workspace cleanly
        disabled = workspace.unenroll_request({"disableAll": True})
        self.assertTrue(disabled["ok"])
        self.assertTrue(disabled["disabled"])
        st3 = workspace.ui_state()
        self.assertFalse(st3["enabled"])

        # stop_watcher waits until watch.lock is released before returning so launch_watcher can restart cleanly
        lock_states = iter([True, True, False, False])
        with (
            patch("workspace.watcher_pid", return_value=424242),
            patch("workspace.os.kill") as mock_kill,
            patch("workspace.watch_lock_held", side_effect=lambda: next(lock_states, False)),
            patch("workspace.time.sleep") as mock_sleep,
        ):
            workspace.stop_watcher(wait_seconds=1.0)
        mock_kill.assert_called_once_with(424242, workspace.signal.SIGTERM)
        self.assertEqual(mock_sleep.call_count, 2)


if __name__ == "__main__":
    unittest.main()
