import shutil
import unittest

from affinity import Changes
from companion_trial import grade
from continuity_bench import (
    ARMS,
    OPTIONS,
    options,
    prior_pairs,
    prompt,
    time_scoped_search,
)


def task():
    return {
        "focus": ["Python", "Source"],
        "choices": [["Python", "Tests"] for _ in OPTIONS],
        "answer": 4,
        "prior": (1, "prior pair"),
        "static": [["same folder"] for _ in OPTIONS],
        "memory": [2],
        "private": "private text",
    }


class Companion(unittest.TestCase):
    def test_closed_vocabulary(self):
        item = task()
        for arm in ARMS:
            text = prompt(item, arm)
            self.assertNotIn("private", text)
            self.assertEqual(text, prompt(item | {"answer": 5}, arm))
            self.assertEqual("memory hit" in text, arm != "bare")
            self.assertEqual("same folder" in text, arm in ("static", "continuity"))
            self.assertEqual("prior pair" in text, arm == "continuity")
        with self.assertRaises(ValueError):
            prompt(item | {"focus": ["private", "Tests"]}, "bare")
        with self.assertRaises(ValueError):
            prompt(item | {"prior": [2, "private"]}, "continuity")
        self.assertEqual(grade(" C. "), 2)
        self.assertEqual(grade("A or B"), -1)

    def test_distractors_preexist(self):
        tree = ["a.py", "b.py", *[str(i) + ".py" for i in range(8)]]
        changed = ["a.py", "b.py", "new.py"]
        focus, choices, answer = options(tree, changed, "example")
        self.assertEqual(len(set(choices)), 6)
        self.assertEqual({focus, choices[answer]}, {"a.py", "b.py"})
        self.assertEqual(set(changed) & set(choices), {choices[answer]})
        self.assertFalse(options(tree, ["new.py", "a.py"], "example"))

    def test_strict_history(self):
        changes = Changes()
        changes.observe(10, ["a.py", "b.py"])
        changes.observe(20, ["a.py", "b.py"])
        self.assertFalse(prior_pairs(changes, "a.py", ["b.py"], 19))
        self.assertEqual(prior_pairs(changes, "a.py", ["b.py"], 21), (0, "prior pair"))

    @unittest.skipUnless(
        shutil.which("bun"), "Bun needed for the actual SessionSearch control"
    )
    def test_chronological_fts(self):
        rows = [
            {"id": i, "at": t, "title": "pagination middleware", "kind": "decision"}
            for i, t in [(1, 10), (2, 20), (3, 30)]
        ]
        cases = [
            {"index": i, "at": t, "query": "pagination"}
            for i, t in [(1, 20), (2, 10), (3, 22)]
        ]
        result = time_scoped_search(rows, cases)
        self.assertEqual(result["1"], [1])
        self.assertEqual(result["2"], [])
        self.assertEqual(set(result["3"]), {1, 2})

    def test_aggregate_scores(self):
        from continuity_bench import WINDOWS
        from paired import compare, wilson
        from prospective import COUNTS
        from score_companion import score

        item = task() | {
            "available": 0,
            "stages": {str(w): None for w in WINDOWS},
            "history": 0,
        }
        result = lambda choice, key: {
            "model": "fake",
            "usage": {k: 3 for k in COUNTS},
            "correct": choice == 4,
            "choice": choice,
            "cost": 1,
            "seconds": 0.1,
            "tokens": 12,
            "key": key,
        }
        batch = {
            "bare": result(1, "a"),
            "memory": result(4, "a"),
            "static": result(4, "b"),
            "continuity": result(-1, "c"),
        }
        data = score([(item | {"project": g}, batch) for g in [1, 2]], 8)
        self.assertEqual(data["arms"]["continuity"]["invalid"], 2)
        self.assertEqual(data["arms"]["bare"]["tokens"], 24)
        self.assertFalse(data["paired"]["memory_vs_bare"]["changed"])
        self.assertEqual(
            data["paired"]["memory_vs_bare"]["changed_answer_on_same_prompt"], 2
        )
        self.assertIsNone(
            data["paired"]["continuity_vs_static"]["all"]["cost_per_hit"]["value"]
        )
        self.assertEqual(
            data["paired"]["static_vs_bare"]["all"]["delta"]["interval"], [1.0, 1.0]
        )
        single = compare([("a", False, True, 10, 5), ("a", True, False, 6, 10)])
        self.assertEqual(single["cost_per_hit"], {"value": 15.0, "interval": None})
        self.assertIsNone(wilson(0, 0))
        self.assertLess(wilson(0, 100)[1], 0.04)
