import copy
import datetime as dt
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from contextlib import closing

import _paths
import _db
from acr import evidence, labels, period, render, rollup
from acr.period import PT

PRICES = json.load(open(os.path.join(_paths.FIXTURES, "prices_sample.json")))
PRICES["models"]["test/no-output"] = dict(input=1.0, output=None, cache_read=0.1, cache_write=1.25, cache_write_1h=None)
PRICES["models"]["test/free"] = dict(input=0.0, output=0.0, cache_read=0.0, cache_write=0.0, cache_write_1h=0.0)
PRICES["models"]["test/negative"] = dict(input=-1.0, output=-1.0, cache_read=-1.0, cache_write=-1.0, cache_write_1h=None)
PRICES["models"]["google/gemini-2.5-flash-lite"] = dict(input=0.1, output=0.4, cache_read=None, cache_write=None, cache_write_1h=None)
NOW = dt.datetime(2026, 9, 25, 12, 0, tzinfo=PT)
W = period.resolve_window("2026-09-18", "2026-09-21", now=NOW)
S = W.start_epoch_ms
H = 3600 * 1000
REMOTE_UUID = "45b12c6b-d8b8-49ad-bb7f-ef49a85bab44"
CS4 = dict(inp=100000, out=10000)          # big enough that the abandoned session's waste is not $0.00


def ms(day_offset, hours):
    return S + day_offset * 24 * H + int(hours * H)


def ts(m):
    return dt.datetime.fromtimestamp(m / 1000, PT).isoformat()


def row(session, m, model="claude-fable-5-1", inp=1000, out=100, cw5=0, cw1h=0, cr=0, file="/t/a.jsonl", cwd="/w/p"):
    return dict(src="claude-code", file=file, dir="-w-p", cwd=cwd, session=session, sidechain=False, model=model, ts=ts(m), input=inp, output=out,
                cache_write=cw5 + cw1h, cache_write_1h=cw1h, cache_write_5m=cw5, cache_read=cr, cost_usd_reported=None, device="local")


def fable_usd(inp=1000, out=100, cw5=0, cw1h=0, cr=0):
    return (inp * 10 + out * 50 + cw5 * 12.5 + cw1h * 20 + cr * 0.25) / 1e6


class Fixture(unittest.TestCase):
    """S1: local session with a transcript, completed summary, ship observation, triplicated observer rows.
    S2: remote replica (no transcript), completed. S3: trivial. S4: abandoned local with a recovery prompt."""

    def setUp(self):
        self._prev_owner = os.environ.get("ACR_OWNER_NAME")
        os.environ["ACR_OWNER_NAME"] = "Alex"       # in-process reviews below use the configured owner
        self.tmp = tempfile.mkdtemp(prefix="acr-rollup-"); self.dbp = os.path.join(self.tmp, "claude-mem.db")
        db = _db.make_db(self.dbp)
        _db.add_session(db, "cs1", "m1", "claude-mem", ms(0, 9), completed_ms=ms(0, 10), user_prompt="implement the rollup")
        for _ in range(3): _db.add_obs(db, "m1", "claude-mem", "discovery", "read files", 5000, ms(0, 9.2))        # same per-turn value x3
        self.ship_id = _db.add_obs(db, "m1", "claude-mem", "change", "PR #4125 merged to main", 7000, ms(0, 9.5))
        _db.add_summary(db, "m1", "claude-mem", "implement the rollup", "Rollup implemented and merged", ms(0, 9.9))
        _db.add_prompt(db, "cs1", 1, "implement the rollup", ms(0, 9))
        _db.add_tool(db, "cs1", "claude-mem", ms(0, 9.1))
        _db.add_session(db, "cs2", "m2", "claude-mem/wt", ms(1, 8), completed_ms=ms(1, 9), user_prompt="fix the bug")
        _db.add_obs(db, "m2", "claude-mem/wt", "bugfix", "fixed it", 20000, ms(1, 8.5), device=REMOTE_UUID)
        _db.add_summary(db, "m2", "claude-mem/wt", "fix the bug", "Fixed the bug in the sync path", ms(1, 8.9), device=REMOTE_UUID)
        _db.add_session(db, "cs3", "m3", "helper", ms(0, 20), completed_ms=ms(0, 20))
        _db.add_session(db, "cs4", "m4", "other", ms(1, 12), completed_ms=ms(1, 13), user_prompt="resume the dig after the usage-limit reset")
        _db.add_obs(db, "m4", "other", "discovery", "poked around", 1000, ms(1, 12.5))
        _db.add_prompt(db, "cs4", 1, "resume the dig after the usage-limit reset", ms(1, 12))
        db.commit(); db.close()
        self.rows = [row("cs1", ms(0, 9.3)), row("cs1", ms(0, 9.6), cw5=2000, cw1h=1000, cr=50000),
                     row("cs4", ms(1, 12.4), **CS4), row("orphan", ms(2, 5), inp=100, out=10, file="/t/o.jsonl")]

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)
        if self._prev_owner is None: os.environ.pop("ACR_OWNER_NAME", None)
        else: os.environ["ACR_OWNER_NAME"] = self._prev_owner

    def build(self, rows=None, scope=None, prices=None, behavior=False, device_exports=()):   # Phase 2 tests exercise the draft waste split; Phase 2B has its own tests
        import sqlite3
        db = sqlite3.connect(self.dbp); db.row_factory = sqlite3.Row
        try:
            usage = dict(window=W.block(), rows=copy.deepcopy(rows if rows is not None else self.rows))
            return rollup.build(usage, prices or PRICES, db, scope or evidence.Scope("period", S=W.start_epoch_ms, E=W.end_epoch_ms), W.block(),
                                now=NOW, use_gh=False, remote=lambda cwd: None, behavior=behavior, device_exports=list(device_exports))
        finally:
            db.close()


class Rollup(Fixture):
    def test_observer_dedup_counts_triplicated_value_once(self):
        r, ev, _ = self.build()
        e1 = next(x for x in ev if x["memory_session_id"] == "m1")
        self.assertEqual(e1["observer_tokens_raw"], 3 * 5000 + 7000)
        self.assertEqual(e1["observer_tokens"], 5000 + 7000)
        self.assertAlmostEqual(r["spend"]["observer_note_taker_est_usd"], round((12000 + 20000 + 1000) * 0.1 / 1e6, 2))

    def test_observer_dedup_counts_a_turn_stored_as_first_row_total_once(self):
        # #6566: storeObservations now puts the turn's tokens on its first inserted row and 0 on the others,
        # all at the turn's one timestamp, and the turn's summary keeps the whole turn.
        import sqlite3
        with closing(sqlite3.connect(self.dbp)) as db:
            _db.add_session(db, "cs5", "m5", "claude-mem", ms(2, 9), completed_ms=ms(2, 10))
            for tokens in (4096, 0, 0): _db.add_obs(db, "m5", "claude-mem", "discovery", "split turn", tokens, ms(2, 9.5))
            _db.add_summary(db, "m5", "claude-mem", "split turn", "done", ms(2, 9.5), tokens=4096)
            db.commit()
        _, ev, _ = self.build()
        e5 = next(x for x in ev if x["memory_session_id"] == "m5")
        self.assertEqual(e5["observer_tokens_raw"], 4096)
        self.assertEqual(e5["observer_tokens"], 4096)

    def test_unpriced_observer_tokens_include_missing_model(self):
        import sqlite3
        with closing(sqlite3.connect(self.dbp)) as db:
            _db.add_obs(db, "m1", "claude-mem", "discovery", "missing model", 100, ms(0, 9.3), model=None)
            _db.add_obs(db, "m1", "claude-mem", "discovery", "unknown model", 250, ms(0, 9.4), model="test/unknown")
            db.commit()

        report, _, _ = self.build()
        expected = {"<none>": 100, "test/unknown": 250}
        self.assertEqual(report["observer"]["unpriced_tokens"], expected)
        self.assertEqual({u["model"]: u["tokens"] for u in report["unpriced_models"] if u["role"] == "observer"}, expected)

    def test_observer_never_changes_agent_estimate_or_by_day(self):
        base, _, _ = self.build()
        expected = fable_usd() + fable_usd(cw5=2000, cw1h=1000, cr=50000) + fable_usd(**CS4) + fable_usd(100, 10)
        self.assertAlmostEqual(base["spend"]["agent_estimated_usd"], round(expected, 2))
        self.assertEqual(base["spend"]["headline_usd"], base["spend"]["agent_estimated_usd"])
        import sqlite3
        db = sqlite3.connect(self.dbp); db.execute("update observations set discovery_tokens = discovery_tokens * 100"); db.commit(); db.close()
        big, _, _ = self.build()
        self.assertEqual(big["spend"]["agent_estimated_usd"], base["spend"]["agent_estimated_usd"])
        self.assertEqual([d["agent_estimated_usd"] for d in big["by_day"]], [d["agent_estimated_usd"] for d in base["by_day"]])
        self.assertEqual([c["agent_estimated_usd"] for c in big["by_category"]], [c["agent_estimated_usd"] for c in base["by_category"]])
        self.assertGreater(big["spend"]["observer_note_taker_est_usd"], base["spend"]["observer_note_taker_est_usd"])

    def test_measured_is_null_with_status_never_zero(self):
        r, _, _ = self.build()
        self.assertIsNone(r["spend"]["agent_measured_usd"]); self.assertEqual(r["spend"]["measured_status"], "unavailable")
        self.assertEqual(r["spend"]["grok_bot_usage"]["status"], "unavailable"); self.assertNotIn("seat", str(r["spend"]["grok_bot_usage"].get("status")))
        self.assertTrue(all(li["cost_measured"] == "unavailable" for li in r["line_items"]))

    def test_by_day_covers_every_day_including_empty(self):
        r, _, _ = self.build()
        self.assertEqual([d["day_pt"] for d in r["by_day"]], ["2026-09-18", "2026-09-19", "2026-09-20"])
        d3 = r["by_day"][2]
        self.assertFalse(d3["no_agent_work"])            # the orphan transcript row is on day 3
        r2, _, _ = self.build(rows=self.rows[:3])
        self.assertTrue(r2["by_day"][2]["no_agent_work"]); self.assertEqual(r2["by_day"][2]["agent_estimated_usd"], 0)
        self.assertEqual(len(r2["timeline"]["wins_by_day"]), 3)

    def test_extrapolation_only_touches_sessions_without_transcript(self):
        r, _, _ = self.build()
        li = {x["session_ids"][0]: x for x in r["line_items"]}
        self.assertEqual(li["m1"]["cost_basis"], "estimated_usage"); self.assertIsNone(li["m1"]["cost_extrapolated"])
        self.assertEqual(li["m2"]["cost_basis"], "extrapolated"); self.assertIsNone(li["m2"]["cost_estimated"])
        measured_usd = fable_usd() + fable_usd(cw5=2000, cw1h=1000, cr=50000) + fable_usd(**CS4)
        ratio = measured_usd / (12000 + 1000)                       # USD per observer token over transcript sessions
        self.assertAlmostEqual(li["m2"]["cost_extrapolated"], round(20000 * ratio, 2), places=2)
        self.assertAlmostEqual(r["spend"]["extrapolated_unmeasured_usd"], round(20000 * ratio, 2), places=2)
        self.assertTrue(r["spend"]["extrapolation_basis"].startswith("EXTRAPOLATED (low confidence)"))
        self.assertAlmostEqual(r["spend"]["total_estimate_usd"], round(r["spend"]["agent_estimated_usd"] + r["spend"]["extrapolated_unmeasured_usd"], 2))

    def test_labels_start_keyword_and_only_review_changes_them(self):
        r, _, review = self.build()
        self.assertTrue(all(li["label_source"] == "keyword" for li in r["line_items"]))
        self.assertEqual(r["labels"], dict(reviewed=0, total=5))
        self.assertTrue(all(en["label_source"] == "keyword" and en["draft_category"] for en in review["items"]))
        rollup.aggregate(r)                                     # aggregation alone never promotes a label
        self.assertEqual(r["labels"]["reviewed"], 0)
        n = labels.apply_review(r["line_items"], dict(items=[dict(work_item_id="WI-1", category="Feature", failure_type="Rework", reviewed_by="Alex"),
                                                           dict(work_item_id="WI-2", category="Bug fix", reviewed_by="anthropic/claude-x")]), "2026-09-25 12:00 PT")
        rollup.aggregate(r)
        self.assertEqual(n, 2); self.assertEqual(r["labels"], dict(reviewed=2, total=5))
        li = {x["work_item_id"]: x for x in r["line_items"]}
        self.assertEqual((li["WI-1"]["label_source"], li["WI-1"]["category"], li["WI-1"]["failure_type"]), ("human", "Feature", "Rework"))
        self.assertEqual(li["WI-2"]["label_source"], "llm"); self.assertEqual(li["WI-3"]["label_source"], "keyword")
        self.assertIn("Rework", [f["failure_type"] for f in r["failure_economics"]])

    def test_unpriced_models_contribute_zero_with_flag(self):
        rows = self.rows + [row("cs1", ms(0, 9.7), model="test/no-output"), row("cs1", ms(0, 9.8), model="test/negative"), row("cs1", ms(0, 9.85), model="<synthetic>")]
        base, _, _ = self.build(); r, _, _ = self.build(rows=rows)
        self.assertEqual(r["spend"]["agent_estimated_usd"], base["spend"]["agent_estimated_usd"])
        self.assertEqual({(u["model"], u["reason"]) for u in r["unpriced_models"]},
                         {("test/no-output", "no output price listed"), ("test/negative", "negative (variable) price listed"), ("<synthetic>", "not in price list")})
        self.assertEqual(r["totals"]["tokens"]["api_calls"], len(rows))
        self.assertTrue(any(a["kind"] == "unpriced" for a in r["attention"]))
        self.assertEqual(sum(m["unpriced_calls"] for m in r["by_model"]), 3)

    def test_join_key_and_unmatched_still_counted(self):
        r, _, _ = self.build()
        li = {x["session_ids"][0]: x for x in r["line_items"]}
        self.assertTrue(li["m1"]["has_transcript"]); self.assertEqual(li["m1"]["agent_calls"], 2)
        self.assertEqual(r["unmatched_transcripts"]["count"], 1); self.assertEqual(r["unmatched_transcripts"]["sessions"][0]["session"], "orphan")
        self.assertAlmostEqual(r["unmatched_transcripts"]["usd"], round(fable_usd(100, 10), 2))
        self.assertEqual(r["totals"]["tokens"]["input"], 1000 + 1000 + CS4["inp"] + 100)

    def test_unmatched_subtotal_rounds_once_across_sessions(self):
        for inp in (350, 550):  # $0.004 or $0.006 per unmatched session
            with self.subTest(inp=inp):
                rows = [row("cs1", ms(0, 9)), row("orphan-1", ms(0, 10), inp=inp, out=10),
                        row("orphan-2", ms(0, 11), inp=inp, out=10)]
                r, _, _ = self.build(rows=rows)
                um = r["unmatched_transcripts"]
                self.assertEqual([s["usd"] for s in um["sessions"]], [round(fable_usd(inp, 10), 2)] * 2)
                self.assertEqual(um["usd"], 0.01)

    def test_charts_include_subcent_sessions(self):
        for inp in (350, 550):
            with self.subTest(inp=inp):
                rows = [row("orphan-1", ms(0, 10), inp=inp, out=10), row("orphan-2", ms(0, 11), inp=inp, out=10)]
                r, _, _ = self.build(rows=rows)
                page = render.page(r)
                self.assertIn('<b>Investigation</b> $0.01', page)
                self.assertIn('class="dnum">$0.01</text>', page)
                self.assertRegex(page, r'class="ctop"[^>]*>\$0\.01</text>')

    def test_total_estimate_rounds_after_adding_extrapolated_costs(self):
        rows = [row("cs1", ms(0, 9), inp=350, out=10), row("orphan", ms(0, 10), inp=250, out=10)]
        r, _, _ = self.build(rows=rows)
        # $0.007 from transcripts and $0.007 extrapolated from 21,000 observer tokens.
        self.assertEqual(r["spend"]["total_estimate_usd"], 0.01)
        self.assertIn('class="dnum">$0.01</text>', render.page(r))

    def _add_session_started_before_window(self, with_evidence=True):
        import sqlite3
        with closing(sqlite3.connect(self.dbp)) as db:
            _db.add_session(db, "cs5", "m5", "long", ms(-3, 9), status="active", user_prompt="keep the long refactor going")
            _db.add_obs(db, "m5", "long", "discovery", "read before the window", 900, ms(-3, 9.5))
            if with_evidence:
                _db.add_obs(db, "m5", "long", "change", "refactor step landed", 400, ms(1, 15.2))
                _db.add_prompt(db, "cs5", 7, "next refactor step", ms(1, 15))
            db.commit()

    def test_session_started_before_window_keeps_its_line_item(self):
        self._add_session_started_before_window()
        r, _, _ = self.build(rows=self.rows + [row("cs5", ms(1, 15.1), file="/t/l.jsonl")])
        li = {x["session_ids"][0]: x for x in r["line_items"]}
        self.assertIn("m5", li)
        self.assertFalse(li["m5"].get("orphan")); self.assertTrue(li["m5"]["has_transcript"])
        self.assertEqual(li["m5"]["agent_calls"], 1); self.assertAlmostEqual(li["m5"]["cost_estimated"], round(fable_usd(), 2))
        self.assertEqual(li["m5"]["observations"], 1)                      # only the in-window observation is evidence
        self.assertEqual(li["m5"]["date_pt"], "2026-09-19")                # the first day it worked in the window
        self.assertNotIn("cs5", {s["session"] for s in r["unmatched_transcripts"]["sessions"]})

    def test_session_started_before_window_found_by_transcript_alone(self):
        self._add_session_started_before_window(with_evidence=False)
        r, _, _ = self.build(rows=self.rows + [row("cs5", ms(2, 10), file="/t/l.jsonl")])
        li = {x["session_ids"][0]: x for x in r["line_items"]}
        self.assertTrue(li["m5"]["has_transcript"]); self.assertEqual(li["m5"]["date_pt"], "2026-09-20")

    def test_session_idle_in_window_stays_out(self):
        self._add_session_started_before_window(with_evidence=False)
        r, _, _ = self.build()
        self.assertNotIn("m5", {x["session_ids"][0] for x in r["line_items"]})

    def test_hours_only_count_session_events_inside_the_window(self):
        import sqlite3
        minute, end = 60_000, W.end_epoch_ms
        with closing(sqlite3.connect(self.dbp)) as db:
            _db.add_session(db, "first", "m5", "edge", S - 6 * minute, completed_ms=S + 6 * minute)
            _db.add_prompt(db, "first", 1, "resume", S)
            _db.add_session(db, "last", "m6", "edge", end - 12 * minute, completed_ms=end)
            _db.add_prompt(db, "last", 1, "finish", end - 6 * minute)
            db.commit()

        report, _, _ = self.build(rows=[])
        minutes = [li["active_minutes"] for li in report["line_items"] if li["project"] == "edge"]
        self.assertEqual(minutes, [6, 6])
        project = evidence.Scope("project", S=S, E=end, project="edge")
        report, _, _ = self.build(rows=[], scope=project)
        self.assertEqual(report["totals"]["agent_hours"], 0.2)
        self.assertEqual(report["totals"]["wall_clock_hours"], 0.2)
        report, _, _ = self.build(rows=[], scope=evidence.Scope("session", session="first"))
        self.assertEqual(report["line_items"][0]["active_minutes"], 12)

    def test_devices_labeled_never_uuid(self):
        r, ev, review = self.build()
        self.assertEqual([d["device"] for d in r["devices"]], ["local", "remote-1"])
        li = {x["session_ids"][0]: x for x in r["line_items"]}
        self.assertEqual(li["m2"]["device"], ["remote-1"]); self.assertEqual(li["m1"]["device"], ["local"])
        self.assertNotIn(REMOTE_UUID, json.dumps([r, ev, review])); self.assertEqual(r["totals"]["devices"], 2)

    def test_statuses_trivial_and_totals(self):
        r, _, _ = self.build()
        li = {x["session_ids"][0]: x for x in r["line_items"]}
        self.assertEqual(li["m1"]["status"], "shipped"); self.assertEqual(li["m2"]["status"], "completed")
        self.assertEqual(li["m3"]["status"], "abandoned"); self.assertTrue(li["m3"]["trivial"]); self.assertEqual(li["m4"]["status"], "abandoned")
        self.assertEqual(li["m4"]["failure_signals"], ["Recovery after miss"]); self.assertEqual(li["m4"]["failure_type"], "Recovery after miss")
        t = r["totals"]
        self.assertEqual((t["sessions"], t["real_work_sessions"], t["finished_outcomes"], t["ship_events"], t["projects"], t["repos"]), (4, 3, 2, 1, 4, 3)); self.assertEqual(t["transcript_only_sessions"], 1)   # the orphan transcript is its own line item, counted apart
        orphan = next(li for li in r["line_items"] if li["content_session_id"] == "orphan")
        self.assertEqual((orphan["status"], orphan["cost_basis"], orphan["has_transcript"], orphan["confidence"]), ("in_progress", "estimated_usage", True, "low"))
        self.assertEqual(li["m4"]["wasted_cost"], li["m4"]["attributed_usd"]); self.assertGreater(t["waste_rate"], 0)
        self.assertEqual(r["trivial_sessions"][0]["work_item_id"], li["m3"]["work_item_id"])
        self.assertIsInstance(r["failure_economics"], list); self.assertLessEqual(len(r["attention"]), 3)
        self.assertNotIn("Rework", [c["category"] for c in r["by_category"]])

    def test_session_scope_on_transcript_only_id_builds(self):
        r, _, _ = self.build(scope=evidence.Scope("session", session="orphan"))       # no claude-mem session: n must still be bound
        self.assertEqual([li["work_item_id"] for li in r["line_items"]], ["WI-1"]); self.assertTrue(r["line_items"][0]["orphan"])
        self.assertEqual(r["unmatched_transcripts"]["count"], 1)

    def test_usage_rows_outside_window_are_not_priced(self):
        r, _, _ = self.build(rows=self.rows + [row("cs1", ms(-1, 5), inp=999999), row("cs1", ms(3, 0), inp=999999)])   # a wider shared collect
        self.assertEqual(r["window"]["usage_rows_outside_window"], 2)
        self.assertEqual(r["totals"]["tokens"]["input"], 1000 + 1000 + CS4["inp"] + 100)
        self.assertEqual(r["spend"]["agent_estimated_usd"], self.build()[0]["spend"]["agent_estimated_usd"])

    def test_no_ratio_marks_sessions_without_transcript_unmeasured(self):
        r, _, _ = self.build(rows=[])                                                 # nothing measured on this box: no ratio
        li = {x["session_ids"][0]: x for x in r["line_items"]}
        self.assertEqual((li["m2"]["cost_status"], li["m2"]["cost_extrapolated"], li["m2"]["attributed_usd"]), ("unmeasured", None, 0.0))
        self.assertIsNone(r["spend"]["extrapolated_unmeasured_usd"]); self.assertTrue(r["spend"]["extrapolation_basis"].startswith("n/a"))
        r, _, _ = self.build()
        li = {x["session_ids"][0]: x for x in r["line_items"]}
        self.assertEqual((li["m1"]["cost_status"], li["m2"]["cost_status"]), ("estimated", "extrapolated"))

    def test_extrapolation_ratio_leaves_out_sessions_without_a_known_cost(self):
        def remote(rows):                                                             # m2 has no transcript and 20,000 observer tokens
            r, _, _ = self.build(rows=rows)
            li = next(x for x in r["line_items"] if x["session_ids"] == ["m2"])
            return li["cost_status"], li["cost_extrapolated"], r["spend"]["total_estimate_usd"]
        cs1 = row("cs1", ms(0, 9.3), **CS4); unpriced = dict(model="test/no-output", **CS4)
        self.assertEqual(remote([cs1, row("cs4", ms(1, 12.4), **CS4)]), ("extrapolated", 4.62, 7.62))                # $3.00 over 12,000 + 1,000 tokens
        self.assertEqual(remote([cs1, row("cs4", ms(1, 12.4), **unpriced)]), ("extrapolated", 2.5, 4.0))             # $1.50 over m1's 12,000 tokens
        part = [cs1, row("cs4", ms(1, 12.3), **CS4), row("cs4", ms(1, 12.4), **unpriced)]
        self.assertEqual(remote(part), ("extrapolated", 4.62, 7.62))                                                # one unpriced call in a priced session
        self.assertEqual(remote([cs1, row("cs4", ms(1, 12.4), model="test/free", **CS4)]), ("extrapolated", 2.31, 3.81))   # a free model's $0.00 is known
        self.assertEqual(remote([row("cs4", ms(1, 12.4), **unpriced)]), ("unmeasured", None, 0.0))                   # nothing priced: no ratio, not $0.00

    def test_average_cost_leaves_out_finished_items_without_a_known_cost(self):
        def finish_m4(rows):
            r, _, _ = self.build(rows=rows)
            wid = next(x["work_item_id"] for x in r["line_items"] if x["session_ids"] == ["m4"])
            labels.apply_review(r["line_items"], [dict(work_item_id=wid, category="Investigation", reviewed_by="Alex", status="completed")], "t")
            rollup.aggregate(r)
            t = r["totals"]
            return {x["session_ids"][0]: x["attributed_usd"] for x in r["line_items"]}, (t["finished_outcomes"], t["priced_outcomes"], t["cost_per_completed_outcome"]), render.hero(r)
        cs1 = row("cs1", ms(0, 9.3), **CS4); unpriced = dict(model="test/no-output", **CS4)
        usd, totals, hero = finish_m4([cs1, row("cs4", ms(1, 12.4), **unpriced)])
        self.assertEqual((usd["m1"], usd["m4"]), (1.5, 0.0))
        self.assertEqual(totals, (3, 2, round((usd["m1"] + usd["m2"]) / 2, 2)))       # m4 ran on a model without a price
        self.assertIn(f"about <b>${totals[2]:.2f} each</b> (2 of 3 with a known cost)", hero)
        usd, totals, hero = finish_m4([cs1, row("cs4", ms(1, 12.3), **CS4), row("cs4", ms(1, 12.4), **unpriced)])
        self.assertEqual(totals, (3, 3, round((1.5 + 1.5 + usd["m2"]) / 3, 2)))       # one unpriced call in a priced session
        self.assertNotIn("known cost", hero)
        _, totals, hero = finish_m4([])                                               # no transcript, no ratio: every cost is unknown
        self.assertEqual(totals, (3, 0, None))
        self.assertIn("<b>3 things finished</b>, cost unmeasured<", hero)

    def test_project_scope_matches_literal_worktree_prefixes(self):
        import sqlite3
        names = ["api_v2%", "api_v2%/fix", "apixv2%/fix", "api_v2extra/fix", "API_v2%/fix"]
        with closing(sqlite3.connect(self.dbp)) as db:
            for i, name in enumerate(names):
                _db.add_session(db, f"cs-project-{i}", f"m-project-{i}", name, ms(1, 8))
            db.commit()
        rows = [row(f"cs-project-{i}", ms(1, 9)) for i in range(len(names))]
        scope = evidence.Scope("project", S=W.start_epoch_ms, E=W.end_epoch_ms, project=names[0])
        report, _, _ = self.build(rows=rows, scope=scope)
        self.assertEqual({li["content_session_id"] for li in report["line_items"]},
                         {"cs-project-0", "cs-project-1"})
        self.assertEqual(sum(li["agent_calls"] for li in report["line_items"]), 2)

    def test_project_scope_metadata_excludes_other_projects(self):
        r, _, _ = self.build(scope=evidence.Scope("project", S=W.start_epoch_ms, E=W.end_epoch_ms, project="claude-mem"))
        self.assertEqual(r["observer"]["rows_in_scope"], dict(observations=5, summaries=2, prompts=1, tool_uses=1))   # m4's "other" project rows stay out
        self.assertEqual(r["totals"]["devices"], 2)

    def test_review_recomputes_per_day_finished_outcomes(self):
        r, _, _ = self.build()
        self.assertEqual(sum(d["finished_outcomes"] for d in r["by_day"]), r["totals"]["finished_outcomes"])
        li = {x["session_ids"][0]: x for x in r["line_items"]}; self.assertEqual(li["m4"]["status"], "abandoned")
        labels.apply_review(r["line_items"], [dict(work_item_id=li["m4"]["work_item_id"], category="Investigation", reviewed_by="Alex", status="completed")], "t")
        rollup.aggregate(r)
        self.assertEqual(r["totals"]["finished_outcomes"], 3); self.assertEqual(sum(d["finished_outcomes"] for d in r["by_day"]), 3)
        self.assertEqual(next(d for d in r["by_day"] if d["day_pt"] == li["m4"]["date_pt"])["finished_outcomes"], 2)
        orphan = next(x for x in r["line_items"] if x.get("orphan"))     # a reviewed transcript-only item stays out of both the headline and the days
        labels.apply_review(r["line_items"], [dict(work_item_id=orphan["work_item_id"], category="Feature", reviewed_by="Alex", status="shipped")], "t")
        rollup.aggregate(r)
        self.assertEqual((r["totals"]["finished_outcomes"], sum(d["finished_outcomes"] for d in r["by_day"])), (3, 3))

    def test_project_scope_includes_worktrees_and_session_scope(self):
        r, _, _ = self.build(scope=evidence.Scope("project", S=W.start_epoch_ms, E=W.end_epoch_ms, project="claude-mem"))
        self.assertEqual({x["session_ids"][0] for x in r["line_items"]}, {"m1", "m2"}); self.assertEqual(r["unmatched_transcripts"]["count"], 0)
        r, _, _ = self.build(scope=evidence.Scope("session", session="cs1"))
        self.assertEqual(len(r["line_items"]), 1); self.assertEqual([d["day_pt"] for d in r["by_day"]], ["2026-09-18"])
        # a shared period usage.json: only cs1's two rows are priced, not cs4's or the orphan's
        self.assertEqual(r["spend"]["agent_estimated_usd"], round(fable_usd() + fable_usd(cw5=2000, cw1h=1000, cr=50000), 2))
        self.assertEqual(r["totals"]["tokens"]["api_calls"], 2); self.assertEqual(r["unmatched_transcripts"]["count"], 0)


class Cli(Fixture):
    def test_rollup_and_review_cli(self):
        out = os.path.join(self.tmp, "out"); os.makedirs(out)
        json.dump(dict(window=W.block(), collector={}, rows=self.rows), open(os.path.join(out, "usage.json"), "w"))
        pf = os.path.join(self.tmp, "prices.json"); json.dump(PRICES, open(pf, "w"))
        r = subprocess.run([sys.executable, _paths.ACR_PY, "rollup", "--start", "2026-09-18", "--end", "2026-09-21", "--out", out, "--prices", pf,
                            "--db", self.dbp, "--no-gh"], capture_output=True, text=True, env=dict(os.environ, HOME=self.tmp, USERPROFILE=self.tmp))
        self.assertEqual(r.returncode, 0, r.stderr)
        for f in ("report.json", "line-items.csv", "evidence.json", "labels.review.json", "snapshot.db"):
            self.assertTrue(os.path.exists(os.path.join(out, f)), f)
        rep = json.load(open(os.path.join(out, "report.json")))
        self.assertEqual(rep["spend"]["measured_status"], "unavailable"); self.assertEqual(rep["labels"]["reviewed"], 0)
        rv = json.load(open(os.path.join(out, "labels.review.json")))
        rv["items"][0].update(category="Feature", reviewed_by="Alex")
        rf = os.path.join(self.tmp, "reviewed.json"); json.dump(rv, open(rf, "w"))
        r = subprocess.run([sys.executable, _paths.ACR_PY, "review", "--apply", rf, "--out", out, "--owner-name", "Alex"],
                           capture_output=True, text=True, env=dict(os.environ, ACR_OWNER_NAME=""))
        self.assertEqual(r.returncode, 0, r.stderr)
        rep = json.load(open(os.path.join(out, "report.json")))
        self.assertEqual(rep["labels"], dict(reviewed=1, total=5)); self.assertEqual(rep["line_items"][0]["label_source"], "human")
        rv["items"][1].update(category="Feature", failure_type="Made-up type", reviewed_by="Alex"); json.dump(rv, open(rf, "w"))
        r = subprocess.run([sys.executable, _paths.ACR_PY, "review", "--apply", rf, "--out", out, "--owner-name", "Alex"], capture_output=True, text=True)
        self.assertNotEqual(r.returncode, 0); self.assertIn("unknown failure type", r.stderr)

    def test_rollup_rejects_session_with_period(self):
        r = subprocess.run([sys.executable, _paths.ACR_PY, "rollup", "--session", "x", "--start", "2026-09-18", "--out", self.tmp], capture_output=True, text=True)
        self.assertNotEqual(r.returncode, 0); self.assertIn("--session", r.stderr)


if __name__ == "__main__":
    unittest.main()
