import json
import os
import subprocess
import sys
from pathlib import Path
from unittest.mock import patch

import _paths
import test_rollup as tr
from acr import classify, costs, mistakes


class ClassifierBudget(tr.Fixture):
    def test_zero_budget_survives_the_cli(self):
        out = Path(self.tmp, "out")
        out.mkdir()
        (out / "usage.json").write_text(json.dumps(dict(window=tr.W.block(), collector={}, rows=self.rows)), encoding="utf-8")
        (out / "prices.json").write_text(json.dumps(tr.PRICES), encoding="utf-8")
        result = subprocess.run(
            [sys.executable, _paths.ACR_PY, "rollup", "--start", "2026-09-18", "--end", "2026-09-21",
             "--out", str(out), "--db", self.dbp, "--no-gh", "--classify", "--classify-budget", "0"],
            capture_output=True, text=True, env=dict(os.environ, HOME=self.tmp, USERPROFILE=self.tmp, OPENROUTER_API_KEY=""))
        self.assertEqual(result.returncode, 0, result.stderr)
        summary = json.loads((out / "report.json").read_text(encoding="utf-8"))["behavior"]["classifier"]
        self.assertEqual(summary["cap_usd"], 0)
        self.assertFalse(summary["ran"])

    def test_zero_budget_does_not_dispatch_an_unsettled_candidate(self):
        flags = [dict(pattern="P1_invented_gates", unconfirmed=True, session="s", excerpt="example")]
        opts = dict(cap_usd=0, model="claude-fable-5-1", call=lambda *args: self.fail("unexpected classifier call"))
        with patch.dict(os.environ, OPENROUTER_API_KEY="fixture"):
            result = mistakes.classify_pass(flags, {}, costs.Pricer(tr.PRICES), opts)
        self.assertFalse(result["ran"])
        self.assertEqual(result["cap_usd"], 0)
        self.assertTrue(flags[0]["unconfirmed"])

    def test_omitted_budget_keeps_default(self):
        with patch.dict(os.environ, OPENROUTER_API_KEY=""):
            result = mistakes.classify_pass([], {}, costs.Pricer(tr.PRICES), {})
        self.assertEqual(result["cap_usd"], classify.CAP_USD)
