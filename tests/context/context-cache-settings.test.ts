import { expect, it } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Give the real settings route, cache index and on-disk variants their own data directory.
const fixture = String.raw`
  import express from 'express';
  import { once } from 'node:events';
  import { ContextCacheService } from './src/services/worker/ContextCacheService.ts';
  import { SettingsRoutes } from './src/services/worker/http/routes/SettingsRoutes.ts';
  import { contextCacheKeys, readContextCache } from './src/shared/context-cache.ts';

  const app = express();
  app.use(express.json());
  new SettingsRoutes({}).setupRoutes(app);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const save = async body => {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/settings', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(await response.text());
  };
  const service = new ContextCacheService({
    debounceMs: 60_000, expandProjectReadKeys: projects => projects,
    renderVariant: async () => ({ body: 'main', cacheable: true }),
  });
  service.start();
  try {
    const keys = contextCacheKeys(['checkout'], 'claude', false);
    const read = () => readContextCache(keys, Date.now())?.body ?? null;
    const old = { body: 'main and subagent', cacheable: true };
    await service.recordLiveRender(keys, old, Date.now());
    await save({ CLAUDE_MEM_LOG_LEVEL: 'DEBUG', CLAUDE_MEM_CONTEXT_MAIN_AGENT_ONLY: 'false' });
    const unchanged = read();

    const generation = service.removalGenerationNow();
    const sequence = service.beginRenderSequence();
    const started = Date.now();
    await save({ CLAUDE_MEM_CONTEXT_MAIN_AGENT_ONLY: 'true' });
    const immediate = read();
    await service.recordLiveRender(keys, old, started, generation, sequence);
    const late = read();
    await service.flushPendingRenders();
    console.log(JSON.stringify({ unchanged, immediate, late, refreshed: read() }));
  } finally {
    service.stop();
    server.close();
  }
`;

it('withdraws startup context on a filter change before the next session or a late render can reuse it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'context-cache-settings-'));
  try {
    const data = join(dir, 'data');
    mkdirSync(data);
    writeFileSync(join(data, 'settings.json'), JSON.stringify({ CLAUDE_MEM_CONTEXT_MAIN_AGENT_ONLY: 'false' }));
    const env: NodeJS.ProcessEnv = { ...process.env, CLAUDE_MEM_DATA_DIR: data, CLAUDE_CONFIG_DIR: join(dir, 'config') };
    delete env.CLAUDE_MEM_CONTEXT_MAIN_AGENT_ONLY;
    delete env.CLAUDE_MEM_LOG_LEVEL;
    const child = Bun.spawnSync([process.execPath, '-e', fixture], { cwd: join(import.meta.dir, '../..'), env });
    if (child.exitCode !== 0) throw new Error(child.stderr.toString());
    expect(JSON.parse(child.stdout.toString().trim().split('\n').at(-1)!)).toEqual({
      unchanged: 'main and subagent', immediate: null, late: null, refreshed: 'main',
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
