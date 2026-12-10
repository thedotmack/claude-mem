import { describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const routeScript = `
  import express from 'express';
  import { mkdirSync, writeFileSync } from 'node:fs';
  import { join } from 'node:path';
  import { ModeManager } from './src/services/domain/ModeManager.ts';
  import { SessionStore } from './src/services/sqlite/SessionStore.ts';
  import { SearchRoutes } from './src/services/worker/http/routes/SearchRoutes.ts';
  import { DataRoutes } from './src/services/worker/http/routes/DataRoutes.ts';
  import { ContextCacheService } from './src/services/worker/ContextCacheService.ts';
  import { ContextReadWorkerClient } from './src/services/context/ContextReadWorkerClient.ts';
  import { contextCacheKeys, readContextCache } from './src/shared/context-cache.ts';
  import { paths } from './src/shared/paths.ts';
  import { resolveRuntimeContext } from './src/services/hooks/runtime-selector.ts';
  const directory = paths.dataDir();
  writeFileSync(join(directory, 'settings.json'), JSON.stringify({
    CLAUDE_MEM_RUNTIME: process.env.CLAUDE_MEM_RUNTIME,
    CLAUDE_MEM_CONTEXT_SHOW_LAST_MESSAGE: 'false', CLAUDE_MEM_WELCOME_HINT_ENABLED: 'true',
    CLAUDE_MEM_WORK_STATE_ENABLED: 'true', CLAUDE_MEM_WORKER_PORT: '1',
    CLAUDE_MEM_SERVER_URL: 'http://127.0.0.1:1', CLAUDE_MEM_SERVER_API_KEY: 'fixture-key', CLAUDE_MEM_SERVER_PROJECT_ID: 'fixture-project',
  }));
  ModeManager.getInstance().loadMode('code');
  Date.now = () => 1790000000000;
  const store = new SessionStore(join(directory, 'claude-mem.db'));
  store.appendWorkStateEntry({ project: 'app', listName: 'next', fields: { status: 'active', next: 'KEEP_RUNTIME_WORK_STATE' }, createdAtEpoch: 1700000000000 });
  const remoteEntry = store.appendWorkStateEntry({ project: 'app', listName: 'next', fields: { next: 'WRONG_REMOTE_WORK_STATE' }, createdAtEpoch: 1700000000000 });
  const remoteStatement = store.db.prepare('UPDATE work_state_entries SET origin_device_id = ?, origin_local_id = ? WHERE id = ?');
  try { remoteStatement.run('device-a', '7', remoteEntry); } finally { remoteStatement.finalize(); }
  store.setLocalSyncDeviceId('device-z');
  const deleteObservation = process.env.FIXTURE_DELETE_OBSERVATION === 'true';
  let observationId;
  if (process.env.FIXTURE_WITH_OBSERVATIONS === 'true' || deleteObservation) {
    const session = store.createSDKSession('route-content', 'app', 'route memory');
    store.ensureMemorySessionIdRegistered(session, 'route-memory');
    observationId = store.storeObservation('route-memory', 'app', { type: 'discovery', title: 'KEEP_ROUTE_RECORD', subtitle: null,
      facts: [], narrative: 'Route-level isolated memory.', concepts: ['how-it-works'], files_read: [], files_modified: [] }, 1).id;
  }
  if (deleteObservation) {
    store.storeSummary('route-memory', 'app', { request: 'Review the route', investigated: '', learned: '',
      completed: 'KEEP_SAVED_SUMMARY', next_steps: '', notes: null }, 1);
    const codex = store.createSDKSession('route-codex', 'app', 'different harness', undefined, 'codex');
    store.ensureMemorySessionIdRegistered(codex, 'route-codex-memory');
    store.storeSummary('route-codex-memory', 'app', { request: 'Other harness', investigated: '', learned: '',
      completed: 'KEEP_CODEX_SUMMARY', next_steps: '', notes: null }, 1);
    const promptOnly = store.createSDKSession('route-prompt-only', 'prompt-only', 'Opening question');
    store.saveUserPrompt('route-prompt-only', 1, 'Opening question', promptOnly);
  }
  const checkout = join(directory, 'checkout/app'); mkdirSync(checkout, { recursive: true });
  const manager = { getSessionStore: () => store };
  const reader = new ContextReadWorkerClient();
  const cache = new ContextCacheService({
    renderVariant: keys => wired.renderContextVariant(keys),
    expandProjectReadKeys: projects => process.env.FAIL_CACHE_KEYS === 'true'
      ? Promise.reject(new Error('Synthetic cache alias lookup failure'))
      : reader.readKeys(projects),
  });
  const wired = new SearchRoutes(manager, cache, null, reader);
  const inline = new SearchRoutes(manager);
  const wiredApp = express(); wired.setupRoutes(wiredApp);
  const inlineApp = express(); inline.setupRoutes(inlineApp);
  const app = express(); app.use('/wired', wiredApp); app.use('/inline', inlineApp);
  if (deleteObservation) {
    new DataRoutes({}, { ...manager, getCloudSync: () => null, getChromaSync: () => null },
      {}, { broadcast: () => {} }, {}, Date.now()).setupRoutes(app);
  }
  cache.start();
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  try {
    const query = new URLSearchParams({ cwd: checkout });
    const root = 'http://127.0.0.1:' + server.address().port;
    if (deleteObservation) {
      const inject = async (route, params) => {
        const response = await fetch(root + '/' + route + '/api/context/inject?' + params);
        if (!response.ok) throw new Error('Context HTTP ' + response.status + ': ' + await response.text());
        return response.text();
      };
      const scoped = new URLSearchParams(query);
      scoped.set('platformSource', 'claude');
      const original = await inject('wired', scoped);
      const deletion = await fetch(root + '/api/observation/' + observationId, { method: 'DELETE' });
      const deleted = await deletion.json();
      await cache.flushPendingRenders();
      const cachedBody = readContextCache(contextCacheKeys(['app'], 'claude', false, checkout))?.body;
      const wiredBody = await inject('wired', scoped);
      const inlineBody = await inject('inline', scoped);
      const allSources = await inject('wired', query);
      const wrongSource = await inject('wired', new URLSearchParams({ cwd: checkout, platformSource: 'gemini' }));
      const otherProject = await inject('wired', new URLSearchParams({ project: 'unrelated', platformSource: 'claude' }));
      const promptOnly = await inject('wired', new URLSearchParams({ project: 'prompt-only', platformSource: 'claude' }));
      console.log(JSON.stringify({ original, deleted, wiredBody, inlineBody, cachedBody, allSources, wrongSource, otherProject, promptOnly }));
    } else {
      const before = await fetch(root + '/inline/api/context/inject?' + query);
      const beforeBody = await before.text();
      const response = await fetch(root + '/wired/api/context/inject?' + query);
      const body = await response.text();
      const cached = readContextCache(contextCacheKeys(['app'], undefined, false));
      console.log(JSON.stringify({ runtime: resolveRuntimeContext().runtime, inlineStatus: before.status, status: response.status, body, sameBody: beforeBody === body, cached: Boolean(cached?.body.includes('KEEP_RUNTIME_WORK_STATE')), hasRecord: body.includes('KEEP_ROUTE_RECORD') }));
    }
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    cache.stop(); await reader.close(); store.close();
  }
  process.exit(0);
`;

it.each(['default', 'environment override', 'settings override'])('keeps the saved summary at SessionStart after the user deletes the only observation (%s data directory)', source => {
  const home = mkdtempSync(join(tmpdir(), 'claude-mem-summary-context-'));
  try {
    const defaultDirectory = join(home, '.claude-mem');
    const directory = source === 'default' ? defaultDirectory : join(home, 'custom-data');
    mkdirSync(directory);
    if (source === 'settings override') {
      mkdirSync(defaultDirectory);
      writeFileSync(join(defaultDirectory, 'settings.json'), JSON.stringify({ CLAUDE_MEM_DATA_DIR: directory }));
    }
    const env = { ...process.env };
    delete env.CLAUDE_MEM_DATA_DIR;
    if (source === 'environment override') env.CLAUDE_MEM_DATA_DIR = directory;
    const result = Bun.spawnSync([process.execPath, '-e', routeScript], {
      cwd: process.cwd(),
      env: { ...env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: home, CLAUDE_MEM_RUNTIME: 'worker',
        CLAUDE_MEM_MODES_DIR: join(process.cwd(), 'plugin/modes'), CLAUDE_MEM_TELEMETRY_ENABLED: 'false',
        CLAUDE_MEM_EXCLUDED_PROJECTS: '', FIXTURE_DELETE_OBSERVATION: 'true' },
    });
    if (result.exitCode !== 0) throw new Error(new TextDecoder().decode(result.stderr));
    const value = JSON.parse(new TextDecoder().decode(result.stdout).trim().split('\n').at(-1)!);
    expect(value.original).toContain('KEEP_ROUTE_RECORD');
    expect(value.deleted).toMatchObject({ success: true, kind: 'observation' });
    expect(value.wiredBody).toContain('KEEP_SAVED_SUMMARY');
    expect(value.wiredBody).not.toContain('KEEP_ROUTE_RECORD');
    expect(value.wiredBody).not.toContain('Other harness');
    expect(value.wiredBody).not.toContain('This project has no memory yet');
    expect(value.inlineBody).toBe(value.wiredBody);
    expect(value.cachedBody).toContain('KEEP_SAVED_SUMMARY');
    expect(value.cachedBody).not.toContain('KEEP_ROUTE_RECORD');
    expect(value.allSources).toContain('Other harness');
    expect(value.wrongSource).toContain('This project has no memory yet');
    expect(value.otherProject).toContain('This project has no memory yet');
    expect(value.promptOnly).toContain('This project has no memory yet');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 20_000);

describe('local context routes with an isolated reader', () => {
  it.each([
    ['worker runtime', 'worker', false],
    ['server runtime', 'server', false],
    ['server runtime with cache lookup failure', 'server', true],
  ] as const)('%s preserves the response', (_label, runtime, failCacheKeys) => {
    const directory = mkdtempSync(join(tmpdir(), 'claude-mem-reader-routes-'));
    try {
      writeFileSync(join(directory, 'settings.json'), JSON.stringify({
        CLAUDE_MEM_RUNTIME: runtime, CLAUDE_MEM_SERVER_URL: 'http://127.0.0.1:1',
        CLAUDE_MEM_SERVER_API_KEY: 'fixture-key', CLAUDE_MEM_SERVER_PROJECT_ID: 'fixture-project',
        CLAUDE_MEM_CONTEXT_SHOW_LAST_MESSAGE: 'false', CLAUDE_MEM_WELCOME_HINT_ENABLED: 'true', CLAUDE_MEM_WORK_STATE_ENABLED: 'true',
      }));
      const result = Bun.spawnSync([process.execPath, '-e', routeScript], {
        cwd: process.cwd(),
        env: { ...process.env, CLAUDE_MEM_DATA_DIR: directory, CLAUDE_CONFIG_DIR: directory, CLAUDE_MEM_RUNTIME: runtime,
          CLAUDE_MEM_MODES_DIR: join(process.cwd(), 'plugin/modes'), CLAUDE_MEM_TELEMETRY_ENABLED: 'false', CLAUDE_MEM_EXCLUDED_PROJECTS: '',
          CLAUDE_MEM_CONTEXT_SHOW_LAST_MESSAGE: 'false', CLAUDE_MEM_WELCOME_HINT_ENABLED: 'true', CLAUDE_MEM_WORK_STATE_ENABLED: 'true',
          FIXTURE_WITH_OBSERVATIONS: String(runtime === 'worker'), FAIL_CACHE_KEYS: String(failCacheKeys) },
      });
      if (result.exitCode !== 0) throw new Error(new TextDecoder().decode(result.stderr));
      const value = JSON.parse(new TextDecoder().decode(result.stdout).trim().split('\n').at(-1)!);
      expect(value.runtime).toBe(runtime);
      expect(value.inlineStatus).toBe(200);
      expect(value.status).toBe(200);
      expect(value.body).toContain('KEEP_RUNTIME_WORK_STATE');
      expect(value.body).not.toContain('WRONG_REMOTE_WORK_STATE');
      expect(value.hasRecord).toBe(runtime === 'worker');
      if (runtime === 'worker') expect(value.body).toContain('KEEP_ROUTE_RECORD');
      else expect(value.body).toContain('This project has no memory yet');
      expect(value.sameBody).toBe(true);
      expect(value.cached).toBe(!failCacheKeys);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }, 20_000);
});
