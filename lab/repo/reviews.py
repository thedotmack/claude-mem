"""Optional GitHub CLI review projection for already approved personal repositories.

The App still owns repository selection. A second, explicit read uses gh's own
signed-in account, never a credential passed to the App or to this process.
"""

import json
import os
import shutil
import subprocess
from collections import Counter, deque
from datetime import datetime
from pathlib import Path

from profile_graph import identifier

BATCH = 10
MAX_REPOS = 300
WHO = "query { viewer {databaseId} rateLimit {remaining cost} }"
QUERY = """
query($ids:[ID!]!, $after:String, $size:Int!) {
  viewer {databaseId}
  rateLimit {remaining cost}
  nodes(ids:$ids) {
    ... on Repository {
      databaseId nameWithOwner isPrivate
      pullRequests(first:$size, after:$after, orderBy:{field:UPDATED_AT,direction:DESC}) {
        totalCount pageInfo {hasNextPage endCursor}
        nodes {
          number viewerDidAuthor createdAt mergedAt
          reviews(last:20) {
            totalCount
            nodes { state submittedAt viewerDidAuthor author { __typename } }
          }
        }
      }
    }
  }
}
"""


def request(query, variables):
    cli = shutil.which("gh")
    if not cli or not os.path.isabs(cli):
        raise ValueError("GitHub CLI unavailable")
    env = {
        k: v
        for k, v in os.environ.items()
        if k
        not in {
            "GH_TOKEN",
            "GITHUB_TOKEN",
            "GH_HOST",
            "GH_REPO",
            "GH_DEBUG",
            "GH_ENTERPRISE_TOKEN",
            "GITHUB_ENTERPRISE_TOKEN",
        }
    }
    env.update(GH_PROMPT_DISABLED="1", GH_NO_UPDATE_NOTIFIER="1")
    result = subprocess.run(
        [cli, "api", "graphql", "--hostname", "github.com", "--input", "-"],
        env=env,
        cwd=Path.home(),
        input=json.dumps({"query": query, "variables": variables}).encode(),
        stderr=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        check=True,
        timeout=25,
    )
    response = json.loads(result.stdout)
    if response.get("errors"):
        raise ValueError("Incomplete metadata")
    return response["data"]


def epoch(value):
    return int(datetime.fromisoformat(value).timestamp() * 1000)


def summarize(pulls, now):
    """Keep only account-level actions, times and bounded source numbers."""
    counts = Counter()
    evidence = []
    for pr in pulls["nodes"]:
        created = epoch(pr["createdAt"])
        own = pr["viewerDidAuthor"]
        number = pr["number"]
        if (
            type(own) is not bool
            or type(number) is not int
            or number <= 0
            or not 0 < created <= now
        ):
            raise ValueError("Invalid PR metadata")
        merged = epoch(pr["mergedAt"]) if pr["mergedAt"] else 0
        if merged and not created <= merged <= now:
            raise ValueError("Inconsistent merge dates")
        section = pr["reviews"]
        if section["totalCount"] > len(section["nodes"]):
            counts["partial"] += 1
        by_me = []
        before = set()
        for r in section["nodes"]:
            if not r["submittedAt"] or r["state"] not in (
                "APPROVED",
                "CHANGES_REQUESTED",
                "COMMENTED",
                "DISMISSED",
            ):
                continue
            stamp = epoch(r["submittedAt"])
            if not created <= stamp <= now:
                continue
            if r["viewerDidAuthor"] is True and not own:
                counts[r["state"]] += 1
                by_me.append(stamp)
            if own and r["viewerDidAuthor"] is False and merged and stamp <= merged:
                kind = (r.get("author") or {}).get("__typename")
                before.add(
                    "account" if kind == "User" else "bot" if kind == "Bot" else "other"
                )
        counts["sample"] += 1
        if own:
            counts["authored"] += 1
            if merged:
                counts["merged"] += 1
                counts["before"] += bool(before)
                counts["accountBefore"] += "account" in before
                counts["botBefore"] += "bot" in before
                counts["onlyBot"] += before == {"bot"}
            evidence.append([number, "authored", created, bool(merged), sorted(before)])
        elif by_me:
            counts["reviewed"] += 1
            evidence.append([number, "reviewed", max(by_me), None, []])
    return {"counts": dict(counts), "total": pulls["totalCount"], "evidence": evidence}


def collect(targets, projects, now, fetch=request):
    """Fail closed on a changed account. Missing nodes never mean zero activity."""
    selected = list(targets.items())[:MAX_REPOS]
    meta = {"scope": len(targets), "checked": 0, "at": now, "requests": 0, "points": 0}
    if not selected:
        return dict(meta, state="empty")
    account = selected[0][1][0]
    pending = {}
    queue = deque([([], None)])
    queue.extend(
        (selected[i : i + BATCH], None) for i in range(0, len(selected), BATCH)
    )
    pages = 30
    try:
        while queue:
            batch, after = queue.popleft()
            if any(uid != account for _, (uid, _) in batch):
                return dict(meta, state="account changed")
            meta["requests"] += 1
            data = (
                fetch(
                    QUERY,
                    {
                        "ids": [node for _, (_, node) in batch],
                        "after": after,
                        "size": 100 if after else 20,
                    },
                )
                if batch
                else fetch(WHO, {})
            )
            if not account or data["viewer"]["databaseId"] != account:
                return dict(meta, state="account changed")
            meta["points"] += data["rateLimit"]["cost"]
            if batch:
                for (key, identity), record in zip(batch, data["nodes"], strict=True):
                    p = projects[key]
                    if (
                        not record
                        or str(record["databaseId"]) != key
                        or record["nameWithOwner"] != p["name"]
                        or record["isPrivate"] != p["private"]
                    ):
                        pending.pop(key, None)
                        continue
                    page = record["pullRequests"]
                    stats = pending.setdefault(
                        key, {"totalCount": page["totalCount"], "nodes": {}}
                    )
                    if stats["totalCount"] != page["totalCount"]:
                        # The list changed during pagination. Leave it out of this snapshot.
                        pending.pop(key)
                        continue
                    for pr in page["nodes"]:
                        stats["nodes"].setdefault(pr["number"], pr)
                    cursor = page["pageInfo"]["endCursor"]
                    if (
                        page["pageInfo"]["hasNextPage"]
                        and pages
                        and cursor
                        and cursor != after
                        and len(stats["nodes"]) < 220
                    ):
                        queue.append(([(key, identity)], cursor))
                        pages -= 1
            if data["rateLimit"]["remaining"] < 100:
                break
        normalized = {
            key: summarize(
                {"totalCount": page["totalCount"], "nodes": page["nodes"].values()}, now
            )
            for key, page in pending.items()
        }
    except (
        KeyError,
        TypeError,
        ValueError,
        OSError,
        AttributeError,
        subprocess.SubprocessError,
    ):
        return dict(meta, state="unavailable")
    for key, stats in normalized.items():
        projects[key]["reviews"] = stats
    return dict(
        meta,
        state="ready" if len(pending) == len(targets) else "partial",
        checked=len(pending),
    )


def link(stage, projects):
    for p in projects:
        for num, role, at, _, _ in p.get("reviews", {}).get("evidence", []):
            stage.add(
                "pull request",
                identifier("pr", p["key"] + "/" + str(num)),
                "self",
                role,
                p["key"],
                at=at,
                basis="GitHub account",
            )
