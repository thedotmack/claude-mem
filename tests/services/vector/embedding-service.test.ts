import { afterEach, expect, it } from 'bun:test';
import { EventEmitter, once } from 'node:events';
import { EmbeddingService } from '../../../src/services/vector/EmbeddingService.js';
import type { EmbeddingThreadRequest } from '../../../src/services/vector/embedding-thread.js';

class FakeThread extends EventEmitter {
  readonly requests: EmbeddingThreadRequest[] = [];
  terminated = false;

  postMessage(request: EmbeddingThreadRequest): void {
    this.requests.push(request);
    this.emit('request');
  }

  async terminate(): Promise<number> {
    this.terminated = true;
    this.emit('exit', 0);
    return 0;
  }
}

let service: EmbeddingService | undefined;
afterEach(async () => { await service?.dispose(); });

function setup(spawnThread: () => FakeThread, idleMs?: number): EmbeddingService {
  return service = new EmbeddingService({ model: 'multilingual-e5-small', spawnThread, idleMs });
}

it('resolves concurrent requests by ID, even with out-of-order responses', async () => {
  const thread = new FakeThread();
  const embeddings = setup(() => thread);
  const first = embeddings.embedQuery('one');
  const second = embeddings.embedQuery('two');
  while (thread.requests.length < 2) await once(thread, 'request');
  thread.emit('message', { type: 'result', id: thread.requests[1].id, vectors: [Float32Array.of(2)] });
  thread.emit('message', { type: 'result', id: thread.requests[0].id, vectors: [Float32Array.of(1)] });
  expect(await Promise.all([first, second])).toEqual([Float32Array.of(1), Float32Array.of(2)]);
});

it('retires the loaded thread when idle and loads again on the next call', async () => {
  const firstThread = new FakeThread();
  const secondThread = new FakeThread();
  const embeddings = setup(() => firstThread.terminated ? secondThread : firstThread, 50);
  const states: string[] = [];
  const unsubscribe = embeddings.onStateChange(state => states.push(state));
  const request = embeddings.embedQuery('one');
  await once(firstThread, 'request');
  firstThread.emit('message', { type: 'result', id: firstThread.requests[0].id, vectors: [Float32Array.of(1)] });
  await request;
  expect(embeddings.state()).toBe('ready');
  await once(firstThread, 'exit');
  expect(embeddings.state()).toBe('loading');

  const next = embeddings.embedQuery('two');
  await once(secondThread, 'request');
  secondThread.emit('message', { type: 'result', id: secondThread.requests[0].id, vectors: [Float32Array.of(2)] });
  expect(await next).toEqual(Float32Array.of(2));
  expect(states).toEqual(['ready', 'loading', 'ready']);
  unsubscribe();
});

it('rejects in-flight and future calls after a thread error', async () => {
  const thread = new FakeThread();
  let spawns = 0;
  const embeddings = setup(() => { spawns++; return thread; });
  const request = embeddings.embedQuery('one');
  const rejection = request.catch((error: Error) => error);
  await once(thread, 'request');
  thread.emit('error', new Error('model unavailable'));
  expect(await rejection).toEqual(new Error('model unavailable'));
  expect(embeddings.state()).toBe('unavailable');
  await expect(embeddings.embedQuery('two')).rejects.toThrow('model unavailable');
  expect(spawns).toBe(1);
  expect(thread.terminated).toBe(true);
});

it('waits for termination before disposal completes and rejects work in flight', async () => {
  const thread = new FakeThread();
  const embeddings = setup(() => thread);
  const request = embeddings.embedDocuments(['one']);
  const rejection = request.catch((error: Error) => error);
  await once(thread, 'request');
  await embeddings.dispose();
  expect(await rejection).toEqual(new Error('Embedding service was disposed'));
  expect(thread.terminated).toBe(true);
});
