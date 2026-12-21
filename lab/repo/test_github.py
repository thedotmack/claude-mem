import io, tarfile, unittest, tempfile
from pathlib import Path
from unittest.mock import Mock, patch
from contextlib import closing, redirect_stdout
from indexer import db
from gh_access import Github, Revoked, Problem, device
from gh_cli import operate, disconnect, run
from gh_index import sync_one, reader, show, reconcile


def archive():
    data = io.BytesIO()
    with tarfile.open(fileobj=data, mode="w:gz") as t:
        for p, b in [
            (
                "main.ts",
                b'import { store } from "./data"; export function runJob(){store()}',
            ),
            ("data.ts", b"export function store(){} // sample source body"),
            ("secrets.ts", b"filtered"),
            ("../bad.ts", b"filtered"),
            ("vault/data.ts", b"filtered"),
            ("assets/db.zip", b"filtered"),
            ("exports/messages.csv", b"filtered"),
            (".env", b"filtered"),
        ]:
            entry = tarfile.TarInfo("root/" + p)
            entry.size = len(b)
            t.addfile(entry, io.BytesIO(b))
        link = tarfile.TarInfo("root/link.ts")
        link.type = tarfile.SYMTYPE
        link.linkname = "data.ts"
        t.addfile(link)
    data.seek(0)
    return data


class Pilot(unittest.TestCase):
    def setUp(self):
        td = tempfile.TemporaryDirectory()
        self.addCleanup(td.cleanup)
        self.home = Path(td.name)
        self.local = db(self.home / "local")
        self.addCleanup(self.local.close)
        self.repo = dict(
            id=42,
            full_name="acme/project",
            private=True,
            default_branch="main",
            size=100,
        )
        self.api = Mock()
        self.api.get.side_effect = self.answer
        self.api.archive.side_effect = lambda *_: archive()
        self.api.catalog.return_value = {"42": self.repo}
        self.sha = "a" * 40
        self.target = self.home / "42.sqlite"
        self.state = {"ids": ["42"], "downloads": ["42"], "uid": 11}

    def answer(self, path):
        if path == "/user":
            return dict(login="tester", id=11)
        if path == "/repositories/42":
            return self.repo
        if path.endswith("/commits/main"):
            return {
                "sha": self.sha,
                "commit": {"committer": {"date": "2026-01-01T00:00:00Z"}},
            }
        raise AssertionError(path)

    def sync(self):
        return sync_one(self.home, self.api, self.repo)

    def test_snapshot_isolation_incremental(self):
        self.sync()
        self.assertNotIn(b"sample source body", self.target.read_bytes())
        with closing(reader(self.target)) as c:
            self.assertEqual(c.execute("select count(*) from files").fetchone()[0], 2)
            self.assertEqual(
                c.execute("select source,target from edges").fetchall(),
                [("main.ts", "data.ts")],
            )
        self.assertEqual(
            self.local.execute("select count(*) from files").fetchone()[0], 0
        )
        self.assertEqual(self.sync(), "unchanged")
        self.assertEqual(self.api.archive.call_count, 1)
        self.sha = "b" * 40
        self.sync()
        out = io.StringIO()
        with redirect_stdout(out):
            show(self.home, self.api, self.repo, "runJob")
        self.assertIn("main.ts", out.getvalue())
        self.assertIn("bbbbbbbbbbbb", out.getvalue())

    def test_remote_file_exclusions_invalidate_a_matching_sha(self):
        self.sync()
        with patch.dict(
            "os.environ", CLAUDE_MEM_EXCLUDED_PROJECTS="acme/project/data.ts"
        ):
            with self.assertRaises(Problem):
                show(self.home, self.api, self.repo, "store")
            self.sync()
            with closing(reader(self.target)) as c:
                self.assertEqual(
                    c.execute("select path from files").fetchall(), [("main.ts",)]
                )
            self.assertEqual(self.sync(), "unchanged")
        self.sync()
        with closing(reader(self.target)) as c:
            self.assertEqual(c.execute("select count(*) from files").fetchone()[0], 2)

    def test_snapshot_rechecks_legacy_filters(self):
        import sqlite3

        self.sync()
        with closing(sqlite3.connect(self.target)) as c, c:
            c.execute("pragma user_version=0")
            c.execute(
                "insert into files values('acme/project','path/auth.json','x','json',null)"
            )
        with self.assertRaises(Problem):
            show(self.home, self.api, self.repo, "")
        self.assertNotEqual(self.sync(), "unchanged")
        self.assertEqual(self.api.archive.call_count, 2)
        self.assertEqual(self.sync(), "unchanged")
        with closing(reader(self.target)) as c:
            self.assertFalse(
                c.execute("select 1 from files where path='path/auth.json'").fetchone()
            )

    def test_empty_repository_clears_snapshot(self):
        from urllib.error import HTTPError

        self.sync()
        self.api.get.side_effect = [
            self.repo,
            HTTPError(
                "url",
                409,
                "conflict",
                {},
                io.BytesIO(b'{"message":"Git Repository is empty."}'),
            ),
        ]
        self.assertEqual(self.sync(), "empty")
        self.assertFalse(self.target.exists())

    def test_no_access_mid_download(self):
        self.sync()
        self.sha = "b" * 40
        with patch("gh_index.verify", side_effect=[True, False]):
            with self.assertRaises(Problem):
                self.sync()
        self.assertFalse(self.target.exists())

    def test_overlap_between_local_and_remote(self):
        import subprocess

        local = self.home / "checkout"
        subprocess.run(["git", "init", "-q", str(local)], check=True)
        subprocess.run(
            [
                "git",
                "-C",
                str(local),
                "remote",
                "add",
                "origin",
                "git@github.com:acme/project.git",
            ],
            check=True,
        )
        from indexer import scan

        scan(self.local, local)
        operate(
            "sync",
            self.home,
            self.api,
            self.state,
            self.local,
            lambda _: False,
            [],
            Mock(),
        )
        self.api.archive.assert_not_called()
        self.assertEqual(self.state["downloads"], [])
        self.assertTrue((local / ".git").is_dir())

    def test_case_sensitive_declarations(self):
        self.api.archive.side_effect = None
        data = io.BytesIO()
        with tarfile.open(fileobj=data, mode="w:gz") as t:
            body = b"class Session: pass\ndef session(): pass"
            member = tarfile.TarInfo("folder/session.py")
            member.size = len(body)
            t.addfile(member, io.BytesIO(body))
        data.seek(0)
        self.api.archive.return_value = data
        self.sync()
        out = io.StringIO()
        with redirect_stdout(out):
            show(self.home, self.api, self.repo, "Session")
        self.assertIn("session.py:1 Session", out.getvalue())

    def test_lookup_requires_expected_owner_and_permissions(self):
        from gh_cli import settings

        env = {
            "CMEM_GITHUB_APP_OWNER": "example",
            "CMEM_GITHUB_APP_SLUG": "example-reader",
        }
        app = {
            "client_id": "test-id",
            "slug": "example-reader",
            "owner": {"login": "example"},
            "permissions": {"contents": "read", "metadata": "read"},
        }
        import json

        with (
            patch.dict("os.environ", env, clear=True),
            patch(
                "gh_cli.request",
                side_effect=lambda url: io.BytesIO(json.dumps(app).encode()),
            ),
        ):
            self.assertEqual(settings(), ("test-id", "example-reader"))
            with (
                patch.dict("os.environ", {}, clear=True),
                patch("sys.stdin.isatty", return_value=True),
                patch("builtins.input", return_value="example/example-reader"),
            ):
                self.assertEqual(settings(), ("test-id", "example-reader"))
            app["owner"]["login"] = "different"
            with self.assertRaises(Problem):
                settings()
            app["owner"]["login"] = "example"
            app["permissions"]["contents"] = "write"
            with self.assertRaises(Problem):
                settings()

    def test_private_app_public_id_fallback(self):
        from gh_cli import settings
        from urllib.error import HTTPError

        env = {
            "CMEM_GITHUB_APP_OWNER": "example",
            "CMEM_GITHUB_APP_SLUG": "example-reader",
        }
        with (
            patch.dict("os.environ", env, clear=True),
            patch(
                "gh_cli.request", side_effect=HTTPError("url", 404, "missing", {}, None)
            ),
            patch("gh_cli.sys.stdin.isatty", return_value=True),
            patch("builtins.input", side_effect=["Iv23abcdefgh12345678", ""]),
            redirect_stdout(io.StringIO()),
        ):
            self.assertEqual(settings(), ("Iv23abcdefgh12345678", "example-reader"))
            with self.assertRaises(Problem):
                settings()

    def test_low_space(self):
        with patch("gh_index.shutil.disk_usage", return_value=Mock(free=5)):
            with self.assertRaises(Problem):
                self.sync()
        self.api.archive.assert_not_called()

    def test_revoked_excluded_and_duplicates(self):
        for catalog, deny, origins in [
            ({}, False, {}),
            ({"42": self.repo}, True, {}),
            ({"42": self.repo}, False, {"acme/project": ["clone", "worktree"]}),
        ]:
            self.sync()
            self.assertEqual(
                reconcile(self.home, ["42"], catalog, lambda _: deny, origins), {}
            )
            self.assertFalse(self.target.exists())

    def test_uncertain_access_never_serves_snapshot(self):
        self.sync()
        self.api.get.side_effect = TimeoutError()
        out = io.StringIO()
        with redirect_stdout(out), self.assertRaises(TimeoutError):
            show(self.home, self.api, self.repo, "runJob")
        self.assertEqual(out.getvalue(), "")

    def test_portfolio_rechecks_changed_metadata(self):
        self.sync()
        self.state["portfolio"] = {"42": self.repo["full_name"]}
        self.repo.update(name="project", description="New backup of exported data")
        with patch("portfolio.BASE", self.home):
            operate(
                "sync",
                self.home,
                self.api,
                self.state,
                self.local,
                lambda _: False,
                [],
                lambda: None,
            )
        self.assertEqual(self.state["downloads"], [])
        self.assertFalse(self.target.exists())
        self.assertEqual(self.api.archive.call_count, 1)

    def test_selection_pins_download_ids(self):
        self.api.catalog.return_value["99"] = dict(
            self.repo, id=99, full_name="acme/other"
        )
        with (
            patch("gh_cli.origins", return_value={"acme/project": ["clone"]}),
            patch("builtins.input", side_effect=["42", "y"]),
            redirect_stdout(io.StringIO()),
        ):
            operate(
                "select",
                self.home,
                self.api,
                self.state,
                self.local,
                lambda _: False,
                [],
                Mock(),
            )
        self.assertEqual(self.state["downloads"], [])
        operate(
            "sync",
            self.home,
            self.api,
            self.state,
            self.local,
            lambda _: False,
            [],
            Mock(),
        )
        self.api.archive.assert_not_called()

    def test_portfolio_refresh_drops_withdrawals_but_cannot_add_or_rename(self):
        import json
        import portfolio

        def repo(k, name):
            return dict(
                self.repo,
                name=name,
                full_name="acme/" + name,
                id=int(k),
                owner={"login": "acme"},
            )

        names = {
            "42": "project",
            "43": "lost",
            "44": "clone",
            "45": "other",
            "46": "old",
            "47": "hidden",
        }
        state = dict(
            self.state,
            ids=list(names),
            downloads=list(names),
            portfolio={k: "acme/" + n for k, n in names.items()},
        )
        self.api.catalog.return_value = {
            k: repo(k, n)
            for k, n in (names | {"46": "renamed", "48": "new"}).items()
            if k != "43"
        }
        for k in names:
            (self.home / (k + ".sqlite")).touch()
        plan = self.home / "portfolio.json"
        plan.write_text(
            json.dumps(
                {
                    k: {"scope": "remote", "name": r["full_name"]}
                    for k, r in self.api.catalog.return_value.items()
                }
            )
        )
        with (
            patch.object(portfolio, "BASE", self.home),
            patch.object(portfolio, "PLAN", plan),
            patch.object(
                portfolio, "api_state", return_value=(self.api, state, "acme")
            ),
            patch.object(portfolio, "db", side_effect=lambda: db(self.home / "local")),
            patch.object(portfolio, "origins", return_value={"acme/clone": ["clone"]}),
            patch.object(portfolio, "exclusions", return_value=["acme/hidden"]),
            patch.object(portfolio, "sync_one", return_value="unchanged") as sync,
            patch("sys.argv", ["portfolio.py", "run"]),
            redirect_stdout(io.StringIO()),
        ):
            portfolio.run()
            self.assertEqual(
                {call.args[2]["id"] for call in sync.call_args_list}, {42, 45}
            )
            self.assertEqual(
                {path.stem for path in self.home.glob("*.sqlite")}, {"42", "45"}
            )
            saved = json.loads((self.home / "grant.json").read_text())
            self.assertEqual(saved["downloads"], ["42", "45"])
            self.assertEqual(
                saved["portfolio"], {"42": "acme/project", "45": "acme/other"}
            )
            sync.reset_mock()
            with patch("sys.argv", ["portfolio.py", "apply"]):
                portfolio.run()
            self.assertEqual(
                {call.args[2]["id"] for call in sync.call_args_list}, {42, 45, 46, 48}
            )

    def test_manual_selection_can_reapprove_a_renamed_repository(self):
        self.state["selection"] = {"42": "acme/old"}
        self.target.touch()
        with redirect_stdout(io.StringIO()), patch("gh_cli.sync_one") as sync:

            def perform(action):
                return operate(
                    action,
                    self.home,
                    self.api,
                    self.state,
                    self.local,
                    lambda _: False,
                    [],
                    lambda: None,
                )

            perform("sync")
            self.assertEqual(self.state["ids"], [])
            self.assertFalse(self.target.exists())
            sync.assert_not_called()
            with patch("builtins.input", side_effect=["42", "y"]):
                perform("select")
            self.assertEqual(self.state["selection"], {"42": "acme/project"})
            sync.assert_called_once()

    def test_disconnect_retries_keychain_after_local_revoke(self):
        vault = Mock()
        vault.clear.side_effect = [OSError(), None]
        path = self.home / "grant.json"
        path.write_text("{}")
        with self.assertRaises(Problem):
            disconnect(self.home, vault)
        self.assertFalse(path.exists())
        with redirect_stdout(io.StringIO()):
            disconnect(self.home, vault)
        self.assertEqual(vault.clear.call_count, 2)

    def test_disconnect_preserves_local(self):
        self.sync()
        vault = Mock()
        (self.home / "grant.json").write_text("{}")
        with redirect_stdout(io.StringIO()):
            disconnect(self.home, vault)
        vault.clear.assert_called_once()
        self.assertFalse(self.target.exists())
        self.assertTrue((self.home / "local/map.sqlite").exists())

    def test_device_polling(self):
        with (
            patch(
                "gh_access.oauth",
                side_effect=[
                    dict(device_code="fixture", user_code="test", expires_in=60),
                    dict(error="authorization_pending"),
                    dict(error="slow_down"),
                    dict(access_token="ok"),
                ],
            ),
            patch("gh_access.time.sleep") as sleep,
            redirect_stdout(io.StringIO()),
        ):
            self.assertEqual(device("test")["access_token"], "ok")
            self.assertEqual([c.args[0] for c in sleep.call_args_list], [5, 5, 10])

    def test_rotate_and_revoke(self):
        save = Mock()
        api = Github("app", dict(refresh="fixture"), save)
        with patch(
            "gh_access.oauth",
            return_value=dict(access_token="new", refresh_token="new2"),
        ) as post:
            api.renew()
            self.assertNotIn("client_secret", post.call_args.args[1])
            self.assertEqual(save.call_args.args[0]["refresh"], "new2")
        with patch("gh_access.oauth", return_value=dict(error="bad_refresh_token")):
            with self.assertRaises(Revoked):
                api.renew()

    def test_concurrent_requests_share_one_rotation(self):
        from concurrent.futures import ThreadPoolExecutor
        from threading import Barrier
        from urllib.error import HTTPError
        from time import sleep

        for expired in (True, False):
            api = Github(
                "app",
                dict(token="first", refresh="fixture", until=0 if expired else 10**12),
                Mock(),
            )
            ready = Barrier(3, timeout=3)

            def respond(url, record):
                if record == "first":
                    ready.wait()
                    raise HTTPError(url, 401, "expired", {}, None)
                return "ok"

            def rotate(*args):
                sleep(0.03)
                return {"access_token": "second", "refresh_token": "fixture2"}

            with (
                patch("gh_access.oauth", side_effect=rotate) as refresh,
                patch("gh_access.request", side_effect=respond),
                ThreadPoolExecutor(max_workers=3) as pool,
            ):
                self.assertEqual(list(pool.map(api.open, ["/user"] * 3)), ["ok"] * 3)
            refresh.assert_called_once()
            api.save.assert_called_once()

    def test_pagination_and_permissions(self):
        api = Github("app", {}, None)
        inst = {"id": 1, "permissions": {"contents": "read", "metadata": "read"}}

        def get(path):
            if path.startswith("/user/installations?"):
                return {"installations": [inst]}
            start = 0 if path.endswith("page=1") else 100
            return {
                "total_count": 103,
                "repositories": [
                    dict(self.repo, id=i) for i in range(start, min(start + 100, 103))
                ],
            }

        api.get = get
        self.assertEqual(len(api.catalog()), 103)
        inst["permissions"]["contents"] = "write"
        with self.assertRaises(Problem):
            api.catalog()
        inst["suspended_at"] = "now"
        self.assertEqual(api.catalog(), {})

    def test_approval_pending(self):
        self.api.catalog.return_value = {}
        with (
            redirect_stdout(io.StringIO()),
            self.assertRaisesRegex(Problem, "approval"),
        ):
            operate(
                "connect",
                self.home,
                self.api,
                self.state,
                self.local,
                lambda _: False,
                [],
                Mock(),
            )

    def test_keychain_session_fallback(self):
        with (
            patch("gh_cli.HOME", self.home),
            patch("gh_cli.settings", return_value=("test", "app")),
            patch("gh_cli.Vault") as v,
            patch("gh_cli.Github", return_value=self.api),
            patch("gh_cli.device"),
            patch("builtins.input", side_effect=["y", "y", "all", "y", ""]),
            redirect_stdout(io.StringIO()),
        ):
            v.return_value.write.side_effect = RuntimeError()
            run("connect", [], self.local, lambda _: False)
            self.assertEqual(
                [p.name for p in (self.home / "github").iterdir()], ["lock"]
            )


if __name__ == "__main__":
    unittest.main()
