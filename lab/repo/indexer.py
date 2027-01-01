"""Offline checkout index. No source bodies or commit messages in the database."""

import hashlib
import json
import os
import re
import sqlite3
import stat
import subprocess
import time
from collections import Counter
from pathlib import Path

import tree_sitter_javascript as js
import tree_sitter_python as py
import tree_sitter_typescript as ts
from postings import add_path, add_symbols
from scope import denied, eligible, exclusions
from tree_sitter import Language, Parser

HOME = Path(os.environ.get("CMEM_REPO_HOME", Path.home() / ".claude-mem-lab/ri"))
PARSERS = {
    k: Parser(Language(v()))
    for k, v in {
        "ts": ts.language_typescript,
        "tsx": ts.language_tsx,
        "py": py.language,
        "js": js.language,
    }.items()
}
EXT = {"jsx": "js", "cjs": "js", "mjs": "js", "mts": "ts", "cts": "ts"}


def db(directory=None):
    os.umask(0o077)
    directory = HOME if directory is None else directory
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    c = sqlite3.connect(directory / "map.sqlite", timeout=60)
    c.executescript("""
    pragma journal_mode=WAL;
    create table if not exists projects(root primary key,family,head,latest,history,checked);
    create table if not exists scan_scope(root primary key,policy not null);
    create table if not exists files(root,path,stamp,lang,digest,primary key(root,path)) without rowid;
    create table if not exists facts(digest primary key,symbols,imports,writes,errors);
    create table if not exists edges(root,source,target,primary key(root,source,target)) without rowid;
    create index if not exists incoming on edges(root,target);
    create index if not exists blob_files on files(digest,root);
    create table if not exists names(ident integer primary key,path unique);
    create table if not exists pathterms(term,ident,weight,primary key(term,ident)) without rowid;
    create table if not exists symterms(term,ident,name,line,primary key(term,ident)) without rowid;
    create table if not exists lessons(id integer primary key,root,path,digest,revision,kind,approach,reason,evidence,share integer default 0,at integer);
    create index if not exists lessons_root_path on lessons(root,path,id);
    """)
    return c


def git(root, *args):
    return subprocess.check_output(
        [
            "git",
            "--no-optional-locks",
            "-c",
            "core.fsmonitor=false",
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "log.showSignature=false",
            "-C",
            str(root),
            *args,
        ],
        stderr=subprocess.DEVNULL,
        timeout=45,
        env={**os.environ, "GIT_NO_LAZY_FETCH": "1", "GIT_TERMINAL_PROMPT": "0"},
    )


def policy_key(patterns):
    # Include the import resolver revision so an unchanged checkout upgrades
    # cached edges on its next scan. Keep raw exclusion patterns out of SQLite.
    exclusions_key = (
        hashlib.sha256(json.dumps(patterns).encode()).hexdigest() if patterns else ""
    )
    return "imports-v2:" + exclusions_key


def prune_postings(c):
    """Preserve shared names and symbols while another checkout uses them."""
    c.execute("delete from names where path not in (select path from files)")
    c.execute("delete from pathterms where ident not in (select rowid from names)")
    prune_facts(c)


def prune_facts(c):
    """Drop obsolete parse facts and symbol postings, keeping shared blobs."""
    c.execute(
        "delete from facts where digest not in (select digest from files where digest is not null)"
    )
    c.execute("delete from symterms where ident not in (select rowid from facts)")


def history(root, patterns=()):
    try:
        raw = git(
            root,
            "log",
            "--no-merges",
            "-500",
            "--format=%x00%ct",
            "--name-only",
            "-z",
            "--no-renames",
            "--no-ext-diff",
            "--no-textconv",
        ).decode(errors="replace")
    except subprocess.CalledProcessError:
        return {}
    weeks = {}
    # With -z, the NUL before each timestamp and the previous terminator
    # separate commits, including empty ones. Paths cannot contain NUL.
    for record in raw.removeprefix("\0").split("\0\0"):
        stamp, _, names = record.partition("\0")
        if not stamp.isdigit():
            continue
        week = time.strftime("%G-W%V", time.gmtime(int(stamp)))
        bucket = weeks.setdefault(week, Counter())
        bucket["#commits"] += 1
        # Git inserts one newline before the first path, which may itself start with one.
        for name in names.removeprefix("\n").split("\0"):
            if name and eligible(Path(name)) and not denied(Path(root, name), patterns):
                bucket["/".join(name.split("/")[:2])] += 1
    return {
        w: dict(b.most_common(12) + [("#commits", b["#commits"])])
        for w, b in weeks.items()
    }


def parse(lang, data):
    tree = PARSERS[lang].parse(data)
    symbols = []
    imports = set()
    writes = []
    todo = [(tree.root_node, "")]
    while todo:
        node, parent = todo.pop()
        kind = node.type
        if kind in (
            "function_declaration",
            "generator_function_declaration",
            "class_declaration",
            "abstract_class_declaration",
            "interface_declaration",
            "enum_declaration",
            "type_alias_declaration",
            "method_definition",
            "function_definition",
            "class_definition",
            "variable_declarator",
        ):
            name = node.child_by_field_name("name")
            if (
                name
                and name.type
                in ("identifier", "property_identifier", "type_identifier")
                and (kind != "variable_declarator" or not parent)
            ):
                parent = (parent + "." if parent else "") + name.text.decode(
                    errors="replace"
                )
                symbols.append(
                    (parent, node.start_point.row + 1, node.end_point.row + 1)
                )
        if kind in ("export_statement", "import_statement", "import_from_statement"):
            src = node.child_by_field_name("source") or node.child_by_field_name(
                "module_name"
            )
            if src:
                imports.add(src.text.decode(errors="replace").strip(chr(34) + chr(39)))
            elif lang == "py":
                for part in node.named_children:
                    imports.add(part.text.decode(errors="replace").split(" as ")[0])
        if kind in ("call", "call_expression"):
            fn = node.child_by_field_name("function")
            args = node.child_by_field_name("arguments")
            if fn and args and fn.end_byte - fn.start_byte < 120:
                name = fn.text.decode(errors="replace").split(".")[-1]
                if (
                    name in ("require", "import")
                    and args.named_children
                    and args.named_children[0].type == "string"
                ):
                    imports.add(
                        args.named_children[0].text.decode(errors="replace")[1:-1]
                    )
                if name in (
                    "writeFile",
                    "writeFileSync",
                    "appendFile",
                    "appendFileSync",
                    "write_text",
                    "write_bytes",
                    "createWriteStream",
                    "write",
                    "insert",
                    "save",
                    "put",
                    "execute",
                ):
                    dest = "<runtime>"
                    if (
                        name.startswith(("writeFile", "appendFile", "createWrite"))
                        and args.named_children
                    ):
                        a = args.named_children[0]
                        if a.type == "string" and re.fullmatch(
                            rb"[\x22\x27][\w./-]{1,100}[\x22\x27]", a.text
                        ):
                            dest = a.text.decode()[1:-1]
                    writes.append((name, node.start_point.row + 1, dest))
        todo.extend((child, parent) for child in reversed(node.named_children))
    return (
        json.dumps(symbols),
        json.dumps(sorted(imports)),
        json.dumps(writes),
        int(tree.root_node.has_error),
    )


def resolve(src, spec, paths):
    if src.endswith(".py"):
        count = len(spec) - len(spec.lstrip("."))
        base = Path(src).parent if count else Path()
        for _ in range(count - 1):
            base = base.parent
        p = str(base / spec.lstrip(".").replace(".", "/"))
        candidates = [p + ".py", p + "/__init__.py"]
    elif spec.startswith("."):
        p = os.path.normpath(os.path.join(os.path.dirname(src), spec))
        # Preserve the literal indexed target. If an emitted Node module is
        # absent, only try source/declaration files of the corresponding
        # module format (TypeScript's .mts -> .mjs and .cts -> .cjs).
        if p.endswith((".mjs", ".cjs")):
            stem = p[:-4]
            extension = "mts" if p.endswith(".mjs") else "cts"
            candidates = [p, f"{stem}.{extension}", f"{stem}.d.{extension}"]
        else:
            stem = re.sub(r"\.js$", "", p)
            candidates = [p] + [
                stem + mid + "." + ext
                for mid in ("", "/index")
                for ext in ("ts", "tsx", "js", "jsx", "mjs")
            ]
    else:
        return
    return next((x for x in candidates if x in paths), None)


def safe(root, rel):
    p = root / rel
    return (
        eligible(rel)
        and not p.is_symlink()
        and p.resolve() == p
        and p.is_file()
        and not getattr(p.stat(), "st_flags", 0) & 0x40000000
    )


def rebuild_edges(c, key, paths):
    edges = set()
    for src, imports in c.execute(
        "select path,imports from files join facts using(digest) where root=?",
        (key,),
    ):
        for spec in json.loads(imports):
            dst = resolve(src, spec, paths)
            if dst:
                edges.add((key, src, dst))
    c.executemany("insert into edges values(?,?,?)", edges)


def scan(c, root, *, fingerprints=False, on_change=None):
    root = Path(root).resolve()
    patterns = exclusions()
    if (
        root == Path.home()
        or denied(root, patterns)
        or (root / ".git").is_symlink()
        or not (root / ".git").exists()
    ):
        raise ValueError("Expected Git checkout")
    key = str(root)
    family = str(
        (
            root / os.fsdecode(git(root, "rev-parse", "--git-common-dir").rstrip(b"\n"))
        ).resolve()
    )
    try:
        head, latest = git(root, "log", "-1", "--format=%H %ct").decode().split()
    except subprocess.CalledProcessError:
        head, latest = "", 0
    prev = c.execute(
        "select head,history from projects where root=?", (key,)
    ).fetchone()
    policy = policy_key(patterns)
    saved = c.execute("select policy from scan_scope where root=?", (key,)).fetchone()
    rescope = (saved[0] if saved else "") != policy
    hist = (
        prev[1]
        if prev and prev[0] == head and not rescope
        else json.dumps(history(root, patterns))
    )
    old = dict(c.execute("select path,stamp from files where root=?", (key,)))
    paths = set()
    count = 0
    changed = False
    replaced_fact = False
    names = (
        git(root, "ls-files", "-z", "--cached", "--others", "--exclude-standard")
        .decode(errors="replace")
        .split("\0")
    )
    with c:
        for path in names:
            if not path or path in paths:
                continue
            rel = Path(path)
            p = root / rel
            try:
                if not eligible(rel) or denied(p, patterns):
                    continue
                st = p.lstat()
                if (
                    not stat.S_ISREG(st.st_mode)
                    or getattr(st, "st_flags", 0) & 0x40000000
                ):
                    continue
                stamp = f"{st.st_mtime_ns}:{st.st_size}:{st.st_ino}"
                if fingerprints:
                    stamp += ":v2"
                if old.get(path) == stamp:
                    paths.add(path)
                    continue
                if not safe(root, rel):
                    continue
                ext = p.suffix[1:].lower()
                lang = EXT.get(ext, ext)
                digest = None
                if (
                    lang in PARSERS
                    and st.st_size <= 512 * 1024
                    and not path.endswith((".min.js", ".bundle.js"))
                ):
                    data = p.read_bytes()
                    digest = hashlib.sha256(lang.encode() + data).hexdigest()
                    if not c.execute(
                        "select 1 from facts where digest=?", (digest,)
                    ).fetchone():
                        facts = parse(lang, data)
                        c.execute(
                            "insert into facts values(?,?,?,?,?)", (digest, *facts)
                        )
                        add_symbols(c, digest, facts[0])
                        count += 1
                elif fingerprints and st.st_size <= 512 * 1024:
                    # Preserve file identity even without a parser. No symbol facts implied.
                    digest = "content:" + hashlib.sha256(p.read_bytes()).hexdigest()
                # A timestamp-only change should update the stamp without
                # rebuilding edges or the profile. Unknown digests stay conservative.
                previous = (
                    c.execute(
                        "select digest from files where root=? and path=?", (key, path)
                    ).fetchone()
                    if path in old
                    else None
                )
                changed = changed or digest is None or previous != (digest,)
                if (
                    not replaced_fact
                    and previous
                    and previous[0] is not None
                    and previous[0] != digest
                ):
                    replaced_fact = c.execute(
                        "select 1 from facts where digest=?", (previous[0],)
                    ).fetchone() is not None
                paths.add(path)
                add_path(c, path)
                c.execute(
                    "insert or replace into files values(?,?,?,?,?)",
                    (key, path, stamp, lang, digest),
                )
            except (OSError, RuntimeError):
                continue
        removed = old.keys() - paths
        for path in removed:
            c.execute("delete from files where root=? and path=?", (key, path))
        if removed:
            prune_postings(c)
        elif replaced_fact:
            # Replacing a file's digest can orphan its old facts without
            # removing a path. Prune after every file reference is updated.
            prune_facts(c)
        if rescope:
            c.execute("insert or replace into scan_scope values(?,?)", (key, policy))
        refresh = (
            rescope
            or paths != old.keys()
            or changed
            or count
            or not prev
            or prev[0] != head
        )
        if refresh:
            c.execute("delete from edges where root=?", (key,))
            rebuild_edges(c, key, paths)
        c.execute(
            "insert or replace into projects values(?,?,?,?,?,?)",
            (key, family, head, int(latest), hist, int(time.time())),
        )
    if refresh and on_change:
        on_change()
    return len(paths), count


def batch(c, roots):
    start = time.monotonic()
    for i, root in enumerate(roots):
        try:
            print(i, *scan(c, root), round(time.monotonic() - start, 2), flush=True)
        except (OSError, subprocess.SubprocessError, ValueError) as e:
            print(i, type(e).__name__, flush=True)
