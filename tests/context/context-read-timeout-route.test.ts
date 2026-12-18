import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import express from 'express';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ContextReadPausedError, ContextReadTimeoutError } from '../../src/services/context/ContextReadWorkerClient.js';
import { SearchRoutes } from '../../src/services/worker/http/routes/SearchRoutes.js';
import { ContextCacheService } from '../../src/services/worker/ContextCacheService.js';
import { contextCacheKeys } from '../../src/shared/context-cache.js';
import { logger } from '../../src/utils/logger.js';
import { SearchManager } from '../../src/services/worker/SearchManager.js';
import { FormattingService } from '../../src/services/worker/FormattingService.js';
import { TimelineService } from '../../src/services/worker/TimelineService.js';
import { SessionSearch } from '../../src/services/sqlite/SessionSearch.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';

async function inject(contextReader: unknown, query = 'projects=app'): Promise<{ status: number; body: unknown }> {
  const routes = new SearchRoutes({ getSessionStore: () => ({ getLocalSyncDeviceId: () => '' }) } as any, undefined, null, contextReader as any);
  const app = express();
  routes.setupRoutes(app);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  try {
    const port = (server.address() as AddressInfo).port;
    const response = await fetch(`http://127.0.0.1:${port}/api/context/inject?${query}`);
    return { status: response.status, body: await response.json() };
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

function readerThatFails(error: Error): unknown {
  const fail = () => Promise.reject(error);
  return { render: fail, workState: fail, hasObservations: fail, readKeys: fail, projectsForCwd: fail };
}

describe('context injection when a context read runs past the deadline', () => {
  const sunk: unknown[] = [];
  let dataDir: string;
  let previousDataDir: string | undefined;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'context-read-timeout-'));
    previousDataDir = process.env.CLAUDE_MEM_DATA_DIR;
    // recordLiveRender persists the variant even when its body is uncacheable.
    // Keep it out of the data root shared with other test files.
    process.env.CLAUDE_MEM_DATA_DIR = dataDir;
  });

  afterEach(() => {
    logger.setErrorSink(null);
    sunk.length = 0;
    if (previousDataDir === undefined) delete process.env.CLAUDE_MEM_DATA_DIR;
    else process.env.CLAUDE_MEM_DATA_DIR = previousDataDir;
    rmSync(dataDir, { recursive: true, force: true });
  });

  it.each([
    ['projects', 'projects=app'],
    ['cwd only', 'cwd=%2Ftmp%2Fapp'],
  ])('answers 500 without an error-tracking exception when the request names %s', async (_label, query) => {
    logger.setErrorSink(error => sunk.push(error));

    const result = await inject(readerThatFails(new ContextReadTimeoutError(120_000, 'render', 80_000, 40_000)), query);

    expect(result).toEqual({ status: 500, body: { error: 'Context reader timed out after 120000ms (method=render, queued=80000ms, running=40000ms)' } });
    expect(sunk).toHaveLength(0);
  });

  it('answers 503 without an error-tracking exception while renders are paused behind stuck ones', async () => {
    logger.setErrorSink(error => sunk.push(error));

    const result = await inject(readerThatFails(new ContextReadPausedError('render')));

    expect(result.status).toBe(503);
    expect(sunk).toHaveLength(0);
  });

  it('still reports any other reader failure to error tracking', async () => {
    logger.setErrorSink(error => sunk.push(error));

    const result = await inject(readerThatFails(new Error('Context reader exited with code 1')));

    expect(result.status).toBe(500);
    expect(sunk.length).toBeGreaterThan(0);
  });

  const semantic = ['/api/context/semantic', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ q: 'why does the context reader time out so often', project: 'app' }),
  }] as const;
  const search = ['/api/search?query=reader&project=app&format=json', {}] as const;
  const searchByDate = ['/api/search?query=reader&project=app&format=json&orderBy=date_desc', {}] as const;
  const exported = ['/api/search?query=reader&project=app&format=export', {}] as const;
  const timedOut = new ContextReadTimeoutError(120_000, 'searchObservations', 0, 120_000);
  const paused = new ContextReadPausedError('searchObservations');
  const broken = new Error('database disk image is malformed');
  it.each([
    ['per-prompt recall: a timed-out read', semantic, timedOut, 200, false],
    ['per-prompt recall: a paused read', semantic, paused, 200, false],
    ['per-prompt recall: any other failure', semantic, broken, 200, true],
    ['search: a timed-out read', search, timedOut, 500, false],
    ['search: a paused read', search, paused, 500, false],
    ['search: any other failure', search, broken, 500, true],
    ['search by date: a timed-out read', searchByDate, timedOut, 500, false],
    ['search by date: any other failure', searchByDate, broken, 500, true],
    ['export: a timed-out read', exported, timedOut, 500, false],
    ['export: any other failure', exported, broken, 500, true],
  ] as const)('sends only real failures to error tracking (%s)', async (_label, [path, init], failure, status, reported) => {
    const fail = () => Promise.reject(failure);
    const store = new SessionStore(':memory:');
    const manager = new SearchManager(new SessionSearch(store.db), store, null, new FormattingService(), new TimelineService(),
      undefined, { searchObservations: fail, searchSessions: fail, searchUserPrompts: fail } as any);
    const app = express();
    app.use(express.json());
    new SearchRoutes(manager).setupRoutes(app);
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    logger.setErrorSink(error => sunk.push(error));
    try {
      const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, init);
      expect(response.status).toBe(status);
      expect(sunk.length > 0).toBe(reported);
    } finally {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
      store.close();
    }
  });

  it('logs a cache re-render that hits the deadline as a warning', async () => {
    logger.setErrorSink(error => sunk.push(error));
    let renders = 0;
    const service = new ContextCacheService({
      debounceMs: 10,
      renderVariant: () => {
        renders++;
        return Promise.reject(new ContextReadTimeoutError(120_000, 'workState', 0, 120_000));
      },
      expandProjectReadKeys: projects => projects,
    });
    service.recordLiveRender(contextCacheKeys(['timeout-cache-app'], undefined, false), { body: '', cacheable: false, readKeys: [] }, Date.now());
    service.setServable(false);
    service.setServable(true);
    await service.flushPendingRenders();
    service.stop();

    expect(renders).toBe(1);
    expect(sunk).toHaveLength(0);
  });
});
