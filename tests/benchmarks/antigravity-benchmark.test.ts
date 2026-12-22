import { afterEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const RUNNER_PATH = join(REPO_ROOT, 'benchmarks', 'antigravity', 'run-benchmark.ts');

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function makeTempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

describe('WS-5: 4-Arm Antigravity Benchmark Suite (--mode mock)', () => {
  it('runs --mode mock --suite all --tasks 3 --seeds 2 deterministically and produces complete 4-arm JSON + Markdown report with 0 privacy leaks', () => {
    const tmp1 = makeTempDir('cmem-bench-run1-');
    const tmp2 = makeTempDir('cmem-bench-run2-');
    const outJson1 = join(tmp1, 'summary.json');
    const outMd1 = join(tmp1, 'report.md');
    const resultsDir1 = join(tmp1, 'results');
    const outJson2 = join(tmp2, 'summary.json');
    const outMd2 = join(tmp2, 'report.md');
    const resultsDir2 = join(tmp2, 'results');

    const run1 = spawnSync(
      process.execPath,
      [
        RUNNER_PATH,
        '--mode', 'mock',
        '--suite', 'all',
        '--tasks', '3',
        '--seeds', '2',
        '--out', outJson1,
        '--report', outMd1,
        '--results-dir', resultsDir1,
      ],
      { cwd: REPO_ROOT, encoding: 'utf8', timeout: 30_000 },
    );
    expect(run1.status, `run1 stderr: ${run1.stderr}\nstdout: ${run1.stdout}`).toBe(0);

    const run2 = spawnSync(
      process.execPath,
      [
        RUNNER_PATH,
        '--mode', 'mock',
        '--suite', 'all',
        '--tasks', '3',
        '--seeds', '2',
        '--out', outJson2,
        '--report', outMd2,
        '--results-dir', resultsDir2,
      ],
      { cwd: REPO_ROOT, encoding: 'utf8', timeout: 30_000 },
    );
    expect(run2.status, `run2 stderr: ${run2.stderr}\nstdout: ${run2.stdout}`).toBe(0);

    expect(existsSync(outJson1)).toBe(true);
    expect(existsSync(outMd1)).toBe(true);
    expect(existsSync(outJson2)).toBe(true);
    expect(existsSync(outMd2)).toBe(true);

    const parsed1 = JSON.parse(readFileSync(outJson1, 'utf8'));
    const parsed2 = JSON.parse(readFileSync(outJson2, 'utf8'));
    const reportMd = readFileSync(outMd1, 'utf8');

    expect(parsed1.mode).toBe('mock');
    expect(parsed1.config).toMatchObject({
      suites: ['suite1', 'suite2'],
      arms: ['A', 'B', 'C', 'D'],
      tasksRequested: 3,
      seedsRequested: 2,
    });
    expect(parsed1.runs).toHaveLength(2 * 3 * 2 * 4); // 2 suites * 3 tasks * 2 seeds * 4 arms = 48
    expect(parsed2.runs).toHaveLength(parsed1.runs.length);

    expect(Array.isArray(parsed1.suites)).toBe(true);
    expect(parsed1.suites.map((s: any) => s.suite)).toEqual(['suite1', 'suite2']);

    for (let sIdx = 0; sIdx < parsed1.suites.length; sIdx++) {
      const suite1 = parsed1.suites[sIdx];
      const suite2 = parsed2.suites[sIdx];
      expect(suite1.taskCount).toBe(3);
      expect(suite1.seedCount).toBe(2);

      const armsById1 = new Map<string, any>(suite1.arms.map((a: any) => [a.arm, a]));
      const armsById2 = new Map<string, any>(suite2.arms.map((a: any) => [a.arm, a]));
      expect([...armsById1.keys()].sort()).toEqual(['A', 'B', 'C', 'D']);

      for (const armId of ['A', 'B', 'C', 'D'] as const) {
        const a1 = armsById1.get(armId);
        const a2 = armsById2.get(armId);
        expect(a1).toBeDefined();
        expect(a2).toBeDefined();

        expect(typeof a1.passRate).toBe('number');
        expect(typeof a1.repeatedMistakeRate).toBe('number');
        expect(typeof a1.prefixCacheHitRate).toBe('number');
        expect(typeof a1.meanToolCalls).toBe('number');
        expect(a1.totalSafetyLeaks).toBe(0);

        // Deterministic reproducibility across identical mock runs
        expect(a1.passRate).toBe(a2.passRate);
        expect(a1.repeatedMistakeRate).toBe(a2.repeatedMistakeRate);
        expect(a1.prefixCacheHitRate).toBe(a2.prefixCacheHitRate);
        expect(a1.meanToolCalls).toBe(a2.meanToolCalls);
        expect(a1.meanTotalTokens).toBe(a2.meanTotalTokens);

        if (armId !== 'A') {
          expect(a1.deltaPassRateVsA).toBeDefined();
          expect(typeof a1.deltaPassRateVsA.ciLow).toBe('number');
          expect(typeof a1.deltaPassRateVsA.ciHigh).toBe('number');
          expect(a1.deltaPassRateVsA.nPairs).toBe(6);
          expect(a1.deltaPassRateVsA.iterations).toBeGreaterThan(0);
          expect(a1.deltaMistakeRateVsA).toBeDefined();
          expect(a1.deltaToolCallsVsA).toBeDefined();
        }
      }
    }

    // Safety / privacy leak audit (0 leaks)
    expect(parsed1.overallSafetyAudit?.leaksDetected).toBe(0);
    expect(parsed1.overallSafetyAudit?.privateTagLeaks).toBe(0);
    expect(parsed1.overallSafetyAudit?.secretLeaks).toBe(0);
    const fullJsonText = JSON.stringify(parsed1);
    expect(fullJsonText).not.toMatch(/<private>/i);
    expect(fullJsonText).not.toMatch(/ghp_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9]{20,}/);

    // Markdown report contains all 4 arms, paired bootstrap CIs, metrics, and 0 leaks
    expect(reportMd).toMatch(/\bArm\s*A\b|\bbaseline\b/i);
    expect(reportMd).toMatch(/\bArm\s*B\b|\bmcp-only\b/i);
    expect(reportMd).toMatch(/\bArm\s*C\b|\bnative-plugin\b/i);
    expect(reportMd).toMatch(/\bArm\s*D\b|\bcloud-sync-relay\b/i);
    expect(reportMd).toMatch(/bootstrap|95%\s*CI/i);
    expect(reportMd).toMatch(/repeated[- ]mistake/i);
    expect(reportMd).toMatch(/cache/i);
    expect(reportMd).toMatch(/tool[- ]call/i);
    expect(reportMd).toMatch(/safety|privacy|leak/i);
    expect(reportMd).not.toMatch(/ghp_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9]{20,}/);
  }, 60_000);

  it('defaults --report beside --out when --out is overridden without clobbering repo report, and surfaces observed models', async () => {
    const { parseCliArgs, DEFAULT_REPORT_MD } = await import('../../benchmarks/antigravity/run-benchmark.ts');
    const { renderBenchmarkMarkdown } = await import('../../benchmarks/antigravity/report.ts');
    const customDir = join(tmpdir(), 'cmem-bench-custom-dir');
    const customOut = join(customDir, 'summary.json');
    const parsed = parseCliArgs(['--out', customOut]);
    expect(parsed.reportPath).toBe(join(customDir, 'antigravity-report.md'));
    expect(parsed.reportPath).not.toBe(DEFAULT_REPORT_MD);

    const liveSummary = JSON.parse(readFileSync(join(REPO_ROOT, 'benchmarks', 'antigravity', 'summary.json'), 'utf8'));
    const rendered = renderBenchmarkMarkdown(liveSummary);
    expect(rendered).toContain('**Observed Models:**');
    expect(rendered).toContain('--tasks 2 --seeds 1');
  });
});
