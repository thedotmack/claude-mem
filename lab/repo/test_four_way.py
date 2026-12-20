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
