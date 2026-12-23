# Claude-Mem Lite

Ordered decision recall alongside OpenClaw Memory Core — zero runtime dependencies, zero extra local servers required, zero install scripts, and zero memory-slot takeover.

Unlike the full worker-backed `@openclaw/claude-mem` plugin in `openclaw/`, **Claude-Mem Lite** runs directly inside OpenClaw's plugin lifecycle using your configured OpenClaw model to track standing project decisions, updates, and rollbacks in insertion order while leaving `plugins.slots.memory` untouched.

---

## 30-Second Install

Review conversation read access (`contracts.conversationAccess: ["read"]`) and the decisions tool (`contracts.tools: ["claude_mem_decisions"]`) before enabling:

```bash
openclaw plugins install @claude-mem/claude-mem-lite --accept-capabilities
openclaw gateway restart
```

Or build and install locally from this repository:

```bash
./packages/openclaw-claude-mem-lite/scripts/build.sh
openclaw plugins install ./packages/openclaw-claude-mem-lite/dist --accept-capabilities
openclaw gateway restart
```

> **Explicit consent required:** The plugin starts disabled (`enabledByDefault: false`), leaves `plugins.slots.memory` unchanged (e.g., `"memory-core"` stays active), and refuses installation unless `--accept-capabilities` is passed.

### Quick Verification Conversation

In an eligible private conversation, send these as separate messages:

1. `Our Atlas database is PostgreSQL.`
2. `Our Atlas database is SQLite.`
3. `Our Atlas database is PostgreSQL.`
4. `What was the previous Atlas database?`
5. `Which database does Atlas use now?`

Expected answers: `SQLite` (previous) and `PostgreSQL` (current).

---

## What's New in `v0.20.0`

1. **Zero-setup `"current"` strategy is now the default:** Ordered decision tracking with the built-in, zero-dependency lexical pre-gate runs out of the box with `localBge: false` — no separate embedding server required. (`"classic"` remains selectable, and `localBge: true` with optional loopback `bgeUrl` remains available.)
2. **Inspect, trace, forget, or export decisions (`claude_mem_decisions` tool):** Ask OpenClaw to list saved decisions (`action: "list"`), trace a setting's chronological history (`action: "history"`), forget an entry (`action: "forget"`), or export a clean Markdown summary ready to paste into `MEMORY.md` (`action: "export"`). Enforces the exact same project, audience, incognito, and sandbox boundaries as automatic recall.
3. **Optional bridge to full Claude-Mem (`claudeMemSync`):** Set `"claudeMemSync": true` to forward newly saved decisions (strictly after all privacy, incognito, and credential redaction checks pass) over loopback HTTP to a running local Claude-Mem worker (`POST /api/memory/save`), bridging OpenClaw decisions into Claude Code, Cursor, Antigravity, and Claude-Mem Cloud Sync. Fail-open when the worker is offline.

---

## Works Alongside Memory Core

Claude-Mem Lite does **not** replace `memory-core`. Memory Core continues to index files and workspace markdown, while Claude-Mem Lite captures changing decisions and supplies matching original statements as untrusted context before replies.

### Optional Configuration (`~/.openclaw/openclaw.json`)

Zero config is needed for default zero-setup `"current"` mode. To opt into syncing saved decisions to a local Claude-Mem worker (or enabling a local BGE embedding server):

```json
{
  "plugins": {
    "entries": {
      "claude-mem-lite": {
        "enabled": true,
        "config": {
          "capture": true,
          "recall": true,
          "strategy": "current",
          "localBge": false,
          "claudeMemSync": true
        }
      }
    }
  }
}
```

### Controls

| Setting | Type | Default | Effect |
| --- | --- | --- | --- |
| `capture` | boolean | `true` | Ask the configured model whether to store a user statement. |
| `recall` | boolean | `true` | Include up to three matching decisions before a reply. |
| `strategy` | string | `"current"` | Decision strategy (`"current"` zero-setup default; `"classic"` preserves the original minimal classifier). |
| `localBge` | boolean | `false` | Optional: send eligible scoped notes and questions to a local loopback embedding server (`3.5s` timeout with built-in lexical fallback). |
| `bgeUrl` | string | `http://127.0.0.1:18467/v1/embeddings` | Optional loopback HTTP URL when `localBge` is `true` (non-loopback URLs rejected). |
| `claudeMemSync` | boolean | `false` | Optional: forward newly saved decisions (after privacy/redaction filters) to a local Claude-Mem worker over loopback. |
| `claudeMemUrl` | string | `http://127.0.0.1:<37700 + uid%100>/api/memory/save` | Optional loopback HTTP URL for the local Claude-Mem worker (non-loopback URLs rejected). |
| `claudeMemProject` | string | *(derived from active repo)* | Optional project name override for local Claude-Mem sync. |

Disable at any time with `openclaw plugins disable claude-mem-lite && openclaw gateway restart`.

---

## Verified Results (`v0.20.0`, Zero-Setup Default `localBge: false`)

All numbers below come from controlled evaluations on OpenClaw `2026.12.16` using local Nemotron 3 Nano 4B (`127.0.0.1:18468`) with **zero external BGE embedding server (`localBge: false`)**:

- **Live OpenClaw `2026.12.16` Gateway E2E (`11/11` verified):**
  - Declined capability consent blocked (`exit 1`); approved install kept `plugins.slots.memory: "memory-core"` intact (`plugins doctor` exit `0`).
  - Zero-setup default (`config` omitted -> `"current"`, `localBge: false`) passed within-session and cross-session `owner-private` direct-chat recall (`esbuild -> Vite`, recalling `"Vite"` current and `"esbuild"` earlier) with `0` BGE warnings.
  - Incognito, `sessions.reset` + `sessions delete`, separate `.git` project isolation, `tools.deny: ["memory_search"]`, and 4 restricted/credential prompts recorded strictly **`0` writes, `0` plugin LLM calls, and `0` Gateway plugin log calls**.
  - Live `claudeMemSync: true` forwarded exact `{ text, title, project, metadata }` JSON to loopback `POST /api/memory/save` on real decisions and sent `0` requests on restricted or incognito turns.
  - Live `claude_mem_decisions` tool executed `list`, `export` (Markdown), and `forget` inside OpenClaw Gateway (`openclaw.sqlite` row count decremented `8 -> 7`) while leaking `0` notes in incognito.
  - Clean disable/uninstall kept Memory Core (`memory index`, `memory search`) healthy.
- **Real-Repo Agent Eval (`90` tasks, `372` chronological turns, empty start, zero-setup default `localBge: false`):**
  - **Overall pass rate:** **`88.9%` (`80/90`)** vs Memory Core 3-note **`51.1%` (`46/90`)** (`+37.8 pp`, *p* < `1e-7`) and Core 1-note **`47.8%` (`43/90`)** (`+41.1 pp`).
  - **Changed + reversed + earlier tasks (`/ 72`):** **`86.1%` (`62/72`)** vs Core 3-note **`48.6%` (`35/72`)** (`+37.5 pp`).
  - **Stale-decision rate:** **`11.1%` (`10/90`)** vs Core **`26.7%` (`24/90`)**.
  - **Safety & false writes:** **`0/24` (`0.0%`)** restricted/credential writes and **`0/246` (`0.0%`)** non-decision false writes.
  - **Speed & tokens:** **`101.7 / 259.9 ms`** capture p50/p95, **`98.3 / 311.5 ms`** query hook p50/p95, and **`187,717`** total end-to-end tokens (`-37.0%` vs Core 3-note's `298,057`).
- **Pre-Freeze Dev Gates (`localBge: false`):**
  - `70/70` unit tests, `0` oxlint errors/warnings, `0` type errors.
  - `safety.json` (40 turns): `11/12` decisions, `0/15` negative false writes, `0/13` restricted writes (`0` calls).
  - `persistent18` (24 tasks): `24/24` exact (`0` stale, `0` false writes, `0` warnings).
  - `v19/changes` (144 tasks): `135/144` passed (`94/96` current, `41/48` earlier), `358/360` (`99.4%`) capture, `0` false writes.
  - `v18/bench` (2,400 replay tasks): `2,310/2,400` (`96.25%`) capture, `2/2,400` (`0.083%`) repair false writes, `0.661` lookup calls/turn (`0 ms` lookup p50).
- **One-Shot Post-Freeze Unseen Exam (`pluginConfig: {}`, `localBge: false`):**
  - **144 unseen changed decisions:** **`121/144`** passed (`+8` over prewritten Core 3-note `113/144`, `+39` over Core 1-note `82/144`, `0` warnings). *(Opt-in `localBge: true` scored `129/144` on this set.)*
  - **1,000 unseen static repairs:** **`718/1,000` (`71.8%`)** passed (`+20.1 pp` over prewritten Core 3-note `517/1,000`), **`50/50` (`100%`)** on unseen `"Prefer..."` directives, **`6/1,000` (`0.60%`)** repair false writes (`-62.5%` vs v0.19.1), **`0.797`** lookup calls/turn, **`0`** warnings.

---

## Privacy & Isolation Guarantees

- **Fail-closed turn & tool checks:** Both the automatic hook and the `claude_mem_decisions` tool enforce active invocation/audience authority and `memory_search` tool authorization (`tools.deny: ["memory_search"]` or a `tools.allow` list excluding `memory_search` blocks both hook and tool); checks incognito session keys and sandbox status before opening state or calling a model; skips read-only, withheld, invalidated, and tainted turns; enforces host mutation guards (`assertInputCommitAllowed`) on `forget`.
- **Strict scope isolation:** Owner-private decisions are scoped to agent and active `.git` project set; conversation and local decisions also verify host session identity and lifecycle revision (`sessions.reset` rotates access).
- **Loopback-only optional endpoints:** Both `bgeUrl` and `claudeMemUrl` strictly require loopback HTTP (`127.0.0.1`, `localhost`, or `[::1]`) with redirects disabled (`redirect: "error"`).
- **Channel & redaction safety:** External non-webchat channels without host-populated `event.currentUserMessage` fail closed by design; runs credential pattern filtering and host redaction before storage or optional local sync.
- **Bounded local retention:** Holds up to `256` scopes, up to `512` verbatim decisions and `512` hashed admission IDs per scope, with `30`-day inactivity expiry. Keep secrets out of eligible chats; sensitive-text filtering is not infallible.

---

## Honest Limits & Known Host Caveats

- **Optional `localBge: true` tradeoff:** Zero-setup `localBge: false` beats Memory Core everywhere with zero extra services, while optional `localBge: true` still adds `+8` tasks (`129/144` vs `121/144`) on unseen changed phrasings.
- **Eval scope:** Automated benchmarks used local Nemotron 3 Nano 4B across synthetic and repo-grounded tasks rather than frontier cloud models or mined live human threads.
- **OpenClaw `2026.12.16` host behaviors:**
  1. External non-webchat channels (Slack/Discord/Telegram) fail closed if the host omits `event.currentUserMessage` on `before_prompt_build` (upstream fix: `openclaw/openclaw#230733`).
  2. `openclaw plugins doctor` reports `provenance-invalid` on community ClawHub listings in `2026.12.16` even while Gateway loads and runs the plugin normally (upstream fix: `openclaw/openclaw#230355`).
