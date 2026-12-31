import datetime as dt
import json
import os
import platform
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

import _paths
from acr import behavior, period, transcripts
from acr.period import PT


class Collector(unittest.TestCase):
    """Fixtures are copied into a temp dir so their mtime is 'now' (the reader prefilters on mtime)."""

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp(prefix="acr-tests-")
        shutil.copytree(os.path.join(_paths.FIXTURES, "projects"), os.path.join(cls.tmp, "projects"), copy_function=shutil.copy)
        shutil.copytree(os.path.join(_paths.FIXTURES, "codex"), os.path.join(cls.tmp, "codex"), copy_function=shutil.copy)
        cls.claude_glob = os.path.join(cls.tmp, "projects", "**", "*.jsonl")
        cls.codex_glob = os.path.join(cls.tmp, "codex", "sessions", "**", "*.jsonl")
        cls.now = dt.datetime(2026, 9, 25, 16, 42, tzinfo=PT)
        cls.window = period.resolve_window("2026-09-18", "2026-09-19", now=cls.now)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def collect(self, **kw):
        return transcripts.collect(kw.pop("window", self.window), claude_glob=self.claude_glob,
                                   codex_glob=self.codex_glob, **kw)

    def by_msg(self, doc):
        out = {}
        for r in doc["rows"]:
            if r["src"] == "claude-code":
                out.setdefault((r["session"], r["input"]), r)
        return out

    def test_dedup_on_message_id_and_request_id(self):
        doc = self.collect()
        claude = [r for r in doc["rows"] if r["src"] == "claude-code"]
        # sess-aaaa: msg_1 (twice -> once), msg_3, msg_4; msg_2 excluded (t == end). sess-bbbb: msg_5.
        self.assertEqual(len(claude), 4)
        self.assertEqual(doc["collector"]["dedup_dropped"], 1)
        self.assertEqual(sum(1 for r in claude if r["input"] == 10), 1)

    def test_default_folders_follow_the_config_variables(self):
        with tempfile.TemporaryDirectory() as root:
            home = shutil.copytree(self.tmp, os.path.join(root, "config [1]"))
            env = dict(os.environ, CLAUDE_CONFIG_DIR=home, CODEX_HOME=os.path.join(home, "codex"))
            code = "from acr import transcripts as t; import json; print(json.dumps([r for s in ('sess-bbbb', 'rollout-codex-1.jsonl') for r in t.collect(session=s)['rows']]))"
            out = subprocess.run([sys.executable, "-c", code], cwd=_paths.SCRIPTS, env=env, capture_output=True, encoding="utf-8", check=True).stdout
        expected = [r for s in ("sess-bbbb", "rollout-codex-1.jsonl") for r in self.collect(window=None, session=s)["rows"]]
        self.assertEqual({r["src"] for r in expected}, {"claude-code", "codex"})
        rows = json.loads(out)
        for r in rows: r["file"] = r["file"].replace(home, self.tmp)
        self.assertEqual(rows, expected)

    def test_distinct_assistant_events_without_api_ids(self):
        with tempfile.TemporaryDirectory() as root:
            path = os.path.join(root, "events.jsonl")
            with open(path, "w", encoding="utf-8") as fh:
                for uuid, tokens in [("a", 10), ("b", 20), ("a", 10), (None, 30), (None, 40)]:
                    event = dict(type="assistant", sessionId="s", timestamp="2026-09-18T16:00:00Z",
                                 message=dict(usage=dict(input_tokens=tokens)))
                    if uuid: event["uuid"] = uuid
                    print(json.dumps(event), file=fh)
            pattern = os.path.join(root, "**", "*.jsonl")
            rows, stats = transcripts.collect_claude(None, None, pattern=pattern)
            self.assertEqual([r["input"] for r in rows], [10, 20, 30, 40])
            self.assertEqual(stats["dedup_dropped"], 1)
            sessions, _ = behavior.scan(None, None, pattern=pattern)
            self.assertEqual(len(sessions["s"]["turns"]), 4)

    def test_completed_usage_wins_over_partial_records_of_the_same_reply(self):
        def record(session, reply, second, output, cache_read):
            usage = dict(input_tokens=2 if output else 0, output_tokens=output, cache_read_input_tokens=cache_read,
                         cache_creation_input_tokens=40 if output else 0, cache_creation=dict(ephemeral_1h_input_tokens=40))
            return json.dumps(dict(type="assistant", sessionId=session, requestId=reply, timestamp=f"2026-09-18T16:00:0{second}Z",
                                   message=dict(id=reply, usage=usage))) + "\n"
        # "a" and "b" each hold a copy of the other's reply with its counts set to 0 (only the cache_creation split stays),
        # so one copy is read first in any directory order.
        # "c" streams one reply as two blocks; only the second has the completed output count.
        files = dict(a=record("a", "r1", 1, 500, 9000) + record("a", "r2", 2, 0, 0),
                     b=record("b", "r2", 2, 600, 8000) + record("b", "r1", 1, 0, 0),
                     c=record("c", "r3", 3, 1, 7000) + record("c", "r3", 4, 700, 7000))
        with tempfile.TemporaryDirectory() as root:
            for name, text in files.items():
                with open(os.path.join(root, f"{name}.jsonl"), "w", encoding="utf-8") as fh: fh.write(text)
            pattern = os.path.join(root, "**", "*.jsonl")
            rows, stats = transcripts.collect_claude(None, None, pattern=pattern)
            sessions, _ = behavior.scan(None, None, session="c", pattern=pattern)
        self.assertEqual(sorted((r["session"], r["ts"][17:19], r["input"], r["output"], r["cache_read"]) for r in rows),
                         [("a", "01", 2, 500, 9000), ("b", "02", 2, 600, 8000), ("c", "03", 2, 700, 7000)])
        self.assertEqual(stats["dedup_dropped"], 3)
        self.assertEqual([T["usage"]["output"] for T in sessions["c"]["turns"].values()], [700])

    def test_window_edges_start_included_end_excluded(self):
        doc = self.collect()
        inputs = sorted(r["input"] for r in doc["rows"] if r["src"] == "claude-code")
        self.assertIn(10, inputs)        # msg_1 at exactly 2026-09-18T07:00:00Z == start
        self.assertNotIn(1000, inputs)   # msg_2 at exactly 2026-09-19T07:00:00Z == end
        # start row rendered in PT
        row = next(r for r in doc["rows"] if r["input"] == 10)
        self.assertEqual(row["ts"], "2026-09-18T00:00:00-07:00")

    def test_cache_split_direct_ephemeral_5m_field(self):
        row = self.by_msg(self.collect())[("sess-aaaa", 10)]
        self.assertEqual((row["cache_write"], row["cache_write_1h"], row["cache_write_5m"]), (100, 40, 60))

    def test_cache_split_fallback_subtraction(self):
        rows = self.by_msg(self.collect())
        r3 = rows[("sess-aaaa", 1)]   # cache_creation has only ephemeral_1h_input_tokens
        self.assertEqual((r3["cache_write"], r3["cache_write_1h"], r3["cache_write_5m"]), (100, 30, 70))
        r4 = rows[("sess-aaaa", 3)]   # no cache_creation block at all
        self.assertEqual((r4["cache_write"], r4["cache_write_1h"], r4["cache_write_5m"]), (100, 0, 100))

    def test_row_fields_and_extensions(self):
        rows = self.by_msg(self.collect())
        r = rows[("sess-bbbb", 50)]
        self.assertEqual(set(r), {"src", "file", "dir", "cwd", "session", "sidechain", "model", "ts", "input", "output",
                                  "cache_write", "cache_write_1h", "cache_write_5m", "cache_read", "cost_usd_reported", "device"})
        self.assertEqual(r["dir"], "-workspace-proj-b")
        self.assertEqual(r["cwd"], "/workspace/proj-b")
        self.assertTrue(r["sidechain"])
        self.assertEqual(r["device"], "local")
        self.assertEqual(r["cost_usd_reported"], 0.0123)
        self.assertEqual(r["model"], "claude-fable-5-1")
        self.assertIsNone(rows[("sess-aaaa", 10)]["cost_usd_reported"])

    def test_collector_block(self):
        doc = self.collect()
        c = doc["collector"]
        self.assertEqual(c["host_label"], platform.node())
        self.assertEqual(c["files_seen"], 3)
        self.assertEqual(c["files_seen_by_src"], {"claude-code": 2, "codex": 1})
        self.assertEqual(c["rows"], len(doc["rows"]))
        self.assertEqual(c["window"], doc["window"])
        self.assertEqual(doc["window"]["start_pt"], "2026-09-18")
        self.assertFalse(doc["window"]["partial_last_day"])
        self.assertEqual(c["glob"], [self.claude_glob, self.codex_glob])

    def test_codex_cumulative_counter_becomes_per_event_growth_in_window(self):
        doc = self.collect()
        codex = [r for r in doc["rows"] if r["src"] == "codex"]
        # two token_count events inside the window (the 2026-09-19T07:00Z one == end is excluded); each row is the growth since the previous event
        self.assertEqual(len(codex), 2)
        self.assertEqual([(r["input"], r["output"], r["cache_read"]) for r in codex], [(100 - 40, 10, 40), (400 - 160, 70, 160)])
        self.assertEqual((sum(r["input"] for r in codex), sum(r["output"] for r in codex), sum(r["cache_read"] for r in codex)), (500 - 200, 80, 200))
        r = codex[0]
        self.assertEqual(r["model"], "gpt-5-codex")
        self.assertEqual(r["session"], "rollout-codex-1.jsonl")
        self.assertEqual(r["device"], "local")
        self.assertEqual(r["cache_write_5m"], 0)

    def test_codex_missing_totals_do_not_rebill_previous_usage(self):
        with tempfile.TemporaryDirectory() as root:
            path = os.path.join(root, "rollout-gap.jsonl")
            with open(path, "w", encoding="utf-8") as fh:
                for info in [
                    dict(total_token_usage=dict(input_tokens=100, cached_input_tokens=40, output_tokens=10)),
                    dict(last_token_usage=dict(input_tokens=50)),
                    dict(total_token_usage=None),
                    dict(total_token_usage={}),
                    dict(total_token_usage=dict(input_tokens=125, cached_input_tokens=45, output_tokens=12)),
                ]:
                    event = dict(timestamp="2026-09-18T15:00:00Z", type="event_msg",
                                 payload=dict(type="token_count", info=info))
                    fh.write(json.dumps(event) + "\n")
            rows, _ = transcripts.collect_codex(None, None, pattern=path)
            self.assertEqual([(r["input"], r["cache_read"], r["output"]) for r in rows],
                             [(60, 40, 10), (20, 5, 2)])

    def test_codex_fork_does_not_rebill_its_parents_history(self):
        def event(kind, **payload): return json.dumps(dict(timestamp="2026-09-18T16:00:00Z", type=kind, payload=payload)) + "\n"
        def count(n): return event("event_msg", type="token_count", info=dict(total_token_usage=dict(input_tokens=n)))
        def settings(thread): return event("event_msg", type="thread_settings_applied", thread_id=thread)
        parent = event("session_meta", id="parent", cli_version="0.160.0")
        with tempfile.TemporaryDirectory() as root:
            path = os.path.join(root, "child.jsonl")
            with open(path, "w", encoding="utf-8") as fh:
                fh.write(event("session_meta", id="child", forked_from_id="parent", cli_version="0.160.0")
                         + parent + settings("parent") + count(100) + count(300) + settings("child") + count(350))
            rows, _ = transcripts.collect_codex(None, None, pattern=path)
        self.assertEqual([r["input"] for r in rows], [50])

    def test_codex_usage_before_the_window_is_subtracted(self):
        d = os.path.join(self.tmp, "codex", "sessions", "2026", "09", "17"); os.makedirs(d, exist_ok=True); self.addCleanup(shutil.rmtree, d, ignore_errors=True)
        ev = lambda t, i, c, o: json.dumps(dict(timestamp=t, type="event_msg", payload=dict(type="token_count", info=dict(total_token_usage=dict(input_tokens=i, cached_input_tokens=c, output_tokens=o)))))
        with open(os.path.join(d, "rollout-boundary.jsonl"), "w") as fh:
            fh.write(json.dumps(dict(timestamp="2026-09-17T20:00:00.000Z", type="turn_context", payload=dict(model="gpt-5-codex"))) + "\n")
            fh.write(ev("2026-09-17T20:00:05.000Z", 300000, 100000, 50000) + "\n")     # before the window: cumulative 300k/100k/50k
            fh.write(ev("2026-09-18T15:00:00.000Z", 300000, 100000, 50000) + "\n")     # no growth: no row
            fh.write(ev("2026-09-18T16:00:00.000Z", 350000, 120000, 60000) + "\n")     # +50k in (+20k cached), +10k out
            fh.write(ev("2026-09-18T23:00:00.000Z", 360000, 120000, 61000) + "\n")     # +10k in, +1k out
        doc = self.collect()
        rows = [r for r in doc["rows"] if r["src"] == "codex" and r["session"] == "rollout-boundary.jsonl"]
        self.assertEqual([(r["input"], r["cache_read"], r["output"]) for r in rows], [(30000, 20000, 10000), (10000, 0, 1000)])
        self.assertEqual(sum(r["input"] + r["cache_read"] for r in rows), 360000 - 300000)   # only in-window growth, never the pre-window 300k

    def _add_observer_transcripts(self):
        """Two observer-session transcripts for a data dir of /data/cm: the observer-sessions dir and one subfolder."""
        src = os.path.join(self.tmp, "projects", "-workspace-proj-a", "sess-aaaa.jsonl")
        for folder, sid in (("-data-cm-observer-sessions", "obs-1"), ("-data-cm-observer-sessions--812", "obs-2")):
            d = os.path.join(self.tmp, "projects", folder); os.makedirs(d); self.addCleanup(shutil.rmtree, d)
            with open(src) as fh, open(os.path.join(d, f"{sid}.jsonl"), "w") as out:
                out.write(fh.read().replace("sess-aaaa", sid).replace('"msg_', f'"{sid}_msg_'))

    @mock.patch.dict(os.environ, {"CLAUDE_MEM_DATA_DIR": "/data/cm"})
    def test_observer_session_transcripts_are_not_agent_usage(self):
        before = self.collect()["rows"]
        self._add_observer_transcripts()
        rows = self.collect()["rows"]
        self.assertFalse({"obs-1", "obs-2"} & {r["session"] for r in rows})
        self.assertEqual(len(rows), len(before))

    @mock.patch.dict(os.environ, {"CLAUDE_MEM_DATA_DIR": "/data/cm"})
    def test_behavior_scan_skips_observer_session_transcripts(self):
        self._add_observer_transcripts()
        sessions, _ = behavior.scan(None, None, pattern=self.claude_glob)
        self.assertIn("sess-aaaa", sessions)
        self.assertFalse({"obs-1", "obs-2"} & set(sessions))

    def _add_codex_rollout(self):
        uid = "01a1f983-0bc8-7b60-a091-294b74858092"
        d = os.path.join(self.tmp, "codex", "sessions", "2026", "09", "18"); name = f"rollout-2026-09-18T09-00-00-{uid}.jsonl"
        path = os.path.join(d, name); self.addCleanup(os.remove, path)
        with open(path, "w") as fh:
            fh.write(json.dumps(dict(timestamp="2026-09-18T16:00:00.000Z", type="session_meta", payload=dict(id=uid))) + "\n")
            fh.write(json.dumps(dict(timestamp="2026-09-18T16:00:05.000Z", type="event_msg", payload=dict(type="token_count", info=dict(total_token_usage=dict(input_tokens=100, cached_input_tokens=0, output_tokens=10))))) + "\n")
        return uid

    def test_codex_rollout_session_is_the_codex_session_id(self):
        uid = self._add_codex_rollout()
        rows = [r for r in self.collect()["rows"] if r["src"] == "codex" and r["file"].endswith(uid + ".jsonl")]
        self.assertEqual([r["session"] for r in rows], [uid])   # claude-mem stores this id as content_session_id

    def _codex_home(self):
        """A Codex home with one session of 600,000 input, 2,400,000 cached and 100,000 output tokens; returns (home, uid, path)."""
        home = tempfile.mkdtemp(prefix="acr-codex-"); self.addCleanup(shutil.rmtree, home, ignore_errors=True)
        uid = "01a1f983-0bc8-7b60-a091-294b74858092"
        path = os.path.join(home, "sessions", "2026", "09", "18", f"rollout-2026-09-18T09-00-00-{uid}.jsonl")
        os.makedirs(os.path.dirname(path)); os.makedirs(os.path.join(home, "archived_sessions"))
        with open(path, "w") as fh:
            fh.write(json.dumps(dict(timestamp="2026-09-18T16:00:05.000Z", type="event_msg", payload=dict(type="token_count", info=dict(
                total_token_usage=dict(input_tokens=3000000, cached_input_tokens=2400000, output_tokens=100000))))) + "\n")
        return home, uid, path

    def _collect_cli(self, home):
        """`acr.py collect` for the fixture day, as a user with this Codex home runs it; returns (usage.json, stderr)."""
        out = os.path.join(home, "out")
        r = subprocess.run([sys.executable, _paths.ACR_PY, "collect", "--start", "2026-09-18", "--end", "2026-09-19", "--out", out],
                           capture_output=True, text=True, env=dict(os.environ, CODEX_HOME=home, CLAUDE_CONFIG_DIR=home))
        self.assertEqual(r.returncode, 0, r.stderr)
        with open(os.path.join(out, "usage.json"), encoding="utf-8") as fh: return json.load(fh), r.stderr

    def test_archiving_a_codex_session_keeps_its_usage(self):
        home, uid, path = self._codex_home()
        usage = lambda doc: [(r["session"], r["input"], r["cache_read"], r["output"]) for r in doc["rows"]]
        before = usage(self._collect_cli(home)[0])
        self.assertEqual(before, [(uid, 600000, 2400000, 100000)])
        archived = os.path.join(home, "archived_sessions", os.path.basename(path)); shutil.move(path, archived)
        self.assertEqual(usage(self._collect_cli(home)[0]), before)
        shutil.copy(archived, path)                                          # in both folders: read once
        doc, err = self._collect_cli(home)
        self.assertEqual(usage(doc), before)
        self.assertEqual((doc["collector"]["files_seen"], doc["collector"]["codex_files_compressed"], err), (1, 0, ""))

    def test_compressed_codex_sessions_are_reported(self):
        home, uid, path = self._codex_home()
        packed = os.path.join(home, "archived_sessions", os.path.basename(path) + ".zst"); open(packed, "wb").close()
        doc, err = self._collect_cli(home)                                   # the plain file is still there
        self.assertEqual((len(doc["rows"]), doc["collector"]["codex_files_compressed"], err), (1, 0, ""))
        os.remove(path)
        doc, err = self._collect_cli(home)
        self.assertEqual((doc["rows"], doc["collector"]["files_seen"], doc["collector"]["codex_files_compressed"]), ([], 0, 1))
        self.assertIn("1 compressed Codex transcript(s)", err)
        os.utime(packed, (0, 0))                                             # last used before the window
        self.assertEqual(self._collect_cli(home)[0]["collector"]["codex_files_compressed"], 0)

    def test_codex_session_filter_takes_the_codex_session_id(self):
        uid = self._add_codex_rollout()
        doc = self.collect(window=None, session=uid, window_block=period.session_block(uid, now=self.now))
        self.assertEqual({(r["src"], r["session"]) for r in doc["rows"]}, {("codex", uid)})

    def test_session_filter_has_no_period_filter(self):
        block = period.session_block("sess-aaaa", now=self.now)
        doc = self.collect(window=None, session="sess-aaaa", window_block=block)
        sessions = {r["session"] for r in doc["rows"]}
        self.assertEqual(sessions, {"sess-aaaa"})
        inputs = sorted(r["input"] for r in doc["rows"])
        self.assertEqual(inputs, [1, 3, 10, 1000])  # msg_2 (t == old end) is in: no window
        self.assertEqual(doc["collector"]["dedup_dropped"], 1)
        self.assertEqual(doc["window"]["session"], "sess-aaaa")
        self.assertIsNone(doc["window"]["start_pt"])

    def test_window_outside_fixture_dates_yields_no_rows(self):
        w = period.resolve_window("2026-09-20", "2026-09-21", now=self.now)
        self.assertEqual(self.collect(window=w)["rows"], [])

    def test_session_without_window_block_builds_one(self):
        doc = self.collect(window=None, session="sess-bbbb")  # no window_block passed
        self.assertEqual(doc["window"]["session"], "sess-bbbb")
        self.assertIsNone(doc["window"]["start_pt"])
        self.assertEqual([r["session"] for r in doc["rows"]], ["sess-bbbb"])

    def test_needs_window_or_session(self):
        with self.assertRaises(ValueError):
            transcripts.collect(None, claude_glob=self.claude_glob, codex_glob=self.codex_glob)


if __name__ == "__main__":
    unittest.main()
