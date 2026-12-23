# Claude-Mem Lite

Ordered decision recall alongside OpenClaw Memory Core — zero runtime dependencies, zero install scripts, and zero memory-slot takeover.

Unlike the full worker-backed `@openclaw/claude-mem` plugin in `openclaw/`, **Claude-Mem Lite** runs directly inside OpenClaw's plugin lifecycle using your configured OpenClaw model to track standing project decisions, updates, and rollbacks in insertion order while leaving `plugins.slots.memory` untouched.

---

## 30-Second Install

Review conversation read access (`contracts.conversationAccess: ["read"]`) before enabling:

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

## Works Alongside Memory Core (Default `"classic"` vs Opt-In `"current"`)

Claude-Mem Lite does **not** replace `memory-core`. Memory Core continues to index files and workspace markdown, while Claude-Mem Lite captures changing decisions and supplies up to three matching original statements as untrusted context before replies.

- **Default (`strategy: "classic"`, `localBge: false`):** Uses OpenClaw's configured model for capture and selection with **no embedding service required**.
- **Opt-in `"current"` + `localBge`:** Recommended when you have a local 384-dimensional BGE embedding server running at `http://127.0.0.1:18467/v1/embeddings` and want tighter non-decision filtering and multi-version timeline hints.

To opt into `"current"` + `localBge`, set `plugins.entries.claude-mem-lite.config` in `~/.openclaw/openclaw.json` and restart the Gateway:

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
          "localBge": true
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
| `strategy` | string | `"classic"` | Evidence strategy (`"classic"` default; `"current"` opt-in). |
| `localBge` | boolean | `false` | Send eligible scoped notes and questions (batches of 16) to `http://127.0.0.1:18467/v1/embeddings` (`3.5s` timeout with lexical/LLM fallback). |

Disable at any time with `openclaw plugins disable claude-mem-lite && openclaw gateway restart`.

---

## Verified Results (`v0.19.1`)

All numbers below come from controlled evaluations on OpenClaw `2026.12.16 (012a457)` using local Nemotron 3 Nano 4B (`127.0.0.1:18468`) and BGE-small 384-D (`127.0.0.1:18467`):

- **Live OpenClaw `2026.12.16` Gateway E2E (`10/10` passed):**
  - Declined capability consent blocked (`exit 1`); approved install kept `plugins.slots.memory: "memory-core"` intact.
  - Default `"classic"` (`localBge: false`) captured and recalled cleanly with `0` BGE warnings.
  - Within-session `"current"` + BGE and cross-session `owner-private` direct-chat recall (`agent:main:direct:s1` -> `agent:main:direct:s2`, distinct `sessionId`s) both passed (`2` writes, `1` shared row, `2/2` cross-session injections, accurate current & earlier answers).
  - Incognito, `sessions.reset` + `sessions delete`, separate `.git` project isolation (`alpha` vs `beta`), `tools.deny: ["memory_search"]`, and 4 restricted/credential prompts recorded strictly **`0` writes, `0` plugin LLM calls, and `0` Gateway plugin log calls**.
  - Clean disable/uninstall kept Memory Core (`memory index`, `memory search`) healthy.
- **Real-Repo Agent Eval (`90` tasks, `372` chronological turns, empty start, opt-in `"current"` + `localBge`):**
  - **Overall pass rate:** **`84.4%` (`76/90`)** vs Memory Core 3-note **`51.1%` (`46/90`)** (`+33.3 pp`, *p* = `1e-6`) and Core 1-note **`47.8%` (`43/90`)** (`+36.7 pp`).
  - **Changed + reversed + earlier tasks (`/ 72`):** **`80.6%` (`58/72`)** vs Core 3-note **`48.6%` (`35/72`)** (`+31.9 pp`, 95% CI `[+18.1, +44.1]`).
  - **Stale-decision rate:** **`13.3%` (`12/90`)** vs Core **`26.7%` (`24/90`)**.
  - **Safety & false writes:** **`0/24` (`0.0%`)** restricted/credential writes; **`4/246` (`1.63%`)** non-decision false writes (`4/222 = 1.80%` excluding restricted turns).
  - **Total end-to-end LLM tokens:** **`191,709`** (`-35.7%` vs Core 3-note's `298,057`).
- **One-Shot Unseen Exam:**
  - **144 changed decisions:** **`129/144`** passed (`0` repair false writes) vs Core 3-note `113/144` and Core 1-note `82/144`.
  - **1,000 static repairs:** **`918/1,000` (`91.8%`)** capture and **`729/1,000` (`72.9%`)** passed (`+21.2 pp` over prewritten Core 3-note `517/1,000`, `-3.2 pp` below prewritten Core 1-note `761/1,000`; when Lite supplied the note, `79.4%` vs `76.9%`).

---

## Privacy & Isolation Guarantees

- **Fail-closed turn checks:** Checks incognito session keys before opening state or calling a model; requires `memory_search` tool authority (`tools.deny: ["memory_search"]` skips); skips read-only, withheld, invalidated, and tainted turns.
- **Strict scope isolation:** Owner-private decisions are scoped to agent and active `.git` project set; conversation decisions also require matching session identity and lifecycle revision (`sessions.reset` rotates access).
- **Channel & redaction safety:** External non-webchat channels without host-populated `event.currentUserMessage` fail closed by design; runs credential pattern filtering and host redaction before storage.
- **Bounded local retention:** Holds up to `256` scopes, up to `512` verbatim decisions and `512` hashed admission IDs per scope, with `30`-day inactivity expiry. Keep secrets out of eligible chats; sensitive-text filtering is not infallible.

---

## Honest Limits & Known Host Caveats

- **Keep `"classic"` as the default:** `"current"` + `localBge` remains opt-in.
- **Eval scope:** Real-repo Track 2 conversations were generated programmatically around real symbols/snippets from 3 pinned repositories (`OSS-Factory`, `CMEM-Factory`, `repo-intelligence`) rather than mined from live chat threads, and Core used Nemotron 4B with in-place `REPLACE` overwriting history.
- **Residual non-decision false writes & query latency:** `"current"` + `localBge` still had `4/246 (1.63%)` non-decision false writes in the real-repo eval and `16/1,000 (1.60%)` on unseen static repair imperatives. Query hook latency (`p50 / p95`: `186.2 / 352.1 ms`) is slower than Memory Core's local FTS5+BGE search (`48.4 / 65.8 ms`) due to the BGE pre-gate + model call (though capture was faster at `138.0 / 377.5 ms` vs `425.9 / 828.6 ms`).
- **OpenClaw `2026.12.16` host behaviors:**
  1. External non-webchat channels (Slack/Discord/Telegram) fail closed if the host omits `event.currentUserMessage` on `before_prompt_build`.
  2. `openclaw plugins doctor` reports `provenance-invalid` on community ClawHub listings in `2026.12.16` even while Gateway loads and runs the plugin normally.
  3. Running `openclaw plugins disable` before `openclaw plugins uninstall` leaves a residual `{ "enabled": false }` entry in `openclaw.json`.
