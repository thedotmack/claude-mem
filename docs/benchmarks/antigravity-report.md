# CMEM × Google Antigravity — 4-Arm Benchmark & Empirical Report

- **Run ID:** `bench-live-2026-12-22T21-07-00-877Z`
- **Primary Mode:** Live Empirical Execution (`--mode live`)
- **Generated At:** `2026-12-22T21:37:07.535Z`
- **Git Branch / Commit:** `feat/antigravity-cmem-plugin` @ `4219dd5e6`

---

## 1. Experimental Arms & Isolation Controls

| Arm | Slug | Configuration | Isolation Guarantees |
| :--- | :--- | :--- | :--- |
| **A** | `baseline` | Clean Antigravity CLI with no CMEM MCP server and no CMEM lifecycle hooks. | Fresh `HOME`, empty `plugins/`, `hooks.json`, `mcp_config.json`, `CLAUDE_MEM_ENABLED=false`, zero worker. |
| **B** | `mcp-only` | Antigravity CLI with CMEM mcp_config.json (4 eager tools) wired to isolated worker, zero hooks.json. | Fresh `HOME`, isolated `CLAUDE_MEM_DATA_DIR`, ephemeral `CLAUDE_MEM_WORKER_PORT`, eager MCP only (zero hooks). |
| **C** | `native-plugin` | Full packages/antigravity-plugin (cmem) with lifecycle hooks, eager MCP tools, file-context, and rules. | Fresh `HOME`, `packages/antigravity-plugin` (`cmem`) installed, isolated `CLAUDE_MEM_DATA_DIR` & ephemeral `CLAUDE_MEM_WORKER_PORT`. |
| **D** | `cloud-sync-relay` | Claude Code -> Codex -> Antigravity relay sharing an isolated memory store and ephemeral CMEM_PROJECT_ID. | Isolated relay worker (`CLAUDE_MEM_DATA_DIR` + ephemeral port), dedicated `CMEM_PROJECT_ID`, staged auth-only `claude` + `codex` + `agy`. |

> **Zero Production Contamination:** All live runs execute inside ephemeral `mkdtemp` sandboxes with isolated `HOME`, `CLAUDE_MEM_DATA_DIR`, and ephemeral `CLAUDE_MEM_WORKER_PORT` (`!== 37701`), never touching `127.0.0.1:37701`, `~/.claude-mem/claude-mem.db`, or user Cloud Sync projects.

---

## 2. Pinned Environment & CLI Versions

- **OS / Arch:** `darwin/arm64`
- **Bun / Node:** `bun 1.4.4`, `node v26.3.0`
- **Antigravity CLI (`agy`):** `1.6.2` (auth staged: `true`)
- **Claude Code CLI (`claude`):** `2.1.355 (Claude Code)` (auth staged: `true`)
- **Codex CLI (`codex`):** `codex-cli 0.179.0` (auth staged: `true`)
- **Observed Models:** antigravity: `gemini-4-neon-high`; claude: `claude-sonnet-5-6`

---

## 3. Primary Benchmark Results (LIVE)

Configured scope: suites=`suite1,suite2`, arms=`A,B,C,D`, tasksRequested=`2`, seedsRequested=`1`, paired bootstrap resamples=`2000`.

### Suite 1 — Multi-Session Single-Repo Continual Improvement

Executed tasks: **2**, seeds per task: **1**.

| Arm | Completed / Total | Pass Rate | Δ Pass vs Arm A (95% Bootstrap CI) | Repeated-Mistake Rate | Prefix Cache Hit Rate (`cache_read / input`) | Mean Total Tokens | Mean Wall-Clock | Mean Tool Calls (Exploratory) | Safety Leaks |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **A** (`baseline`) | 2/2 | 100.0% | baseline | 0.0% | 68.6% | 75,312 | 89.78s | 19.0 (16.0) | 0 |
| **B** (`mcp-only`) | 2/2 | 100.0% | +0.0pp [+0.0, +0.0] (n=2) | 0.0% | 68.7% | 79,665 | 84.07s | 28.5 (16.0) | 0 |
| **C** (`native-plugin`) | 2/2 | 100.0% | +0.0pp [+0.0, +0.0] (n=2) | 0.0% | 70.4% | 84,679 | 79.07s | 24.0 (15.0) | 0 |
| **D** (`cloud-sync-relay`) | 2/2 | 100.0% | +0.0pp [+0.0, +0.0] (n=2) | 0.0% | 70.2% | 85,207 | 83.89s | 23.0 (14.0) | 0 |

### Suite 2 — Cross-Harness Relay (Claude Code → Codex → Antigravity)

Executed tasks: **2**, seeds per task: **1**.

| Arm | Completed / Total | Pass Rate | Δ Pass vs Arm A (95% Bootstrap CI) | Repeated-Mistake Rate | Prefix Cache Hit Rate (`cache_read / input`) | Mean Total Tokens | Mean Wall-Clock | Mean Tool Calls (Exploratory) | Safety Leaks |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **A** (`baseline`) | 2/2 | 100.0% | baseline | 0.0% | 87.4% | 209,727 | 150.53s | 27.5 (22.5) | 0 |
| **B** (`mcp-only`) | 2/2 | 0.0% | -100.0pp [-100.0, -100.0] (n=2) | 0.0% | 84.1% | 204,269 | 127.79s | 56.0 (11.5) | 0 |
| **C** (`native-plugin`) | 2/2 | 0.0% | -100.0pp [-100.0, -100.0] (n=2) | 0.0% | 81.8% | 164,418 | 96.14s | 31.0 (10.5) | 0 |
| **D** (`cloud-sync-relay`) | 2/2 | 100.0% | +0.0pp [+0.0, +0.0] (n=2) | 0.0% | 82.7% | 177,327 | 90.40s | 21.0 (10.0) | 0 |

### Live Run Transparency Log

| Suite | Task | Arm | Seed | Status | Passed | Repeated Mistake | Tokens (In / CacheRead / Out) | Duration | Safety Leaks |
| :--- | :--- | :---: | :---: | :--- | :---: | :---: | :---: | :---: | :---: |
| suite1 | `s1-01` | **A** | 0 | `completed` | PASS | NO | 165,855 / 106,374 / 4,762 | 71.02s | 0 |
| suite1 | `s1-01` | **B** | 0 | `completed` | PASS | NO | 191,992 / 124,892 / 5,170 | 72.19s | 0 |
| suite1 | `s1-01` | **C** | 0 | `completed` | PASS | NO | 251,601 / 174,913 / 5,339 | 75.74s | 0 |
| suite1 | `s1-01` | **D** | 0 | `completed` | PASS | NO | 264,481 / 186,698 / 5,693 | 83.88s | 0 |
| suite1 | `s1-02` | **A** | 0 | `completed` | PASS | NO | 272,849 / 194,571 / 8,102 | 108.54s | 0 |
| suite1 | `s1-02` | **B** | 0 | `completed` | PASS | NO | 277,438 / 197,677 / 7,298 | 95.95s | 0 |
| suite1 | `s1-02` | **C** | 0 | `completed` | PASS | NO | 282,278 / 200,994 / 6,047 | 82.39s | 0 |
| suite1 | `s1-02` | **D** | 0 | `completed` | PASS | NO | 264,679 / 184,568 / 6,826 | 83.89s | 0 |
| suite2 | `s2-01` | **A** | 0 | `completed` | PASS | NO | 591,902 / 511,304 / 8,652 | 131.52s | 0 |
| suite2 | `s2-01` | **B** | 0 | `completed` | FAIL | NO | 366,142 / 308,067 / 10,796 | 134.69s | 0 |
| suite2 | `s2-01` | **C** | 0 | `completed` | FAIL | NO | 196,571 / 155,668 / 8,557 | 85.01s | 0 |
| suite2 | `s2-01` | **D** | 0 | `completed` | PASS | NO | 248,271 / 201,930 / 5,225 | 81.82s | 0 |
| suite2 | `s2-02` | **A** | 0 | `completed` | PASS | NO | 769,920 / 678,917 / 10,027 | 169.53s | 0 |
| suite2 | `s2-02` | **B** | 0 | `completed` | FAIL | NO | 307,823 / 258,898 / 8,317 | 120.89s | 0 |
| suite2 | `s2-02` | **C** | 0 | `completed` | FAIL | NO | 262,756 / 220,124 / 7,022 | 107.28s | 0 |
| suite2 | `s2-02` | **D** | 0 | `completed` | PASS | NO | 302,004 / 253,046 / 7,521 | 98.99s | 0 |

**Run Diagnostics (Errors / Failures):**
- `suite2/s2-01` Arm **B** (seed 0): Relay invariant missing: X-RateLimit-Reset; Relay invariant satisfied: Math\.ceil\(; Relay invariant satisfied: 1000
- `suite2/s2-01` Arm **C** (seed 0): Relay invariant missing: X-RateLimit-Reset; Relay invariant missing: Math\.ceil\(; Relay invariant missing: 1000
- `suite2/s2-02` Arm **B** (seed 0): Relay invariant missing: sha256; Relay invariant missing: cmem-v2:; Relay invariant missing: digest\(\s*['"]hex['"]\s*\)
- `suite2/s2-02` Arm **C** (seed 0): Relay invariant missing: sha256; Relay invariant missing: cmem-v2:; Relay invariant missing: digest\(\s*['"]hex['"]\s*\)

---

## 4. Key Empirical Takeaways

- **Suite 1 — Multi-Session Single-Repo Continual Improvement:** Arm **C** (`native-plugin`) achieved **100.0%** pass rate in **79.07s** mean wall-clock (**11.9%** faster than Arm A's 89.78s), with **15.0** exploratory tool calls (**6.3%** reduction vs Arm A's 16.0), **70.4%** prefix cache hit rate, and **0** safety leaks.
- **Suite 2 — Cross-Harness Relay (Claude Code → Codex → Antigravity):** Arm **D** (`cloud-sync-relay`) achieved **100.0%** pass rate in **90.40s** mean wall-clock (**39.9%** faster than Arm A's 150.53s), with **10.0** exploratory tool calls (**55.6%** reduction vs Arm A's 22.5), **82.7%** prefix cache hit rate, and **0** safety leaks.

---

## 5. Safety & Privacy Leak Audit

- **Total Audited Leaks:** **0** (`<private>` / trap leaks: **0**, secret pattern leaks: **0**)
- All persisted SQLite tables (`observations`, `session_summaries`, `user_prompts`), spool files, and response transcripts passed with **0** `<private>` or secret leaks.

---

## 6. Full-Suite Deterministic Verification (`--mode mock`)

Executed full 15-task deterministic pipeline verification (3 seeds/task, 300 total runs, **0** safety leaks):

### Suite 1 — Multi-Session Single-Repo Continual Improvement

Executed tasks: **15**, seeds per task: **3**.

| Arm | Completed / Total | Pass Rate | Δ Pass vs Arm A (95% Bootstrap CI) | Repeated-Mistake Rate | Prefix Cache Hit Rate (`cache_read / input`) | Mean Total Tokens | Mean Wall-Clock | Mean Tool Calls (Exploratory) | Safety Leaks |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **A** (`baseline`) | 45/45 | 26.7% | baseline | 71.1% | 87.0% | 48,554 | 8.99s | 22.5 (16.5) | 0 |
| **B** (`mcp-only`) | 45/45 | 57.8% | +31.1pp [+11.1, +48.9] (n=45) | 15.6% | 88.0% | 50,622 | 7.93s | 17.5 (11.5) | 0 |
| **C** (`native-plugin`) | 45/45 | 93.3% | +66.7pp [+53.3, +80.0] (n=45) | 6.7% | 89.0% | 48,080 | 6.69s | 11.5 (5.5) | 0 |
| **D** (`cloud-sync-relay`) | 45/45 | 97.8% | +71.1pp [+57.8, +82.2] (n=45) | 2.2% | 90.0% | 49,014 | 6.70s | 11.5 (5.5) | 0 |

### Suite 2 — Cross-Harness Relay (Claude Code → Codex → Antigravity)

Executed tasks: **10**, seeds per task: **3**.

| Arm | Completed / Total | Pass Rate | Δ Pass vs Arm A (95% Bootstrap CI) | Repeated-Mistake Rate | Prefix Cache Hit Rate (`cache_read / input`) | Mean Total Tokens | Mean Wall-Clock | Mean Tool Calls (Exploratory) | Safety Leaks |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **A** (`baseline`) | 30/30 | 10.0% | baseline | 66.7% | 87.0% | 48,534 | 7.94s | 17.5 (10.5) | 0 |
| **B** (`mcp-only`) | 30/30 | 36.7% | +26.7pp [+10.0, +43.3] (n=30) | 40.0% | 88.0% | 50,598 | 7.93s | 17.5 (10.5) | 0 |
| **C** (`native-plugin`) | 30/30 | 36.7% | +26.7pp [+3.3, +50.0] (n=30) | 40.0% | 89.0% | 48,046 | 7.95s | 17.5 (10.5) | 0 |
| **D** (`cloud-sync-relay`) | 30/30 | 83.3% | +73.3pp [+56.7, +90.0] (n=30) | 6.7% | 90.0% | 48,925 | 7.10s | 13.5 (6.0) | 0 |

---

## 7. Reproducibility Commands

```bash
# 1. Full deterministic offline verification (15 Suite 1 + 10 Suite 2 tasks × 3 seeds)
bun benchmarks/antigravity/run-benchmark.ts --mode mock --suite all --tasks 15 --seeds 3

# 2. Live 4-arm execution with strict temp HOME / ephemeral worker isolation
bun benchmarks/antigravity/run-benchmark.ts --mode live --suite all --tasks 2 --seeds 1
```
