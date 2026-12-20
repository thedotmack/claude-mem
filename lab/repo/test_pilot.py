import sqlite3, unittest
from collections import Counter
from prospective import Trial, COUNTS
from policy import Policy


class Pilot(unittest.TestCase):
    def setUp(self):
        self.c = sqlite3.connect(":memory:")
        self.addCleanup(self.c.close)
        self.t = Trial(self.c)
        self.p = Policy()
        self.q = "mac exports handler"
        self.files = {"x/other.swift": "c", "x/main.swift": "a", "y/config.md": "b"}
        self.static = ["p", "q", "r"]

    def test_cap_reopen(self):
        groups = [self.t.enroll("thread-" + str(i), "project", i) for i in range(100)]
        self.assertEqual(Counter(groups), {"current": 33, "static": 33, "learning": 34})
        for i in range(0, 99, 3):
            self.assertEqual(len(set(groups[i : i + 3])), 3)
        self.assertIsNone(self.t.enroll("overflow", "project", 110))
        self.assertEqual(Trial(self.c).enroll("thread-0", "project", 0), groups[0])
        self.assertNotIn(
            "thread-0", str(self.c.execute("select * from sessions").fetchall())
        )

    def test_missing(self):
        arm = self.t.enroll("a", "repo", 100)
        self.t.close("a", 120, False, passed=True)
        self.assertFalse(self.t.close("a", 120, False))
        row = self.t.summary()[arm]
        self.assertEqual(
            (row["measured"], row["confirmed"], row["test_passed"]), (0, 0, 1)
        )
        self.assertIsNone(row["tokens_per_confirmed"])

    def test_adjudication(self):
        arm = self.t.enroll("a", "repo", 0)
        self.t.close("a", 20, False, {k: 1 for k in COUNTS}, 2, True, "confirmed")
        self.assertEqual(self.t.summary()[arm]["confirmed"], 0)
        with self.assertRaises(ValueError):
            self.t.adjudicate("a", 25, "confirmed", False)
        self.t.adjudicate("a", 86400020, "confirmed", False)
        self.assertEqual(self.t.summary()[arm]["tokens_per_confirmed"], 4)
        with self.assertRaises(ValueError):
            self.t.adjudicate("a", 86400021, "failed", True)

    def test_full_dry_run(self):
        for i in range(100):
            a = self.t.enroll(str(i), "project", i)
            self.t.close(
                str(i),
                100,
                a != "current",
                {k: 10 for k in COUNTS},
                calls=2,
                passed=True,
            )
            self.t.adjudicate(str(i), 86400100, "confirmed", i % 5 == 0)
        rows = self.t.summary()
        self.assertEqual(sum(x["confirmed"] for x in rows.values()), 80)
        self.assertEqual(sum(x["reopened"] for x in rows.values()), 20)
        self.assertEqual(
            sum(sum(x["categories"].values()) for x in rows.values()), 4000
        )

    def test_digest(self):
        self.p.observe("a", "s", 5, self.q, {"x/main.swift": "edit"}, self.files)
        f = {**self.files, "x/main.swift": "new"}

        def rank(t=6, root="a", blobs=f, **kw):
            return self.p.predict(root, "s", t, self.q, blobs, self.static, **kw)[0]

        self.assertEqual(rank()[:2], self.static[:2])
        self.assertEqual(rank()[-1], "x/main.swift")
        for x in [
            rank(5),
            rank(root="b"),
            rank(stable=False),
            rank(cross=True),
            rank(blobs={}),
        ]:
            self.assertEqual(x, self.static)

    def test_weights(self):
        for kind in ["edit", "tested", "resolved"]:
            p = Policy()
            p.observe(
                "a",
                "s",
                1,
                self.q,
                {"x/main.swift": "read", "y/config.md": kind},
                self.files,
            )
            files, d, _ = p.predict("a", "other", 2, self.q, self.files, self.static)
            self.assertEqual(files[-1], "y/config.md")
            self.assertEqual(d, "y")
