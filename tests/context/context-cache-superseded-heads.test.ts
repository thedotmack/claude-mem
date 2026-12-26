import { describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// A child process, because the cache directory is fixed by CLAUDE_MEM_DATA_DIR at import.
const fixture = String.raw`
  import { mkdirSync, writeFileSync } from 'node:fs';
  import { join } from 'node:path';
  import { ContextCacheService } from './src/services/worker/ContextCacheService.ts';
  import { contextCacheDir, contextCacheKeys, readContextCache } from './src/shared/context-cache.ts';
  import { emitContextInvalidation } from './src/shared/context-invalidation.ts';
  const head = (branch, sha, refsDigest, repoRoot = '/work/repo') => ({ repoRoot, branch, headSha: sha.repeat(40), refsDigest });
  const keysFor = (branchHead, platform = 'claude') => contextCacheKeys(['repo'], platform, false, undefined, branchHead);
  const rendered = [];
  const open = () => new ContextCacheService({ debounceMs: 60000, expandProjectReadKeys: projects => projects,
    renderVariant: async keys => { rendered.push((keys.branchHead?.branch ?? 'none') + ':' + (keys.branchHead?.refsDigest ?? '')); return { body: 'RENDERED', cacheable: true }; } });
  const learn = (service, keys) => service.recordLiveRender(keys, { body: 'LIVE', cacheable: true }, Date.now());
  const save = async service => { rendered.length = 0; emitContextInvalidation({ projects: ['repo'] }, 'observation'); await service.flushPendingRenders(); return [...rendered].sort(); };
  const outcome = {};

  const service = open(); service.start();
  // One checkout over 20 minutes in a repository whose refs digest is a per-minute value.
  for (let minute = 0; minute < 20; minute++) learn(service, keysFor(head('main', 'a', 't' + minute)));
  outcome.perMinute = service.knownVariantCount();
  outcome.oldFile = readContextCache(keysFor(head('main', 'a', 't0')), Date.now());
  outcome.newFile = readContextCache(keysFor(head('main', 'a', 't19')), Date.now())?.body;
  outcome.savedOnce = await save(service);
  learn(service, keysFor(head('main', 'b', 't20')));
  outcome.afterCommit = service.knownVariantCount();
  // A slow request for the earlier head that finishes after the newer head was learned.
  const slowTicket = service.beginRenderSequence();
  const newest = keysFor(head('main', 'b', 't21'));
  service.recordLiveRender(newest, { body: 'NEWEST', cacheable: true }, Date.now(), undefined, service.beginRenderSequence());
  service.recordLiveRender(keysFor(head('main', 'a', 't19')), { body: 'SLOW', cacheable: true }, Date.now(), undefined, slowTicket);
  outcome.afterSlow = [service.knownVariantCount(), readContextCache(newest, Date.now())?.body];
  // A background refresh of the old head that starts after the request for the current head does not outrank it.
  const currentTicket = service.beginRenderSequence();
  await save(service);
  const current = keysFor(head('main', 'c', 't22'));
  service.recordLiveRender(current, { body: 'CURRENT', cacheable: true }, Date.now(), undefined, currentTicket);
  outcome.afterRefresh = [service.knownVariantCount(), readContextCache(current, Date.now())?.body];
  // A head a session only warmed, whether new or already known, outranks an earlier request too.
  const beforeWarm = service.beginRenderSequence();
  const warmed = keysFor(head('main', 'd', 't23'));
  service.warmVariant(warmed, ['repo'], service.beginRenderSequence());
  service.warmVariant(current, ['repo'], beforeWarm);
  const beforeRewarm = service.beginRenderSequence();
  service.warmVariant(warmed, ['repo'], service.beginRenderSequence());
  service.recordLiveRender(current, { body: 'SLOW', cacheable: true }, Date.now(), undefined, beforeRewarm);
  outcome.afterWarm = [await save(service), readContextCache(current, Date.now())];
  // Everything else about a request still names its own variant.
  learn(service, keysFor(head('feature', 'b', 't20')));
  learn(service, keysFor(head('main', 'b', 't20', '/work/other')));
  learn(service, keysFor(head('main', 'd', 't23'), 'codex'));
  learn(service, keysFor(undefined));
  outcome.distinct = service.knownVariantCount();
  service.stop();

  // An index an earlier version filled is reduced to the newest head at start.
  mkdirSync(contextCacheDir(), { recursive: true });
  writeFileSync(join(contextCacheDir(), 'variants.json'), JSON.stringify({ variants: [
    { keys: keysFor(head('main', 'c', 't32')), learnedAtEpochMs: 3 },
    { keys: keysFor(head('main', 'a', 't30')), learnedAtEpochMs: 1 },
    { keys: keysFor(head('main', 'b', 't31')), learnedAtEpochMs: 2 },
  ] }));
  rendered.length = 0;
  const restarted = open(); restarted.start(); await restarted.flushPendingRenders();
  outcome.restarted = [...rendered]; outcome.restartedCount = restarted.knownVariantCount();
  restarted.stop();
  console.log(JSON.stringify(outcome));
`;

describe('context cache variants of one checkout at earlier heads (#8154)', () => {
  it('keeps only the newest head per checkout and branch, so a save re-renders it once', () => {
    const dir = mkdtempSync(join(tmpdir(), 'context-cache-heads-'));
    try {
      const run = Bun.spawnSync([process.execPath, '-e', fixture], {
        cwd: join(import.meta.dir, '../..'), env: { ...process.env, CLAUDE_MEM_DATA_DIR: join(dir, 'data'), CLAUDE_CONFIG_DIR: join(dir, 'config') }, stdout: 'pipe', stderr: 'pipe',
      });
      if (run.exitCode !== 0) throw new Error(new TextDecoder().decode(run.stderr));
      expect(JSON.parse(new TextDecoder().decode(run.stdout).trim().split('\n').at(-1)!)).toEqual({
        perMinute: 1, oldFile: null, newFile: 'LIVE', savedOnce: ['main:t19'],
        afterCommit: 1, afterSlow: [1, 'NEWEST'], afterRefresh: [1, 'CURRENT'], afterWarm: [['main:t23'], null], distinct: 5, restarted: ['main:t32'], restartedCount: 1,
      });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
