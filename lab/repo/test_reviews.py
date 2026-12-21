"""No credentials, live repository names or network calls in review tests."""

import json
import sqlite3
import subprocess
import unittest
from unittest.mock import patch

import profile_graph
import reviews

DAY = 86400000
NOW = 7 * DAY
ACCOUNT = 7
TARGETS = {"1": (ACCOUNT, "node")}
BASE = {"name": "owner/example", "private": True, "key": "anonymous"}


def review(day=2, mine=False, kind="Bot", state="COMMENTED"):
    return {
        "submittedAt": f"1970-01-0{day}T00:00:00Z",
        "viewerDidAuthor": mine,
        "author": {"__typename": kind},
        "state": state,
        "body": "never persist",
    }


def pull(num, items=(), mine=True):
    return {
        "number": num,
        "viewerDidAuthor": mine,
        "createdAt": "1970-01-02T00:00:00Z",
        "mergedAt": "1970-01-04T00:00:00Z",
        "reviews": {"totalCount": len(items), "nodes": items},
        "title": "never persist",
    }


def response(items=(), *, more=False, total=1, uid=ACCOUNT, record=None):
    repo = {
        "databaseId": 1,
        "nameWithOwner": BASE["name"],
        "isPrivate": True,
        "pullRequests": {
            "nodes": list(items),
            "totalCount": total,
            "pageInfo": {"hasNextPage": more, "endCursor": "cursor"},
        },
    }
    return {
        "viewer": {"databaseId": uid},
        "rateLimit": {"cost": 1, "remaining": 1500},
        "nodes": [repo | (record or {})],
    }


class Reviews(unittest.TestCase):
    def test_author_premerge_and_own_review_distinct(self):
        data = [
            pull(1, [review(), review(day=5, kind="User")]),
            pull(2, [review(mine=True)]),
            pull(3, [review(kind="User"), review()]),
            pull(
                4,
                [
                    review(mine=True, state="APPROVED"),
                    review(mine=True),
                    review(state="PENDING"),
                ],
                False,
            ),
        ]
        item = reviews.summarize({"nodes": data, "totalCount": 4}, NOW)
        c = item["counts"]
        self.assertEqual(
            (
                c["authored"],
                c["merged"],
                c["before"],
                c["botBefore"],
                c["onlyBot"],
                c["accountBefore"],
            ),
            (3, 3, 2, 2, 1, 1),
        )
        self.assertEqual((c["reviewed"], c["APPROVED"], c["COMMENTED"]), (1, 1, 1))
        self.assertNotIn("never persist", json.dumps(item))
        db = sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        profile_graph.initialize(db)
        stage = profile_graph.Staging(db)
        reviews.link(stage, [BASE | {"reviews": item}])
        self.assertEqual(stage.finish(NOW)["links"], 4)
        self.assertNotIn("owner", "".join(db.iterdump()))
        self.assertEqual(profile_graph.Staging(db).finish(NOW)["removed"], 4)

    def test_metadata_projection_and_bounded_paging(self):
        projects = {"1": dict(BASE)}

        def fetch(query, params):
            if not params:
                return response()
            self.assertEqual(params["ids"], ["node"])
            self.assertNotIn("body", query)
            self.assertNotIn("title", query)
            if not params["after"]:
                return response([pull(2)], total=2, more=True)
            return response([pull(2), pull(1)], total=2)

        stats = reviews.collect(TARGETS, projects, NOW, fetch)
        self.assertEqual(stats["requests"], 3)
        self.assertEqual(stats["checked"], 1)
        self.assertEqual(projects["1"]["reviews"]["counts"]["authored"], 2)
        self.assertNotIn("node", json.dumps(projects))

    def test_fail_closed_on_scope_and_account_changes(self):
        for variant in [
            {"uid": 8},
            {"record": {"databaseId": 2}},
            {"record": {"nameWithOwner": "renamed/repo"}},
            {"record": {"isPrivate": False}},
        ]:
            projects = {"1": dict(BASE)}
            result = reviews.collect(
                TARGETS,
                projects,
                NOW,
                lambda q, p, variant=variant: response([pull(2)], **variant),
            )
            self.assertFalse(result["checked"])
            self.assertNotIn("reviews", projects["1"])
        for failure in [
            subprocess.TimeoutExpired("gh", 1),
            KeyError("invalid response"),
        ]:

            def unavailable(query, params, exc=failure):
                raise exc

            self.assertEqual(
                reviews.collect(TARGETS, projects, NOW, unavailable)["state"],
                "unavailable",
            )
        self.assertEqual(reviews.collect({}, projects, NOW, unavailable)["requests"], 0)

    def test_input_is_stdin_only_and_no_token_override(self):
        with (
            patch.dict("os.environ", {"GH_TOKEN": "example", "GH_HOST": "example"}),
            patch("reviews.shutil.which", return_value="/usr/bin/gh"),
            patch("reviews.subprocess.run") as runner,
        ):
            runner.return_value.stdout = b'{"data":{}}'
            reviews.request(reviews.QUERY, {"ids": ["node-choice"]})
            args, kwargs = runner.call_args
            self.assertNotIn("node-choice", str(args))
            self.assertNotIn("GH_TOKEN", kwargs["env"])
            self.assertIn("github.com", args[0])
            self.assertIn(b"node-choice", kwargs["input"])
