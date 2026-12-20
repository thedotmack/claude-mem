"""Opt-in network check against public data only, isolated from the real grant."""

from contextlib import closing, contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory
from time import perf_counter
from gh_access import Github, request
from gh_index import reader, sync_one, Snapshot


class Public(Github):
    downloads = 0

    def open(self, path):
        return request("https://api.github.com" + path)

    @contextmanager
    def archive(self, repo, sha):
        self.downloads += 1
        with super().archive(repo, sha) as response:
            yield response


def smoke():
    name = "psf/requests"
    cases = {
        "HTTPAdapter": "src/requests/adapters.py",
        "Session": "src/requests/sessions.py",
        "PreparedRequest": "src/requests/models.py",
        "RequestsCookieJar": "src/requests/cookies.py",
        "get_netrc_auth": "src/requests/utils.py",
    }
    api = Public(None, None, None)
    with TemporaryDirectory() as directory:
        home = Path(directory)
        start = perf_counter()
        repo = api.get("/repos/" + name)
        print(name, sync_one(home, api, repo))
        with closing(reader(home / (str(repo["id"]) + ".sqlite"))) as c:
            print("first index seconds", round(perf_counter() - start, 2))
            print("import edges", c.execute("select count(*) from edges").fetchone()[0])
            print("revision", c.execute("select head from projects").fetchone()[0])
            for q, target in cases.items():
                rows = Snapshot(c, name, query=q).rank(q)
                print(q, rows[0])
                assert rows[0][0] == target and rows[0][1][0] == q
        print("refresh", sync_one(home, api, repo), "total downloads", api.downloads)
        assert api.downloads == 1


if __name__ == "__main__":
    smoke()
