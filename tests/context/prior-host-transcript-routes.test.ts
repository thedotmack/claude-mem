import { describe, expect, it } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const fixture = String.raw`
  import express from 'express';
  import { mkdirSync, writeFileSync } from 'node:fs';
  import { join } from 'node:path';
  import { ModeManager } from './src/services/domain/ModeManager.ts';
  import { cwdToDashed } from './src/services/context/ObservationCompiler.ts';
  ModeManager.getInstance().loadMode('code');
  const cwd = '/owned/host-project';
  const dir = join(process.env.CLAUDE_CONFIG_DIR, 'projects', cwdToDashed(cwd));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'prior-host.jsonl'), JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'The prior host response.' }] } }) + '\n');
  if (process.env.TRANSCRIPT_ACTIVE === 'true') writeFileSync(join(dir, 'current-host.jsonl'), JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'The active host response.' }] } }) + '\n');
  const app = express(); app.use(express.json());
  let cleanup = async () => {};
  let cache, store, runtime;
  if (process.env.TRANSCRIPT_ROUTE_KIND === 'server') {
    const pg = (await import('pg')).default;
    const { bootstrapServerPostgresSchema, createPostgresStorageRepositories } = await import('./src/storage/postgres/index.ts');
    const { ServerV1PostgresRoutes } = await import('./src/server/routes/v1/ServerV1PostgresRoutes.ts');
    const { createHash } = await import('node:crypto');
    const schema = 'transcript_' + crypto.randomUUID().replaceAll('-', '_');
    const admin = new pg.Pool({ connectionString: process.env.CLAUDE_MEM_TEST_POSTGRES_URL });
    await admin.query('CREATE SCHEMA ' + schema);
    const pool = new pg.Pool({ connectionString: process.env.CLAUDE_MEM_TEST_POSTGRES_URL, options: '-c search_path=' + schema });
    cleanup = async () => { await pool.end(); await admin.query('DROP SCHEMA ' + schema + ' CASCADE'); await admin.end(); };
    await bootstrapServerPostgresSchema(pool);
    const repos = createPostgresStorageRepositories(pool);
    const team = await repos.teams.create({ name: 'Owned transcript team' });
    const project = await repos.projects.create({ teamId: team.id, name: 'Owned transcript project' });
    const session = await repos.sessions.create({ teamId: team.id, projectId: project.id, externalSessionId: 'prior-host', contentSessionId: 'prior-host', platformSource: 'claude' });
    await repos.observations.create({ teamId: team.id, projectId: project.id, serverSessionId: session.id, kind: 'discovery', content: 'An observed fact', metadata: { title: 'Observed fact', project: 'project', concepts: ['how-it-works'] } });
    await repos.auth.createApiKey({ keyHash: createHash('sha256').update('owned-fixture-key').digest('hex'), teamId: team.id, projectId: project.id, actorId: 'owned-fixture-actor', name: 'Owned fixture key', scopes: ['memories:read'] });
    new ServerV1PostgresRoutes({ pool, queueManager: {}, authMode: 'api-key' }).setupRoutes(app);
    runtime = { projectId: project.id, serverSessionId: session.id };
  } else {
    const { SessionStore } = await import('./src/services/sqlite/SessionStore.ts');
    const { SearchRoutes } = await import('./src/services/worker/http/routes/SearchRoutes.ts');
    const { ContextCacheService } = await import('./src/services/worker/ContextCacheService.ts');
    store = new SessionStore(join(process.env.CLAUDE_MEM_DATA_DIR, 'claude-mem.db'));
    const session = store.createSDKSession('prior-host', 'project', 'prompt');
    store.updateMemorySessionId(session, 'prior-observer');
    store.storeObservation('prior-observer', 'project', { type: 'discovery', title: 'Observed fact', subtitle: null, narrative: 'An observed fact', facts: [], concepts: ['how-it-works'], files_read: [], files_modified: [] }, 1);
    if (process.env.TRANSCRIPT_ACTIVE === 'true') {
      const active = store.createSDKSession('current-host', 'project', 'prompt');
      store.updateMemorySessionId(active, 'current-observer');
      store.storeObservation('current-observer', 'project', { type: 'discovery', title: 'Active fact', subtitle: null, narrative: 'A current fact', facts: [], concepts: ['how-it-works'], files_read: [], files_modified: [] }, 1, 0, Date.now() + 1000);
    }
    let routes;
    cache = new ContextCacheService({ renderVariant: keys => routes.renderContextVariant(keys), expandProjectReadKeys: keys => store.getProjectReadKeys(keys) });
    routes = new SearchRoutes({ getSessionStore: () => store }, cache);
    cache.start(); routes.setupRoutes(app);
    cleanup = async () => { cache.stop(); store.close(); };
  }
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const baseUrl = 'http://127.0.0.1:' + server.address().port;
  try {
    if (runtime) {
      const { ServerClient } = await import('./src/services/hooks/server-client.ts');
      const { generateServerContextWithStats } = await import('./src/services/context/ContextBuilder.ts');
      const client = new ServerClient({ serverBaseUrl: baseUrl, apiKey: 'owned-fixture-key' });
      const rows = await client.contextObservations({ projectId: runtime.projectId, folderProjects: ['project'] });
      const render = session_id => generateServerContextWithStats(
        { runtime: 'server', projectId: runtime.projectId, serverBaseUrl: baseUrl, client },
        { projects: ['project'], cwd, session_id },
      );
      const prior = await render('current-host');
      const same = await render('prior-host');
      console.log(JSON.stringify({
        text: prior.text, sameSessionText: same.text,
        host: rows.observations[0].contentSessionId, distinct: runtime.serverSessionId !== 'prior-host',
      }));
    } else {
      const text = await (await fetch(baseUrl + '/api/context/inject?' + new URLSearchParams({ projects: 'project', cwd, sessionId: 'current-host' }))).text();
      const { emitContextInvalidation } = await import('./src/shared/context-invalidation.ts');
      const { contextCacheKeys, listContextCacheFiles, readContextCache } = await import('./src/shared/context-cache.ts');
      emitContextInvalidation({ projects: ['project'] }, 'owned-fixture');
      await cache.flushPendingRenders();
      const cached = readContextCache(contextCacheKeys(['project'], undefined, false, cwd), Date.now());
      let other;
      if (process.env.TRANSCRIPT_ACTIVE === 'true') {
        other = await (await fetch(baseUrl + '/api/context/inject?' + new URLSearchParams({ projects: 'project', cwd, sessionId: 'other-host' }))).text();
      }
      console.log(JSON.stringify({ text, cached: cached?.body, other, variants: cache.knownVariantCount(), files: listContextCacheFiles().length }));
    }
  } finally { await new Promise(resolve => server.close(resolve)); await cleanup(); }
`;

function run(kind: string, active = false, enabledBy: 'settings' | 'env' = 'settings'): any {
  const dir = mkdtempSync(join(tmpdir(), 'prior-transcript-route-'));
  try {
    mkdirSync(join(dir, 'data'));
    writeFileSync(join(dir, 'data', 'settings.json'), JSON.stringify({
      CLAUDE_MEM_WELCOME_HINT_ENABLED: 'false',
      ...(enabledBy === 'settings' ? { CLAUDE_MEM_CONTEXT_SHOW_LAST_MESSAGE: 'true' } : {}),
    }));
    const env: Record<string, string | undefined> = { ...process.env, TRANSCRIPT_ROUTE_KIND: kind, TRANSCRIPT_ACTIVE: String(active), CLAUDE_MEM_DATA_DIR: join(dir, 'data'), CLAUDE_CONFIG_DIR: join(dir, 'config') };
    delete env.CLAUDE_MEM_CONTEXT_SHOW_LAST_MESSAGE;
    if (enabledBy === 'env') env.CLAUDE_MEM_CONTEXT_SHOW_LAST_MESSAGE = 'true';
    const result = Bun.spawnSync([process.execPath, '-e', fixture], { cwd: join(import.meta.dir, '../..'), env, stdout: 'pipe', stderr: 'pipe' });
    if (result.exitCode !== 0) throw new Error(new TextDecoder().decode(result.stderr));
    return JSON.parse(new TextDecoder().decode(result.stdout).trim().split('\n').at(-1)!);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

// The live answer carries a reply chosen for the asking session; the cached
// block (the hook's fallback while the worker is down) never carries one.
function expectCachedWithoutReply(result: any) {
  expect(result.variants).toBe(1);
  expect(result.files).toBe(1);
  expect(result.cached).toContain('Observed fact');
  expect(result.cached).not.toContain('host response');
}

describe('prior host transcript in production context routes', () => {
  it('uses the host cwd for live worker rendering and caches only the block without the reply', () => {
    const result = run('worker');
    expect(result.text).toContain('The prior host response.');
    expectCachedWithoutReply(result);
  });
  it('excludes an active host transcript in live clear or compact context', () => {
    const result = run('worker', true);
    expect(result.text).toContain('The prior host response.');
    expect(result.text).not.toContain('The active host response.');
    expectCachedWithoutReply(result);
    expect(result.other).toContain('The active host response.');
  });
  it('honors the setting when only the environment turns it on', () => {
    // The worker route read the settings file alone, so the asking session
    // was not excluded and its own reply came back under "Previously".
    const result = run('worker', true, 'env');
    expect(result.text).toContain('The prior host response.');
    expect(result.text).not.toContain('The active host response.');
    expectCachedWithoutReply(result);
  });
  (process.env.CLAUDE_MEM_TEST_POSTGRES_URL ? it : it.skip)('carries the host identity through real Postgres, HTTP, and the server renderer', () => {
    const result = run('server');
    expect(result.distinct).toBe(true);
    expect(result.host).toBe('prior-host');
    expect(result.text).toContain('The prior host response.');
    // The observation still belongs in the timeline, but a session is never its own prior host.
    expect(result.sameSessionText).toContain('Observed fact');
    expect(result.sameSessionText).not.toContain('The prior host response.');
  });
});
