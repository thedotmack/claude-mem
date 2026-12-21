"""Optional aggregate contribution evidence. No identity, message or diff is saved."""

import json
import re
import subprocess
import time
from collections import Counter
from datetime import UTC, datetime
from urllib.error import HTTPError

from gh_access import Missing, Problem, Revoked
from indexer import git
from profile_graph import identifier

WINDOW = 50


def aggregate(events, account=None):
    identities = Counter()
    weeks = Counter()
    for at, author in events:
        if at <= 0:
            continue
        if author:
            identities[author] += 1
        weeks[datetime.fromtimestamp(at, UTC).strftime("%G-W%V")] += 1
    return {
        "sample": sum(weeks.values()),
        "attributed": sum(identities.values()),
        "contributors": len(identities),
        "largest": max(identities.values(), default=0),
        "account": identities[account] if account is not None else None,
        "weeks": sorted(weeks.items())[-12:],
    }


def remote(api, repo, sha, account):
    if not re.fullmatch(r"[\w.-]+/[\w.-]+", repo) or not re.fullmatch(
        r"[0-9a-f]{40,64}", sha
    ):
        raise ValueError("Invalid reviewed revision")
    commits = api.get(f"/repos/{repo}/commits?per_page={WINDOW}&sha={sha}")
    if not isinstance(commits, list) or not commits or commits[0].get("sha") != sha:
        raise ValueError("Expected the reviewed commit")
    return aggregate(
        (
            (
                int(
                    datetime.fromisoformat(r["commit"]["committer"]["date"]).timestamp()
                ),
                (r.get("author") or {}).get("id"),
            )
            for r in commits[:WINDOW]
        ),
        account,
    )


def local(root, sha):
    if not re.fullmatch("[0-9a-f]{40,64}", sha):
        return
    raw = git(root, "log", f"-{WINDOW}", "--format=%ct%x00%ae", sha, "--")
    return aggregate(
        (int(at), email.lower())
        for row in raw.splitlines()
        if row.count(b"\0") == 1
        for at, email in [row.split(b"\0")]
        if at.isdigit()
    )


def enrich(c, items, login):
    # Cache keys also change when the account or revision changes. A removed
    # project is not part of the next snapshot even if it remains on disk.
    old = dict(c.execute("select key,value from metadata where key like 'sample/%'"))
    saved = []
    keep = set()
    checked = downloaded = failed = 0
    suspended = False
    api = uid = None
    for p, root, sha in items:
        external = p["scope"] == "remote"
        if not sha:
            continue
        if external and api is None:
            api, state, _ = login()
            uid = state["uid"]
        key = "sample/" + identifier(
            "sample-v1", json.dumps([p["key"], sha, uid if external else None])
        )
        keep.add(key)
        if key in old:
            p["activity"] = json.loads(old[key])
            checked += 1
            continue
        if external and suspended:
            failed += 1
            continue
        try:
            if external:
                result = remote(api, p["name"], sha, uid)
                downloaded += 1
                time.sleep(0.15)
            else:
                result = local(root, sha)
        except Revoked:
            raise
        except Missing as exc:
            raise Revoked(
                "Repository no longer available. Recheck the selection."
            ) from exc
        except (HTTPError, OSError, ValueError, KeyError, subprocess.SubprocessError):
            failed += 1
            continue
        except Problem:
            failed += 1
            suspended = True
            continue
        if result:
            p["activity"] = result
            saved.append((key, json.dumps(result)))
    c.executemany("insert or replace into metadata values(?,?)", saved)
    c.executemany(
        "delete from metadata where key=?", ((key,) for key in old.keys() - keep)
    )
    return {"reused": checked, "downloaded": downloaded, "unavailable": failed}
