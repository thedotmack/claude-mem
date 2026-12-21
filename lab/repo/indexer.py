"""Offline checkout index. No source bodies or commit messages in the database."""

import hashlib, json, os, re, sqlite3, subprocess, time, stat
from pathlib import Path
from collections import Counter
from tree_sitter import Language, Parser
import tree_sitter_typescript as ts, tree_sitter_python as py, tree_sitter_javascript as js
from scope import denied, eligible, exclusions
from postings import add_path, add_symbols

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
    create table if not exists events(root,session,tools,skills,actions,paths,primary key(root,session)) without rowid;
    create table if not exists memories(root,path,obs,primary key(root,path,obs)) without rowid;
    """)
    from knowledge import schema

    schema(c)
    import affinity, episodes

    affinity.schema(c)
    episodes.schema(c)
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
            "-C",
            str(root),
            *args,
        ],
        stderr=subprocess.DEVNULL,
        timeout=45,
        env={**os.environ, "GIT_NO_LAZY_FETCH": "1", "GIT_TERMINAL_PROMPT": "0"},
    )


def policy_key(patterns):
    # No raw exclusion patterns in the index. Old scans had no path exclusions.
    return hashlib.sha256(json.dumps(patterns).encode()).hexdigest() if patterns else ""


def prune_postings(c):
    """Preserve shared names and symbols while another checkout uses them."""
    c.execute("delete from names where path not in (select path from files)")
    c.execute("delete from pathterms where ident not in (select rowid from names)")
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
            "--format=@@%ct",
            "--name-only",
            "--no-renames",
            "--no-ext-diff",
            "--no-textconv",
        ).decode(errors="replace")
    except subprocess.CalledProcessError:
        return {}
    weeks = {}
    for s in raw.splitlines():
        if re.fullmatch("@@[0-9]+", s):
            week = time.strftime("%G-W%V", time.gmtime(int(s[2:])))
            bucket = weeks.setdefault(week, Counter())
            bucket["#commits"] += 1
        elif s and weeks and eligible(Path(s)) and not denied(Path(root, s), patterns):
            bucket["/".join(s.split("/")[:2])] += 1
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
        stem = re.sub(r"\.m?js$", "", p)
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
                if not changed:
                    changed = digest is None or c.execute(
                        "select digest from files where root=? and path=?", (key, path)
                    ).fetchone() != (digest,)
                paths.add(path)
                add_path(c, path)
                c.execute(
                    "insert or replace into files values(?,?,?,?,?)",
                    (key, path, stamp, lang, digest),
                )
            except (OSError, RuntimeError):
                continue
        for path in old.keys() - paths:
            c.execute("delete from files where root=? and path=?", (key, path))
            c.execute("delete from memories where root=? and path=?", (key, path))
        if rescope:
            if old.keys() - paths:
                prune_postings(c)
            # Git-based caches may otherwise survive an exclusion at an unchanged HEAD.
            for table in ("history_head", "together", "lesson_history"):
                c.execute(f"delete from {table} where root=?", (key,))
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
        if (
            refresh
            or not c.execute(
                "select 1 from architecture where root=?", (key,)
            ).fetchone()
        ):
            from knowledge import summarize

            summarize(c, key)
            c.execute(
                "delete from experience where root=? and source not in ('memory','citation') and not exists (select 1 from files f where f.root=experience.root and f.path=experience.path and f.digest=experience.digest)",
                (key,),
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
