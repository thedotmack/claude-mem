"""Pin a reviewed account inventory before expanding repository coverage."""

from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import fcntl, json, os, re, sys, time
from gh_cli import save, disconnect, invalidate_profile
from gh_index import origins, sync_one, purge
from gh_access import Github, Vault, Problem, Revoked
from indexer import HOME, db
from main import exclusions, denied
from contextlib import closing

BASE = HOME / "github"
PLAN = BASE / "portfolio.json"


def api_state():
    state = json.loads((BASE / "grant.json").read_text())
    v = Vault(BASE)
    api = Github(state["client"], v.read(), v.write)
    user = api.get("/user")
    if state["uid"] != user["id"]:
        raise Revoked("Account changed")
    return api, state, user["login"]


def reason(r, patterns):
    skip = BASE / "portfolio-skip.json"
    if skip.exists() and str(r["id"]) in json.loads(skip.read_text()):
        return "sensitive"
    name = r["name"]
    if denied(r["full_name"], patterns):
        return "excluded"
    if re.search(
        r"backup|archive|secret|credential|recovery|vault|security-evidence|email-log|stargazer|personal-network|private-data|transcript|agent-context",
        name,
        re.I,
    ) or re.search(
        r"backup|private archive|exported data|private dataset|private memory|chat logs|security evidence|recovery records",
        r.get("description") or "",
        re.I,
    ):
        return "sensitive"
    if r.get("archived"):
        return "archived"
    if r.get("fork"):
        return "fork"
    if not r.get("size") and not r.get("pushed_at"):
        return "empty"
    return None


def plan(account):
    api, _, login = api_state()
    if login != account:
        raise Problem("Unexpected account")
    with closing(db()) as c:
        local = origins(c)
    cat = api.catalog()
    rows = {}
    patterns = exclusions()
    for k, r in sorted(
        cat.items(), key=lambda kv: kv[1].get("pushed_at") or "", reverse=True
    ):
        if r["owner"]["login"] != login:
            continue
        name = r["full_name"]
        matches = [
            d
            for d in local.get(name.lower(), [])
            if os.path.isdir(d) and not denied(d, patterns)
        ]
        scope = reason(r, patterns) or ("local" if matches else "remote")
        rows[k] = dict(
            name=name,
            scope=scope,
            private=r["private"],
            size=r["size"],
            roots=matches if scope == "local" else [],
        )
    print(
        Counter(r["scope"] for r in rows.values()),
        sum(r["size"] for r in rows.values() if r["scope"] == "remote"),
        flush=True,
    )
    save(PLAN, rows)


def run():
    rows = json.loads(PLAN.read_text())
    api, state, login = api_state()
    if sys.argv[1] != "apply" and (
        "selection" in state or (state["ids"] and "portfolio" not in state)
    ):
        raise Problem(
            "Use github sync for a manual selection or apply a reviewed portfolio."
        )
    cat = api.catalog()
    patterns = exclusions()
    with closing(db()) as c:
        local = origins(c)
    remote = {}
    for k, row in rows.items():
        if row["scope"] != "remote":
            continue
        r = cat.get(k)
        if (
            not r
            or r["owner"]["login"] != login
            or r["full_name"] != row["name"]
            or reason(r, patterns)
            or row["name"].lower() in local
        ):
            purge(BASE, k)
            continue
        remote[k] = r
    if sys.argv[1] != "apply":
        # Ordinary refresh can only narrow the reviewed set. A replacement
        # plan, new repository or renamed identity requires explicit apply.
        previous = state.get("portfolio", {})
        remote = {
            k: r
            for k, r in remote.items()
            if k in state["downloads"]
            and k in state["ids"]
            and previous.get(k) == r["full_name"]
        }
    if set(state["ids"]) != set(remote) or set(state["downloads"]) != set(remote):
        invalidate_profile(BASE)
    for k in set(state["downloads"]) - set(remote):
        purge(BASE, k)
    state.pop("selection", None)
    state["portfolio"] = {k: r["full_name"] for k, r in remote.items()}
    state["ids"] = state["downloads"] = list(remote)
    save(BASE / "grant.json", state)
    started = time.monotonic()

    def process(k):
        t = time.monotonic()
        try:
            result = sync_one(BASE, api, remote[k])
            tag = (
                "unchanged"
                if result == "unchanged"
                else "empty"
                if result == "empty"
                else "indexed"
            )
        except Revoked:
            raise
        except Exception as e:
            import traceback

            print(
                type(e).__name__,
                [
                    (os.path.basename(f.filename), f.lineno)
                    for f in traceback.extract_tb(e.__traceback__)[-5:]
                ],
                flush=True,
            )
            tag = type(e).__name__ + str(getattr(e, "code", ""))
        time.sleep(0.25)
        return k, tag, round(time.monotonic() - t, 2)

    result = {}
    with ThreadPoolExecutor(max_workers=3) as pool:
        keys = list(remote)
        if sys.argv[1] == "retry":
            keys = [k for k in keys if not (BASE / (k + ".sqlite")).exists()]
        for i in range(0, len(keys), 10):
            for k, tag, duration in pool.map(process, keys[i : i + 10]):
                result[k] = [tag, duration]
            save(BASE / "portfolio-times.json", result)
            print(
                len(result),
                round(time.monotonic() - started, 2),
                Counter(t for t, d in result.values()),
                flush=True,
            )
            if sum(t == "Problem" for t, d in result.values()) >= 3:
                break


if __name__ == "__main__":
    os.umask(0o077)
    with (BASE / "lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if sys.argv[1] == "plan":
            plan(sys.argv[2])
        elif sys.argv[1] in ("apply", "run", "retry"):
            try:
                run()
            except Revoked:
                disconnect(BASE, Vault(BASE))
                raise
        else:
            raise SystemExit("Expected plan ACCOUNT, apply, run or retry")
