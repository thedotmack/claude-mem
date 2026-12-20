"""Explicit one-shot private data test using the user's existing gh CLI session.
No GitHub App grant, account settings, local clones or persistent indexes are changed.
"""

import io, json, re, subprocess, sys
from contextlib import closing, contextmanager
from collections import Counter
from pathlib import Path
from tempfile import TemporaryDirectory
from time import perf_counter
from gh_index import reader, sync_one, Snapshot


def gh(path):
    return subprocess.check_output(
        ["gh", "api", "--hostname", "github.com", path],
        timeout=60,
        stderr=subprocess.DEVNULL,
    )


class Private:
    downloads = 0

    def get(self, path):
        return json.loads(gh(path))

    @contextmanager
    def archive(self, repo, sha):
        self.downloads += 1
        with io.BytesIO(gh(f"/repos/{repo['full_name']}/tarball/{sha}")) as data:
            yield data


def smoke(name):
    if not re.fullmatch(r"[A-Za-z0-9-]+/[A-Za-z0-9_.-]+", name):
        raise ValueError("Expected owner/repo")
    api = Private()
    with TemporaryDirectory() as directory:
        home = Path(directory)
        repo = api.get("/repos/" + name)
        if not repo["private"] or repo["full_name"] != name or repo["size"] > 10000:
            raise ValueError("Choose a small private repository by its canonical name.")
        start = perf_counter()
        status = sync_one(home, api, repo)
        elapsed = perf_counter() - start
        with closing(reader(home / (str(repo["id"]) + ".sqlite"))) as c:
            decls = [
                (n.split(".")[-1], path, line)
                for path, syms in c.execute(
                    "select path,symbols from files join facts using(digest)"
                )
                for n, line, _ in json.loads(syms)
            ]
            counts = Counter(n.lower() for n, _, _ in decls)
            cases = [d for d in decls if counts[d[0].lower()] == 1][:20]
            hits = 0
            for q, path, line in cases:
                rows = Snapshot(c, name, query=q).rank(q)
                if rows and rows[0][0] == path and rows[0][1] and rows[0][1][1] == line:
                    hits += 1
            edges = c.execute("select count(*) from edges").fetchone()[0]
        second = sync_one(home, api, repo)
        print(
            name,
            status,
            round(elapsed, 2),
            "seconds",
            len(decls),
            "declarations",
            edges,
            "edges",
            hits,
            "/",
            len(cases),
            "unique-symbol round trips",
            second,
            api.downloads,
            "downloads",
            flush=True,
        )
        if second != "unchanged" or api.downloads != 1 or hits != len(cases):
            raise RuntimeError("Check failed")
    assert not home.exists()


if __name__ == "__main__":
    for repo_name in sys.argv[1:]:
        smoke(repo_name)
