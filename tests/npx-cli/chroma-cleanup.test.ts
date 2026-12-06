import { afterEach, beforeEach, expect, it, spyOn } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runChromaCleanup } from '../../src/npx-cli/commands/chroma-cleanup.js';
import { legacyChromaCheck } from '../../src/npx-cli/commands/doctor.js';

let dataDir: string;
let indexDir: string;
let database: string;
let marker: string;

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'chroma-cleanup-test-'));
  indexDir = join(dataDir, 'chroma');
  database = join(dataDir, 'claude-mem.db');
  marker = join(dataDir, 'chroma-sync-state.json');
  mkdirSync(join(indexDir, 'index'), { recursive: true });
  writeFileSync(join(indexDir, 'index', 'sample.bin'), 'x'.repeat(123));
  writeFileSync(database, 'keep');
  writeFileSync(marker, 'keep');
});

afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

it('reports the old index size and the cleanup command without deleting the index', async () => {
  expect(await legacyChromaCheck(dataDir)).toMatchObject({
    detail: expect.stringMatching(/123 B.*cleanup --chroma/),
  });
  expect(existsSync(indexDir)).toBe(true);
});

it('prints the size before confirmation and keeps the index when the user declines', async () => {
  const log = spyOn(console, 'log').mockImplementation(() => {});
  try {
    await runChromaCleanup(dataDir, { yes: false, dryRun: false }, async () => {
      expect(log.mock.calls.flat().join(' ')).toContain('123 B');
      return false;
    });
    expect(existsSync(indexDir)).toBe(true);
  } finally {
    log.mockRestore();
  }
});

it.each([false, true])('deletes only the old index after approval (explicit --yes: %s)', async yes => {
  let asked = false;
  await runChromaCleanup(dataDir, { yes, dryRun: false }, async () => {
    asked = true;
    return true;
  });
  expect(asked).toBe(!yes);
  expect(existsSync(indexDir)).toBe(false);
  expect(existsSync(database)).toBe(true);
  expect(existsSync(marker)).toBe(true);
});

it('preserves the index when previewing even with --yes', async () => {
  await runChromaCleanup(dataDir, { yes: true, dryRun: true });
  expect(existsSync(indexDir)).toBe(true);
});

it('leaves a dead-owner writer lock in place for legacy workers that may reclaim it', async () => {
  const legacy = Bun.spawn([process.execPath, '-e', 'process.exit(0)']);
  expect(await legacy.exited).toBe(0);
  const lock = join(indexDir, '.claude-mem-chroma-writer.lock');
  const original = JSON.stringify({ pid: legacy.pid });
  writeFileSync(lock, original);
  await expect(runChromaCleanup(dataDir, { yes: true, dryRun: false })).rejects.toThrow('legacy Chroma writer lock is present');
  expect(readFileSync(lock, 'utf8')).toBe(original);
  expect(existsSync(join(indexDir, 'index', 'sample.bin'))).toBe(true);
  expect(existsSync(database)).toBe(true);
});

it('refuses deletion when a legacy writer claims the index during confirmation', async () => {
  const lock = join(indexDir, '.claude-mem-chroma-writer.lock');
  await expect(runChromaCleanup(dataDir, { yes: false, dryRun: false }, async () => {
    writeFileSync(lock, JSON.stringify({ pid: process.pid, ownerId: 'legacy-worker', dataDir: indexDir,
      acquiredAt: new Date().toISOString() }));
    return true;
  })).rejects.toThrow('legacy Chroma writer lock is present');
  expect(existsSync(lock)).toBe(true);
  expect(existsSync(join(indexDir, 'index', 'sample.bin'))).toBe(true);
});

it.each([false, true])('runs cleanup from the npx entry point with or without an old worker (installed: %s)', installed => {
  const cli = join(import.meta.dir, '../../src/npx-cli/index.ts');
  const worker = join(dataDir, 'old-plugin', 'scripts', 'worker-service.cjs');
  if (installed) {
    mkdirSync(join(dataDir, 'old-plugin', 'scripts'), { recursive: true });
    writeFileSync(worker, "console.error('Unknown flag: --chroma'); process.exit(1);");
  }
  const result = Bun.spawnSync([process.execPath, cli, 'cleanup', '--chroma', '--yes'], {
    cwd: dataDir,
    env: { ...process.env, HOME: dataDir, USERPROFILE: dataDir, CLAUDE_CONFIG_DIR: join(dataDir, 'claude'),
      CLAUDE_MEM_DATA_DIR: dataDir, CLAUDE_MEM_TELEMETRY: '0', CLAUDE_MEM_WORKER_SCRIPT_PATH: worker },
    stdout: 'pipe', stderr: 'pipe',
  });
  expect(result.exitCode).toBe(0);
  expect(result.stdout.toString()).toContain('Legacy Chroma index removed.');
  expect(existsSync(indexDir)).toBe(false);
});

it('refuses a symlink in place of the old index directory', async () => {
  if (process.platform === 'win32') return;
  const target = join(dataDir, 'keep-dir');
  rmSync(indexDir, { recursive: true });
  mkdirSync(target);
  symlinkSync(target, indexDir, 'dir');
  await expect(runChromaCleanup(dataDir, { yes: true, dryRun: false })).rejects.toThrow();
  expect(existsSync(indexDir)).toBe(true);
  expect(existsSync(target)).toBe(true);
});

it('requires an explicit confirmation when cleanup runs without a terminal', () => {
  const worker = join(import.meta.dir, '../../src/services/worker-service.ts');
  const run = (args: string[]) => Bun.spawnSync([process.execPath, worker, 'cleanup', '--chroma', ...args], {
    env: { ...process.env, CLAUDE_MEM_DATA_DIR: dataDir, CLAUDE_MEM_WORKER_PORT: '39581' },
    stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
  });

  const preview = run([]);
  expect(preview.exitCode).toBe(0);
  expect(preview.stdout.toString()).toContain('Use --yes to confirm');
  expect(existsSync(indexDir)).toBe(true);

  const confirmed = run(['--yes']);
  expect(confirmed.exitCode).toBe(0);
  expect(existsSync(indexDir)).toBe(false);
  expect(existsSync(database)).toBe(true);
  expect(existsSync(marker)).toBe(true);
});
