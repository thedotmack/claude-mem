# Google Antigravity Partner Marketplace Submission Package (`cmem`)

- **Partner Intake Form:** `https://forms.gle/2EX5RFYPoJe1UgxR9`
- **Target Partner Catalog:** `antigravity-plugins-partners`
- **Plugin Bundle Path:** `packages/antigravity-plugin/`
- **Strict CLI Validation:** `agy plugin validate --strict --json packages/antigravity-plugin` -> Exit `0`, `findings: []` (`0` errors, `0` warnings)

---

## 1. Marketplace Listing & Manifest Metadata (`packages/antigravity-plugin/plugin.json`)

| Field | Value |
| :--- | :--- |
| **`$schema`** | `https://antigravity.google/schemas/v1/plugin.json` |
| **`name`** | `cmem` |
| **`displayName`** | `CMEM — Persistent Agent Memory` |
| **`version`** | `17.19.0` |
| **`description`** | `Automatic cross-session and cross-agent memory by CMEM / Claude-Mem across Antigravity, Claude Code, Codex, and Cursor.` |
| **`logo`** | `assets/logo.svg` *(1:1 square vector SVG, `viewBox="0 0 128 128"`)* |
| **`author.name`** | `CMEM.AI` |
| **`author.url`** | `https://cmem.ai` |
| **`homepage`** | `https://docs.claude-mem.ai/antigravity-cli/setup` |
| **`repository`** | `https://github.com/thedotmack/claude-mem` |

### Suggested Prompts (`suggestedPrompts`, 3/3)

1. `What did we decide about this project in previous sessions?`
2. `Remember our preferred test runner and deployment workflow for this repo`
3. `Search our cross-agent memory for recent architecture decisions in this workspace`

### Naming Compliance Note

Per Antigravity's pre-publish checklist, both `name` (`cmem`) and `displayName` (`CMEM — Persistent Agent Memory`) represent the CMEM service directly and do **not** lead with `"Antigravity"`, `"Gemini"`, `"Claude"`, or `"Cursor"`.

---

## 2. Bundle Components & Portability Checklist

| Component | Count | Files / Details |
| :--- | :---: | :--- |
| **Hooks** | 1 | `hooks.json` (`SessionStart`, `PreInvocation`, `PostToolUse`, `PostInvocation`, `Stop`) using portable `node ./scripts/hook-runner.cjs antigravity <event>` |
| **MCP Servers** | 1 | `mcp_config.json` (`cmem` via `node ${PLUGIN_ROOT}/scripts/mcp-server.cjs`, `CLAUDE_MEM_PLATFORM_SOURCE: "antigravity"`, eager core tools `search`, `timeline`, `get_observations`, `save_memory`) |
| **Rules** | 1 | `rules/AGENTS.md` (always-on progressive disclosure & secret-safety rule) |
| **Skills** | 3 | `skills/mem-search/SKILL.md`, `skills/remember/SKILL.md`, `skills/memory-review/SKILL.md` |
| **Agents** | 1 | `agents/memory-researcher.md` (read-only cross-session / cross-harness archaeology subagent) |
| **Sidecars** | 1 | `sidecars/worker/sidecar.json` + `sidecars/worker/run-worker.cjs` |
| **Themes** | 0 | — |

### Pre-Publish Portability Guarantees
- **Zero hardcoded user or runtime paths:** Verified clean across `plugin.json`, `hooks.json`, `mcp_config.json`, and `sidecars/worker/sidecar.json` (zero `/Users/`, `C:\`, `.bun`, `.aic-node`).
- **Zero `PLUGIN_ROOT` / `PLUGIN_DATA` env duplication** in `mcp_config.json` (`worker-bootstrap.cjs` reads Antigravity's native `PLUGIN_DATA` directly).
- **Pure Node 18+ stdlib runtime in `packages/antigravity-plugin/scripts/`:** `hook-runner.cjs`, `mcp-server.cjs`, `mcp-app-ui.cjs`, `worker-bootstrap.cjs`, and `sidecars/worker/run-worker.cjs` require zero npm dependencies at startup.

---

## 3. Hybrid Runtime Architecture (Local-First + Opt-In Cloud Sync)

CMEM runs in a **Hybrid Runtime** designed for zero-friction Marketplace installation on day one:

1. **Local-First Mode (Default):**
   - `hook-runner.cjs` and `mcp-server.cjs` automatically discover an already-running local CMEM / Claude-Mem worker (`127.0.0.1:37701`) or bootstrap local worker runtime assets into `${PLUGIN_DATA}` (`worker-bootstrap.cjs`).
   - If the local worker is temporarily offline or not yet bootstrapped, hooks fail open (`exit 0`, strict protojson `{}` / `{"decision":""}`) and spool redacted events atomically to `${PLUGIN_DATA}/spool` for automatic replay once healthy.
2. **Opt-In Cloud Sync / Cloud-Only Mode:**
   - Configuring `CMEM_API_KEY` (or running `npx claude-mem login`) enables Cloud Sync (`https://sync.cmem.ai`) via `/v1/*` endpoints so observations and decisions synchronize seamlessly across Antigravity, Claude Code, Codex, Cursor, and OpenCode.
   - Setting `CMEM_CLOUD_ONLY=1` operates entirely against `/v1/*` without spawning or touching a local worker.

---

## 4. Minimal Zero-Permission Sidecar (`sidecars/worker/sidecar.json`)

```json
{
  "display_name": "CMEM Memory Worker",
  "description": "Runs the local CMEM memory capture worker and SQLite/vector index in the background.",
  "command": "node",
  "args": ["./run-worker.cjs"],
  "restart_policy": "on-failure",
  "env": {
    "CLAUDE_MEM_SUPERVISED_BY": "antigravity-sidecar"
  }
}
```

- **Immediate Activation (No Blocking Modal):** Intentionally omits `agent_permissions` and `arguments` so Antigravity App users can enable `cmem` immediately upon installation.
- **Singleton Coexistence:** `run-worker.cjs` inspects `~/.claude-mem/worker.pid`, `worker-heartbeat.json`, and `GET /api/health` before acquiring `antigravity-sidecar.lock`. If another harness (Claude Code, Codex, Cursor, or `agy` CLI) already started the shared worker, the sidecar attaches in health-monitor mode and **never** terminates an externally owned worker on shutdown.

---

## 5. Native Antigravity MCP App UI (`aux_pane` + `global`)

When the host advertises `com.google.antigravity/ui` during MCP `initialize` (`capabilities.extensions['com.google.antigravity/ui']` or `capabilities.experimental['com.google.antigravity/ui']`), `mcp-server.cjs` exposes:

| Surface | Entrypoint | Tool / Resource | Capabilities |
| :--- | :--- | :--- | :--- |
| **Live Memory Panel** | `aux_pane` (`CMEM Co-Pilot`) | `memory_panel` -> `ui://cmem/panel.html` | Workspace filter, worker/cloud health badge, recalled/recent observations, active-file warnings, **Inspect**, **+ Add to Chat** (`ui/update-model-context`), clickable file chips, **+ Teach** (`save_memory`), **Forget** (`cmem_ui_forget_observation` with Cloud Sync replica guard), and `124,000` GitHub repository link (`ui/open-link`). |
| **Full-Page Memory Hub** | `global` (`CMEM Memory Hub`) | `memory_hub` -> `ui://cmem/hub.html` | Action-first **Briefing** home (Cross-Agent Continuity hero, one-click **Project Switcher**, **Pick up where you left off** session resume, **Decisions & preferences**, one-click **Project Rule Builder** exporting `AGENTS.md` / `.antigravity/rules/`, 30-second **Quick Setup / First-Run** onboarding), cross-harness search (`all`, `antigravity-cli`, `claude`, `codex`, `cursor`), visual chronological timeline (`cmem_ui_hub_search`), Work State & TeamBrain tabs, worker/sync health & stats, and `124,000` GitHub repository link. |

- **Strict Sandbox & RPC Isolation:** Both HTML bundles (`text/html;profile=mcp-app`) contain zero external CDN links, zero `fetch("http://127.0.0.1...")` / `http://localhost`, zero `XMLHttpRequest`, zero `WebSocket`, and zero `EventSource`. All data flows exclusively through MCP App `postMessage` JSON-RPC (`ui/initialize`, `tools/call`, `ui/update-model-context`, `com.google.antigravity/toggle-aux-pane`).
- **Zero CLI Leakage:** Non-UI clients (including `agy` CLI) see only the 4 standard tools (`search`, `timeline`, `get_observations`, `save_memory`), zero `_meta` fields, `resources/list -> []`, and explicit error rejection on `resources/read` for `ui://cmem/*` or `tools/call` for `cmem_ui_*`.

---

## 6. Privacy, Security & Safety Controls

- **Default Secret Redaction (`CLAUDE_MEM_REDACT_ENABLED=true`):** API keys, JWTs, PEM private keys, Bearer tokens, and URL credentials are stripped prior to disk spooling or HTTP transport.
- **`<private>` Tag Enforcement:** Content inside `<private>...</private>` is stripped before persistence or Cloud Sync; `<private>`-only user prompts are dropped cleanly without empty rows.
- **8KB Payload Bound & UI-Noise Filtering:** Tool inputs/responses are bounded head/tail (`<elided reason="oversize" />`), and UI orchestration tools (`update_focus`, `update_steps`, `ask_question`, `list_plugin_accounts`, read-only `manage_task`) are filtered automatically.

---

## 7. Empirical Benchmark Evidence (`docs/benchmarks/antigravity-report.md`)

Full reproducible benchmark suite (`benchmarks/antigravity/`) evaluating **Arm A (`baseline`)**, **Arm B (`mcp-only`)**, **Arm C (`native-plugin`)**, and **Arm D (`cloud-sync-relay`: Claude Code -> Codex -> Antigravity)**:

### Live Empirical Results (`bench-live-2026-12-22T21-07-00-877Z`, `darwin/arm64`)
- **CLIs Tested:** `agy 1.6.2`, `claude 2.1.355 (Claude Code)`, `codex-cli 0.179.0` (2 tasks × 1 seed per suite, 2000 paired bootstrap resamples, strict isolated `HOME` / `CLAUDE_MEM_DATA_DIR` / ephemeral worker port).
- **Suite 1 (Multi-Session Single-Repo Continual Improvement):**
  - **Arm C (`native-plugin`)** achieved **100.0%** pass rate in **79.07s** mean wall-clock (**11.9% faster** than Arm A's `89.78s`), **15.0** exploratory tool calls (**6.3% reduction** vs Arm A's `16.0`), **70.4%** prefix cache hit rate (vs `68.6%` Arm A), and **0** safety leaks.
  - Arm A: `100.0%` pass, `75,312` tokens, `89.78s`, `19.0 (16.0)` tools. Arm B: `100.0%` pass, `79,665` tokens, `84.07s`, `28.5 (16.0)` tools. Arm D: `100.0%` pass, `85,207` tokens, `83.89s`, `23.0 (14.0)` tools.
- **Suite 2 (Cross-Harness Relay: Claude Code -> Codex -> Antigravity):**
  - **Arm D (`cloud-sync-relay`)** achieved **100.0%** pass rate in **90.40s** mean wall-clock (**39.9% faster** than Arm A's `150.53s`), **10.0** exploratory tool calls (**55.6% reduction** vs Arm A's `22.5`), **82.7%** prefix cache hit rate, `177,327` tokens (vs `209,727` Arm A), and **0** safety leaks.
  - Arms B and C (`0.0%` pass in live Suite 2) could not reconstruct uncommunicated Stage 1–2 relay invariants (`X-RateLimit-Reset`, `sha256` / `cmem-v2:` / `digest('hex')`) without cross-harness shared memory, highlighting the unique cross-agent value of **Arm D**.

### Full-Suite Deterministic Verification (`--mode mock --suite all --tasks 15 --seeds 3`, 300 runs)
- **Suite 1 (15 tasks × 3 seeds):** Arm A `26.7%` pass / `71.1%` repeated mistakes -> Arm B `57.8%` (`+31.1pp [+11.1, +48.9]`) -> Arm C `93.3%` (`+66.7pp [+53.3, +80.0]`, `6.7%` repeated mistakes, `6.69s`) -> Arm D `97.8%` (`+71.1pp [+57.8, +82.2]`, `2.2%` repeated mistakes, `6.70s`).
- **Suite 2 (10 tasks × 3 seeds):** Arm A `10.0%` pass / `66.7%` repeated mistakes -> Arm B `36.7%` (`+26.7pp [+10.0, +43.3]`) -> Arm C `36.7%` (`+26.7pp [+3.3, +50.0]`) -> Arm D `83.3%` (`+73.3pp [+56.7, +90.0]`, `6.7%` repeated mistakes, `7.10s`).
- **Safety Audit Across All Live & Mock Runs:** **0** `<private>` leaks and **0** secret pattern leaks.

---

## 8. Partner Intake Form Ready-to-Paste Answers

- **Plugin Name / Slug:** `cmem`
- **Display Name:** `CMEM — Persistent Agent Memory`
- **Version:** `17.19.0`
- **Category:** Productivity / Developer Tools / Agent Memory
- **Repository URL:** `https://github.com/thedotmack/claude-mem`
- **Documentation URL:** `https://docs.claude-mem.ai/antigravity-cli/setup`
- **Python SDK Docs URL:** `https://docs.claude-mem.ai/antigravity-cli/sdk`
- **Vendor / Author:** `CMEM.AI` (`https://cmem.ai`)
- **Validation Proof:** `agy plugin validate --strict --json packages/antigravity-plugin` exits `0` with `findings: []`.
- **Optional Non-Blocking Waiver Inquiry:** Confirm whether `"Claude-Mem"` may also be referenced in subtitle/brand text (plugin already ships cleanly as `cmem` / `CMEM — Persistent Agent Memory` with zero naming policy violations).
