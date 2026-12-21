"""Private default-branch snapshots, never checked out or mixed with local memory."""

import gzip, hashlib, os, re, shutil, subprocess, tarfile, tempfile, time
from contextlib import closing
from threading import Lock
from datetime import datetime
from pathlib import Path
from urllib.parse import quote
from urllib.error import HTTPError
from gh_access import Problem, Missing
from indexer import db, git, parse, EXT, PARSERS, policy_key, rebuild_edges
from postings import add_path, add_symbols
from recall import Index, compact, overview
from scope import denied, eligible, exclusions

# Tree-sitter parsers are shared by language across archive workers.
_PARSE_LOCK = Lock()
RESERVE = 512 * 1024 * 1024
LIMIT = 512 * 1024 * 1024
# Only applies to disposable, remote default-branch indexes.
SNAPSHOT_POLICY = 1


class Bounded:
    def __init__(self, stream):
        self.stream = stream
        self.left = LIMIT

    def read(self, n):
        b = self.stream.read(min(n, self.left + 1))
        self.left -= len(b)
        if self.left < 0:
            raise Problem("Archive exceeds local pilot size limit.")
        return b


def remote_eligible(p):
    return eligible(p) and not re.search(
        r"(?i)(?:^|/)(?:archives?|backups?|exports?|private[-_]data|transcripts?|dumps?|vault|credentials?|secrets?|recovery)(?:/|$)|[.](?:zip|7z|tar|tgz|gz|bz2|rar|zst|xz|sqlite3?|db|sql|dump|pfx|kdbx|csv|jsonl|mbox|eml|parquet|bak|enc)$",
        str(p),
    )


def build(directory, repo, sha, latest, archive):
    root = repo["full_name"]
    patterns = exclusions()
    if denied(root, patterns):
        raise Problem("Repository excluded.")
    paths = set()
    with closing(db(directory)) as c, c:
        with (
            gzip.GzipFile(fileobj=archive) as gz,
            tarfile.open(fileobj=Bounded(gz), mode="r|") as tar,
        ):
            for item in tar:
                if not item.isfile():
                    continue
                parts = item.name.split("/")
                if (
                    len(parts) < 2
                    or any(x in ("", ".", "..") for x in parts)
                    or "\\" in item.name
                    or not item.name.isprintable()
                ):
                    continue
                p = Path(*parts[1:])
                path = str(p)
                if (
                    not remote_eligible(p)
                    or path in paths
                    or denied(Path(root, p), patterns)
                ):
                    continue
                if (
                    len(paths) % 500 == 0
                    and shutil.disk_usage(directory).free < RESERVE
                ):
                    raise Problem("Low disk space.")
                paths.add(path)
                ext = p.suffix[1:].lower()
                lang = EXT.get(ext, ext)
                digest = None
                if (
                    lang in PARSERS
                    and 0 <= item.size <= 512 * 1024
                    and not path.endswith((".min.js", ".bundle.js"))
                ):
                    body = tar.extractfile(item).read()
                    digest = hashlib.sha256(lang.encode() + body).hexdigest()
                    if not c.execute(
                        "select 1 from facts where digest=?", (digest,)
                    ).fetchone():
                        with _PARSE_LOCK:
                            facts = parse(lang, body)
                        c.execute(
                            "insert into facts values(?,?,?,?,?)", (digest, *facts)
                        )
                        add_symbols(c, digest, facts[0])
                add_path(c, path)
                c.execute(
                    "insert into files values(?,?,?,?,?)",
                    (root, path, sha, lang, digest),
                )
        c.execute("insert into scan_scope values(?,?)", (root, policy_key(patterns)))
        c.execute(f"pragma user_version={SNAPSHOT_POLICY}")
        rebuild_edges(c, root, paths)
        c.execute(
            "insert into projects values(?,?,?,?,?,?)",
            (root, root, sha, latest, "{}", int(time.time())),
        )
    return len(paths)


def origins(local, include=None):
    out = {}
    for (root,) in local.execute("select root from projects"):
        if include and not include(root):
            continue
        try:
            url = (
                git(root, "config", "--local", "--get", "remote.origin.url")
                .decode()
                .strip()
            )
        except (OSError, UnicodeError, subprocess.SubprocessError):
            continue
        match = re.fullmatch(
            r"(?:https://github\.com/|git@github\.com:|ssh://git@github\.com/)([\w-]+/[\w.-]+?)(?:\.git)?/?",
            url,
            re.I,
        )
        if match:
            out.setdefault(match[1].lower(), []).append(root)
    return out


class Snapshot(Index):
    def valid(self, path):
        return (
            path in self.stamps
            and remote_eligible(Path(path))
            and not denied(Path(self.root, path), self.exclusions)
        )


def purge(home, rid):
    if not str(rid).isdigit():
        raise Problem("Invalid repository identifier.")
    (home / (str(rid) + ".sqlite")).unlink(missing_ok=True)


def reconcile(home, selected, catalog, denied, local):
    allowed = {}
    for rid in selected:
        repo = catalog.get(rid)
        if not repo or denied(repo["full_name"]) or repo["full_name"].lower() in local:
            purge(home, rid)
        else:
            allowed[rid] = repo
    return allowed


def verify(api, repo):
    try:
        current = api.get("/repositories/" + str(int(repo["id"])))
    except Missing:
        return False
    return (
        current["id"] == repo["id"]
        and current["full_name"] == repo["full_name"]
        and not current.get("disabled")
    )


def snapshot_eligible(c):
    """Old snapshots predate some path filters. Never serve their blocked rows."""
    settings = exclusions()
    policy = ""
    if c.execute(
        "select 1 from sqlite_master where type='table' and name='scan_scope'"
    ).fetchone():
        row = c.execute("select policy from scan_scope").fetchone()
        if row:
            policy = row[0]
    if policy != policy_key(settings):
        return False
    if c.execute("pragma user_version").fetchone()[0] == SNAPSHOT_POLICY:
        return True
    return all(
        remote_eligible(Path(path)) for (path,) in c.execute("select path from files")
    )


def sync_one(home, api, repo):
    rid = str(int(repo["id"]))
    name = repo["full_name"]
    dest = home / (rid + ".sqlite")
    branch = quote(repo["default_branch"], safe="")
    try:
        if not verify(api, repo):
            purge(home, rid)
            raise Problem("Repository access or identity changed.")
        if not repo.get("size", 0) and not repo.get("pushed_at"):
            purge(home, rid)
            return "empty"
        try:
            commit = api.get(f"/repos/{name}/commits/{branch}")
        except HTTPError as exc:
            if exc.code == 409 and b"Git Repository is empty" in exc.read(4096):
                exc.close()
                purge(home, rid)
                return "empty"
            raise
        sha = commit["sha"]
        if not re.fullmatch("[0-9a-f]{40,64}", sha):
            raise Problem("Invalid commit ID.")
        if dest.exists():
            with closing(reader(dest)) as c:
                if c.execute(
                    "select 1 from projects where root=? and head=?", (name, sha)
                ).fetchone() and snapshot_eligible(c):
                    return "unchanged"
        if shutil.disk_usage(home).free < RESERVE + repo.get("size", 0) * 1024:
            raise Problem("Low disk space. No new snapshot downloaded.")
        latest = int(
            datetime.fromisoformat(commit["commit"]["committer"]["date"]).timestamp()
        )
        with tempfile.TemporaryDirectory(dir=home, prefix="build-") as staging:
            with api.archive(repo, sha) as stream:
                n = build(Path(staging), repo, sha, latest, stream)
            if not verify(api, repo):
                purge(home, rid)
                raise Problem("Access lost during download.")
            os.replace(Path(staging) / "map.sqlite", dest)
        return f"{n} eligible files at {sha[:12]}"
    except Missing:
        purge(home, rid)
        raise Problem("Repository or branch no longer available.") from None


def reader(path):
    import sqlite3

    return sqlite3.connect(path.resolve().as_uri() + "?mode=ro&immutable=1", uri=True)


def show(home, api, repo, q):
    rid = str(repo["id"])
    dest = home / (rid + ".sqlite")
    name = repo["full_name"]
    if not dest.exists():
        raise Problem("No snapshot. Run github sync.")
    if not verify(api, repo):
        purge(home, rid)
        raise Problem("Access lost.")
    with closing(reader(dest)) as c:
        info = c.execute("select head from projects where root=?", (name,)).fetchone()
        if not info:
            raise Problem("Repository renamed. Sync again.")
        if not snapshot_eligible(c):
            raise Problem("Snapshot contains outdated paths. Run github sync.")
        print(
            "Remote default-branch snapshot",
            name,
            info[0][:12],
            "· commit history not downloaded",
        )
        if q:
            print(compact(Snapshot(c, name, query=q).rank(q)))
        else:
            overview(c, name)
