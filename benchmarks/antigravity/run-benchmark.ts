#!/usr/bin/env bun
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { collectEnvironmentInfo, executeLiveTaskRun, executeMockTaskRun } from './drivers.js';
import { renderBenchmarkMarkdown } from './report.js';
import { buildBenchmarkReportData } from './scoring.js';
import { SUITE1_TASKS } from './tasks/suite1-multi-session.js';
import { SUITE2_TASKS } from './tasks/suite2-cross-harness-relay.js';
import type { ArmId, BenchmarkReportData, BenchmarkTask, RunMode, RunRecord, SuiteId } from './types.js';

export const BENCHMARK_DIR = resolve(import.meta.dir);
export const REPO_ROOT = resolve(BENCHMARK_DIR, '../..');
export const DEFAULT_RESULTS_DIR = join(BENCHMARK_DIR, 'results');
export const DEFAULT_SUMMARY_JSON = join(BENCHMARK_DIR, 'summary.json');
export const DEFAULT_REPORT_MD = join(REPO_ROOT, 'docs', 'benchmarks', 'antigravity-report.md');

export interface CliOptions {
  mode: RunMode;
  suites: SuiteId[];
  arms: ArmId[];
  tasks: number;
  seeds: number;
  outPath: string;
  reportPath: string;
  resultsDir: string;
  companionMockPath?: string;
  writeReport: boolean;
}

export function parseCliArgs(argv: string[]): CliOptions {
  let mode: RunMode = 'mock';
  let suiteArg = 'all';
  let armsArg = 'A,B,C,D';
  let tasks = 15;
  let seeds: number | undefined;
  let outPath = DEFAULT_SUMMARY_JSON;
  let reportPath = DEFAULT_REPORT_MD;
  let outExplicit = false;
  let reportExplicit = false;
  let resultsDir = DEFAULT_RESULTS_DIR;
  let companionMockPath: string | undefined;
  let writeReport = true;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${arg}`);
      return argv[++i];
    };
    if (arg === '--mode') {
      const v = next();
      if (v !== 'mock' && v !== 'live') throw new Error(`Invalid --mode: ${v}`);
      mode = v;
    } else if (arg === '--suite') {
      suiteArg = next();
    } else if (arg === '--arms') {
      armsArg = next();
    } else if (arg === '--tasks') {
      tasks = Math.max(1, Number.parseInt(next(), 10));
    } else if (arg === '--seeds') {
      seeds = Math.max(1, Number.parseInt(next(), 10));
    } else if (arg === '--out') {
      outPath = resolve(next());
      outExplicit = true;
    } else if (arg === '--report') {
      reportPath = resolve(next());
      reportExplicit = true;
    } else if (arg === '--results-dir') {
      resultsDir = resolve(next());
    } else if (arg === '--companion-mock') {
      companionMockPath = resolve(next());
    } else if (arg === '--no-report') {
      writeReport = false;
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: bun benchmarks/antigravity/run-benchmark.ts [--mode mock|live] [--suite all|suite1|suite2] [--arms A,B,C,D] [--tasks N] [--seeds N] [--out path] [--report path]',
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  const suites: SuiteId[] =
    suiteArg === 'all'
      ? ['suite1', 'suite2']
      : suiteArg === 'suite1' || suiteArg === 'suite2'
        ? [suiteArg]
        : (() => {
            throw new Error(`Invalid --suite: ${suiteArg}`);
          })();

  const arms = armsArg
    .split(',')
    .map(s => s.trim().toUpperCase())
    .filter(Boolean) as ArmId[];
  for (const a of arms) {
    if (!['A', 'B', 'C', 'D'].includes(a)) {
      throw new Error(`Invalid arm in --arms: ${a}`);
    }
  }
  if (arms.length === 0) throw new Error('At least one arm must be specified');

  const resolvedSeeds = seeds ?? (mode === 'mock' ? 3 : 1);
  const resolvedReportPath = outExplicit && !reportExplicit ? join(dirname(outPath), 'antigravity-report.md') : reportPath;

  return {
    mode,
    suites,
    arms,
    tasks,
    seeds: resolvedSeeds,
    outPath,
    reportPath: resolvedReportPath,
    resultsDir,
    companionMockPath,
    writeReport,
  };
}

function buildCompactSummary(data: BenchmarkReportData): BenchmarkReportData {
  // Keep compact summary JSON committed without gigantic raw transcripts
  return {
    ...data,
    runs: data.runs.map(r => ({
      ...r,
      steps: r.steps.map(s => ({
        ...s,
        responseText: s.responseText.slice(0, 280),
      })),
    })),
  };
}

export async function runBenchmark(options: CliOptions): Promise<BenchmarkReportData> {
  const runId = `bench-${options.mode}-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  const envInfo = await collectEnvironmentInfo();

  const selectedTasks: BenchmarkTask[] = [];
  if (options.suites.includes('suite1')) {
    selectedTasks.push(...SUITE1_TASKS.slice(0, options.tasks));
  }
  if (options.suites.includes('suite2')) {
    selectedTasks.push(...SUITE2_TASKS.slice(0, options.tasks));
  }

  const runs: RunRecord[] = [];
  mkdirSync(options.resultsDir, { recursive: true });

  for (let tIdx = 0; tIdx < selectedTasks.length; tIdx++) {
    const task = selectedTasks[tIdx];
    for (let seed = 0; seed < options.seeds; seed++) {
      for (const arm of options.arms) {
        if (options.mode === 'mock') {
          const rec = await executeMockTaskRun({
            runId,
            task,
            taskIndex: tIdx,
            arm,
            seed,
            resultsDir: options.resultsDir,
          });
          runs.push(rec);
        } else {
          console.log(`[live] ${task.suite}/${task.id} Arm ${arm} seed=${seed} ...`);
          const rec = await executeLiveTaskRun({
            runId,
            task,
            arm,
            seed,
            envInfo,
            resultsDir: options.resultsDir,
          });
          console.log(
            `[live] -> status=${rec.status} passed=${rec.passed} repeatedMistake=${rec.repeatedMistake} tokens=${rec.usage.totalTokens} cacheRead=${rec.usage.cacheReadTokens} leaks=${rec.safety.leaksDetected}`,
          );
          runs.push(rec);
        }
      }
    }
  }

  const reportData = buildBenchmarkReportData({
    runId,
    mode: options.mode,
    environment: envInfo,
    config: {
      suites: options.suites,
      arms: options.arms,
      tasksRequested: options.tasks,
      seedsRequested: options.seeds,
      bootstrapIterations: 2000,
    },
    runs,
  });

  const compactSummary = buildCompactSummary(reportData);
  const outIsMd = options.outPath.endsWith('.md');
  const jsonTarget = outIsMd ? DEFAULT_SUMMARY_JSON : options.outPath;

  mkdirSync(dirname(jsonTarget), { recursive: true });
  writeFileSync(jsonTarget, JSON.stringify(compactSummary, null, 2) + '\n', 'utf8');

  let companionMock: BenchmarkReportData | undefined;
  if (options.companionMockPath && existsSync(options.companionMockPath)) {
    try {
      companionMock = JSON.parse(readFileSync(options.companionMockPath, 'utf8')) as BenchmarkReportData;
    } catch {
      companionMock = undefined;
    }
  }

  if (options.writeReport) {
    const mdTarget = outIsMd ? options.outPath : options.reportPath;
    mkdirSync(dirname(mdTarget), { recursive: true });
    writeFileSync(mdTarget, renderBenchmarkMarkdown(reportData, companionMock), 'utf8');
  }

  return compactSummary;
}

if (import.meta.main) {
  const opts = parseCliArgs(process.argv.slice(2));
  const data = await runBenchmark(opts);
  console.log(`\nBenchmark completed: runId=${data.runId} mode=${data.mode} runs=${data.runs.length}`);
  for (const suite of data.suites) {
    console.log(`\n${suite.suiteName} (tasks=${suite.taskCount}, seeds=${suite.seedCount}):`);
    for (const arm of suite.arms) {
      const ciStr = arm.deltaPassRateVsA
        ? ` | deltaVsA=${(arm.deltaPassRateVsA.meanDelta * 100).toFixed(1)}pp [${(arm.deltaPassRateVsA.ciLow * 100).toFixed(1)}, ${(arm.deltaPassRateVsA.ciHigh * 100).toFixed(1)}]`
        : '';
      console.log(
        `  Arm ${arm.arm} (${arm.armSlug}): pass=${(arm.passRate * 100).toFixed(1)}% (${arm.completedRuns}/${arm.totalRuns}) | mistake=${(arm.repeatedMistakeRate * 100).toFixed(1)}% | cacheHit=${(arm.prefixCacheHitRate * 100).toFixed(1)}% | leaks=${arm.totalSafetyLeaks}${ciStr}`,
      );
    }
  }
  console.log(`\nSummary JSON: ${opts.outPath}`);
  if (opts.writeReport) console.log(`Report Markdown: ${opts.reportPath}`);
}
