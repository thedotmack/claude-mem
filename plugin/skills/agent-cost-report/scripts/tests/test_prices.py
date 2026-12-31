import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

import _paths
from acr import costs, prices, render

SAMPLE = os.path.join(_paths.FIXTURES, "prices_sample.json")


class Norm(unittest.TestCase):
    def test_norm_rules(self):
        self.assertEqual(prices.norm("claude-fable-5-1"), "anthropic/claude-fable-5.1")
        self.assertEqual(prices.norm("claude-sonnet-4-5-20250929"), "anthropic/claude-sonnet-4.5")
        self.assertEqual(prices.norm("gpt-5-codex"), "openai/gpt-5-codex")
        self.assertEqual(prices.norm("gemini-2.5-pro"), "google/gemini-2.5-pro")
        self.assertEqual(prices.norm("anthropic/claude-opus-5.5"), "anthropic/claude-opus-5.5")
        self.assertEqual(prices.norm("alias-x", aliases={"alias-x": "vendor/real"}), "vendor/real")


class Rate(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.models = prices.load(SAMPLE)["models"]

    def test_explicit_cache_write_1h_is_used(self):
        r = prices.rate("anthropic/claude-opus-5.5", self.models)
        self.assertEqual(r["cache_write_1h"], 30.0)
        self.assertEqual(r["price_source"]["cache_write_1h"], "listed")
        self.assertEqual(r["price_source"], {"cache_read": "listed", "cache_write": "listed", "cache_write_1h": "listed"})

    def test_cache_write_1h_falls_back_to_2x_input(self):
        r = prices.rate("claude-fable-5-1", self.models)
        self.assertEqual(r["key"], "anthropic/claude-fable-5.1")
        self.assertEqual(r["input_usd_per_mtok"], 10.0)
        self.assertEqual(r["output_usd_per_mtok"], 50.0)
        self.assertEqual(r["cache_read"], 0.25)
        self.assertEqual(r["cache_write"], 12.5)
        self.assertEqual(r["cache_write_1h"], 20.0)
        self.assertEqual(r["price_source"]["cache_write_1h"], "input*2")
        self.assertEqual(r["source"], "openrouter-public-list")

    def test_cache_read_and_write_fallbacks(self):
        r = prices.rate("claude-sonnet-4-5-20250929", self.models)
        self.assertAlmostEqual(r["cache_read"], 0.3)
        self.assertAlmostEqual(r["cache_write"], 3.75)
        self.assertEqual(r["cache_write_1h"], 6.0)
        self.assertEqual(r["price_source"], {"cache_read": "input*0.1", "cache_write": "input*1.25", "cache_write_1h": "input*2"})

    def test_unpriced(self):
        self.assertIsNone(prices.rate("<synthetic>", self.models))
        self.assertIsNone(prices.rate("", self.models))
        self.assertIsNone(prices.rate(None, self.models))
        self.assertIsNone(prices.rate("unknown-model-9", self.models))
        self.assertIsNone(prices.rate("gpt-5-codex", self.models))  # listed but input is null


def usage(prompt, src="claude-code", **kw):
    """One reply: 1,000 output tokens and `prompt` prompt tokens, all cache reads except the given fields."""
    r = dict(src=src, input=0, output=1000, cache_write_5m=0, cache_write_1h=0, **kw)
    return dict(r, cache_read=prompt - r["input"] - r["cache_write_5m"] - r["cache_write_1h"])


class LongPrompts(unittest.TestCase):
    """The public list's row for Claude Haiku 5.5: five times the price above 100,000 prompt tokens."""
    LISTED = {"prompt": "0.0000001", "completion": "0.0000005", "input_cache_read": "0.00000001", "input_cache_write": "0.000000125",
              "input_cache_write_1h": "0.0000002", "overrides": [
                  {"min_prompt_tokens": 100000, "prompt": "0.0000005", "completion": "0.0000025", "input_cache_read": "0.00000005",
                   "input_cache_write": "0.000000625", "input_cache_write_1h": "0.000001"}]}

    def fetch(self, pricing):
        body = io.BytesIO(json.dumps({"data": [{"id": "anthropic/claude-haiku-5.5", "pricing": pricing}]}).encode())
        with mock.patch("urllib.request.urlopen", return_value=body):
            return prices.fetch()

    def rate(self, pricing):
        return prices.rate("claude-haiku-5-5", self.fetch(pricing)["models"])

    def test_the_whole_request_costs_more_above_the_threshold(self):
        rt = self.rate(self.LISTED)
        self.assertEqual(costs.api_equiv_x1e6(usage(100000), rt), 1500)      # 100,000 x 0.01 + 1,000 x 0.5: at the threshold
        self.assertEqual(costs.api_equiv_x1e6(usage(120000), rt), 8500)      # 120,000 x 0.05 + 1,000 x 2.5
        r = dict(src="claude-code", input=2000, output=1000, cache_write_5m=4000, cache_write_1h=4000, cache_read=140000)
        self.assertEqual(costs.api_equiv_x1e6(r, rt), 1000 + 2500 + 2500 + 4000 + 7000)

    def test_every_prompt_token_counts_toward_the_threshold(self):
        rt = self.rate(self.LISTED)
        for field in ("input", "cache_write_5m", "cache_write_1h"):
            with self.subTest(field=field):
                r = dict(src="claude-code", input=0, output=0, cache_write_5m=0, cache_write_1h=0, cache_read=60000); r[field] = 60000
                base = dict(rt, long_prompt=[])
                self.assertEqual(costs.api_equiv_x1e6(r, rt), 5 * costs.api_equiv_x1e6(r, base))

    def test_the_highest_threshold_passed_applies(self):
        rt = self.rate({"prompt": "0.000001", "completion": "0", "input_cache_read": "0.000001", "overrides": [
            {"min_prompt_tokens": 200000, "input_cache_read": "0.000003"}, {"min_prompt_tokens": 100000, "input_cache_read": "0.000002"}]})
        self.assertEqual([costs.api_equiv_x1e6(usage(n), rt) for n in (90000, 150000, 250000)], [90000, 300000, 750000])

    def test_a_price_the_entry_leaves_out_is_the_base_price(self):
        rt = self.rate(dict(self.LISTED, overrides=[{"min_prompt_tokens": 100000, "prompt": "0.0000005"}]))
        self.assertEqual(costs.api_equiv_x1e6(usage(120000), rt), 1200 + 500)

    def test_time_and_unit_entries_are_not_long_prompt_prices(self):
        for other in ({"utc_days": ["saturday"]}, {"utc_start": "22:00", "utc_end": "06:00"}, {"min_unit_index": 200000}):
            with self.subTest(other=other):
                rt = self.rate(dict(self.LISTED, overrides=[{"min_prompt_tokens": 100000, "input_cache_read": "0.00000005", **other}]))
                self.assertEqual(costs.api_equiv_x1e6(usage(120000), rt), 1200 + 500)

    def test_a_codex_row_can_be_several_requests_and_keeps_the_base_price(self):
        self.assertEqual(costs.api_equiv_x1e6(usage(120000, src="codex"), self.rate(self.LISTED)), 1200 + 500)

    def test_saved_prices_keep_the_long_prompt_entry_and_older_files_still_load(self):
        tmp = tempfile.mkdtemp(prefix="acr-long-"); self.addCleanup(shutil.rmtree, tmp, ignore_errors=True)
        models = prices.load(prices.write(self.fetch(self.LISTED), tmp))["models"]
        self.assertEqual(costs.api_equiv_x1e6(usage(120000), prices.rate("claude-haiku-5-5", models)), 8500)
        del models["anthropic/claude-haiku-5.5"]["long_prompt"]              # a file saved before this field existed
        models = prices.load(prices.write(dict(models=models), tmp))["models"]
        self.assertEqual(costs.api_equiv_x1e6(usage(120000), prices.rate("claude-haiku-5-5", models)), 1200 + 500)

    def test_the_report_shows_both_price_lists(self):
        text = render._prices(costs.price_block(self.rate(self.LISTED)))
        self.assertEqual(text.count("over 100,000 prompt tokens"), 1)
        self.assertEqual(costs.price_block(self.rate(dict(self.LISTED, overrides=[]))).get("long_prompt"), None)


class Files(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="acr-prices-")

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_ensure_with_saved_prices_writes_outdir_copy(self):
        path, p = prices.ensure(self.tmp, prices_file=SAMPLE)
        self.assertEqual(path, os.path.join(self.tmp, "prices.json"))
        with open(path) as fh:
            d = json.load(fh)
        self.assertEqual(d["models"]["anthropic/claude-fable-5.1"]["input"], 10.0)
        self.assertEqual(d["source"], prices.SOURCE_URL)
        self.assertEqual(d["loaded_from"], os.path.abspath(SAMPLE))

    def test_offline_fetch_is_an_error_not_zero(self):
        with self.assertRaises(prices.PriceError):
            prices.ensure(self.tmp, url="http://127.0.0.1:9/models")  # nothing listens here
        self.assertFalse(os.path.exists(os.path.join(self.tmp, "prices.json")))

    def test_bad_saved_rates_fail_before_writing_a_price_copy(self):
        path = os.path.join(self.tmp, "input.json")
        for row in [None, {"input": "1"}, {"output": True}, {"cache_read": float("nan")},
                    {"cache_write": float("inf")}, {"cache_write_1h": []}, {"long_prompt": {"input": 1}}, {"long_prompt": [{"input": 1}]},
                    {"long_prompt": [{"min_prompt_tokens": "100000"}]}, {"long_prompt": [{"min_prompt_tokens": 1, "input": "1"}]}]:
            with self.subTest(row=row):
                with open(path, "w") as fh: json.dump({"models": {"vendor/model": row}}, fh)
                with self.assertRaisesRegex(prices.PriceError, "vendor/model"):
                    prices.ensure(self.tmp, prices_file=path)
                self.assertFalse(os.path.exists(os.path.join(self.tmp, "prices.json")))

    def test_nullable_and_variable_rates_remain_loadable(self):
        row = dict(input=-1, output=None, cache_read=0)
        path = prices.write({"models": {"vendor/model": row}}, self.tmp)
        self.assertEqual(prices.load(path)["models"]["vendor/model"], row)

    def test_bad_prices_file(self):
        bad = os.path.join(self.tmp, "bad.json")
        with open(bad, "w") as fh:
            fh.write('{"nope": 1}')
        with self.assertRaises(prices.PriceError):
            prices.load(bad)
        with self.assertRaises(prices.PriceError):
            prices.load(os.path.join(self.tmp, "missing.json"))


class Cli(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="acr-cli-")

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def run_acr(self, *argv):
        return subprocess.run([sys.executable, _paths.ACR_PY, *argv], capture_output=True, text=True)

    def test_prices_offline_exits_nonzero_with_clear_error(self):
        r = self.run_acr("prices", "--out", self.tmp, "--url", "http://127.0.0.1:9/models")
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("could not fetch", r.stderr)
        self.assertIn("--prices", r.stderr)

    def test_prices_from_saved_file(self):
        r = self.run_acr("prices", "--out", self.tmp, "--prices", SAMPLE)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("4 models", r.stdout)
        self.assertTrue(os.path.exists(os.path.join(self.tmp, "prices.json")))

    def test_every_subcommand_is_wired(self):
        r = self.run_acr("--help")
        for cmd in ("collect", "prices", "rollup", "review", "render", "pdf", "measure-openrouter", "sync-check"): self.assertIn(cmd, r.stdout, cmd)

    def test_collect_rejects_session_with_period(self):
        r = self.run_acr("collect", "--session", "x", "--start", "2026-09-18", "--out", self.tmp)
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("--session", r.stderr)


if __name__ == "__main__":
    unittest.main()
