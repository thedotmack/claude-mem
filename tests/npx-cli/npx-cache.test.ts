import { afterEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  DEFAULT_NPX_KEEP_VERSIONS,
  planNpxCachePrune,
  pruneNpxCacheSafely,
  readNpxCacheEntries,
  removeNpxCacheEntries,
  resolveNpmCacheRoot,
} from '../../src/npx-cli/utils/npx-cache.js';

const HOUR_MS = 3_600_000;

function seedEntry(
  npxRoot: string,
  key: string,
  version: string,
  mtimeMs = Date.now() - 48 * HOUR_MS,
  options: { dependencies?: Record<string, string>; packages?: string[] } = {},
) {
  const entryDir = join(npxRoot, key);
  const dir = join(entryDir, 'node_modules', 'claude-mem');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'claude-mem', version }));
  const root: Record<string, unknown> = { dependencies: options.dependencies ?? { 'claude-mem': `^${version}` } };
  if (options.packages !== undefined) root._npx = { packages: options.packages };
  writeFileSync(join(entryDir, 'package.json'), JSON.stringify(root));
  utimesSync(entryDir, new Date(mtimeMs), new Date(mtimeMs));
  return entryDir;
}

function writeState(dataDir: string, state: unknown) {
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, 'auto-update-state.json'), typeof state === 'string' ? state : JSON.stringify(state));
}

function runningAttempt(startedAt: number, extra: Record<string, unknown> = {}) {
  return {
    inFlightAttempt: {
      targetVersion: '17.12.0', previousVersion: '17.11.0', startedAt,
      supervisorPid: 4242, supervisorDeadlineMs: 600_000, ...extra,
    },
  };
}

let scratch: string;
afterEach(() => { if (scratch) rmSync(scratch, { recursive: true, force: true }); });

describe('resolveNpmCacheRoot', () => {
  it('prefers npm_config_cache in any case, expands ~ per platform, and falls back to platform defaults', () => {
    expect(resolveNpmCacheRoot({ NPM_CONFIG_CACHE: '/custom/cache' }, 'linux', '/home/u')).toBe('/custom/cache');
    expect(resolveNpmCacheRoot({ npm_config_cache: '/lower', NPM_CONFIG_CACHE: '/upper' }, 'linux', '/home/u')).toBe('/lower');
    expect(resolveNpmCacheRoot({ npm_config_cache: '~/cache' }, 'linux', '/home/u')).toBe('/home/u/cache');
    expect(resolveNpmCacheRoot({ npm_config_cache: '~\\cache' }, 'win32', 'C:\\Users\\u')).toBe('C:\\Users\\u\\cache');
    expect(resolveNpmCacheRoot({}, 'linux', '/home/u')).toBe('/home/u/.npm');
    expect(resolveNpmCacheRoot({ LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' }, 'win32', 'C:\\Users\\u')).toBe('C:\\Users\\u\\AppData\\Local\\npm-cache');
    expect(resolveNpmCacheRoot({}, 'win32', 'C:\\Users\\u')).toBe('C:\\Users\\u\\AppData\\Local\\npm-cache');
  });
});

describe('readNpxCacheEntries and planNpxCachePrune', () => {
  it('reads only valid claude-mem entries in a deterministic order and plans by version, running CLI, grace and segment boundary', () => {
    scratch = mkdtempSync(join(tmpdir(), 'cmem-npx-'));
    const npxRoot = join(scratch, '_npx');
    mkdirSync(npxRoot, { recursive: true });
    const now = Date.UTC(2026, 11, 16, 12, 0, 0);
    seedEntry(npxRoot, 'aaa', '17.11.0', now - 48 * HOUR_MS, { packages: ['claude-mem@latest'] });
    seedEntry(npxRoot, 'bbb', '17.11.0', now - 48 * HOUR_MS);
    seedEntry(npxRoot, 'ccc', '17.5.0', now - 48 * HOUR_MS);
    seedEntry(npxRoot, 'ddd', '17.3.3', now - HOUR_MS); // recent grace
    seedEntry(npxRoot, 'ccc-other', '17.2.0', now - 48 * HOUR_MS); // neighbour prefix of ccc
    mkdirSync(join(npxRoot, 'other', 'node_modules', 'other'), { recursive: true });
    writeFileSync(join(npxRoot, 'other', 'node_modules', 'other', 'package.json'), '{"name":"other","version":"1.0.0"}');
    mkdirSync(join(npxRoot, 'broken', 'node_modules', 'claude-mem'), { recursive: true });
    writeFileSync(join(npxRoot, 'broken', 'node_modules', 'claude-mem', 'package.json'), '{');
    seedEntry(npxRoot, 'latest', 'latest', now - 48 * HOUR_MS); // invalid version
    seedEntry(npxRoot, 'shared', '17.4.0', now - 48 * HOUR_MS, {
      dependencies: { 'claude-mem': '^17.4.0', 'is-odd': '^3.0.1' },
      packages: ['claude-mem@17.4.0', 'is-odd@3.0.1'],
    });
    seedEntry(npxRoot, 'multi-spec', '17.4.1', now - 48 * HOUR_MS, {
      packages: ['claude-mem@17.4.1', 'is-odd@3.0.1'],
    });
    if (process.platform !== 'win32') {
      const outside = join(scratch, 'outside'); mkdirSync(outside);
      symlinkSync(outside, join(npxRoot, 'link'), 'dir');
    }

    const entries = readNpxCacheEntries(npxRoot);
    expect(entries.map(e => e.key)).toEqual(['aaa', 'bbb', 'ccc', 'ddd', 'ccc-other']);
    expect(DEFAULT_NPX_KEEP_VERSIONS).toBe(1);
    expect(readNpxCacheEntries(join(scratch, 'missing'))).toEqual([]);

    const ccc = entries.find(e => e.key === 'ccc')!;
    const scriptDir = join(ccc.path, 'node_modules', 'claude-mem', 'dist', 'npx-cli');
    mkdirSync(scriptDir, { recursive: true });
    const script = join(scriptDir, 'index.js');
    writeFileSync(script, '');
    const withRunning = planNpxCachePrune(entries, { now, runningScriptPath: script });
    expect(withRunning.prune.map(e => e.key)).toEqual(['ccc-other']); // ccc running-cli, ddd recent, aaa/bbb newest
    expect(withRunning.keep.find(k => k.entry.key === 'ccc')?.reason).toBe('running-cli');
    expect(withRunning.keep.filter(k => k.reason === 'newest-version').map(k => k.entry.key).sort()).toEqual(['aaa', 'bbb']);

    const withoutRunning = planNpxCachePrune(entries, { now, runningScriptPath: null });
    expect(withoutRunning.prune.map(e => e.key)).toEqual(['ccc', 'ccc-other']);
    expect(withoutRunning.keep.find(k => k.entry.key === 'ddd')?.reason).toBe('recent');
    expect(planNpxCachePrune([...entries].reverse(), { now, runningScriptPath: null })).toEqual(withoutRunning);
    expect(planNpxCachePrune(entries, { now, keepVersions: 2, runningScriptPath: null }).prune.map(e => e.key)).toEqual(['ccc-other']);
    expect(planNpxCachePrune(entries, { now, keepVersions: 0, runningScriptPath: null }).prune.map(e => e.key)).toEqual(['ccc', 'ccc-other']);
  });
});

describe('removeNpxCacheEntries and pruneNpxCacheSafely', () => {
  it('orders prerelease identifiers numerically when choosing which versions to keep', () => {
    scratch = mkdtempSync(join(tmpdir(), 'cmem-npx-prerelease-'));
    const npxRoot = join(scratch, '_npx');
    mkdirSync(npxRoot, { recursive: true });
    const now = Date.UTC(2026, 11, 16, 12, 0, 0);
    seedEntry(npxRoot, 'old-beta', '18.0.0-beta.9', now - 48 * HOUR_MS);
    seedEntry(npxRoot, 'new-beta', '18.0.0-beta.10', now - 48 * HOUR_MS);
    const entries = readNpxCacheEntries(npxRoot);
    const plan = planNpxCachePrune(entries, { now, runningScriptPath: null });
    expect(plan.keep.map(k => k.entry.key)).toEqual(['new-beta']);
    expect(plan.prune.map(e => e.key)).toEqual(['old-beta']);
  });

  it('removes only canonical direct claude-mem children and refuses symlinks, outside keys and fabricated non-claude entries', () => {
    scratch = mkdtempSync(join(tmpdir(), 'cmem-npx-rm-'));
    const npxRoot = join(scratch, '_npx');
    seedEntry(npxRoot, 'good', '17.5.0');
    seedEntry(npxRoot, 'other', '17.4.0');
    const shared = seedEntry(npxRoot, 'shared', '17.6.0', Date.now() - 48 * HOUR_MS, {
      dependencies: { 'claude-mem': '^17.6.0', 'is-odd': '^3.0.1' },
    });
    const target = join(scratch, 'outside'); mkdirSync(target);
    if (process.platform !== 'win32') symlinkSync(target, join(npxRoot, 'evil'), 'dir');
    const fake = join(npxRoot, 'fake'); mkdirSync(join(fake, 'node_modules', 'other'), { recursive: true });
    writeFileSync(join(fake, 'node_modules', 'other', 'package.json'), '{"name":"other","version":"17.5.0"}');
    const entries = readNpxCacheEntries(npxRoot);
    const goodEntry = entries.find(e => e.key === 'good')!;
    const result = removeNpxCacheEntries(npxRoot, [
      ...entries,
      { ...goodEntry, key: 'evil', path: join(npxRoot, 'evil') },
      { ...goodEntry, key: '../outside', path: target },
      { ...goodEntry, key: 'fake', path: fake },
      { ...goodEntry, key: 'shared', path: shared },
    ]);
    expect(result.removed.map(e => e.key).sort()).toEqual(['good', 'other']);
    expect(result.failed.map(f => f.entry.key).sort()).toEqual(['../outside', 'evil', 'fake', 'shared']);
    expect(existsSync(target)).toBe(true);
    expect(existsSync(shared)).toBe(true);
    if (process.platform !== 'win32') expect(existsSync(join(npxRoot, 'evil'))).toBe(true);
    expect(existsSync(fake)).toBe(true);
  });

  it('detects a same-version directory replaced after reading and continues with the other entries', () => {
    scratch = mkdtempSync(join(tmpdir(), 'cmem-npx-replace-'));
    const npxRoot = join(scratch, '_npx');
    const good = seedEntry(npxRoot, 'good', '17.5.0');
    seedEntry(npxRoot, 'other', '17.4.0');
    const spare = seedEntry(join(scratch, 'spare-root'), 'good', '17.5.0'); // same version, different inode
    const entries = readNpxCacheEntries(npxRoot);
    const original = entries.find(e => e.key === 'good')!;
    rmSync(good, { recursive: true, force: true });
    renameSync(spare, good); // replaced by a different real directory carrying the same version
    const result = removeNpxCacheEntries(npxRoot, entries);
    if (original.ino !== 0) {
      expect(result.removed.map(e => e.key)).toEqual(['other']);
      expect(result.failed.map(f => f.entry.key)).toEqual(['good']);
      expect(existsSync(good)).toBe(true);
    } else {
      // Windows may report ino 0; the manifest re-read is then the only identity check.
      expect(result.removed.map(e => e.key).sort()).toEqual(['good', 'other']);
      expect(existsSync(good)).toBe(false);
    }
  });

  it('blocks all pruning, including dry-run, while an attempt is running or the state is corrupt/unreadable', () => {
    scratch = mkdtempSync(join(tmpdir(), 'cmem-npx-guard-'));
    const npxRoot = join(scratch, '_npx');
    const old = seedEntry(npxRoot, 'old', '17.3.3');
    seedEntry(npxRoot, 'new', '17.11.0');
    const now = Date.UTC(2026, 11, 16, 12, 0, 0);
    const runningDir = join(scratch, 'running');
    writeState(runningDir, runningAttempt(now));
    for (const dryRun of [false, true]) {
      const outcome = pruneNpxCacheSafely({ npxRoot, now, dataDir: runningDir, isProcessAlive: () => true, runningScriptPath: null, dryRun });
      expect(outcome.blocked).not.toBeNull();
      expect(outcome.result).toBeNull();
      expect(existsSync(old)).toBe(true);
    }
    const corruptDir = join(scratch, 'corrupt'); writeState(corruptDir, '{');
    expect(pruneNpxCacheSafely({ npxRoot, now, dataDir: corruptDir, isProcessAlive: () => true, runningScriptPath: null }).blocked).not.toBeNull();
    const deadWithinDeadlineDir = join(scratch, 'dead-within-deadline'); writeState(deadWithinDeadlineDir, runningAttempt(now));
    expect(pruneNpxCacheSafely({ npxRoot, now, dataDir: deadWithinDeadlineDir, isProcessAlive: () => false, runningScriptPath: null }).blocked).not.toBeNull();
    const stillRunningDir = join(scratch, 'still-running'); writeState(stillRunningDir, {
      inFlightAttempt: null,
      lastAttemptOutcome: {
        result: 'restore_failed', targetVersion: '17.12.0', previousVersion: '17.11.0', finishedAt: now,
        failureStage: 'installer-still-running', fixCommandWhen: 'once-the-running-update-has-finished',
      },
    });
    expect(pruneNpxCacheSafely({ npxRoot, now, dataDir: stillRunningDir, isProcessAlive: () => true, runningScriptPath: null }).blocked).not.toBeNull();
    const invalidDir = join(scratch, 'invalid'); writeState(invalidDir, { inFlightAttempt: 'bogus' });
    expect(pruneNpxCacheSafely({ npxRoot, now, dataDir: invalidDir, isProcessAlive: () => true, runningScriptPath: null }).blocked).not.toBeNull();
    const unreadableDir = join(scratch, 'unreadable'); mkdirSync(join(unreadableDir, 'auto-update-state.json'), { recursive: true });
    expect(pruneNpxCacheSafely({ npxRoot, now, dataDir: unreadableDir, isProcessAlive: () => true, runningScriptPath: null }).blocked).not.toBeNull();
    expect(existsSync(old)).toBe(true);
  });

  it('allows pruning after interrupted, never-started or resolved attempts, and handles dry-run normally', () => {
    scratch = mkdtempSync(join(tmpdir(), 'cmem-npx-allowed-'));
    const npxRoot = join(scratch, '_npx');
    const now = Date.UTC(2026, 11, 16, 12, 0, 0);
    seedEntry(npxRoot, 'new', '17.11.0', now - 48 * HOUR_MS);
    const seedOld = () => seedEntry(npxRoot, 'old', '17.3.3', now - 48 * HOUR_MS);
    const cases = [
      { state: runningAttempt(now - 2 * 600_000), alive: () => false }, // interrupted past the supervisor deadline
      { state: runningAttempt(now - 2 * 600_000, { supervisorPid: null }), alive: () => true }, // never-started
      { state: runningAttempt(now, { resolvedAt: now + 1 }), alive: () => true }, // resolved
      { state: { inFlightAttempt: null, lastAttemptOutcome: {
        result: 'restore_failed', targetVersion: '17.12.0', previousVersion: '17.11.0', finishedAt: now,
        failureStage: 'installer-still-running', resolvedAt: now + 1,
      } }, alive: () => true }, // still-running outcome resolved
    ];
    for (const [index, { state, alive }] of cases.entries()) {
      seedOld();
      const dataDir = join(scratch, `case-${index}`);
      writeState(dataDir, state);
      const outcome = pruneNpxCacheSafely({ npxRoot, now, dataDir, isProcessAlive: alive, runningScriptPath: null });
      expect(outcome.blocked).toBeNull();
      expect(outcome.result?.removed.map(e => e.key)).toEqual(['old']);
    }
    seedOld();
    const dry = pruneNpxCacheSafely({ npxRoot, now, dataDir: join(scratch, 'missing'), isProcessAlive: () => true, dryRun: true, runningScriptPath: null });
    expect(dry.blocked).toBeNull();
    expect(dry.result).toBeNull();
    expect(existsSync(join(npxRoot, 'old'))).toBe(true);
    const real = pruneNpxCacheSafely({ npxRoot, now, dataDir: join(scratch, 'missing'), isProcessAlive: () => true, runningScriptPath: null });
    expect(real.result?.removed.map(e => e.key)).toEqual(['old']);
    expect(readdirSync(npxRoot)).toEqual(['new']);
  });
});
