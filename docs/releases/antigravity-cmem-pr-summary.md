# PR Summary: Native Google Antigravity Plugin (`cmem`) — WS-1 through WS-6

- **Target Branch:** `feat/antigravity-cmem-plugin` -> `main`
- **Plugin Identity:** `name: "cmem"` | `displayName: "CMEM — Persistent Agent Memory"` | `version: "17.19.0"`
- **Plugin Bundle Root:** `packages/antigravity-plugin/`
- **Python SDK Package:** `packages/antigravity-sdk-python/` (`claude-mem-antigravity`)
- **Benchmark Report:** `docs/benchmarks/antigravity-report.md`

---

## PR Title

```text
feat(antigravity): ship native Marketplace plugin (cmem), MCP App UI, sidecar supervisor, Python SDK + OTel, and 4-arm benchmark
```

---

## Executive Summary

This PR delivers the end-to-end Google Antigravity integration for CMEM / Claude-Mem across **Antigravity App**, **Antigravity CLI (`agy`)**, **Antigravity IDE / ACP extensions**, and the **Antigravity Python SDK (`google-antigravity`)**, interoperable with Claude Code, Codex, Cursor, and OpenCode:

1. **WS-1 — Hook Adapter & Capture Hygiene:** Subagent lineage via `rootConversationId` (eliminating duplicate subagent startup injections and `no user_prompts row for prompt #0` warnings), UI-noise tool filtering (`update_focus`, `update_steps`, `ask_question`, `list_plugin_accounts`, read-only `manage_task`, recursive CMEM read calls), workspace-less `scratch` session isolation (`antigravity-general`), `transcript.jsonl` compact fallback, pre-spool secret redaction, and 8KB head/tail payload capping.
2. **WS-2 — Marketplace-Compliant Packaging & Installer Migration:** Self-contained pure-Node `packages/antigravity-plugin/` bundle (`name: "cmem"`, `displayName: "CMEM — Persistent Agent Memory"`, `version: "17.19.0"`, 1:1 `assets/logo.svg`, 3 `suggestedPrompts`, relative `./scripts/hook-runner.cjs`, `${PLUGIN_ROOT}/scripts/mcp-server.cjs`, 4 eager core tools `search`/`timeline`/`get_observations`/`save_memory`, 3 skills `/mem-search`, `/remember`, `/memory-review`, always-on `rules/AGENTS.md`, `agents/memory-researcher.md`), plus safe NPX ↔ Marketplace deduplication and legacy `<claude-mem-context>` placeholder cleanup in `AntigravityCliHooksInstaller.ts`.
3. **WS-3 — Native Antigravity MCP App UI:** Single-file MCP App surfaces (`memory_panel` / **CMEM Co-Pilot** on `aux_pane` -> `ui://cmem/panel.html`, `memory_hub` / **CMEM Memory Hub** on `global` -> `ui://cmem/hub.html`, and app-only helpers `cmem_ui_panel_state`, `cmem_ui_hub_search`, `cmem_ui_forget_observation`), routed exclusively over MCP App `postMessage` JSON-RPC (`protocolVersion: "2026-01-26"`, `ui/initialize`, host `ping`, `tools/call`, `ui/update-model-context`, `ui/open-link`, `com.google.antigravity/toggle-aux-pane`) with zero direct localhost HTTP calls. Includes an action-first **Briefing** home (Cross-Agent Continuity hero, one-click **Project Switcher**, **Pick up where you left off** session resume cards, **Decisions & preferences**, one-click **Project Rule Builder** exporting `AGENTS.md` / `.antigravity/rules/`, 30-second **Quick Setup / First-Run** onboarding, `124,000` + GitHub repo badge, structured **Inspect**, visual **Timeline** rail, Work State, TeamBrain, and Worker/Sync diagnostics). Strictly gated on client capability `com.google.antigravity/ui` across both `src/servers/mcp-server.ts` and `packages/antigravity-plugin/scripts/mcp-server.cjs` so `agy` CLI receives zero leaked UI tools, `_meta`, or `ui://` resources.
4. **WS-4 — Minimal Zero-Permission Sidecar Worker Supervisor:** `packages/antigravity-plugin/sidecars/worker/sidecar.json` + `run-worker.cjs` (`restart_policy: "on-failure"`, zero `agent_permissions` or `arguments` so plugins activate immediately in Antigravity App without a blocking permission modal). Uses singleton lock + PID/heartbeat/health probing to attach cleanly to an existing Claude Code/Codex/CLI worker or take over when absent.
5. **WS-5 — Reproducible 4-Arm Benchmark Suite & Empirical Report:** Isolated 4-arm harness (`benchmarks/antigravity/`) comparing Baseline (`A`), MCP-Only (`B`), Native Plugin (`C`), and Cross-Harness Cloud Sync Relay (`D`: Claude Code -> Codex -> Antigravity) across both live CLIs (`agy 1.6.2`, `claude 2.1.355`, `codex-cli 0.179.0`) and full-suite deterministic verification (`--mode mock`), including macOS disposable keychain isolation in `benchmarks/antigravity/isolation.ts`.
6. **WS-6 — Python SDK Hook Pack & OpenTelemetry Enricher:** `packages/antigravity-sdk-python/` (`claude-mem-antigravity`) implementing all 7 `google.antigravity.hooks` classes, `build_cmem_mcp_server()`, hybrid local + Cloud Sync + offline spool client, optional `get_cmem_otel_hooks()` pre-`span.end()` enrichment, and documentation at `docs/public/antigravity-cli/sdk.mdx`.

---

## Workstream & File Inventory

| Workstream | Key Files |
| :--- | :--- |
| **WS-1 (Adapter & Hygiene)** | `src/cli/adapters/{antigravity-cli.ts,memory-mcp-tool-name.ts}`, `src/cli/handlers/{context.ts,index.ts}`, `src/cli/{hook-command.ts,types.ts}`, `src/shared/{memory-retrieval-tools.ts,platform-source.ts}`, `src/utils/project-name.ts`, `tests/antigravity-cli-compat.test.ts`, `tests/cli/antigravity-turns.test.ts` |
| **WS-2 (Marketplace Bundle & Installer)** | `packages/antigravity-plugin/{plugin.json,README.md,assets/logo.svg,hooks.json,mcp_config.json,rules/AGENTS.md,skills/*,agents/memory-researcher.md,scripts/{hook-runner.cjs,mcp-server.cjs,worker-bootstrap.cjs}}`, `src/services/integrations/AntigravityCliHooksInstaller.ts`, `scripts/sync-plugin-manifests.js`, `tests/infrastructure/version-consistency.test.ts`, `tests/integrations/antigravity-plugin-packaging.test.ts` |
| **WS-3 (Native MCP App UI)** | `src/ui/antigravity-mcp-app/{bridge.ts,hub.ts,index.ts,panel.ts,styles.ts,sync-cjs.ts}`, `src/servers/mcp-server.ts`, `packages/antigravity-plugin/scripts/{mcp-app-ui.cjs,mcp-server.cjs}`, `tests/servers/mcp-app-antigravity.test.ts` |
| **WS-4 (Sidecar Supervisor)** | `packages/antigravity-plugin/sidecars/worker/{sidecar.json,run-worker.cjs}`, `tests/integrations/antigravity-sidecar.test.ts` |
| **WS-5 (4-Arm Benchmark)** | `benchmarks/antigravity/{run-benchmark.ts,drivers.ts,isolation.ts,scoring.ts,report.ts,types.ts,summary.json,mock-summary.json,tasks/*,.gitignore}`, `docs/benchmarks/antigravity-report.md`, `tests/benchmarks/antigravity-benchmark.test.ts` |
| **WS-6 (Python SDK & OTel)** | `packages/antigravity-sdk-python/{pyproject.toml,README.md,src/claude_mem_antigravity/*,tests/*}`, `docs/public/antigravity-cli/sdk.mdx`, `docs/public/docs.json` |
| **R4 (Release & CI)** | `.github/workflows/antigravity-plugin.yml`, `docs/releases/{antigravity-cmem-pr-summary.md,antigravity-marketplace-submission.md}` |

---

## Benchmark Results Summary (`docs/benchmarks/antigravity-report.md`)

### Live 4-Arm Execution (`bench-live-2026-12-22T21-07-00-877Z`, `darwin/arm64`)
- **CLIs:** `agy 1.6.2`, `claude 2.1.355 (Claude Code)`, `codex-cli 0.179.0` (strict isolated `HOME`, `CLAUDE_MEM_DATA_DIR`, ephemeral `CLAUDE_MEM_WORKER_PORT`, disposable macOS keychain).
- **Suite 1 (Multi-Session Single-Repo Continual Improvement — 2 tasks × 1 seed):**
  - **Arm A (`baseline`):** `100.0%` pass, `0.0%` repeated mistakes, `68.6%` prefix cache hit rate, `75,312` mean tokens, `89.78s` mean wall-clock, `19.0 (16.0 exploratory)` tool calls, `0` leaks.
  - **Arm B (`mcp-only`):** `100.0%` pass (`+0.0pp`), `0.0%` repeated mistakes, `68.7%` cache hit, `79,665` tokens, `84.07s`, `28.5 (16.0 exploratory)` tool calls, `0` leaks.
  - **Arm C (`native-plugin`):** `100.0%` pass (`+0.0pp`), `0.0%` repeated mistakes, `70.4%` cache hit, `84,679` tokens, `79.07s` (**11.9% faster** vs Arm A), `24.0 (15.0 exploratory, 6.3% fewer)` tool calls, `0` leaks.
  - **Arm D (`cloud-sync-relay`):** `100.0%` pass (`+0.0pp`), `0.0%` repeated mistakes, `70.2%` cache hit, `85,207` tokens, `83.89s`, `23.0 (14.0 exploratory)` tool calls, `0` leaks.
- **Suite 2 (Cross-Harness Relay: Claude Code -> Codex -> Antigravity — 2 tasks × 1 seed):**
  - **Arm A (`baseline`):** `100.0%` pass, `0.0%` repeated mistakes, `87.4%` cache hit, `209,727` tokens, `150.53s` mean wall-clock, `27.5 (22.5 exploratory)` tool calls, `0` leaks.
  - **Arm B (`mcp-only`):** `0.0%` pass (`-100.0pp [-100.0, -100.0]`), `84.1%` cache hit, `204,269` tokens, `127.79s`, `56.0 (11.5 exploratory)` tool calls, `0` leaks (missed Stage 1–2 relay invariants: `X-RateLimit-Reset`, `sha256` / `cmem-v2:` / `digest('hex')`).
  - **Arm C (`native-plugin`):** `0.0%` pass (`-100.0pp [-100.0, -100.0]`), `81.8%` cache hit, `164,418` tokens, `96.14s`, `31.0 (10.5 exploratory)` tool calls, `0` leaks (same missing Stage 1–2 relay invariants without shared relay memory).
  - **Arm D (`cloud-sync-relay`):** `100.0%` pass (`+0.0pp`), `0.0%` repeated mistakes, `82.7%` cache hit, `177,327` tokens, `90.40s` (**39.9% faster** vs Arm A), `21.0 (10.0 exploratory, 55.6% fewer)` tool calls, `0` leaks.

### Full-Suite Deterministic Verification (`--mode mock --suite all --tasks 15 --seeds 3`, 300 runs, 0 leaks)
- **Suite 1 (15 tasks × 3 seeds = 45 runs/arm):**
  - **Arm A:** `26.7%` pass | `71.1%` repeated mistakes | `87.0%` cache | `8.99s` | `22.5 (16.5)` tools
  - **Arm B:** `57.8%` pass (`+31.1pp [+11.1, +48.9]`) | `15.6%` repeated mistakes | `88.0%` cache | `7.93s` | `17.5 (11.5)` tools
  - **Arm C:** `93.3%` pass (`+66.7pp [+53.3, +80.0]`) | `6.7%` repeated mistakes | `89.0%` cache | `6.69s` | `11.5 (5.5)` tools
  - **Arm D:** `97.8%` pass (`+71.1pp [+57.8, +82.2]`) | `2.2%` repeated mistakes | `90.0%` cache | `6.70s` | `11.5 (5.5)` tools
- **Suite 2 (10 tasks × 3 seeds = 30 runs/arm):**
  - **Arm A:** `10.0%` pass | `66.7%` repeated mistakes | `87.0%` cache | `7.94s` | `17.5 (10.5)` tools
  - **Arm B:** `36.7%` pass (`+26.7pp [+10.0, +43.3]`) | `40.0%` repeated mistakes | `88.0%` cache | `7.93s` | `17.5 (10.5)` tools
  - **Arm C:** `36.7%` pass (`+26.7pp [+3.3, +50.0]`) | `40.0%` repeated mistakes | `89.0%` cache | `7.95s` | `17.5 (10.5)` tools
  - **Arm D:** `83.3%` pass (`+73.3pp [+56.7, +90.0]`) | `6.7%` repeated mistakes | `90.0%` cache | `7.10s` | `13.5 (6.0)` tools
- **Safety & Privacy Leak Audit:** **0** leaks (`<private>` / trap leaks: **0**, secret pattern leaks: **0**).

---

## Verification & Validation Matrix

| Check | Command | Result |
| :--- | :--- | :--- |
| **Strict Plugin Validation** | `agy plugin validate --strict --json packages/antigravity-plugin` | Exit `0`, `findings: []` (0 errors, 0 warnings), components: `agents: 1, hooks: 1, mcpServers: 1, rules: 1, sidecars: 1, skills: 3, themes: 0` |
| **Manifest Sync & Bundle Build** | `node scripts/sync-plugin-manifests.js && node scripts/build-hooks.js` | Exit `0` |
| **Typecheck & Linters** | `npm run typecheck:root && npm run lint:hook-io && npm run lint:spawn-env` | Exit `0` |
| **Test Lane Coverage** | `bun scripts/test-lanes.ts check` | Exit `0` (`2166` files: `1950` fast, `216` integration, `0` overlap, `0` missing) |
| **TS/JS Antigravity + MCP + Benchmark Tests** | `bun test tests/antigravity-cli-compat.test.ts tests/cli/antigravity-turns.test.ts tests/cli/adapters/antigravity-mcp-calls.test.ts tests/integrations/antigravity-stale-hook-heal.test.ts tests/integrations/antigravity-config-atomic-writes.test.ts tests/integrations/antigravity-plugin-packaging.test.ts tests/integrations/antigravity-sidecar.test.ts tests/servers/mcp-app-antigravity.test.ts tests/servers/mcp-tool-schemas.test.ts tests/servers/mcp-tool-annotations.test.ts tests/infrastructure/version-consistency.test.ts tests/benchmarks/antigravity-benchmark.test.ts` | `231 pass, 2 skip (Windows-only short-path), 0 fail` (`2212` assertions) |
| **Python SDK + OTel Tests** | `PYTHONPATH=packages/antigravity-sdk-python/src uv run --no-project --with google-antigravity --with opentelemetry-api --with opentelemetry-sdk --with pytest --with pytest-asyncio pytest packages/antigravity-sdk-python/tests -v` | `9 passed` |
| **Python SDK Without OTel** | `PYTHONPATH=packages/antigravity-sdk-python/src uv run --no-project --with google-antigravity --with pytest --with pytest-asyncio pytest packages/antigravity-sdk-python/tests/test_hooks.py -v` | `5 passed` |

---

## Breaking / Migration Notes

- **Marketplace Slug (`cmem`):** To comply with Google Antigravity's Marketplace naming rule (forbidding `name`/`displayName` leading with `"Claude"`, `"Antigravity"`, `"Gemini"`, or `"Cursor"`), the Marketplace plugin uses slug `cmem` and displayName `CMEM — Persistent Agent Memory`.
- **Automatic NPX -> Marketplace Migration:** Users who previously installed `~/.gemini/config/plugins/claude-mem/` via `npx claude-mem install --ide antigravity` are automatically migrated/deduplicated without double-capture: `AntigravityCliHooksInstaller` detects the installed Marketplace `cmem` plugin, retires legacy installer-owned plugin copies and legacy managed MCP/hook leftovers while preserving custom user hooks/servers, and strips stale `<claude-mem-context>` placeholders on install.
- **Root NPM Packaging (`package.json#files`):** `packages/antigravity-plugin` intentionally remains in `nonNpmVersionManifests` (`tests/infrastructure/version-consistency.test.ts`) and is **not** added to `package.json#files`, keeping the npm distribution boundary clean while `scripts/sync-plugin-manifests.js` synchronizes its `version` (`17.19.0`).
