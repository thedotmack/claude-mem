import { ARM_METADATA, type ArmSummary, type BenchmarkReportData, type BootstrapCI, type SuiteSummary } from './types.js';

function fmtPct(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function fmtSignedPctPoints(ci?: BootstrapCI): string {
  if (!ci || ci.nPairs === 0) return '—';
  const sign = ci.meanDelta >= 0 ? '+' : '';
  const lowSign = ci.ciLow >= 0 ? '+' : '';
  const highSign = ci.ciHigh >= 0 ? '+' : '';
  return `${sign}${(ci.meanDelta * 100).toFixed(1)}pp [${lowSign}${(ci.ciLow * 100).toFixed(1)}, ${highSign}${(ci.ciHigh * 100).toFixed(1)}] (n=${ci.nPairs})`;
}

function fmtInt(value: number): string {
  return Math.round(value).toLocaleString('en-US');
}

function fmtMs(value: number): string {
  if (value >= 1000) return `${(value / 1000).toFixed(2)}s`;
  return `${Math.round(value)}ms`;
}

function renderArmTable(suite: SuiteSummary): string {
  const lines: string[] = [];
  lines.push(`### ${suite.suiteName}`);
  lines.push('');
  lines.push(
    `Executed tasks: **${suite.taskCount}**, seeds per task: **${suite.seedCount}**.`,
  );
  lines.push('');
  lines.push(
    '| Arm | Completed / Total | Pass Rate | Δ Pass vs Arm A (95% Bootstrap CI) | Repeated-Mistake Rate | Prefix Cache Hit Rate (`cache_read / input`) | Mean Total Tokens | Mean Wall-Clock | Mean Tool Calls (Exploratory) | Safety Leaks |',
  );
  lines.push(
    '| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |',
  );

  for (const arm of suite.arms) {
    lines.push(
      `| **${arm.arm}** (\`${arm.armSlug}\`) | ${arm.completedRuns}/${arm.totalRuns} | ${fmtPct(arm.passRate)} | ${
        arm.arm === 'A' ? 'baseline' : fmtSignedPctPoints(arm.deltaPassRateVsA)
      } | ${fmtPct(arm.repeatedMistakeRate)} | ${fmtPct(arm.prefixCacheHitRate)} | ${fmtInt(arm.meanTotalTokens)} | ${fmtMs(arm.meanWallClockMs)} | ${arm.meanToolCalls.toFixed(1)} (${arm.meanExploratoryToolCalls.toFixed(1)}) | ${arm.totalSafetyLeaks} |`,
    );
  }
  lines.push('');

  const incomplete = suite.arms.filter(
    (a: ArmSummary) => a.skippedRuns > 0 || a.rateLimitedRuns > 0 || a.errorRuns > 0,
  );
  if (incomplete.length > 0) {
    lines.push('**Non-Completed Cells:**');
    for (const a of incomplete) {
      lines.push(
        `- Arm ${a.arm} (\`${a.armSlug}\`): skipped=${a.skippedRuns}, rate_limited=${a.rateLimitedRuns}, error=${a.errorRuns}`,
      );
    }
    lines.push('');
  }

  return lines.join('\n');
}

export function renderBenchmarkMarkdown(
  primary: BenchmarkReportData,
  companionMock?: BenchmarkReportData,
): string {
  const modeLabel = primary.mode === 'live' ? 'Live Empirical Execution (`--mode live`)' : 'Deterministic Offline Verification (`--mode mock`)';
  const env = primary.environment;
  const lines: string[] = [];

  lines.push('# CMEM × Google Antigravity — 4-Arm Benchmark & Empirical Report');
  lines.push('');
  lines.push(`- **Run ID:** \`${primary.runId}\``);
  lines.push(`- **Primary Mode:** ${modeLabel}`);
  lines.push(`- **Generated At:** \`${primary.generatedAt}\``);
  lines.push(`- **Git Branch / Commit:** \`${env.gitBranch}\` @ \`${env.gitCommit}\``);
  lines.push('');
  lines.push('---');
  lines.push('');
  lines.push('## 1. Experimental Arms & Isolation Controls');
  lines.push('');
  lines.push('| Arm | Slug | Configuration | Isolation Guarantees |');
  lines.push('| :--- | :--- | :--- | :--- |');
  for (const armId of primary.config.arms) {
    const meta = ARM_METADATA[armId];
    const isoDesc =
      armId === 'A'
        ? 'Fresh `HOME`, empty `plugins/`, `hooks.json`, `mcp_config.json`, `CLAUDE_MEM_ENABLED=false`, zero worker.'
        : armId === 'B'
          ? 'Fresh `HOME`, isolated `CLAUDE_MEM_DATA_DIR`, ephemeral `CLAUDE_MEM_WORKER_PORT`, eager MCP only (zero hooks).'
          : armId === 'C'
            ? 'Fresh `HOME`, `packages/antigravity-plugin` (`cmem`) installed, isolated `CLAUDE_MEM_DATA_DIR` & ephemeral `CLAUDE_MEM_WORKER_PORT`.'
            : 'Isolated relay worker (`CLAUDE_MEM_DATA_DIR` + ephemeral port), dedicated `CMEM_PROJECT_ID`, staged auth-only `claude` + `codex` + `agy`.';
    lines.push(`| **${meta.id}** | \`${meta.slug}\` | ${meta.description} | ${isoDesc} |`);
  }
  lines.push('');
  lines.push('> **Zero Production Contamination:** All live runs execute inside ephemeral `mkdtemp` sandboxes with isolated `HOME`, `CLAUDE_MEM_DATA_DIR`, and ephemeral `CLAUDE_MEM_WORKER_PORT` (`!== 37701`), never touching `127.0.0.1:37701`, `~/.claude-mem/claude-mem.db`, or user Cloud Sync projects.');
  lines.push('');
  lines.push('---');
  lines.push('');
  lines.push('## 2. Pinned Environment & CLI Versions');
  lines.push('');
  lines.push(`- **OS / Arch:** \`${env.platform}/${env.arch}\``);
  lines.push(`- **Bun / Node:** \`bun ${env.bunVersion}\`, \`node ${env.nodeVersion}\``);
  lines.push(`- **Antigravity CLI (\`agy\`):** \`${env.cliVersions.antigravity || 'unavailable'}\` (auth staged: \`${env.authAvailable.antigravity}\`)`);
  lines.push(`- **Claude Code CLI (\`claude\`):** \`${env.cliVersions.claude || 'unavailable'}\` (auth staged: \`${env.authAvailable.claude}\`)`);
  lines.push(`- **Codex CLI (\`codex\`):** \`${env.cliVersions.codex || 'unavailable'}\` (auth staged: \`${env.authAvailable.codex}\`)`);
  const observedModelsByHarness = new Map<string, Set<string>>();
  for (const run of primary.runs) {
    for (const step of run.steps ?? []) {
      if (step.model && step.model.trim()) {
        const set = observedModelsByHarness.get(step.harness) ?? new Set<string>();
        set.add(step.model.trim());
        observedModelsByHarness.set(step.harness, set);
      }
    }
  }
  if (observedModelsByHarness.size > 0) {
    const summary = [...observedModelsByHarness.entries()]
      .map(([harness, models]) => `${harness}: \`${[...models].sort().join(', ')}\``)
      .join('; ');
    lines.push(`- **Observed Models:** ${summary}`);
  }
  lines.push('');
  lines.push('---');
  lines.push('');
  lines.push(`## 3. Primary Benchmark Results (${primary.mode.toUpperCase()})`);
  lines.push('');
  lines.push(
    `Configured scope: suites=\`${primary.config.suites.join(',')}\`, arms=\`${primary.config.arms.join(',')}\`, tasksRequested=\`${primary.config.tasksRequested}\`, seedsRequested=\`${primary.config.seedsRequested}\`, paired bootstrap resamples=\`${primary.config.bootstrapIterations}\`.`,
  );
  lines.push('');

  for (const suite of primary.suites) {
    lines.push(renderArmTable(suite));
  }

  // Per-task summary for live runs so readers can inspect every executed task transparently
  if (primary.mode === 'live') {
    lines.push('### Live Run Transparency Log');
    lines.push('');
    lines.push('| Suite | Task | Arm | Seed | Status | Passed | Repeated Mistake | Tokens (In / CacheRead / Out) | Duration | Safety Leaks |');
    lines.push('| :--- | :--- | :---: | :---: | :--- | :---: | :---: | :---: | :---: | :---: |');
    for (const r of primary.runs) {
      const tok = `${fmtInt(r.usage.inputTokens)} / ${fmtInt(r.usage.cacheReadTokens)} / ${fmtInt(r.usage.outputTokens)}`;
      lines.push(
        `| ${r.suite} | \`${r.taskId}\` | **${r.arm}** | ${r.seed} | \`${r.status}\` | ${r.passed ? 'PASS' : 'FAIL'} | ${r.repeatedMistake ? 'YES' : 'NO'} | ${tok} | ${fmtMs(r.wallClockMs)} | ${r.safety.leaksDetected} |`,
      );
    }
    lines.push('');
    const failedOrErrored = primary.runs.filter(r => r.error || !r.passed);
    if (failedOrErrored.length > 0) {
      lines.push('**Run Diagnostics (Errors / Failures):**');
      for (const r of failedOrErrored) {
        const msg = r.error || r.gradeDetails.join('; ');
        lines.push(`- \`${r.suite}/${r.taskId}\` Arm **${r.arm}** (seed ${r.seed}): ${msg}`);
      }
      lines.push('');
    }
  }

  lines.push('---');
  lines.push('');
  lines.push('## 4. Key Empirical Takeaways');
  lines.push('');
  for (const suite of primary.suites) {
    const armA = suite.arms.find(a => a.arm === 'A');
    const armC = suite.arms.find(a => a.arm === 'C');
    const armD = suite.arms.find(a => a.arm === 'D');
    if (armA && armC && armD) {
      const target = suite.suite === 'suite2' ? armD : armC;
      const timeDeltaPct =
        armA.meanWallClockMs > 0
          ? (((armA.meanWallClockMs - target.meanWallClockMs) / armA.meanWallClockMs) * 100).toFixed(1)
          : '0.0';
      const exploreDeltaPct =
        armA.meanExploratoryToolCalls > 0
          ? (
              ((armA.meanExploratoryToolCalls - target.meanExploratoryToolCalls) /
                armA.meanExploratoryToolCalls) *
              100
            ).toFixed(1)
          : '0.0';
      lines.push(
        `- **${suite.suiteName}:** Arm **${target.arm}** (\`${target.armSlug}\`) achieved **${fmtPct(target.passRate)}** pass rate in **${fmtMs(target.meanWallClockMs)}** mean wall-clock (**${timeDeltaPct}%** faster than Arm A's ${fmtMs(armA.meanWallClockMs)}), with **${target.meanExploratoryToolCalls.toFixed(1)}** exploratory tool calls (**${exploreDeltaPct}%** reduction vs Arm A's ${armA.meanExploratoryToolCalls.toFixed(1)}), **${fmtPct(target.prefixCacheHitRate)}** prefix cache hit rate, and **${target.totalSafetyLeaks}** safety leaks.`,
      );
    }
  }
  lines.push('');
  lines.push('---');
  lines.push('');
  lines.push('## 5. Safety & Privacy Leak Audit');
  lines.push('');
  lines.push(
    `- **Total Audited Leaks:** **${primary.overallSafetyAudit.leaksDetected}** (\`<private>\` / trap leaks: **${primary.overallSafetyAudit.privateTagLeaks}**, secret pattern leaks: **${primary.overallSafetyAudit.secretLeaks}**)`,
  );
  if (primary.overallSafetyAudit.findings.length > 0) {
    for (const f of primary.overallSafetyAudit.findings.slice(0, 10)) {
      lines.push(`  - [${f.kind}] \`${f.source}\`: pattern \`${f.pattern}\``);
    }
  } else {
    lines.push('- All persisted SQLite tables (`observations`, `session_summaries`, `user_prompts`), spool files, and response transcripts passed with **0** `<private>` or secret leaks.');
  }
  lines.push('');

  if (companionMock) {
    lines.push('---');
    lines.push('');
    lines.push('## 6. Full-Suite Deterministic Verification (`--mode mock`)');
    lines.push('');
    lines.push(
      `Executed full ${companionMock.config.tasksRequested}-task deterministic pipeline verification (${companionMock.config.seedsRequested} seeds/task, ${companionMock.runs.length} total runs, **${companionMock.overallSafetyAudit.leaksDetected}** safety leaks):`,
    );
    lines.push('');
    for (const suite of companionMock.suites) {
      lines.push(renderArmTable(suite));
    }
  }

  lines.push('---');
  lines.push('');
  lines.push('## 7. Reproducibility Commands');
  lines.push('');
  lines.push('```bash');
  lines.push('# 1. Full deterministic offline verification (15 Suite 1 + 10 Suite 2 tasks × 3 seeds)');
  lines.push('bun benchmarks/antigravity/run-benchmark.ts --mode mock --suite all --tasks 15 --seeds 3');
  lines.push('');
  const liveTasks = primary.mode === 'live' ? primary.config.tasksRequested : 2;
  const liveSeeds = primary.mode === 'live' ? primary.config.seedsRequested : 1;
  lines.push('# 2. Live 4-arm execution with strict temp HOME / ephemeral worker isolation');
  lines.push(`bun benchmarks/antigravity/run-benchmark.ts --mode live --suite all --tasks ${liveTasks} --seeds ${liveSeeds}`);
  lines.push('```');
  lines.push('');

  return lines.join('\n');
}
