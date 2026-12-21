"""Reconstruct tracked files from pre-request commits without checking out or running Git filters."""

import json, subprocess, os, sqlite3
from pathlib import Path
from scope import eligible
from indexer import git, parse, PARSERS, EXT, resolve
from recall import Index


class Snapshot(Index):
    def valid(self, path):
        return True


class Historical:
    def __init__(self, permitted=None):
        self.permitted = permitted
        self.rev = None
        self.c = sqlite3.connect(":memory:")
        self.c.executescript("""
          create table facts(digest primary key,symbols,imports);
          create table files(root,path,stamp,digest);
          create table edges(root,source,target);
        """)

    def load(self, root, rev):
        if (root, rev) == self.rev:
            return self.idx
        c = self.c
        c.execute("delete from files")
        c.execute("delete from edges")
        paths = set()
        wanted = {}
        for record in git(root, "ls-tree", "-rlz", rev).split(b"\0"):
            if not record:
                continue
            info, name = record.split(b"\t", 1)
            mode, kind, oid, size = info.split()
            if not mode.startswith(b"100"):
                continue
            path = name.decode(errors="replace")
            p = Path(path)
            if (
                not eligible(p)
                or (self.permitted and not self.permitted(root, path))
                or not size.isdigit()
            ):
                continue
            paths.add(path)
            ext = p.suffix[1:].lower()
            lang = EXT.get(ext, ext)
            digest = None
            if (
                lang in PARSERS
                and int(size) <= 512 * 1024
                and not path.endswith((".min.js", ".bundle.js"))
            ):
                digest = lang + oid.decode()
                if not c.execute(
                    "select 1 from facts where digest=?", (digest,)
                ).fetchone():
                    wanted[digest] = (lang, oid)
            c.execute("insert into files values(?,?,?,?)", (root, path, "", digest))
        with subprocess.Popen(
            ["git", "-C", root, "cat-file", "--batch"],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            env={**os.environ, "GIT_NO_LAZY_FETCH": "1", "GIT_TERMINAL_PROMPT": "0"},
        ) as proc:
            for digest, (lang, oid) in wanted.items():
                proc.stdin.write(oid + b"\n")
                proc.stdin.flush()
                header = proc.stdout.readline().split()
                if len(header) != 3:
                    continue
                n = int(header[2])
                body = proc.stdout.read(n)
                proc.stdout.read(1)
                syms, imports, _, _ = parse(lang, body)
                c.execute("insert into facts values(?,?,?)", (digest, syms, imports))
            proc.stdin.close()
        for src, imports in c.execute(
            "select path,imports from files join facts using(digest)"
        ):
            for spec in json.loads(imports):
                dst = resolve(src, spec, paths)
                if dst:
                    c.execute("insert into edges values(?,?,?)", (root, src, dst))
        self.idx = Snapshot(c, root)
        self.rev = (root, rev)
        return self.idx
