import unittest
from unittest.mock import patch

import _paths  # noqa: F401
from acr import rules


class RuleCalendar(unittest.TestCase):
    def test_after_window_ends_at_local_midnight_across_clock_changes(self):
        for start, end in [("2026-03-08", "2026-03-09"), ("2026-11-01", "2026-11-02")]:
            rule = dict(rule_key="sample", landed_pt=start, pattern="P1_invented_gates")
            stop = rules._day_ms(end)
            msgs = {"s": [dict(author="human", ts_ms=stop + offset) for offset in (-2, -1, 0)]}
            with self.subTest(start=start), patch.object(rules, "seed_rules", return_value=[rule]):
                row, = rules.effectiveness([], msgs, rules._day_ms(start), stop, n_days=1)
                self.assertEqual(row["after"]["human_prompts"], 2)

    def test_previous_calendar_day_includes_the_long_sunday(self):
        rule = dict(rule_key="sample", landed_pt="2026-11-01", pattern="P1_invented_gates")
        with patch.object(rules, "seed_rules", return_value=[rule]):
            rows = rules.effectiveness([], {}, rules._day_ms("2026-11-02"), rules._day_ms("2026-11-03"), n_days=1)
        self.assertEqual([r["rule_key"] for r in rows], ["sample"])
