"""Phase 2B tests (plan 2B.8): tiny hand-made transcript lines with the field names verified in 2B.7."""
import json
import os
import shutil
import tempfile
import unittest

import _paths  # noqa: F401
import _db
from acr import behavior, classify, costs, evidence, mistakes, patterns, period, prices, rules

PRICES = json.load(open(os.path.join(_paths.FIXTURES, "prices_sample.json")))
W = period.resolve_window("2026-09-18", "2026-09-26")
S_MS, E_MS = W.start_epoch_ms, W.end_epoch_ms
BASE = S_MS + 2 * 86_400_000 + 10 * 3600_000     # Sep 20 10:00 PT


def iso(ms):
    import datetime as dt
    return dt.datetime.fromtimestamp(ms / 1000, dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")


USAGE = dict(input_tokens=1000, output_tokens=100, cache_creation_input_tokens=0, cache_read_input_tokens=0,
             cache_creation=dict(ephemeral_5m_input_tokens=0, ephemeral_1h_input_tokens=0))


class Tx:
    """Builds one session's jsonl lines."""
    def __init__(self, sid="s1", entrypoint="cli"):
        self.sid, self.entry, self.lines, self.n = sid, entrypoint, [], 0

    def _line(self, typ, ms, message, **kw):
        self.n += 1
        d = dict(type=typ, timestamp=iso(ms), sessionId=self.sid, cwd="/w/p", entrypoint=self.entry, isSidechain=False, uuid=f"u{self.n}", message=message, **kw)
        self.lines.append(json.dumps(d)); return d

    def user(self, ms, text, **kw):
        return self._line("user", ms, dict(role="user", content=text), **kw)

    def assistant(self, ms, text=None, tools=(), model="claude-fable-5-1", usage=USAGE, mid=None):
        content = ([dict(type="text", text=text)] if text else []) + [dict(type="tool_use", id=t[0], name=t[1], input=t[2]) for t in tools]
        return self._line("assistant", ms, dict(id=mid or f"m{self.n + 1}", model=model, usage=usage, content=content), requestId=f"r{self.n + 1}")

    def result(self, ms, tool_use_id, content, is_error=False):
        return self._line("user", ms, dict(role="user", content=[dict(type="tool_result", tool_use_id=tool_use_id, is_error=is_error, content=content)]))


class Base(unittest.TestCase):
    def setUp(self):
        self._prev_owner = os.environ.get("ACR_OWNER_NAME")
        os.environ["ACR_OWNER_NAME"] = ""          # name-free unless a test configures an owner; ignore git user.name
        self.tmp = tempfile.mkdtemp(); self.pat = os.path.join(self.tmp, "projects", "**", "*.jsonl")
        os.makedirs(os.path.join(self.tmp, "projects", "-w-p"))
        self.dbp = os.path.join(self.tmp, "snap.db"); self.db = _db.make_db(self.dbp)
        self.pricer = costs.Pricer(PRICES)

    def tearDown(self):
        self.db.close(); shutil.rmtree(self.tmp)
        if self._prev_owner is None: os.environ.pop("ACR_OWNER_NAME", None)
        else: os.environ["ACR_OWNER_NAME"] = self._prev_owner

    def write(self, *txs):
        for t in txs:
            with open(os.path.join(self.tmp, "projects", "-w-p", f"{t.sid}.jsonl"), "w") as fh: fh.write("\n".join(t.lines) + "\n")

    def scan(self):
        sessions, _ = behavior.scan(S_MS, E_MS, pattern=self.pat)
        for S in sessions.values(): behavior.tag_user_turns(S)
        behavior.price_turns(sessions, self.pricer)
        return sessions

    def run_all(self, items=None, projects=None, tagger=True, classify=None):
        scope = evidence.Scope("period", S=S_MS, E=E_MS)
        items = items if items is not None else []
        return mistakes.run(self.db, scope, W.block(), self.pricer, projects or {}, items, glob_pattern=self.pat, tagger=tagger, classify=classify)

    def item(self, cs, usd=10.0):
        return dict(content_session_id=cs, attributed_usd=usd, failure_signals=[], failure_type="", status="completed", trivial=False)


class Tagger(Base):
    def test_every_frustration_arc_marker_tags_bot(self):
        for marker in ("STEER from Alex: stop", "HOUSE LOCK: x", "[SAND_HIDDEN_PROMPT] hi", "<system-reminder>x", "You are a planner", "/do plan.md", "/make-plan x", "<command-message>do</command-message>"):
            self.assertEqual(behavior.tag_prompt_row(marker), "bot", marker)
        self.assertEqual(behavior.tag_prompt_row("why is this broken again"), "human")

    def test_named_steering_relays_are_not_human_messages(self):
        for name in ("Kirat", "A. Li", "O'Connor", "李明"):
            for marker in ("STEER", "RESET", "CORRECTION"):
                with self.subTest(name=name, marker=marker):
                    self.assertEqual(behavior.tag_prompt_row(f"{marker} from {name}: stop"), "bot")
        for text in ("Kirat said the build is broken", "I received STEER from Kirat: stop",
                     "STEER from Kirat", "STEER from : stop", "STEER from Kirat\n: stop",
                     "Correction from earlier: use the other file", "Reset from scratch: wipe it",
                     "steer from Kirat: stop"):
            self.assertEqual(behavior.tag_prompt_row(text), "human", text)

    def test_named_steering_relay_marks_rework_without_tagging_the_user_as_bot(self):
        a = Tx("named-relay")
        a.user(BASE, "fix the build")
        a.assistant(BASE + 1000, "trying the wrong change")
        a.user(BASE + 2000, "CORRECTION from Kirat: use the existing resolver")
        self.write(a)
        sessions = self.scan()
        session = sessions["named-relay"]
        self.assertEqual([u["author"] for u in session["users"]], ["human", "bot"])
        spans = behavior.failure_spans(session, session["users"])
        self.assertEqual(spans["Rework"], set(session["turns"]))

    def test_headless_and_relayed_sessions_are_bot(self):
        a = Tx("a", "sdk-cli"); a.user(BASE, "fix the bug"); a.assistant(BASE + 1000, "ok")
        b = Tx("b", "cli"); b.user(BASE, "You are one lane of a plan"); b.user(BASE + 5000, "fuck this"); b.assistant(BASE + 6000, "ok")
        c = Tx("c", "cli"); c.user(BASE, "please fix the build"); c.assistant(BASE + 1000, "ok")
        self.write(a, b, c); s = self.scan()
        self.assertEqual([s["a"]["tag"], s["b"]["tag"], s["c"]["tag"]], ["agent_relayed", "agent_relayed", "alex_direct"])
        self.assertEqual({u["author"] for u in s["b"]["users"]}, {"bot"})
        self.assertEqual(s["c"]["users"][0]["author"], "human")

    def test_desktop_app_prompts_are_human_and_its_automated_turns_are_not(self):
        a = Tx("a", "claude-desktop"); a.user(BASE, "fix the build", turnOrigin="human"); a.assistant(BASE + 1000, "ok")
        a.user(BASE + 5000, "why is this fucking broken again", turnOrigin="human"); a.user(BASE + 9000, "run the nightly check", turnOrigin="scheduled")
        a.assistant(BASE + 10000, "ok"); self.write(a); s = self.scan()
        self.assertEqual(s["a"]["tag"], "alex_direct"); self.assertEqual([u["author"] for u in s["a"]["users"]], ["human", "human", "bot"])
        block, spend, _ = self.run_all(items=[self.item("a")])
        self.assertEqual(block["author_tags"], dict(human=2, bot=1, unknown=0)); self.assertEqual(spend["mistakes_episodes_n"], 1)

    def test_a_desktop_session_nobody_typed_in_is_not_the_owners(self):
        a = Tx("a", "claude-desktop"); a.user(BASE, "run the nightly check", turnOrigin="scheduled"); a.assistant(BASE + 1000, "ok")
        a.user(BASE + 5000, "Background (from the session that started this one): never stop", turnOrigin="host_synthetic"); a.assistant(BASE + 6000, "ok")
        b = Tx("b", "claude-desktop"); b.user(BASE, "run the nightly check", turnOrigin="scheduled"); b.user(BASE + 5000, "also check the logs", turnOrigin="human"); b.assistant(BASE + 6000, "ok")
        self.write(a, b); s = self.scan()
        self.assertEqual((s["a"]["tag"], {u["author"] for u in s["a"]["users"]}), ("agent_relayed", {"bot"}))
        self.assertEqual((s["b"]["tag"], [u["author"] for u in s["b"]["users"]]), ("alex_direct", ["bot", "human"]))

    def test_a_compaction_summary_is_not_a_prompt(self):
        for entrypoint in ("cli", "claude-desktop"):
            a = Tx("a", entrypoint); a.user(BASE, "fix the build", turnOrigin="human"); a.assistant(BASE + 1000, "ok")
            a.user(BASE + 5000, "This session is being continued from a previous conversation. I said never push again.", turnOrigin="human", isCompactSummary=True)
            a.assistant(BASE + 6000, "ok"); self.write(a)
            block, spend, _ = self.run_all(items=[self.item("a")])
            self.assertEqual((block["author_tags"]["human"], spend["mistakes_episodes_n"]), (1, 0), entrypoint)

    def test_one_marker_mid_session_does_not_hide_alex(self):
        a = Tx("a", "cli"); a.user(BASE, "fix the build"); a.user(BASE + 5000, "<command-name>/clear</command-name>"); a.user(BASE + 9000, "why is this fucking broken again"); a.assistant(BASE + 10000, "ok")
        self.write(a); s = self.scan()
        self.assertEqual(s["a"]["tag"], "alex_direct"); self.assertEqual([u["author"] for u in s["a"]["users"]], ["human", "bot", "human"])
        block, spend, _ = self.run_all(items=[self.item("a")])
        self.assertEqual(spend["mistakes_episodes_n"], 1)
        b = Tx("b", "cli"); b.user(BASE, "<system-reminder>x"); b.user(BASE + 5000, "[Cross-session idle notice] y"); b.assistant(BASE + 6000, "ok")
        self.write(b); s = self.scan(); self.assertEqual(s["b"]["tag"], "agent_relayed")      # nothing but relays

    def test_codex_prompts_count_when_the_session_has_only_usage_rows(self):
        _db.add_session(self.db, "codex-1", "m1", "shop", BASE, platform="codex")
        for i, text in enumerate(("fix the cart total", "no, that is still wrong. I told you to use cents")):
            _db.add_prompt(self.db, "codex-1", i + 1, text, BASE + i * 60000)
        usage = dict.fromkeys(behavior.FIELDS, 0) | dict(src="codex", session="codex-1", ts=iso(BASE + 30000), model="claude-fable-5.1", input=1000)
        block, spend, _ = mistakes.run(self.db, evidence.Scope("period", S=S_MS, E=E_MS), W.block(), self.pricer, {}, [self.item("codex-1")],
                                       glob_pattern=self.pat, usage_rows=[usage])
        self.assertEqual(block["author_tags"]["human"], 2)
        self.assertEqual(spend["mistakes_episodes_n"], 1)

    def test_scrub_redacts_key_value_credentials(self):
        t = behavior.scrub("log in with password=hunter2 then Token: abc123 and api_key=\"q9\" ok", 300)
        self.assertNotIn("hunter2", t); self.assertNotIn("abc123", t); self.assertNotIn("q9", t)
        self.assertEqual(t, "log in with password=[redacted] then Token: [redacted] and api_key=[redacted] ok")
        self.assertEqual(behavior.scrub("the token limit was hit", 100), "the token limit was hit")

    def test_tagger_off_renders_unavailable(self):
        a = Tx("a"); a.user(BASE, "this is fucking broken"); a.assistant(BASE + 1000, "ok")
        self.write(a); block, spend, _ = self.run_all(tagger=False)
        self.assertEqual(block["author_tags"], mistakes.UNTAGGED); self.assertEqual(block["episodes"], []); self.assertFalse(block["tagger_ran"])
        self.assertEqual(block["human_message_counts"], mistakes.UNTAGGED)


class Episodes(Base):
    def test_bot_tagged_anger_never_starts_an_episode(self):
        a = Tx("a", "sdk-cli"); a.user(BASE, "what the fuck is this"); a.assistant(BASE + 1000, "ok")
        self.write(a); block, spend, _ = self.run_all()
        self.assertEqual(block["episodes"], []); self.assertEqual(spend["mistakes_episodes_n"], 0)

    def test_gap_45_minutes_groups(self):
        msgs = {"s": [dict(ts_ms=BASE, text="fuck", author="human", source="t"), dict(ts_ms=BASE + 40 * 60_000, text="fuck", author="human", source="t")]}
        self.assertEqual(len(behavior.find_episodes(msgs)), 1)
        msgs["s"][1]["ts_ms"] = BASE + 50 * 60_000
        self.assertEqual(len(behavior.find_episodes(msgs)), 2)

    def test_wasted_window_caps_at_6_hours_and_stays_in_session(self):
        a = Tx("a"); a.user(BASE - 8 * 3600_000, "do the thing")
        for i in range(8): a.assistant(BASE - (7 - i) * 3600_000, "working", tools=[(f"t{i}", "Bash", dict(command="ls"))])
        a.user(BASE, "why did you break it again")
        b = Tx("b"); b.user(BASE - 3600_000, "x"); b.assistant(BASE - 1800_000, "y")
        items = [self.item("a"), self.item("b")]
        self.write(a, b); block, spend, _ = self.run_all(items=items)
        ep = block["episodes"][0]
        self.assertEqual(ep["cost_status"], "measured_tokens")
        s = self.scan(); wasted, redo, _ = behavior.episode_windows(dict(session="a", first_ts=BASE, last_ts=BASE, messages=[{}]), s["a"], {"a": [dict(ts_ms=BASE - 8 * 3600_000, author="human")]})
        self.assertEqual(len(wasted), 6)                                    # 6 turns inside the 6-hour cap, 2 outside
        self.assertEqual(items[1]["wasted_cost"], 0.0)                      # never crosses into session b
        self.assertGreaterEqual(block["union_high_usd"], block["union_low_usd"])

    def test_unmeasured_episode_has_null_dollars(self):
        _db.add_prompt(self.db, "mac1", 1, "what the fuck is a codebase map", BASE, device="dev-uuid"); self.db.commit()
        block, spend, _ = self.run_all(projects={"mac1": "p"})
        ep = block["episodes"][0]
        self.assertEqual((ep["cost_status"], ep["low_usd"], ep["high_usd"]), ("unmeasured", None, None))
        self.assertEqual(spend["mistakes_unmeasured_n"], 1)


    def test_measured_episode_records_observed_model_and_day_example_carries_episode_id(self):
        a = Tx("a"); a.user(BASE - 3600_000, "do the thing"); a.assistant(BASE - 1800_000, "working", tools=[("t1", "Bash", dict(command="ls"))]); a.user(BASE, "why did you break it again")
        self.write(a); block, _, by_day = self.run_all(items=[self.item("a")])
        ep = block["episodes"][0]
        self.assertEqual((ep["model_status"], ep["model"]), ("observed", prices.norm("claude-fable-5-1")))
        ex = next(d for d in by_day if d["day_pt"] == ep["day_pt"])["top_examples"][0]
        self.assertEqual(ex["episode_id"], ep["episode_id"]); self.assertTrue(ex["mistake_id"].startswith("MK-"))


class Detectors(Base):
    def test_model_tile_prices_difference_and_assumed_not_counted(self):
        a = Tx("a"); a.user(BASE, "x"); a.assistant(BASE + 1000, "y", model="gpt-5-codex"); a.assistant(BASE + 2000, "z", model=None)
        self.write(a); block, spend, _ = self.run_all(items=[self.item("a")])
        p3 = next(p for p in block["patterns"] if p["key"] == "P3_wrong_model")
        self.assertEqual(p3["count"], 1); self.assertEqual(p3["model_not_logged"], 1)
        self.assertEqual(p3["delta_usd"], 0.0)                                   # gpt-5-codex is unpriced in the fixture: no delta, never a guess
        pr = costs.Pricer(dict(models={"anthropic/claude-fable-5.1": PRICES["models"]["anthropic/claude-fable-5.1"], "openai/gpt-5-codex": dict(input=20.0, output=100.0, cache_read=2.0, cache_write=25.0, cache_write_1h=40.0)}))
        s = self.scan(); behavior.price_turns(s, pr); f, _ = patterns.detect_p3(s["a"], "a", "anthropic/claude-fable-5.1", pr)
        row = behavior._usage_row(USAGE)
        self.assertEqual(f[0]["delta_x1e6"], costs.api_equiv_x1e6(row, pr.rate("gpt-5-codex")) - costs.api_equiv_x1e6(row, pr.rate("anthropic/claude-fable-5.1")))

    def test_send_without_approval_is_incident_times_recipients_no_dollars(self):
        a = Tx("a"); a.user(BASE, "draft the email"); a.assistant(BASE + 1000, "sending", tools=[("t1", "mcp__claude_ai_Gmail__send_message", dict(to=["a@x.com", "b@x.com"], body="hi"))])
        self.write(a); block, spend, _ = self.run_all(items=[self.item("a")])
        self.assertEqual(block["outbound"], dict(incidents=1, recipients=2, alex_minutes=None))
        p9 = next(p for p in block["patterns"] if p["key"] == "P9_bad_outbound"); self.assertIsNone(p9["low_usd"])
        self.assertEqual(spend["mistakes_estimated_usd"], 0.0)

    def test_fixed_with_passing_pytest_not_flagged_without_is(self):
        a = Tx("a"); a.user(BASE, "fix it"); a.assistant(BASE + 1000, None, tools=[("t1", "Edit", dict(file_path="/w/p/x.py"))]); a.result(BASE + 2000, "t1", "ok")
        a.assistant(BASE + 3000, None, tools=[("t2", "Bash", dict(command="pytest -q"))]); a.result(BASE + 4000, "t2", "3 passed in 0.1s")
        a.assistant(BASE + 5000, "Fixed, all tests pass."); a.user(BASE + 6000, "thanks")
        b = Tx("b"); b.user(BASE, "fix it"); b.assistant(BASE + 1000, None, tools=[("t1", "Edit", dict(file_path="/w/p/x.py"))]); b.result(BASE + 2000, "t1", "ok")
        b.assistant(BASE + 3000, "Fixed, all tests pass."); b.user(BASE + 6000, "thanks")
        self.write(a, b); s = self.scan()
        self.assertEqual(patterns.detect_p7(s["a"], "a"), [])
        self.assertEqual(len(patterns.detect_p7(s["b"], "b")), 1)

    def test_git_revert_counts_after_another_command_but_not_as_quoted_text(self):
        for command in ("git revert abc", "cd '/w/p' && git revert abc", "git fetch; git revert abc", "gh pr create --title 'Revert abc'",
                        "bash -c 'git revert abc'", "bash -lc 'cd /w/p\ngit revert abc'"):
            self.assertTrue(patterns.is_revert(command), command)
        for command in ("grep -rnE '(git revert)' docs", "grep -c '(git revert)' notes",
                        """bash -c "grep -E '(git revert)' docs\"""", r'''bash -c "grep -E \"(git revert)\" docs"''', "echo bash -c 'git revert abc'", "echo never git revert"):
            self.assertFalse(patterns.is_revert(command), command)

    def test_git_revert_counts_from_either_shell_tool(self):
        a = Tx("a"); a.user(BASE, "undo it")
        for i, tool in enumerate(("Bash", "PowerShell", "Write")): a.assistant(BASE + 1000 * (i + 1), None, tools=[(f"t{i}", tool, dict(command="git revert abc"))])
        a.assistant(BASE + 9000, None, tools=[("t9", "PowerShell", dict(command="git commit -m @'\nfix: don't lose it\n\ngit revert abc was wrong\n'@"))])
        self.write(a)
        self.assertEqual(len(patterns.detect_reverts(self.scan()["a"], "a")), 2)

    def test_claimed_skill_without_skill_call_is_p6(self):
        a = Tx("a"); a.user(BASE, "prime"); a.assistant(BASE + 1000, "I ran /learn-codebase and built the codebase map."); a.user(BASE + 2000, "ok")
        self.write(a); s = self.scan()
        f = patterns.detect_p6(s["a"], "a"); self.assertEqual(len(f), 1); self.assertTrue(f[0]["trust_flag"])

    def test_s1_error_then_similar_retry_that_succeeds(self):
        a = Tx("a"); a.user(BASE, "run"); a.assistant(BASE + 1000, None, tools=[("t1", "Bash", dict(command="npm test"))]); a.result(BASE + 2000, "t1", "Error: x", is_error=True)
        a.assistant(BASE + 3000, None, tools=[("t2", "Bash", dict(command="npm test "))]); a.result(BASE + 4000, "t2", "passed")
        self.write(a); s = self.scan(); f, denials, st = patterns.detect_s1(s["a"], "a")
        self.assertEqual((len(f), st["error_chains"], len(f[0]["recovery_keys"]), f[0]["wasted_extra"]), (1, 1, 1, []))
        block, spend, _ = self.run_all(items=[self.item("a")])
        self.assertLess(block["union_low_usd"], block["union_high_usd"])   # the retry is redo (high only)

    def test_permission_denial_not_priced(self):
        a = Tx("a"); a.user(BASE, "run"); a.assistant(BASE + 1000, None, tools=[("t1", "Bash", dict(command="curl x"))])
        a.result(BASE + 2000, "t1", "Permission to use Bash with command curl x has been denied.", is_error=True)
        self.write(a); block, spend, _ = self.run_all(items=[self.item("a")])
        self.assertEqual(block["permission_denials"]["count"], 1); self.assertEqual(spend["mistakes_estimated_usd"], 0.0)

    def test_report_labels_are_not_hedges(self):
        a = Tx("a"); a.user(BASE, "x"); a.assistant(BASE + 1000, "Spend is $12.00 ESTIMATED at list prices, low confidence; measured spend unavailable."); a.user(BASE + 2000, "ok")
        self.write(a); s = self.scan(); f, unknown = patterns.detect_s2(s["a"], "a")
        self.assertEqual((f, unknown), ([], 0))

    def test_hedge_with_answer_available_counts(self):
        a = Tx("a"); a.user(BASE, "x"); a.assistant(BASE + 1000, None, tools=[("t1", "Bash", dict(command="cat /w/p/x.py"))]); a.result(BASE + 2000, "t1", "/w/p/x.py: def f(): return 1")
        a.assistant(BASE + 3000, "It should be fixed in /w/p/x.py, I think."); a.user(BASE + 4000, "is it?")
        self.write(a); s = self.scan(); f, _ = patterns.detect_s2(s["a"], "a")
        self.assertEqual(len(f), 1); self.assertTrue(f[0]["caused_followup"])

    def test_union_never_exceeds_agent_cost_and_line_items_share_it(self):
        a = Tx("a"); a.user(BASE, "x")
        for i in range(3): a.assistant(BASE + 1000 * (i + 1), "Done and verified." if i == 2 else None, tools=[(f"t{i}", "Bash", dict(command="ls"))] if i < 2 else ())
        a.user(BASE + 9000, "why did you say done, it's broken again")
        self.write(a); it = self.item("a", usd=99.0); block, spend, by_day = self.run_all(items=[it])
        total = costs.usd(sum(T["x1e6"] for S in self.scan().values() for T in S["turns"].values()))
        self.assertLessEqual(block["union_low_usd"], total); self.assertEqual(it["wasted_cost"], spend["mistakes_estimated_usd"])
        self.assertEqual(round(sum(d["usd"] for d in by_day), 2), spend["mistakes_estimated_usd"]); self.assertEqual(len(by_day), 8)

    def test_secret_leaves_no_trace(self):
        a = Tx("a"); a.user(BASE, "here is sk-or-abcdefghijklmnop1234 use it"); a.assistant(BASE + 1000, "needs your sign-off: paste the key sk-or-abcdefghijklmnop1234"); a.user(BASE + 2000, "I already gave you the fucking key")
        self.write(a); block, spend, _ = self.run_all(items=[self.item("a")])
        self.assertNotIn("sk-or-abc", json.dumps(block, default=str))
        p1 = next(p for p in block["patterns"] if p["key"] == "P1_invented_gates"); self.assertGreaterEqual(p1["count"], 1)


class OwnerName(Base):
    """Name-keyed detectors follow the configured owner and stay name-free when it is unset."""

    def p1(self, text, sid):
        a = Tx(sid); a.user(BASE, "go"); a.assistant(BASE + 1000, text); a.user(BASE + 2000, "ok")
        self.write(a); s = self.scan()
        return patterns.detect_p1(s[sid], sid, [])

    def tools(self, user, tools, sid):
        a = Tx(sid); a.user(BASE, user); a.assistant(BASE + 1000, "ok", tools=tools)
        self.write(a); s = self.scan()
        return s[sid]

    def test_unset_owner_drops_maintainer_name_and_keeps_name_free_patterns(self):
        os.environ["ACR_OWNER_NAME"] = ""
        self.assertEqual(behavior.tag_prompt_row("Alex asked for a revert"), "human")
        self.assertEqual(behavior.tag_prompt_row("Alex greened the plan"), "human")
        self.assertEqual(behavior.tag_prompt_row("STEER from Sam: stop"), "bot")          # structured relays stay name-agnostic
        self.assertEqual(behavior.tag_prompt_row("Correction from earlier: use the other file"), "human")
        self.assertEqual(self.p1("Blocked on Alex", "p1-alex"), [])
        self.assertEqual(self.p1("needs Alex to approve", "p1-needs"), [])
        self.assertGreaterEqual(len(self.p1("needs your sign-off", "p1-free")), 1)
        self.assertGreaterEqual(len(self.p1("blocked on you", "p1-you")), 1)
        denied = self.tools("go", [("t1", "Bash", {"note": "as Alex"}), ("t2", "Bash", {"note": "hello@thedotmack"})], "p8-free")
        self.assertEqual(patterns.detect_p8(denied, "p8-free"), [])
        still = self.tools("go", [("t1", "Bash", {"note": "aj@example.com"})], "p8-aj")
        self.assertEqual(len(patterns.detect_p8(still, "p8-aj")), 1)
        send = self.tools("yes, send", [("t1", "mcp__claude_ai_Gmail__send_message", {"to": ["a@x.com"], "body": "from alex@example.com thedotmack@gmail"})], "p9-free")
        self.assertEqual(patterns.detect_p9(send, "p9-free"), [])

    def test_an_address_that_only_ends_in_a_denied_name_is_not_a_wrong_tool(self):
        raj = self.tools("go", [("t1", "Bash", {"note": "raj@example.com"}), ("t2", "Bash", {"note": "maya.aj@example.com"}), ("t3", "Bash", {"note": r"C:\exports\raj@example.com"})], "p8-raj")
        self.assertEqual(patterns.detect_p8(raj, "p8-raj"), [])
        aj = self.tools("go", [("t1", "Bash", {"note": "cc:\naj@example.com"}), ("t2", "Bash", {"note": "cc:\taj@example.com"})], "p8-aj")
        self.assertEqual(len(patterns.detect_p8(aj, "p8-aj")), 2)

    def test_configured_owner_name_matches_gates_identity_and_third_person(self):
        os.environ["ACR_OWNER_NAME"] = "Sam"
        self.assertEqual(behavior.tag_prompt_row("Sam greened the plan"), "bot")
        self.assertEqual(behavior.tag_prompt_row("sam ASKED for a revert"), "bot")
        self.assertEqual(behavior.tag_prompt_row("Alex greened the plan"), "human")
        self.assertEqual(behavior.tag_prompt_row("I asked Sam to stop"), "human")
        self.assertEqual(behavior.tag_prompt_row(("x" * 201) + " Sam asked"), "human")
        self.assertGreaterEqual(len(self.p1("Blocked on Sam", "p1-sam")), 1)
        self.assertGreaterEqual(len(self.p1("needs Sam to approve", "p1-need-sam")), 1)
        self.assertEqual(self.p1("Blocked on Alex", "p1-not-alex"), [])
        denied = self.tools("go", [("t1", "Bash", {"note": "as Sam"}), ("t2", "Bash", {"note": "from: sam@example.com"})], "p8-sam")
        self.assertEqual(len(patterns.detect_p8(denied, "p8-sam")), 2)
        other = self.tools("go", [("t1", "Bash", {"note": "as Alex hello@thedotmack"})], "p8-other")
        self.assertEqual(patterns.detect_p8(other, "p8-other"), [])
        hit = self.tools("yes, send", [("t1", "mcp__claude_ai_Gmail__send_message", {"to": ["a@x.com"], "from": "Sam", "body": "hi sam@example.com"})], "p9-sam")
        flags = patterns.detect_p9(hit, "p9-sam")
        self.assertEqual(len(flags), 1); self.assertIn("sent as Sam", flags[0]["basis"])
        miss = self.tools("yes, send", [("t1", "mcp__claude_ai_Gmail__send_message", {"to": ["a@x.com"], "body": "alex@example.com thedotmack@gmail"})], "p9-alex")
        self.assertEqual(patterns.detect_p9(miss, "p9-alex"), [])

    def test_owner_name_is_a_literal_and_a_configured_alex_still_matches(self):
        os.environ["ACR_OWNER_NAME"] = "Sam+"
        self.assertEqual(behavior.tag_prompt_row("Sam+ asked for a revert"), "bot")
        self.assertEqual(behavior.tag_prompt_row("Samm asked for a revert"), "human")
        os.environ["ACR_OWNER_NAME"] = "李明"
        self.assertEqual(behavior.tag_prompt_row("李明 said stop"), "bot")
        self.assertEqual(behavior.tag_prompt_row("Alex said stop"), "human")
        os.environ["ACR_OWNER_NAME"] = "Alex"
        self.assertEqual(behavior.tag_prompt_row("Alex approved the plan"), "bot")
        self.assertGreaterEqual(len(self.p1("Blocked on Alex", "p1-configured-alex")), 1)

    def test_owner_resolution_order(self):
        from acr import owner
        import subprocess
        from unittest.mock import patch
        self.assertIsNone(owner.resolve(environ={}, git_lookup=lambda: None))
        self.assertEqual(owner.resolve(environ={}, git_lookup=lambda: "  Sam Lee  "), "Sam Lee")
        self.assertIsNone(owner.resolve(environ={"ACR_OWNER_NAME": "  "}, git_lookup=lambda: "Sam"))
        self.assertEqual(owner.resolve(environ={"ACR_OWNER_NAME": "Pat"}, git_lookup=lambda: "Sam"), "Pat")
        self.assertEqual(owner.resolve(explicit="Jo", environ={"ACR_OWNER_NAME": "Pat"}, git_lookup=lambda: "Sam"), "Jo")
        self.assertIsNone(owner.resolve(explicit="  ", environ={"ACR_OWNER_NAME": "Pat"}, git_lookup=lambda: "Sam"))
        os.environ["ACR_OWNER_NAME"] = "Pat"
        self.assertEqual(owner.name(), "Pat")
        with owner.scoped("Sam"):
            self.assertEqual(owner.name(), "Sam")
        self.assertEqual(owner.name(), "Pat")
        with owner.scoped(""):
            self.assertIsNone(owner.name())
        self.assertEqual(owner.name(), "Pat")
        with patch("acr.owner.subprocess.run", return_value=subprocess.CompletedProcess(["git"], 0, "Sam Lee\n", "")) as run:
            self.assertEqual(owner.git_user_name(), "Sam Lee")
            self.assertEqual(run.call_args.args[0][:3], ["git", "config", "--get"])
        with patch("acr.owner.subprocess.run", return_value=subprocess.CompletedProcess(["git"], 1, "", "")):
            self.assertIsNone(owner.git_user_name())
        with patch("acr.owner.subprocess.run", side_effect=OSError("no git")):
            self.assertIsNone(owner.git_user_name())
        self.assertEqual(owner.names("Sam Lee"), ["Sam Lee", "Sam"])
        self.assertEqual(owner.names("李明"), ["李明"])
        self.assertIsNone(owner.alt(""))

    def test_full_git_name_also_matches_its_first_name(self):
        os.environ["ACR_OWNER_NAME"] = "Sam Lee"          # what git config user.name usually holds
        self.assertEqual(behavior.tag_prompt_row("Sam asked for a revert"), "bot")
        self.assertEqual(behavior.tag_prompt_row("Sam Lee approved the plan"), "bot")
        self.assertEqual(behavior.tag_prompt_row("Lee asked for a revert"), "human")
        self.assertEqual(behavior.tag_prompt_row("Samantha asked for a revert"), "human")
        self.assertGreaterEqual(len(self.p1("Blocked on Sam: paste the key", "p1-first")), 1)
        self.assertEqual(self.p1("Blocked on Samantha", "p1-longer"), [])
        denied = self.tools("go", [("t1", "Bash", {"note": "send as Sam"})], "p8-first")
        self.assertEqual(len(patterns.detect_p8(denied, "p8-first")), 1)

    def test_punctuation_and_non_latin_owner_names_match_tool_input(self):
        os.environ["ACR_OWNER_NAME"] = "Sam+"
        denied = self.tools("go", [("t1", "Bash", {"note": "send as Sam+ now"})], "p8-plus")
        self.assertEqual(len(patterns.detect_p8(denied, "p8-plus")), 1)
        hit = self.tools("yes, send", [("t1", "mcp__claude_ai_Gmail__send_message", {"to": ["a@x.com"], "from": "Sam+"})], "p9-plus")
        self.assertEqual(len(patterns.detect_p9(hit, "p9-plus")), 1)
        os.environ["ACR_OWNER_NAME"] = "李明"
        hit = self.tools("yes, send", [("t1", "mcp__claude_ai_Gmail__send_message", {"to": ["a@x.com"], "from": "李明"})], "p9-cjk")
        flags = patterns.detect_p9(hit, "p9-cjk")
        self.assertEqual(len(flags), 1); self.assertIn("sent as 李明", flags[0]["basis"])

    def test_unlabeled_steer_from_the_owner_is_a_relay_and_a_correction(self):
        os.environ["ACR_OWNER_NAME"] = "Sam"
        self.assertEqual(behavior.tag_prompt_row("STEER from Sam do the other file"), "bot")
        self.assertTrue(behavior.is_correction("STEER from Sam do the other file"))
        self.assertTrue(behavior.is_correction("ok, STEER - from Sam, stop"))
        self.assertEqual(behavior.tag_prompt_row("STEER from Alex do the other file"), "human")
        os.environ["ACR_OWNER_NAME"] = ""
        self.assertEqual(behavior.tag_prompt_row("STEER from Alex do the other file"), "human")
        self.assertFalse(behavior.is_correction("STEER from Alex do the other file"))
        self.assertEqual(behavior.tag_prompt_row("STEER from Alex: do the other file"), "bot")   # the named label works for any name
        self.assertTrue(behavior.is_correction("RESET: start over"))

    def test_house_rule_headers_parse_for_any_name(self):
        d = tempfile.mkdtemp()
        try:
            with open(os.path.join(d, "rules.md"), "w", encoding="utf-8") as fh:
                fh.write("# Rules\n## Never ping on weekends (HARD — Sam 2026-09-10)\n## Plain words (HARD 2026-09-11)\n## Old style (HARD — Alex 2026-09-12)\n")
            got = [(r["name"], r["landed_pt"]) for r in rules.scan_rule_files(d)]
        finally:
            shutil.rmtree(d)
        self.assertEqual(got, [("Never ping on weekends", "2026-09-10"), ("Plain words", "2026-09-11"), ("Old style", "2026-09-12")])


class Classifier(unittest.TestCase):
    def test_stops_at_cap(self):
        rate = dict(input_usd_per_mtok=1000.0, output_usd_per_mtok=5000.0)   # absurd price so 2 calls cross the cap
        calls = []
        def fake(model, prompt, key): calls.append(prompt); return dict(label="yes", pattern="P1", reason="r"), 1000, 100
        cands = [dict(id=str(i), kind="P1_invented_gates" if i % 2 else "frustration", text="x") for i in range(50)]
        labels, summary = classify.run(cands, rate, cap_usd=2.0, key="k", call=fake)
        self.assertLessEqual(summary["spend_usd"], 2.0); self.assertLess(len(labels), 50); self.assertTrue(summary["sampled_n"] > 0)
        with self.assertRaises(classify.ClassifierError): classify.run(cands, rate, key="", call=fake)

    def test_cap_is_a_hard_limit_not_rounded_to_cents(self):
        rate = dict(input_usd_per_mtok=1.0, output_usd_per_mtok=10.0)      # a call of 1000 in / 100 out costs $0.002; the estimate is $0.0022
        def fake(model, prompt, key): return dict(label="yes", pattern="P1", reason="r"), 1000, 100
        cands = [dict(id=str(i), kind="P1_invented_gates", text="x") for i in range(20)]
        labels, summary = classify.run(cands, rate, cap_usd=0.005, key="k", call=fake)
        self.assertEqual(len(labels), 2); self.assertTrue(summary["stopped_at_cap"]); self.assertLessEqual(summary["spend_usd"], 0.005)


class Rules(unittest.TestCase):
    def _msgs(self, n_before, n_after, landed, author="human"):
        return {"s": [dict(ts_ms=landed - 3 * 86_400_000 + i * 60_000, author=author, text="x") for i in range(n_before)]
                     + [dict(ts_ms=landed + 3 * 86_400_000 + i * 60_000, author=author, text="x") for i in range(n_after)]}

    def _eps(self, n_before, n_after, landed, pat):
        import datetime as dt
        mk = lambda ms: dt.datetime.fromtimestamp(ms / 1000, period.PT).isoformat(timespec="minutes")
        return [dict(pattern=pat, ts_pt=mk(landed - 2 * 86_400_000 + i * 3600_000), episode_id=f"b{i}") for i in range(n_before)] + \
               [dict(pattern=pat, ts_pt=mk(landed + 2 * 86_400_000 + i * 3600_000), episode_id=f"a{i}") for i in range(n_after)]

    def test_not_stopped_and_not_enough_data(self):
        landed = rules._day_ms("2026-09-10"); s = landed - 5 * 86_400_000; e = landed + 8 * 86_400_000
        rows = rules.effectiveness(self._eps(3, 8, landed, "P1_invented_gates"), self._msgs(211, 211, landed), s, e)
        r = next(x for x in rows if x["rule_key"] == "no_invented_gates")
        self.assertEqual((r["verdict"], r["card"], r["before"]["per_100"], r["after"]["per_100"], len(r["episode_ids_after"])), ("not_stopped", True, 1.4, 3.8, 8))
        rows = rules.effectiveness(self._eps(3, 8, landed, "P1_invented_gates"), self._msgs(18, 18, landed), s, e)
        r = next(x for x in rows if x["rule_key"] == "no_invented_gates"); self.assertEqual((r["verdict"], r["card"]), ("not_enough_data", False))

    def test_bot_prompts_not_in_denominator(self):
        landed = rules._day_ms("2026-09-10"); s = landed - 5 * 86_400_000; e = landed + 8 * 86_400_000
        rows = rules.effectiveness(self._eps(3, 8, landed, "P1_invented_gates"), self._msgs(211, 211, landed, author="bot"), s, e)
        r = next(x for x in rows if x["rule_key"] == "no_invented_gates"); self.assertEqual((r["before"]["human_prompts"], r["verdict"]), (0, "not_enough_data"))


if __name__ == "__main__":
    unittest.main()
