import { afterEach, expect, it, spyOn } from 'bun:test';
import { EmbeddingHostError, EmbeddingService } from '../../../src/services/vector/EmbeddingService.js';
import { LOAD_RETRY_MS } from '../../../src/services/vector/models.js';
import { getSupervisor } from '../../../src/supervisor/index.js';
import { meaningSearchNotice, type MeaningSearchState } from '../../../src/ui/meaning-search-state.js';

const FAKE_HOST = `
  process.on('message', ({ id, text, texts }) => {
    if (text === 'crash') process.exit(17);
    process.send({ type: 'processing', id });
    if (text === 'hang' || texts?.[0] === 'hang') return;
    const vectors = texts ? texts.map(() => [Float32Array.of(1)]) : [Float32Array.of(Number(text))];
    if (texts?.[0] === 'long' || texts?.[0] === 'download') {
      let steps = 0;
      const interval = setInterval(() => {
        process.send(texts[0] === 'download' ? { type: 'downloading' } : { type: 'processing', id });
        if (++steps === 10) {
          clearInterval(interval);
          process.send({ type: 'result', id, vectors });
        }
      }, 25);
    } else if (text === '1') setTimeout(() => process.send({ type: 'result', id, vectors }), 25);
    else process.send({ type: 'result', id, vectors });
  });
`;

let service: EmbeddingService | undefined;
const hosts: Bun.Subprocess[] = [];
afterEach(async () => {
  await service?.dispose();
  for (const host of hosts.splice(0)) {
    host.kill();
    await host.exited;
  }
});

function setup(options: { idleMs?: number; requestTimeoutMs?: number } = {}): EmbeddingService {
  return service = new EmbeddingService({
    model: 'multilingual-e5-small',
    ...options,
    spawnHost: ipc => {
      const child = Bun.spawn([process.execPath, '-e', FAKE_HOST], { ipc, stdio: ['ignore', 'ignore', 'inherit'] });
      hosts.push(child);
      return child;
    },
  });
}

it('resolves concurrent requests by ID across IPC', async () => {
  const embeddings = setup();
  expect(hosts).toHaveLength(0);
  const first = embeddings.embedQuery('1');
  const second = embeddings.embedQuery('2');
  expect(await Promise.all([first, second])).toEqual([Float32Array.of(1), Float32Array.of(2)]);
  expect(await embeddings.embedDocuments(['document'])).toEqual([[Float32Array.of(1)]]);
  expect(hosts).toHaveLength(1);
});

it('exits when idle, unregisters its PID, and starts a new host on demand', async () => {
  const embeddings = setup({ idleMs: 50 });
  const states: MeaningSearchState[] = [];
  const unsubscribe = embeddings.onStateChange(state => states.push(state));
  expect(embeddings.state()).toBe('standby');
  await embeddings.embedQuery('1');
  expect(embeddings.state()).toBe('ready');
  const [first] = hosts;
  const registry = getSupervisor().getRegistry();
  expect(registry.getAll()).toContainEqual(expect.objectContaining({ pid: first.pid, type: 'embedding-host' }));
  await first.exited;
  expect(registry.getAll().some(record => record.pid === first.pid)).toBe(false);
  expect(embeddings.state()).toBe('standby');
  expect(meaningSearchNotice({ state: embeddings.state(), indexed: 1, total: 1 })).toContain('starts on demand');

  expect(await embeddings.embedQuery('2')).toEqual(Float32Array.of(2));
  expect(hosts).toHaveLength(2);
  expect(hosts[1].pid).not.toBe(first.pid);
  expect(states).toEqual(['loading', 'ready', 'standby', 'loading', 'ready']);
  unsubscribe();
});

it('bounds concurrent queries and still admits the indexing batch', async () => {
  const embeddings = setup();
  await embeddings.embedQuery('2');
  const queued = Promise.allSettled(Array.from({ length: 8 }, () => embeddings.embedQuery('hang')));
  await expect(embeddings.embedQuery('3')).rejects.toThrow('Search model is busy');
  expect(await embeddings.embedDocuments(['document'])).toEqual([[Float32Array.of(1)]]);
  await embeddings.dispose();
  expect(await queued).toHaveLength(8);
});

it('reaps a live host that misses its processing deadline and rejects all requests once', async () => {
  const embeddings = setup({ requestTimeoutMs: 200 });
  await embeddings.embedQuery('2');
  const states: MeaningSearchState[] = [];
  embeddings.onStateChange(state => states.push(state));
  const [host] = hosts;
  const settled = await Promise.race([
    Promise.allSettled([embeddings.embedQuery('hang'), embeddings.embedDocuments(['hang'])]),
    Bun.sleep(1_000).then(() => 'Embedding requests are still pending'),
  ]);
  const message = 'Embedding host exceeded its processing deadline';
  expect(settled).toEqual(Array(2).fill({ status: 'rejected', reason: expect.objectContaining({ name: 'EmbeddingHostError', message }) }));
  await host.exited;
  expect(getSupervisor().getRegistry().getAll().some(record => record.pid === host.pid)).toBe(false);
  await expect(embeddings.embedQuery('2')).rejects.toThrow(message);
  expect(states).toEqual(['unavailable']);
  expect(hosts).toHaveLength(1);
});

it('rejects all pending calls on a crash and reports unavailable once', async () => {
  const embeddings = setup();
  const states: MeaningSearchState[] = [];
  embeddings.onStateChange(state => states.push(state));
  const results = await Promise.allSettled([embeddings.embedQuery('hang'), embeddings.embedQuery('crash')]);
  expect(results).toEqual(Array(2).fill({ status: 'rejected', reason: expect.any(EmbeddingHostError) }));
  expect(embeddings.unavailableReason()).toBe('Embedding host exited with code 17');
  await expect(embeddings.embedQuery('2')).rejects.toThrow('Embedding host exited with code 17');
  expect(states).toEqual(['loading', 'unavailable']);
  expect(hosts).toHaveLength(1);
});

it('starts a replacement host only on demand after LOAD_RETRY_MS', async () => {
  const embeddings = setup();
  let now = Date.now();
  const clock = spyOn(Date, 'now').mockImplementation(() => now);
  try {
    await expect(embeddings.embedQuery('crash')).rejects.toThrow(EmbeddingHostError);
    now += LOAD_RETRY_MS - 1;
    await expect(embeddings.embedQuery('2')).rejects.toThrow(EmbeddingHostError);
    expect(embeddings.state()).toBe('unavailable');
    now++;
    expect(embeddings.state()).toBe('standby');
    expect(embeddings.unavailableReason()).toBeUndefined();
    expect(hosts).toHaveLength(1);
    expect(await embeddings.embedQuery('2')).toEqual(Float32Array.of(2));
    expect(hosts).toHaveLength(2);
  } finally {
    clock.mockRestore();
  }
});

it('kills and reaps the host when the embedding service is disposed', async () => {
  const embeddings = setup();
  await embeddings.embedQuery('2');
  const [host] = hosts;
  const rejected = embeddings.embedQuery('hang').catch((error: Error) => error);
  await embeddings.dispose();
  expect(await rejected).toEqual(new Error('Embedding service was disposed'));
  expect(host.exitCode !== null || host.signalCode !== null).toBe(true);
});

it.each(['long', 'download'])('allows progressing work to exceed one deadline in total (%s)', async input => {
  const embeddings = setup({ requestTimeoutMs: 150 });
  expect(await embeddings.embedDocuments([input])).toEqual([[Float32Array.of(1)]]);
  expect(embeddings.state()).toBe('ready');
});

it('releases requests waiting for runtime installation during disposal', async () => {
  const install = Promise.withResolvers<{ ok: true; dir: string }>();
  const started = Promise.withResolvers<void>();
  service = new EmbeddingService({
    model: 'multilingual-e5-small',
    ensureRuntime: () => {
      started.resolve();
      return install.promise;
    },
  });
  const request = service.embedDocuments(['document']).catch(error => error);
  await started.promise;
  await service.dispose();
  try {
    expect(await request).toEqual(new Error('Embedding service was disposed'));
  } finally {
    install.resolve({ ok: true, dir: 'unused' });
  }
});

it('the worker shutdown cascade terminates a registered host', async () => {
  const embeddings = setup();
  await embeddings.embedQuery('2');
  const [host] = hosts;
  const supervisor = getSupervisor();
  await supervisor.stop();
  await host.exited;
  expect(supervisor.getRegistry().getAll().some(record => record.pid === host.pid)).toBe(false);
  expect(() => process.kill(host.pid, 0)).toThrow();
});
