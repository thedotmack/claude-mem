import unittest

from four_way import ARMS, TOKENS, summarize


class Matched(unittest.TestCase):
    def setUp(self):
        self.rows = [
            dict(
                task=str(i),
                method=arm,
                session=f"{i}-{arm}",
                tools=0,
                complete=int(i == 0 or arm == "personal"),
                **dict.fromkeys(TOKENS, 5 if arm == "personal" else 10),
            )
            for arm in ARMS
            for i in range(2)
        ]

    def test_paired(self):
        personal = summarize(reversed(self.rows))["personal"]
        self.assertEqual(personal["tokens"], 40)
        self.assertEqual(personal["tokens_excluding_cache_reads"], 30)
        self.assertEqual(personal["tokens_per_completion"], 20)
        self.assertEqual(personal["vs_portfolio"]["gains"], 1)
        self.assertEqual(personal["vs_memory"]["paired_bootstrap_95_pct"], [50, 50])

    def test_missing_and_reused(self):
        with self.assertRaises(ValueError):
            summarize(self.rows[:-1])
        self.rows[-1]["session"] = self.rows[0]["session"]
        with self.assertRaises(ValueError):
            summarize(self.rows)

    def test_csv_resampling_order(self):
        rows = []
        for i in (1, 2, 10, 11, 12):
            for arm in ARMS:
                row = dict(self.rows[0], task=i, session=f"{arm}-{i}", method=arm)
                row["input_tokens"] = i if arm == "personal" else i * i
                rows.append(row)
        self.assertEqual(
            summarize(rows), summarize([dict(r, task=str(r["task"])) for r in rows])
        )


class Selective(unittest.TestCase):
    def setUp(self):
        self.rows = [
            dict(
                task=i,
                session=f"{i}-{arm}",
                method=arm,
                tools=2,
                complete=1,
                shown=int(i == 1 and arm == "selective"),
                opportunities=i,
                repeated=0,
                missed_again=0,
                new_errors=0,
                **dict.fromkeys(TOKENS, 10),
            )
            for i in (0, 1)
            for arm in ("memory", "selective")
        ]

    def test_identical_control(self):
        from four_way import selective_summary

        self.rows[1]["input_tokens"] = 30
        self.rows[2].update(complete=0, repeated=1, missed_again=1)
        result = selective_summary(reversed(self.rows))
        self.assertEqual(result["all"]["selective"]["tokens"], 100)
        self.assertEqual(result["all"]["memory"]["eligible_tasks"], 1)
        self.assertEqual(result["reminder"]["selective"]["vs_memory"]["gains"], 1)
        self.assertEqual(result["reminder"]["memory"]["tasks_with_repeats"], 1)
        self.assertEqual(result["identical"]["memory"]["opportunities"], 0)
        self.assertEqual(result["identical"]["selective"]["tokens"], 60)

    def test_bad_ledger(self):
        from four_way import selective_summary

        for change in [
            {"shown": 1},
            {"opportunities": 1},
            {"missed_again": 1},
            {"repeated": -1},
        ]:
            with self.assertRaises(ValueError):
                selective_summary([self.rows[0] | change, *self.rows[1:]])

    def test_tool_delivery_is_not_eligibility(self):
        from four_way import selective_summary

        rows = [
            dict(
                r,
                method="memory" if r["method"] == "memory" else "jit",
                eligible_hint=int(r["method"] == "selective"),
            )
            for r in self.rows
        ]
        result = selective_summary(rows, jit=True)
        self.assertEqual(result["eligible"]["jit"]["sessions"], 2)
        self.assertEqual(result["reminder"]["jit"]["sessions"], 1)
        self.assertEqual(result["identical"]["jit"]["sessions"], 1)
        with self.assertRaises(ValueError):
            selective_summary([*rows[:-1], rows[-1] | {"eligible_hint": 0}], jit=True)
