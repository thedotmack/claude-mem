import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import express from 'express';
import { EventEmitter, once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ContextReadRequest } from '../../src/services/context/ContextReadProtocol.js';
import { ContextReadWorkerClient } from '../../src/services/context/ContextReadWorkerClient.js';
import { ModeManager } from '../../src/services/domain/ModeManager.js';
import { ContextCacheService } from '../../src/services/worker/ContextCacheService.js';
import { SearchRoutes } from '../../src/services/worker/http/routes/SearchRoutes.js';
import { contextCacheKeys, readContextCache } from '../../src/shared/context-cache.js';
import { emitContextInvalidation } from '../../src/shared/context-invalidation.js';

const turn = () => new Promise<void>(resolve => setImmediate(resolve));
const keys = contextCacheKeys(['repo'], undefined, false);
const deadline = 53_421;

class ReaderThread extends EventEmitter {
  ref() {}
  unref() {}
  async terminate() { return 0; }
  postMessage(request: ContextReadRequest) {
    const projects = request.method === 'render' ? request.input.context?.projects
      : 'projects' in request.input ? request.input.projects : [];
    const background = projects?.[0] === 'repo';
    posts.push({ thread: this, id: request.id, method: request.method, background });
    events.emit('post');
    if (!background || holdRefresh) return;
    const results: Record<string, unknown> = {
      readKeys: ['repo'], workState: [], hasObservations: true, render: { text: 'fresh', stats: null, readKeys: ['repo'] },
    };
    this.answer(request.id, results[request.method]);
  }
  answer(id: number, result: unknown) { this.emit('message', { id, ok: true, result }); }
}

let posts: { thread: ReaderThread; id: number; method: string; background: boolean }[];
const backgroundReads = () => posts.filter(p => p.background).map(p => p.method);
const events = new EventEmitter();
let holdRefresh: boolean;
let reader: ContextReadWorkerClient;
let cache: ContextCacheService;
let server: Server;
let url: string;
let directory: string;
const timers = new Map<number, () => void>();
let restoreTimer: () => void;
const prior = new Map<string, string | undefined>();

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'context-priority-'));
  for (const [key, value] of Object.entries({
    CLAUDE_MEM_DATA_DIR: directory, CLAUDE_MEM_RUNTIME: 'worker',
    CLAUDE_MEM_WORK_STATE_ENABLED: 'true', CLAUDE_MEM_WELCOME_HINT_ENABLED: 'true',
  })) {
    prior.set(key, process.env[key]);
    process.env[key] = value;
  }
  ModeManager.getInstance().loadMode('code');
  posts = [];
  holdRefresh = false;
  reader = new ContextReadWorkerClient({ createWorker: () => new ReaderThread(), requestTimeoutMs: deadline });
  cache = new ContextCacheService({
    debounceMs: 60_000,
    expandProjectReadKeys: projects => reader.readKeys(projects),
    renderVariant: keys => {
      events.emit('refresh');
      return routes.renderContextVariant(keys);
    },
  });
  const routes = new SearchRoutes({ getSessionStore: () => ({ getLocalSyncDeviceId: () => '' }) } as any, cache, null, reader);
  cache.start();
  cache.recordLiveRender(keys, { body: 'old', cacheable: true, readKeys: keys.projects }, Date.now());
  const app = express();
  app.use((req, res, next) => {
    req.once('aborted', () => events.emit('close'));
    res.once('close', () => events.emit('close'));
    next();
  });
  routes.setupRoutes(app);
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/api/context/inject?';
  const real = globalThis.setTimeout;
  const clock = spyOn(globalThis, 'setTimeout').mockImplementation((fn, ms, ...args) => {
    if (ms === deadline || ms === 2_000) {
      timers.set(ms, () => fn(...args));
      return real(fn, 60_000, ...args);
    }
    return real(fn, ms, ...args);
  });
  restoreTimer = () => clock.mockRestore();
});

afterEach(async () => {
  restoreTimer();
  timers.clear();
  cache.stop();
  await reader.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  rmSync(directory, { recursive: true, force: true });
  for (const [key, value] of prior) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

async function inject(query = 'project=small&full=true') {
  const abort = new AbortController();
  const posted = once(events, 'post');
  const response = fetch(url + query, { signal: abort.signal }).catch(() => null);
  await posted;
  return { ...posts.at(-1)!, response, abort };
}

async function refresh() {
  const started = once(events, 'refresh');
  emitContextInvalidation({ projects: ['REPO'] }, 'storeObservations');
  const flushed = cache.flushPendingRenders();
  await started;
  await turn();
  return { flushed };
}

describe('live context injection during a cache refresh', () => {
  it('finishes the running lookup but leaves the reader to the whole injection, including cwd resolution', async () => {
    holdRefresh = true;
    const { flushed } = await refresh();
    const live = await inject('cwd=/checkout/small&full=true');
    expect(live.method).toBe('projectsForCwd');
    holdRefresh = false;
    posts[0].thread.answer(posts[0].id, []);
    await turn();
    expect(backgroundReads()).toEqual(['workState']);
    const state = once(events, 'post');
    live.thread.answer(live.id, ['small']);
    await state;
    expect(posts.at(-1)?.method).toBe('workState');
    const render = once(events, 'post');
    live.thread.answer(posts.at(-1)!.id, []);
    await render;
    expect(posts.at(-1)?.method).toBe('render');
    expect(backgroundReads()).toEqual(['workState']);
    live.thread.answer(posts.at(-1)!.id, { text: 'live', stats: null });
    expect(await (await live.response)?.text()).toBe('live');
    await flushed;
    expect(readContextCache(keys)?.body).toBe('fresh');
  });

  it.each(['failure', 'timeout', 'exit', 'cancel'] as const)('resumes a waiting refresh on %s', async reason => {
    const live = await inject();
    const { flushed } = await refresh();
    expect(backgroundReads()).toEqual([]);
    if (reason === 'cancel') {
      const closed = once(events, 'close');
      live.abort.abort();
      await closed;
    } else {
      if (reason === 'failure') live.thread.emit('message', { id: live.id, ok: false, error: { name: 'Error', message: 'failed' } });
      if (reason === 'timeout') timers.get(deadline)!();
      if (reason === 'exit') live.thread.emit('exit', 1);
      expect((await live.response)?.status).toBe(500);
    }
    await flushed;
    expect(readContextCache(keys)?.body).toBe('fresh');
    if (reason === 'timeout' || reason === 'exit') expect(posts.at(-1)?.thread).not.toBe(live.thread);
  });

  it('does not release another injection on a late reply after cancellation', async () => {
    const first = await inject();
    const second = await inject();
    const { flushed } = await refresh();
    const closed = once(events, 'close');
    first.abort.abort();
    await closed;
    first.thread.emit('message', { id: first.id, ok: false, error: { name: 'Error', message: 'late' } });
    await turn();
    expect(backgroundReads()).toEqual([]);
    second.thread.emit('exit', 1);
    await flushed;
    expect(readContextCache(keys)?.body).toBe('fresh');
  });

  it('lets one refresh read through every two seconds even with overlapping injections', async () => {
    const live = await inject();
    const { flushed } = await refresh();
    const firstDeadline = timers.get(2_000);
    const second = await inject();
    expect(timers.get(2_000)).toBe(firstDeadline);
    const methods = ['workState', 'hasObservations', 'render'];
    for (let i = 0; i < methods.length; i++) {
      expect(backgroundReads()).toEqual(methods.slice(0, i));
      const tick = timers.get(2_000)!;
      timers.delete(2_000);
      tick();
      await turn();
    }
    await flushed;
    expect(backgroundReads()).toEqual(methods);
    expect(readContextCache(keys)?.body).toBe('fresh');
    live.thread.emit('exit', 1);
    await Promise.all([live.response, second.response]);
  });

  it('uses the next free slot when all 64 are busy at the refresh deadline', async () => {
    const live = await inject();
    const burst = Promise.allSettled(Array.from({ length: 63 }, () => reader.readKeys(['small'])));
    const { flushed } = await refresh();
    await expect(reader.readKeys(['extra'])).rejects.toThrow('queue is full');
    expect(readContextCache(keys)?.body).toBe('old');
    timers.get(2_000)!();
    await turn();
    expect(backgroundReads()).toEqual([]);
    live.thread.answer(posts[1].id, ['small']);
    await turn();
    expect(backgroundReads()).toEqual(['workState']);
    live.thread.emit('exit', 1);
    await Promise.all([flushed, burst, live.response]);
    expect(readContextCache(keys)?.body).toBe('fresh');
  });

  it('ignores a reply from the retired reader during a retry of the same request', async () => {
    const first = await inject();
    first.thread.emit('exit', 1);
    expect((await first.response)?.status).toBe(500);
    const retry = await inject();
    const { flushed } = await refresh();
    first.thread.answer(first.id, []);
    await turn();
    expect(backgroundReads()).toEqual([]);
    const render = once(events, 'post');
    retry.thread.answer(retry.id, []);
    await render;
    retry.thread.answer(posts.at(-1)!.id, { text: 'retry', stats: null });
    expect(await (await retry.response)?.text()).toBe('retry');
    await flushed;
    expect(readContextCache(keys)?.body).toBe('fresh');
  });

  it('stops a waiting refresh without posting to a closing reader or restoring the stale file', async () => {
    const live = await inject();
    const { flushed } = await refresh();
    cache.stop();
    await flushed;
    await reader.close();
    expect((await live.response)?.status).toBe(500);
    expect(backgroundReads()).toEqual([]);
    expect(readContextCache(keys)).toBeNull();
    await expect(reader.readKeys(['repo'])).rejects.toThrow('Context reader closed');
  });
});
