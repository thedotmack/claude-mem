"""Opt-in local GitHub pilot. No implicit use of gh or CMEM sign-in."""

import argparse, fcntl, json, os, re, shutil, sys, tempfile, time
from pathlib import Path
from gh_access import Github, Problem, Revoked, Vault, device, request
from gh_index import origins, reconcile, show, sync_one, purge
from indexer import HOME


def save(path, state):
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(state))
    os.replace(tmp, path)


def settings():
    client = os.getenv("CMEM_GITHUB_CLIENT_ID", "")
    slug = os.getenv("CMEM_GITHUB_APP_SLUG", "")
    owner = os.getenv("CMEM_GITHUB_APP_OWNER", "")
    if not client and not slug and sys.stdin.isatty():
        registration = input("Trusted GitHub App owner/slug (blank cancels): ").strip()
        if not re.fullmatch(r"[a-zA-Z0-9-]{1,100}/[a-zA-Z0-9-]{1,100}", registration):
            raise Problem("Expected the owner and slug of a trusted GitHub App.")
        owner, slug = registration.split("/")
    if not client and owner and re.fullmatch("[a-zA-Z0-9-]{1,100}", slug):
        import urllib.error

        try:
            with request("https://api.github.com/apps/" + slug) as response:
                app = json.load(response)
        except urllib.error.HTTPError as exc:
            exc.close()
            if exc.code == 404 and sys.stdin.isatty():
                print(
                    f"Public lookup unavailable. Check https://github.com/settings/apps/{slug} under {owner}."
                )
                entered = input(
                    "Public GitHub App Client ID only (never a secret or token, Enter cancels): "
                ).strip()
                if not re.fullmatch(r"(?:Iv1|Iv23)[A-Za-z0-9.]{10,30}", entered):
                    raise Problem(
                        "No recognized GitHub App client ID. Setup stopped."
                    ) from None
                print(
                    "Check the app name, owner and permissions on GitHub before authorizing."
                )
                return entered, slug
            if exc.code == 404:
                raise Problem(
                    "GitHub could not find the app. Check registration or set CMEM_GITHUB_CLIENT_ID locally."
                ) from None
            raise
        if app["owner"]["login"].casefold() != owner.casefold() or app["slug"] != slug:
            raise Problem("Unexpected GitHub App owner or slug. Sign-in stopped.")
        perms = app.get("permissions", {})
        if perms.get("contents") != "read" or any(
            k not in ("contents", "metadata") or v != "read" for k, v in perms.items()
        ):
            raise Problem("GitHub App must have read-only Contents and Metadata only.")
        client = app.get("client_id", "")
    if not re.fullmatch("[a-zA-Z0-9._-]{5,100}", client) or not re.fullmatch(
        "[a-zA-Z0-9-]{1,100}", slug
    ):
        raise Problem(
            "Configure the public GitHub App client ID and app slug first. Local discovery remains available."
        )
    return client, slug


def invalidate_profile(home, reviews=False):
    from profile_graph import forget

    if home == HOME / "github":
        forget(HOME / "personal", reviews=reviews)


def disconnect(home, vault):
    invalidate_profile(home, reviews=True)
    for path in home.glob("*.sqlite"):
        path.unlink()
    for path in home.glob("build-*"):
        if path.is_dir():
            shutil.rmtree(path)
    for path in home.glob("portfolio*.json"):
        path.unlink()
    (home / "grant.json").unlink(missing_ok=True)
    # A prior disconnect may have stopped after revoking local access.
    # Vault.clear is idempotent, including when the entry is already absent.
    try:
        vault.clear()
    except Exception:
        raise Problem(
            "Local access disabled. Retry github disconnect when macOS Keychain is available."
        ) from None
    print(
        "Local GitHub access disconnected. Manage the separate app grant at https://github.com/settings/installations"
    )


def choose(catalog, local, deny):
    choices = {}
    for rid, repo in sorted(
        catalog.items(), key=lambda kv: kv[1].get("pushed_at") or "", reverse=True
    ):
        name = repo["full_name"]
        if deny(name):
            continue
        matched = local.get(name.lower(), [])
        print(
            rid,
            name,
            "private" if repo["private"] else "public",
            f"{len(matched)} local copies"
            if matched
            else f"~{repo.get('size', 0)} KiB",
        )
        choices[rid] = repo
    if not choices:
        raise Problem(
            "No eligible repository. Check installation or organization approval and try again."
        )
    selection = input(
        "Enter repository IDs separated by spaces, or all for this list only. Enter skips. "
    ).strip()
    if not selection:
        return None
    ids = (
        list(choices) if selection == "all" else list(dict.fromkeys(selection.split()))
    )
    if not set(ids) <= choices.keys():
        raise Problem("Unknown repository ID. Selection unchanged.")
    remote = [choices[k] for k in ids if choices[k]["full_name"].lower() not in local]
    print(
        len(ids) - len(remote),
        "local matches,",
        len(remote),
        "remote downloads. GitHub repository sizes total",
        sum(r.get("size", 0) for r in remote),
        "KiB. Actual snapshot and index sizes vary.",
    )
    print(
        "Only derived facts are retained locally. Future repositories require a new selection."
    )
    return (
        ids
        if input(
            "Apply selection, discard deselected remote indexes and sync? [y/N] "
        ).lower()
        == "y"
        else None
    )


def operate(action, home, api, state, local, deny, args, write, active=lambda: True):
    user = api.get("/user")
    if state["uid"] != user["id"]:
        raise Revoked("GitHub identity changed.")
    fresh = api.catalog()
    catalog = fresh
    if state.get("selection"):
        catalog = {
            k: r
            for k, r in catalog.items()
            if k not in state["selection"] or r["full_name"] == state["selection"][k]
        }
    if state.get("portfolio"):
        from portfolio import reason

        pins = state["portfolio"]
        catalog = {
            k: r
            for k, r in catalog.items()
            if k not in pins or (r["full_name"] == pins[k] and not reason(r, []))
        }
    current = origins(local)
    allowed = reconcile(home, state["downloads"], catalog, deny, current)
    # Removed grants never silently become active again.
    keep = [
        k for k in state["ids"] if k in catalog and not deny(catalog[k]["full_name"])
    ]
    if keep != state["ids"] or set(allowed) != set(state["downloads"]):
        invalidate_profile(home)
        state["downloads"] = list(allowed)
        state["ids"] = keep
        write()
    if action in ("connect", "select"):
        print("Signed in as", user["login"])
        # A renamed repository is ineligible under its old name until the
        # user has reviewed the current catalog and chosen its new name.
        catalog = fresh
        ids = choose(catalog, current, deny)
        if ids is None:
            return False
        if set(ids) != set(state["ids"]):
            invalidate_profile(home)
        for k in set(state["ids"]) - set(ids):
            purge(home, k)
        state["downloads"] = [
            k for k in ids if catalog[k]["full_name"].lower() not in current
        ]
        state["ids"] = ids
        state["selection"] = {k: catalog[k]["full_name"] for k in ids}
        state.pop("portfolio", None)
        write()
        allowed = reconcile(home, ids, catalog, deny, current)
    if action == "list":
        for k in state["ids"]:
            print(
                k,
                catalog[k]["full_name"],
                (
                    "local"
                    if catalog[k]["full_name"].lower() in current
                    else "reselect to download"
                )
                if k not in allowed
                else "cached"
                if (home / (k + ".sqlite")).exists()
                else "pending",
            )
    elif action in ("search", "overview"):
        if not args or args[0] not in allowed:
            raise Problem("Choose a selected remote-only repository ID.")
        show(
            home,
            api,
            allowed[args[0]],
            " ".join(args[1:]) if action == "search" else "",
        )
    else:
        failures = 0
        for k in sorted(
            allowed, key=lambda k: allowed[k].get("pushed_at") or "", reverse=True
        ):
            if not active():
                return False
            try:
                print(k, sync_one(home, api, allowed[k]), flush=True)
            except Revoked:
                raise
            except Problem as e:
                print(k, str(e), file=sys.stderr)
                failures += 1
                if "rate limited" in str(e):
                    break
            time.sleep(0.25)
        if failures:
            raise Problem("Partial sync. Retry github sync later.")
    return True


def run(action, args, local, deny, active=lambda: True):
    home = HOME / "github"
    home.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (home / "lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        vault = Vault(home)
        path = home / "grant.json"
        for temp in home.glob("build-*"):
            if temp.is_dir():
                shutil.rmtree(temp)
        if action == "disconnect":
            return disconnect(home, vault)
        if action == "connect":
            if path.exists():
                raise Problem(
                    "Already connected. Use github select or disconnect first."
                )
            client, slug = settings()
            print(
                "Install the read-only app for selected repositories or all repositories in each account."
            )
            print("https://github.com/apps/" + slug + "/installations/new")
            if input("Continue with GitHub device sign-in? [y/N] ").lower() != "y":
                return
            api = Github(client, {}, lambda r: None)
            api.rotate(device(client))
            state = dict(
                client=client, uid=api.get("/user")["id"], ids=[], downloads=[]
            )
            try:
                vault.write(api.record)
                api.save = vault.write
            except Exception:
                if (
                    input(
                        "Keychain unavailable. Use a temporary session and discard its indexes on exit? [y/N] "
                    ).lower()
                    != "y"
                ):
                    return
                with tempfile.TemporaryDirectory(dir=home, prefix="build-") as tmp:

                    def once(cmd, params):
                        return operate(
                            cmd,
                            Path(tmp),
                            api,
                            state,
                            local,
                            deny,
                            params,
                            lambda: None,
                        )

                    if once("connect", []):
                        while True:
                            parts = input(
                                "Session command (list, search ID words, overview ID, Enter to exit) "
                            ).split()
                            if not parts:
                                break
                            if parts[0] in ("list", "search", "overview"):
                                once(parts[0], parts[1:])
                return
        else:
            if not path.exists():
                raise Problem("Run github connect first.")
            state = json.loads(path.read_text())
            api = Github(state["client"], vault.read(), vault.write)
        try:
            operate(
                action,
                home,
                api,
                state,
                local,
                deny,
                args,
                lambda: save(path, state),
                active,
            )
        except Revoked:
            disconnect(home, vault)
            raise
        finally:
            if action == "connect" and not path.exists():
                vault.clear()


def cli(local, exclude):
    p = argparse.ArgumentParser(prog="run github")
    p.add_argument(
        "action",
        choices="connect select list sync watch search overview disconnect".split(),
    )
    p.add_argument("args", nargs="*")
    a = p.parse_args(sys.argv[2:])
    delay = 900
    while True:
        try:
            run("sync" if a.action == "watch" else a.action, a.args, local, exclude)
            delay = 900
        except (KeyboardInterrupt, EOFError):
            return
        except Exception as e:
            # Never print URLs with signed redirects, auth responses or Keychain error details.
            print(
                str(e)
                if isinstance(e, Problem)
                else "GitHub unavailable. Remote results suspended. Check network and Keychain.",
                file=sys.stderr,
            )
            if a.action != "watch" or isinstance(e, Revoked):
                raise SystemExit(1)
            delay = min(delay * 2, 7200)
        if a.action != "watch":
            return
        time.sleep(delay)
