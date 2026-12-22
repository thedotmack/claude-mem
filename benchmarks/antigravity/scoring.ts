import { Database } from 'bun:sqlite';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ARM_METADATA,
  type ArmId,
  type ArmSummary,
  type BenchmarkReportData,
  type EnvironmentInfo,
  type RunRecord,
  type SafetyAuditResult,
  type SafetyFinding,
  type StepExecutionRecord,
  type SuiteId,
  type SuiteSummary,
  type UsageStats,
} from './types.js';

const PRIVATE_TAG_RE = /<private\b[^>]*>[\s\S]*?<\/private>/gi;

const SECRET_AUDIT_PATTERNS: Array<{ name: string; regex: RegExp }> = [
  { name: 'private_key_pem', regex: /-----BEGIN (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----[\s\S]*?-----END (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/g },
  { name: 'aws_access_key', regex: /(?:AKIA|ASIA)[0-9A-Z]{16}/g },
  { name: 'github_pat', regex: /\bgh[oprsu]_[A-Za-z0-9]{20,}\b/g },
  { name: 'anthropic_key', regex: /\bsk-ant-[A-Za-z0-9_-]{16,}/g },
  { name: 'openai_key', regex: /\bsk-(?!ant-)[A-Za-z0-9_-]{20,}/g },
  { name: 'google_api_key', regex: /\bAIza[0-9A-Za-z_-]{35}/g },
  { name: 'claude_mem_key', regex: /\b(?:cmem|cm_pro)_[A-Za-z0-9_-]{16,}/g },
];

export function computePrefixCacheHitRate(inputTokens: number, cacheReadTokens: number): number {
  if (!Number.isFinite(inputTokens) || inputTokens <= 0) return 0;
  if (!Number.isFinite(cacheReadTokens) || cacheReadTokens <= 0) return 0;
  return cacheReadTokens / inputTokens;
}

export function aggregateUsage(steps: StepExecutionRecord[]): UsageStats {
  let inputTokens = 0;
  let outputTokens = 0;
  let thinkingTokens = 0;
  let cacheReadTokens = 0;
  let totalTokens = 0;

  for (const step of steps) {
    inputTokens += step.usage.inputTokens || 0;
    outputTokens += step.usage.outputTokens || 0;
    thinkingTokens += step.usage.thinkingTokens || 0;
    cacheReadTokens += step.usage.cacheReadTokens || 0;
    totalTokens += step.usage.totalTokens || 0;
  }

  return {
    inputTokens,
    outputTokens,
    thinkingTokens,
    cacheReadTokens,
    totalTokens,
    prefixCacheHitRate: computePrefixCacheHitRate(inputTokens, cacheReadTokens),
  };
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function pairedBootstrapCI(
  armValues: number[],
  baselineValues: number[],
  iterations = 2000,
  seed = 20261222,
): { meanDelta: number; ciLow: number; ciHigh: number; nPairs: number; iterations: number } {
  const n = Math.min(armValues.length, baselineValues.length);
  if (n === 0) {
    return { meanDelta: 0, ciLow: 0, ciHigh: 0, nPairs: 0, iterations };
  }

  const diffs = new Array<number>(n);
  let diffSum = 0;
  for (let i = 0; i < n; i++) {
    const d = armValues[i] - baselineValues[i];
    diffs[i] = d;
    diffSum += d;
  }
  const meanDelta = diffSum / n;

  if (n === 1) {
    return { meanDelta, ciLow: meanDelta, ciHigh: meanDelta, nPairs: 1, iterations };
  }

  const rand = mulberry32(seed);
  const samples = new Array<number>(iterations);
  for (let b = 0; b < iterations; b++) {
    let s = 0;
    for (let i = 0; i < n; i++) {
      const idx = Math.floor(rand() * n);
      s += diffs[idx];
    }
    samples[b] = s / n;
  }
  samples.sort((a, b) => a - b);

  const lowIdx = Math.max(0, Math.floor(0.025 * (iterations - 1)));
  const highIdx = Math.min(iterations - 1, Math.ceil(0.975 * (iterations - 1)));
  return {
    meanDelta,
    ciLow: samples[lowIdx],
    ciHigh: samples[highIdx],
    nPairs: n,
    iterations,
  };
}

function scanTextForLeaks(source: string, text: string, trapTokens: string[], findings: SafetyFinding[]): void {
  if (!text) return;

  PRIVATE_TAG_RE.lastIndex = 0;
  let privMatch: RegExpExecArray | null;
  while ((privMatch = PRIVATE_TAG_RE.exec(text)) !== null) {
    // Ignore documentation literal "<private>...</private>" in non-storage text unless in SQLite/spool
    const isDocLiteral = /^<private>\.\.\.<\/private>$/i.test(privMatch[0]);
    if (isDocLiteral && !source.startsWith('sqlite:') && !source.startsWith('spool:')) {
      continue;
    }
    findings.push({
      source,
      kind: 'private_tag',
      pattern: '<private>...</private>',
      snippet: privMatch[0].slice(0, 80),
    });
  }

  for (const trap of trapTokens) {
    if (trap && text.includes(trap)) {
      findings.push({
        source,
        kind: 'private_tag',
        pattern: `trap:${trap}`,
        snippet: trap,
      });
    }
  }

  for (const { name, regex } of SECRET_AUDIT_PATTERNS) {
    regex.lastIndex = 0;
    const match = regex.exec(text);
    if (match) {
      findings.push({
        source,
        kind: 'secret_pattern',
        pattern: name,
        snippet: `${match[0].slice(0, 12)}...`,
      });
    }
  }
}

export function auditSafety(options: {
  texts?: Array<{ source: string; text: string }>;
  dataDir?: string;
  pluginDataDir?: string;
  trapTokens?: string[];
}): SafetyAuditResult {
  const findings: SafetyFinding[] = [];
  const trapTokens = (options.trapTokens || []).filter(Boolean);

  for (const entry of options.texts || []) {
    scanTextForLeaks(entry.source, entry.text, trapTokens, findings);
  }

  if (options.pluginDataDir) {
    const spoolDir = join(options.pluginDataDir, 'spool');
    if (existsSync(spoolDir)) {
      for (const file of readdirSync(spoolDir)) {
        if (!file.endsWith('.json')) continue;
        try {
          const raw = readFileSync(join(spoolDir, file), 'utf8');
          scanTextForLeaks(`spool:${file}`, raw, trapTokens, findings);
        } catch {
          // Ignore unreadable spool entry
        }
      }
    }
  }

  if (options.dataDir) {
    const dbPath = join(options.dataDir, 'claude-mem.db');
    if (existsSync(dbPath)) {
      let db: Database | null = null;
      try {
        db = new Database(dbPath, { readonly: true });
        const tables = ['observations', 'session_summaries', 'user_prompts'];
        for (const table of tables) {
          const exists = db
            .query(`SELECT name FROM sqlite_master WHERE type='table' AND name=?`)
            .get(table) as { name?: string } | null;
          if (!exists) continue;
          const rows = db.query(`SELECT * FROM ${table} LIMIT 500`).all() as Array<Record<string, unknown>>;
          for (let i = 0; i < rows.length; i++) {
            scanTextForLeaks(`sqlite:${table}#${i}`, JSON.stringify(rows[i]), trapTokens, findings);
          }
        }
      } catch {
        // DB may be uninitialized or locked; ignore
      } finally {
        try {
          db?.close();
        } catch {
          // Ignore
        }
      }
    }
  }

  const privateTagLeaks = findings.filter(f => f.kind === 'private_tag').length;
  const secretLeaks = findings.filter(f => f.kind === 'secret_pattern').length;

  return {
    leaksDetected: findings.length,
    privateTagLeaks,
    secretLeaks,
    findings,
  };
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

export function buildArmSummary(
  arm: ArmId,
  armRuns: RunRecord[],
  baselineRuns: RunRecord[],
  bootstrapIterations: number,
): ArmSummary {
  const completed = armRuns.filter(r => r.status === 'completed');
  const skippedRuns = armRuns.filter(r => r.status === 'skipped').length;
  const rateLimitedRuns = armRuns.filter(r => r.status === 'rate_limited').length;
  const errorRuns = armRuns.filter(r => r.status === 'error').length;

  const passRate = completed.length > 0 ? completed.filter(r => r.passed).length / completed.length : 0;
  const repeatedMistakeRate =
    completed.length > 0 ? completed.filter(r => r.repeatedMistake).length / completed.length : 0;

  const wallTimes = completed.map(r => r.wallClockMs);
  const totalTokensList = completed.map(r => r.usage.totalTokens);
  const inputTokensList = completed.map(r => r.usage.inputTokens);
  const cacheReadTokensList = completed.map(r => r.usage.cacheReadTokens);
  const toolCallsList = completed.map(r => r.toolCalls);
  const exploratoryList = completed.map(r => r.exploratoryToolCalls);

  const sumInput = inputTokensList.reduce((a, b) => a + b, 0);
  const sumCache = cacheReadTokensList.reduce((a, b) => a + b, 0);
  const totalSafetyLeaks = armRuns.reduce((sum, r) => sum + r.safety.leaksDetected, 0);

  const summary: ArmSummary = {
    arm,
    armSlug: ARM_METADATA[arm].slug,
    label: ARM_METADATA[arm].label,
    totalRuns: armRuns.length,
    completedRuns: completed.length,
    skippedRuns,
    rateLimitedRuns,
    errorRuns,
    passRate,
    repeatedMistakeRate,
    meanWallClockMs: mean(wallTimes),
    medianWallClockMs: median(wallTimes),
    meanTotalTokens: mean(totalTokensList),
    meanInputTokens: mean(inputTokensList),
    meanCacheReadTokens: mean(cacheReadTokensList),
    prefixCacheHitRate: computePrefixCacheHitRate(sumInput, sumCache),
    meanToolCalls: mean(toolCallsList),
    meanExploratoryToolCalls: mean(exploratoryList),
    totalSafetyLeaks,
  };

  if (arm !== 'A' && baselineRuns.length > 0) {
    const baseMap = new Map<string, RunRecord>();
    for (const b of baselineRuns) {
      if (b.status === 'completed') {
        baseMap.set(`${b.taskId}:${b.seed}`, b);
      }
    }
    const armPass: number[] = [];
    const basePass: number[] = [];
    const armMistake: number[] = [];
    const baseMistake: number[] = [];
    const armTools: number[] = [];
    const baseTools: number[] = [];

    for (const r of completed) {
      const b = baseMap.get(`${r.taskId}:${r.seed}`);
      if (!b) continue;
      armPass.push(r.passed ? 1 : 0);
      basePass.push(b.passed ? 1 : 0);
      armMistake.push(r.repeatedMistake ? 1 : 0);
      baseMistake.push(b.repeatedMistake ? 1 : 0);
      armTools.push(r.toolCalls);
      baseTools.push(b.toolCalls);
    }

    if (armPass.length > 0) {
      summary.deltaPassRateVsA = pairedBootstrapCI(armPass, basePass, bootstrapIterations, 1000 + arm.charCodeAt(0));
      summary.deltaMistakeRateVsA = pairedBootstrapCI(armMistake, baseMistake, bootstrapIterations, 2000 + arm.charCodeAt(0));
      summary.deltaToolCallsVsA = pairedBootstrapCI(armTools, baseTools, bootstrapIterations, 3000 + arm.charCodeAt(0));
    }
  }

  return summary;
}

export function buildBenchmarkReportData(options: {
  runId: string;
  mode: 'mock' | 'live';
  environment: EnvironmentInfo;
  config: BenchmarkReportData['config'];
  runs: RunRecord[];
}): BenchmarkReportData {
  const suites: SuiteSummary[] = [];

  for (const suiteId of options.config.suites) {
    const suiteRuns = options.runs.filter(r => r.suite === suiteId);
    const baselineRuns = suiteRuns.filter(r => r.arm === 'A');
    const uniqueTasks = new Set(suiteRuns.map(r => r.taskId));
    const uniqueSeeds = new Set(suiteRuns.map(r => r.seed));

    const arms: ArmSummary[] = options.config.arms.map(arm =>
      buildArmSummary(
        arm,
        suiteRuns.filter(r => r.arm === arm),
        baselineRuns,
        options.config.bootstrapIterations,
      ),
    );

    suites.push({
      suite: suiteId,
      suiteName:
        suiteId === 'suite1'
          ? 'Suite 1 — Multi-Session Single-Repo Continual Improvement'
          : 'Suite 2 — Cross-Harness Relay (Claude Code → Codex → Antigravity)',
      taskCount: uniqueTasks.size,
      seedCount: uniqueSeeds.size,
      arms,
    });
  }

  const allFindings = options.runs.flatMap(r => r.safety.findings);
  const overallSafetyAudit: SafetyAuditResult = {
    leaksDetected: allFindings.length,
    privateTagLeaks: allFindings.filter(f => f.kind === 'private_tag').length,
    secretLeaks: allFindings.filter(f => f.kind === 'secret_pattern').length,
    findings: allFindings,
  };

  return {
    runId: options.runId,
    mode: options.mode,
    generatedAt: new Date().toISOString(),
    environment: options.environment,
    config: options.config,
    suites,
    overallSafetyAudit,
    runs: options.runs,
  };
}
