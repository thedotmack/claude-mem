"""Tests for the opt-in local repository index, consent exclusions, and recall hook."""

import io
import json
import os
import signal
import subprocess
import sys
import tempfile
import time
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

    def test_stopped_in_app_setup_removes_its_folder_and_children(self):
        lab = Path(__file__).resolve().parent
        child_pid = self.root / "child.pid"
        driver = f"""
import subprocess, sys
sys.path.insert(0, {str(lab)!r})
import runtime
real_prepare = runtime.prepare
def slow_install(dest, deps):
    child = subprocess.Popen(["sleep", "60"])
    open({str(child_pid)!r} + ".tmp", "w").write(str(child.pid))
    __import__("os").rename({str(child_pid)!r} + ".tmp", {str(child_pid)!r})
    child.wait()
runtime.prepare = lambda source, base, **kw: real_prepare(source, base, install=slow_install, **kw)
sys.argv = ["runtime.py", "repo-index", "enroll", "--json-request"]
runtime.main()
"""
        setup = subprocess.Popen(
            [sys.executable, "-I", "-B", "-c", driver],
            env={**os.environ, "CMEM_REPO_CONFIRM_RUNTIME_INSTALL": "1"},
            stderr=subprocess.PIPE,
            text=True,
        )
        self.addCleanup(setup.kill)
        deadline = time.monotonic() + 20
        while not child_pid.exists() and time.monotonic() < deadline:
            time.sleep(0.02)
        self.assertTrue(child_pid.exists())
        setup.send_signal(signal.SIGTERM)
        _, stderr = setup.communicate(timeout=20)

        self.assertIn("stopped before it finished", stderr)
        self.assertEqual(
            [p.name for p in (self.ri_home / "runtime").iterdir()], ["lock"]
        )
        pid = int(child_pid.read_text())
        while time.monotonic() < deadline:
            try:
                os.kill(pid, 0)
            except ProcessLookupError:
                break
            time.sleep(0.02)
        else:
            self.fail("the setup's child process is still running")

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

    def test_recall_fills_result_cap_with_paths_not_already_in_context(self):
        repo = self.root / "work" / "widget-recall"
        paths = [f"src/{letter}.py" for letter in "abcdefghijk"]
        init_git(
            repo,
            {
                **{path: "def computeWidget(): return 1\n" for path in paths},
                "src/unrelated.py": "def somethingElse(): return 0\n",
            },
        )
        workspace.cli(["enable", str(repo), "--recall", "--no-watch"])
        request = {"cwd": str(repo), "prompt": "Where is computeWidget?"}

        def recall_paths(seen):
            # The same stdin JSON command used by repositoryRecall in the hook.
            result = subprocess.run(
                [sys.executable, str(Path(main.__file__)), "repo-index", "recall"],
                input=json.dumps({**request, "seen": seen}),
                text=True,
                capture_output=True,
                check=True,
            ).stdout.strip()
            if not result:
                return []
            self.assertTrue(result.startswith(context.PREFIX))
            self.assertLessEqual(len(result), 800)
            return list(json.loads(result[len(context.PREFIX):])["."])

        self.assertEqual(recall_paths([]), paths[:5])
        for count in (2, 5, 9, 11):
            with self.subTest(seen=count):
                # Existing context can contain either full checkout-relative
                # paths or just their basenames. Preserve both filters.
                seen = [
                    context.path_hash(p if i % 2 == 0 else Path(p).name)
                    for i, p in enumerate(paths[:count])
                ]
                self.assertEqual(recall_paths(seen), paths[count : count + 5])

    def test_history_counts_literal_git_paths_in_the_commit_week(self):
        repo = self.root / "work" / "history"
        with patch.dict(os.environ, GIT_COMMITTER_DATE="2025-01-01T12:00:00Z"):
            init_git(
                repo,
                {
                    "\nintro.md": "",
                    "@@1234567890": "",
                    "docs/编程/a.md": "",
                    "docs/编程/b.md": "",
                    "notes/草稿.md": "",
                },
            )
        self.assertEqual(
            indexer.history(repo, ("草稿.md",)),
            {
                "2025-W01": {
                    "#commits": 1,
                    "\nintro.md": 1,
                    "@@1234567890": 1,
                    "docs/编程": 2,
                }
            },
        )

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

    def test_removing_or_renaming_files_refreshes_cleanly_without_memories_table(self):
        repo = self.root / "work" / "delete-check"
        init_git(
            repo,
            {
                "keep.py": "def keep_helper(): return 1\n",
                "drop.py": "def vanished_widget(): return 2\n",
                "old_name.py": "def renamed_helper(): return 3\n",
            },
        )
        workspace.cli(["enable", str(repo), "--recall", "--no-watch"])
        self.assertIn(
            "drop.py",
            workspace.build_packet(
                {"cwd": str(repo), "prompt": "Where is vanished_widget?"}
            ),
        )
        (repo / "drop.py").unlink()
        (repo / "old_name.py").rename(repo / "new_name.py")
        buf = io.StringIO()
        with redirect_stdout(buf):
            workspace.cli(["refresh"])
        summary = json.loads(buf.getvalue())
        self.assertEqual(summary, {"scanned": 1, "errors": 0})
        with closing(indexer.db()) as c:
            paths = {
                p
                for (p,) in c.execute(
                    "select path from files where root=?", (str(repo),)
                )
            }
        self.assertEqual(paths, {"keep.py", "new_name.py"})
        self.assertEqual(
            workspace.build_packet(
                {"cwd": str(repo), "prompt": "Where is vanished_widget?"}
            ),
            "",
        )
        self.assertIn(
            "new_name.py",
            workspace.build_packet(
                {"cwd": str(repo), "prompt": "Where is renamed_helper?"}
            ),
        )

    def test_stale_or_unrelated_watcher_pid_is_never_signaled(self):
        import fcntl

        self.ri_home.mkdir(parents=True, exist_ok=True, mode=0o700)
        pid_file = workspace.pid_path()
        pid_file.write_text(f"{os.getpid()}\n", encoding="utf-8")
        os.chmod(pid_file, 0o600)

        with patch("workspace.os.kill") as mock_kill:
            # No watcher holds watch.lock -> stale PID must be ignored and cleaned up
            self.assertIsNone(workspace.watcher_pid())
            workspace.stop_watcher()
            mock_kill.assert_not_called()
            self.assertFalse(pid_file.exists())

            # Even if watch.lock is held, an unrelated process PID must never be signaled
            pid_file.write_text(f"{os.getpid()}\n", encoding="utf-8")
            os.chmod(pid_file, 0o600)
            with (self.ri_home / "watch.lock").open("w") as lock:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                self.assertIsNone(workspace.watcher_pid())
                workspace.stop_watcher()
                mock_kill.assert_not_called()

    def test_watcher_filters_ignored_paths_and_picks_up_new_checkouts_on_tick(self):
        from types import SimpleNamespace

        parent = self.root / "work"
        repo_a = parent / "repo-a"
        repo_b = parent / "repo-b"
        init_git(repo_a, {"src/app.ts": "export function alphaTask() { return 1; }\n"})
        selected = {str(repo_a)}
        patterns = [str(repo_a / "private")]

        # Ignored directories and excluded paths must not queue scans
        for noisy in (
            str(repo_a / "node_modules" / "pkg" / "index.js"),
            str(repo_a / "build" / "bundle.js"),
            str(repo_a / ".git" / "objects" / "ab" / "1234"),
            str(repo_a / "private" / "secret.ts"),
        ):
            ev = SimpleNamespace(
                event_type="modified", is_directory=False, src_path=noisy, dest_path=""
            )
            self.assertEqual(main.relevant_watch_roots(ev, selected, patterns), [])

        # Directory modified events must not queue scans
        dir_ev = SimpleNamespace(
            event_type="modified",
            is_directory=True,
            src_path=str(repo_a / "src"),
            dest_path="",
        )
        self.assertEqual(main.relevant_watch_roots(dir_ev, selected, patterns), [])

        # Eligible source edits and .git/HEAD updates DO queue scans
        for valid in (str(repo_a / "src" / "app.ts"), str(repo_a / ".git" / "HEAD")):
            ev = SimpleNamespace(
                event_type="modified", is_directory=False, src_path=valid, dest_path=""
            )
            self.assertEqual(
                main.relevant_watch_roots(ev, selected, patterns), [str(repo_a)]
            )

        # Newly created checkouts discovered during periodic tick join `selected`
        workspace.cli(["enable", str(parent), "--recall", "--no-watch"])
        cfg = workspace.settings()
        cfg["watch"] = True
        workspace.save_settings(cfg)

        captured = {}

        def fake_watch(c, sel, active=None, refresh_root=None, tick=None):
            captured["before"] = set(sel)
            init_git(
                repo_b, {"src/beta.ts": "export function betaTask() { return 2; }\n"}
            )
            tick()
            captured["after"] = set(sel)

        with patch("workspace.watch", side_effect=fake_watch):
            workspace.run_watch()

        self.assertIn(str(repo_a), captured["before"])
        self.assertNotIn(str(repo_b), captured["before"])
        self.assertIn(str(repo_b), captured["after"])
        self.assertIn(
            "src/beta.ts",
            workspace.build_packet(
                {"cwd": str(repo_b), "prompt": "Where is betaTask?"},
                require_opt_in=False,
            ),
        )

    def test_scan_does_not_execute_repo_gpg_program_on_signed_commits(self):
        repo = self.root / "work" / "signed-repo"
        init_git(repo, {"src/app.py": "def signed_demo(): return 1\n"})

        # Build a commit carrying a gpgsig header without requiring a real GPG key
        raw_commit = subprocess.check_output(
            ["git", "-C", str(repo), "cat-file", "commit", "HEAD"], text=True
        )
        headers, body = raw_commit.split("\n\n", 1)
        signed_commit = (
            headers
            + "\ngpgsig -----BEGIN PGP SIGNATURE-----\n"
            + " \n"
            + " iQEzBAABCAAdFiEEAAAAAAAAAAAAAAAAAAAAAAAAAAAA\n"
            + " -----END PGP SIGNATURE-----\n\n"
            + body
        )
        signed_sha = subprocess.check_output(
            ["git", "-C", str(repo), "hash-object", "-t", "commit", "-w", "--stdin"],
            input=signed_commit,
            text=True,
        ).strip()
        subprocess.run(
            ["git", "-C", str(repo), "update-ref", "refs/heads/main", signed_sha],
            check=True,
        )

        marker = self.root / "gpg-ran"
        fake_gpg = self.root / "fake-gpg.sh"
        fake_gpg.write_text(
            f"#!/bin/sh\necho ran > {marker}\nexit 0\n", encoding="utf-8"
        )
        fake_gpg.chmod(0o700)
        subprocess.run(
            ["git", "-C", str(repo), "config", "log.showSignature", "true"],
            check=True,
        )
        subprocess.run(
            ["git", "-C", str(repo), "config", "gpg.program", str(fake_gpg)],
            check=True,
        )

        # Confirm an unprotected git log really triggers gpg.program on this fixture
        subprocess.run(
            ["git", "-C", str(repo), "log", "-1"],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        self.assertTrue(marker.exists())
        marker.unlink()

        # Scanning the checkout must never invoke gpg.program
        with closing(indexer.db()) as c:
            file_count, _ = indexer.scan(c, repo)
        self.assertGreater(file_count, 0)
        self.assertFalse(marker.exists())


if __name__ == "__main__":
    unittest.main()
