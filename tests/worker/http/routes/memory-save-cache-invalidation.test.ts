import { describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const fixture = String.raw`
import express from 'express';
import { join } from 'node:path';
import { SessionStore } from './src/services/sqlite/SessionStore.ts';
import { SessionSearch } from './src/services/sqlite/SessionSearch.ts';
import { SearchManager } from './src/services/worker/SearchManager.ts';
import { FormattingService } from './src/services/worker/FormattingService.ts';
import { TimelineService } from './src/services/worker/TimelineService.ts';
import { ContextCacheService } from './src/services/worker/ContextCacheService.ts';
import { SearchRoutes } from './src/services/worker/http/routes/SearchRoutes.ts';
import { MemoryRoutes } from './src/services/worker/http/routes/MemoryRoutes.ts';
import { ModeManager } from './src/services/domain/ModeManager.ts';
import { contextCacheKeys, readContextCache } from './src/shared/context-cache.ts';
import { onContextInvalidation } from './src/shared/context-invalidation.ts';

ModeManager.getInstance().loadMode('code');
const project = 'play1-cache-invalidation-proj';
const store = new SessionStore(join(process.env.CLAUDE_MEM_DATA_DIR, 'claude-mem.db'));
const dbManager = {
  getConnection: () => store.db,
  getSessionStore: () => store,
  getChromaSync: () => null,
  getCloudSync: () => null,
};
const searchManager = new SearchManager(
  new SessionSearch(store.db),
  store,
  null,
  new FormattingService(),
  new TimelineService(),
);

let searchRoutes;
const contextCache = new ContextCacheService({
  debounceMs: 60_000,
  expandProjectReadKeys: projects => store.getProjectReadKeys(projects),
  listCatalogProjects: () => store.getProjectCatalog().projects,
  renderVariant: keys => searchRoutes.renderContextVariant(keys),
});
searchRoutes = new SearchRoutes(searchManager, contextCache);
const memoryRoutes = new MemoryRoutes(dbManager, project, () => contextCache);

const app = express();
app.use(express.json());
searchRoutes.setupRoutes(app);
memoryRoutes.setupRoutes(app);
contextCache.start();

const server = app.listen(0, '127.0.0.1');
await new Promise(resolve => server.once('listening', resolve));
const address = server.address();
const baseUrl = 'http://127.0.0.1:' + address.port;
const keys = contextCacheKeys([project], undefined, false);

const events = [];
let cachePresentRightAfterRemovalEmit = null;
const unsub = onContextInvalidation(event => {
  events.push(event);
  if (event.reason === 'saveMemory' && event.kind === 'removal') {
    cachePresentRightAfterRemovalEmit = readContextCache(keys, Date.now()) !== null;
  }
});

try {
  // 1. Prime SessionStart / /api/context/inject cache before any observation exists.
  const firstInject = await (await fetch(baseUrl + '/api/context/inject?projects=' + encodeURIComponent(project))).text();
  const cachedBeforeSave = readContextCache(keys, Date.now())?.body ?? null;

  // 2. Save a memory via POST /api/memory/save with a sourceFingerprint.
  const saveRes = await fetch(baseUrl + '/api/memory/save', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      project,
      title: 'Pinpoint cache invalidation fix',
      text: 'Fixed redirect URI check and flushed SessionStart cache immediately.',
      metadata: { sourceFingerprint: 'fp-play1-unique-1' },
    }),
  });
  const saveJson = await saveRes.json();

  // 3. Immediately check both the cached SessionStart file and live /api/context/inject without worker restart or debounce wait.
  const cachedAfterSave = readContextCache(keys, Date.now())?.body ?? null;
  const secondInject = await (await fetch(baseUrl + '/api/context/inject?projects=' + encodeURIComponent(project))).text();

  // 4. Replay with the same sourceFingerprint must return duplicate:true and must NOT emit a removal invalidation.
  const eventCountBeforeReplay = events.length;
  const replayRes = await fetch(baseUrl + '/api/memory/save', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      project,
      title: 'Pinpoint cache invalidation fix',
      text: 'Fixed redirect URI check and flushed SessionStart cache immediately.',
      metadata: { sourceFingerprint: 'fp-play1-unique-1' },
    }),
  });
  const replayJson = await replayRes.json();
  const replayEvents = events.slice(eventCountBeforeReplay);

  console.log(JSON.stringify({
    firstInject,
    cachedBeforeSave,
    saveStatus: saveRes.status,
    saveJson,
    cachePresentRightAfterRemovalEmit,
    cachedAfterSave,
    secondInject,
    replayJson,
    saveEvents: events.slice(0, eventCountBeforeReplay),
    replayEvents,
  }));
} finally {
  unsub();
  contextCache.stop();
  await new Promise((resolve, reject) => server.close(err => (err ? reject(err) : resolve())));
  store.close();
}
`;

describe('MemoryRoutes POST /api/memory/save native CONTEXT_CACHE invalidation', () => {
  it('synchronously evicts stale cache, flushes re-warm, and serves new observation on immediate SessionStart/inject', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cm-play1-cache-inval-'));
    try {
      const run = Bun.spawnSync([process.execPath, '-e', fixture], {
        cwd: join(import.meta.dir, '../../../..'),
        env: {
          ...process.env,
          CLAUDE_MEM_DATA_DIR: join(dir, 'data'),
          CLAUDE_CONFIG_DIR: join(dir, 'config'),
          CLAUDE_MEM_WELCOME_HINT_ENABLED: 'true',
          CLAUDE_MEM_WORK_STATE_ENABLED: 'false',
          CLAUDE_MEM_CONTEXT_SHOW_LAST_MESSAGE: 'false',
        },
        stdout: 'pipe',
        stderr: 'pipe',
        timeout: 30_000,
      });
      if (run.exitCode !== 0) {
        throw new Error(new TextDecoder().decode(run.stderr));
      }
      const outcome = JSON.parse(new TextDecoder().decode(run.stdout).trim().split('\n').at(-1)!);

      expect(outcome.saveStatus).toBe(200);
      expect(outcome.saveJson.success).toBe(true);
      expect(outcome.saveJson.duplicate).toBeUndefined();

      // Before save, cache held the empty/welcome block.
      expect(outcome.firstInject).toContain('no memory yet');
      expect(outcome.cachedBeforeSave).not.toBeNull();
      expect(outcome.cachedBeforeSave).not.toContain('Pinpoint cache invalidation fix');

      // saveMemory emitted a 'removal' invalidation that synchronously deleted the stale file.
      expect(outcome.saveEvents).toContainEqual({
        scope: { projects: [ 'play1-cache-invalidation-proj' ] },
        reason: 'saveMemory',
        kind: 'removal',
      });
      expect(outcome.cachePresentRightAfterRemovalEmit).toBe(false);

      // Immediately after /api/memory/save responds (with 60s debounce!), both disk cache and live inject are fresh.
      expect(outcome.cachedAfterSave).toContain('Pinpoint cache invalidation fix');
      expect(outcome.secondInject).toContain('Pinpoint cache invalidation fix');

      // Duplicate replay does not emit removal invalidation.
      expect(outcome.replayJson.duplicate).toBe(true);
      expect(outcome.replayEvents).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
