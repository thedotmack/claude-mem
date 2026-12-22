"""Tests for the opt-in local repository index, consent exclusions, and recall hook."""

import io
import json
import os
import subprocess
import tempfile
import unittest
from contextlib import closing, redirect_stdout
from pathlib import Path
from unittest.mock import patch

import context
import indexer
import main
import runtime
import scope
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


class LocalRepositoryPilotTests(unittest.TestCase):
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

    def test_runtime_manifest_contains_only_existing_core_files(self):
        lab = Path(__file__).resolve().parent
        ident = runtime.identity(lab)
        self.assertEqual(len(ident), 24)
        self.assertNotIn("personal.py", runtime.FILES)
        self.assertNotIn("gh_cli.py", runtime.FILES)

    def test_env_wrapped_settings_exclusions_and_pause_are_honored(self):
        excluded_repo = self.root / "work" / "secret-proj"
        allowed_repo = self.root / "work" / "public-proj"
        init_git(excluded_repo, {"app.py": "def hidden_symbol(): return 1\n"})
        init_git(allowed_repo, {"app.py": "def visible_symbol(): return 2\n"})

        # Wrapped settings.json shape (env block supersedes stale root keys)
        (self.data_dir / "settings.json").write_text(
            json.dumps(
                {
                    "CLAUDE_MEM_EXCLUDED_PROJECTS": "",
                    "CLAUDE_MEM_REPO_RECALL_PAUSED": "false",
                    "env": {
                        "CLAUDE_MEM_EXCLUDED_PROJECTS": str(excluded_repo),
                        "CLAUDE_MEM_REPO_RECALL_PAUSED": "true",
                    },
                }
            ),
            encoding="utf-8",
        )
        self.assertEqual(scope.exclusions(), [str(excluded_repo)])
        self.assertTrue(scope.denied(excluded_repo, scope.exclusions()))
        self.assertFalse(scope.denied(allowed_repo, scope.exclusions()))
        self.assertTrue(scope.recall_paused())

        workspace.cli(["enable", str(self.root / "work"), "--recall", "--no-watch"])
        with closing(indexer.db()) as c:
            indexed = main.roots(c)
        self.assertIn(str(allowed_repo), indexed)
        self.assertNotIn(str(excluded_repo), indexed)

        # Recall stays silent while paused via env block
        self.assertEqual(
            workspace.build_packet(
                {"cwd": str(allowed_repo), "prompt": "Where is visible_symbol?"}
            ),
            "",
        )

    def test_skipped_folder_is_never_indexed_even_as_priority_cwd(self):
        skipped = self.root / "work" / "node_modules" / "nested-repo"
        init_git(skipped, {"mod.ts": "export function shouldNotIndex() { return 1; }\n"})
        self.assertFalse(scope.priority_allowed(skipped, [self.root / "work"]))

        prev = os.getcwd()
        os.chdir(skipped)
        try:
            workspace.cli(["enable", str(self.root / "work"), "--no-watch"])
        finally:
            os.chdir(prev)
        with closing(indexer.db()) as c:
            self.assertNotIn(str(skipped), main.roots(c))

    def test_index_recall_seen_dedup_privacy_and_refresh_cleanup(self):
        repo = self.root / "work" / "demo"
        init_git(
            repo,
            {
                "src/auth.ts": "export function verifySessionToken() { return true; }\n",
                "src/handler.ts": "import { verifySessionToken } from './auth';\nexport function handleLogin() { return verifySessionToken(); }\n",
            },
        )
        # Recall is off by default when --recall is omitted
        workspace.cli(["enable", str(repo), "--no-watch"])
        self.assertEqual(
            workspace.build_packet(
                {"cwd": str(repo), "prompt": "Where is verifySessionToken?"}
            ),
            "",
        )
        # Local preview works even with recall off
        preview = workspace.build_packet(
            {"cwd": str(repo), "prompt": "Where is verifySessionToken?"},
            require_opt_in=False,
        )
        self.assertTrue(preview.startswith(context.PREFIX))
        self.assertIn("src/auth.ts", preview)

        # Opt in to recall
        workspace.cli(["enable", str(repo), "--recall", "--no-watch"])
        packet = workspace.build_packet(
            {"cwd": str(repo), "prompt": "Where is verifySessionToken?"}
        )
        self.assertTrue(packet.startswith(context.PREFIX))
        self.assertLessEqual(len(packet), 800)
        self.assertIn("src/auth.ts", packet)

        # Private prompts never receive context
        self.assertEqual(
            workspace.build_packet(
                {
                    "cwd": str(repo),
                    "prompt": "<private>Where is verifySessionToken?</private>",
                }
            ),
            "",
        )

        # Duplicate path hashes in `seen` suppress already-offered paths
        deduped = workspace.build_packet(
            {
                "cwd": str(repo),
                "prompt": "Where is verifySessionToken?",
                "seen": [context.path_hash("src/auth.ts")],
            }
        )
        self.assertNotIn("src/auth.ts", deduped)

        # Adding an exclusion later forgets the previously indexed repo on refresh
        (self.data_dir / "settings.json").write_text(
            json.dumps({"env": {"CLAUDE_MEM_EXCLUDED_PROJECTS": str(repo)}}),
            encoding="utf-8",
        )
        self.assertEqual(
            workspace.build_packet(
                {"cwd": str(repo), "prompt": "Where is verifySessionToken?"}
            ),
            "",
        )
        buf = io.StringIO()
        with redirect_stdout(buf):
            workspace.cli(["refresh"])
        with closing(indexer.db()) as c:
            self.assertNotIn(str(repo), main.roots(c))

        # Disable --forget cleans up workspace.json and map.sqlite without touching source
        workspace.cli(["disable", "--forget"])
        self.assertFalse((self.ri_home / "workspace.json").exists())
        self.assertFalse((self.ri_home / "map.sqlite").exists())
        self.assertTrue((repo / "src/auth.ts").is_file())

    def test_stale_file_is_withheld_until_refresh(self):
        repo = self.root / "work" / "stale-check"
        init_git(repo, {"calc.py": "def compute_invoice_total(): return 42\n"})
        workspace.cli(["enable", str(repo), "--recall", "--no-watch"])
        self.assertIn(
            "calc.py",
            workspace.build_packet(
                {"cwd": str(repo), "prompt": "Where is compute_invoice_total?"}
            ),
        )
        # Modify the file on disk without refreshing index
        (repo / "calc.py").write_text("def compute_invoice_total(): return 999\n")
        with closing(indexer.db()) as c:
            idx = Index(c, str(repo), query="compute_invoice_total")
            self.assertFalse(idx.valid("calc.py"))
        self.assertEqual(
            workspace.build_packet(
                {"cwd": str(repo), "prompt": "Where is compute_invoice_total?"}
            ),
            "",
        )
        workspace.cli(["refresh"])
        self.assertIn(
            "calc.py",
            workspace.build_packet(
                {"cwd": str(repo), "prompt": "Where is compute_invoice_total?"}
            ),
        )


if __name__ == "__main__":
    unittest.main()
