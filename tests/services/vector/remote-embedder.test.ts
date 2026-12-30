import { expect, it, spyOn } from 'bun:test';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadRemoteEmbedder, remoteEmbedder } from '../../../src/services/vector/RemoteEmbedder.js';
import { EmbeddingService } from '../../../src/services/vector/EmbeddingService.js';
import { WORKER_DEFAULT_EMBEDDING_MODEL } from '../../../src/services/vector/models.js';
import { REMOTE_INDEX_PREFIX, textHash } from '../../../src/services/vector/search-documents.js';

const config = {
  enabled: true, provider: 'openai-compatible',
  baseUrl: 'https://example.invalid/v1', model: 'test', dimensions: 2,
};

it('reads only an explicit private opt-in file and rejects malformed credentials', () => {
  const dir = mkdtempSync(join(tmpdir(), 'remote-embeddings-'));
  try {
    const path = join(dir, 'remote-embeddings.json');
    expect(loadRemoteEmbedder(dir)).toBeUndefined();
    writeFileSync(path, JSON.stringify(config), { mode: 0o600 });
    expect(loadRemoteEmbedder(dir)?.namespace).toBe(remoteEmbedder(config)!.namespace);
    if (process.platform !== 'win32') {
      chmodSync(path, 0o644);
      expect(() => loadRemoteEmbedder(dir)).toThrow();
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
  for (const apiKey of ['cm_pro_test', 'token\nextra', '', 42]) {
    expect(() => remoteEmbedder({ ...config, apiKey })).toThrow();
  }
});

it('requires explicit opt-in and a safe base; only credential changes reuse the same space', () => {
  expect(remoteEmbedder({ ...config, enabled: false })).toBeUndefined();
  expect(() => remoteEmbedder({ ...config, enabled: 'true' })).toThrow();
  for (const base of ['http://example.invalid', 'http://localhost', 'http://127.1', 'http://127.0.0.1.example.invalid',
    'https://a:b@example.invalid', 'https://example.invalid/?key=test', 'file:///test']) {
    expect(() => remoteEmbedder({ ...config, baseUrl: base })).toThrow();
  }
  const space = remoteEmbedder(config)!.namespace;
  expect(remoteEmbedder({ ...config, apiKey: 'rotated' })!.namespace).toBe(space);
  for (const change of [{ baseUrl: 'https://example.invalid/v2' }, { model: 'other' }, { dimensions: 3 }]) {
    expect(remoteEmbedder({ ...config, ...change })!.namespace).not.toBe(space);
  }
});

it('preserves the native namespace and only appends an effective reduction to its hash input', () => {
  const tuple = [config.baseUrl + '/embeddings', config.model, config.dimensions, 1024, 4];
  const native = REMOTE_INDEX_PREFIX + textHash(JSON.stringify(tuple));
  const reduced = REMOTE_INDEX_PREFIX + textHash(JSON.stringify([...tuple, 1]));
  expect(remoteEmbedder(config)!.namespace).toBe(native);
  expect(remoteEmbedder({ ...config, truncateDimensions: 2 })!.namespace).toBe(native);
  expect(remoteEmbedder({ ...config, outputDimensions: 1 })!.namespace).toBe(reduced);
  expect(remoteEmbedder({ ...config, truncateDimensions: 1, outputDimensions: 2 })!.namespace).toBe(reduced);
});

it('rejects invalid output dimensions even when a valid fallback alias is present', () => {
  for (const value of [0, -1, 1.5, 3, '1', null, false, NaN, Infinity]) {
    expect(() => remoteEmbedder({ ...config, truncateDimensions: value, outputDimensions: 1 })).toThrow();
    expect(() => remoteEmbedder({ ...config, outputDimensions: value })).toThrow();
  }
});

it('normalizes the retained prefix for documents and queries after validating the entire native vector', async () => {
  const remote = remoteEmbedder({ ...config, dimensions: 3, truncateDimensions: 2 })!;
  const network = spyOn(globalThis, 'fetch');
  try {
    for (const query of [true, false]) {
      network.mockResolvedValueOnce(Response.json({ data: [{ index: 0, embedding: [3, 4, 12] }] }));
      expect(await remote.embed(['text'], query)).toEqual([[Float32Array.of(0.6, 0.8)]]);
    }
    network.mockResolvedValueOnce(Response.json({ data: [{ index: 0, embedding: [3e-50, 4e-50, 12] }] }));
    expect(await remote.embed(['tiny'], true)).toEqual([[Float32Array.of(0.6, 0.8)]]);
    for (const embedding of ['[0,0,1]', '[3,4]', '[3,4,1e999]']) {
      network.mockResolvedValueOnce(new Response(`{"data":[{"index":0,"embedding":${embedding}}]}`));
      await expect(remote.embed(['text'], false)).rejects.toThrow();
    }
  } finally { network.mockRestore(); }
});

it('rejects incomplete, duplicate, out of range, malformed and zero vectors without leaking response text', async () => {
  const row = { index: 0, embedding: [3, 4] };
  for (const data of [[row], [row, row], [row, { ...row, index: 2 }],
    ...[[0, 0], [1], [null, 1], ['secret', 1]].map(embedding => [row, { index: 1, embedding }])]) {
    using server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => Response.json({ data }) });
    const remote = remoteEmbedder({ ...config, baseUrl: server.url.href });
    const service = new EmbeddingService({ model: WORKER_DEFAULT_EMBEDDING_MODEL, remote });
    await expect(service.embedDocuments(['a', 'b'])).rejects.toThrow('Remote embedding failed');
    expect(service.unavailableReason()).not.toContain('secret');
  }
});

it('bounds Unicode chunks, restores response order, normalizes and batches', async () => {
  const sizes: number[] = [];
  using server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
    const { input } = await request.json() as { input: string[] };
    sizes.push(input.length);
    expect(input.every(text => text === '🐾'.repeat(1024))).toBe(true);
    return Response.json({ data: input.map((_, index) => ({ index, embedding: index ? [0, 2] : [3, 4] })).reverse() });
  } });
  const remote = remoteEmbedder({ ...config, baseUrl: server.url.href })!;
  const vectors = await remote.embed(Array(5).fill('🐾'.repeat(5000)), false);
  expect(sizes).toEqual([10, 10]);
  expect(vectors.map(v => v.length)).toEqual([4, 4, 4, 4, 4]);
  expect(vectors[0][0]).toEqual(Float32Array.of(0.6, 0.8));
  expect(vectors[0][1]).toEqual(Float32Array.of(0, 1));
});

it('aborts requests on timeout or disposal', async () => {
  using server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response(new ReadableStream()) });
  for (const dispose of [true, false]) {
    const remote = remoteEmbedder({ ...config, baseUrl: server.url.href });
    const service = new EmbeddingService({ model: WORKER_DEFAULT_EMBEDDING_MODEL, remote, requestTimeoutMs: dispose ? 10000 : 50 });
    const pending = service.embedQuery('query');
    if (dispose) await service.dispose();
    await expect(pending).rejects.toThrow('Remote embedding failed');
  }
});

it('a query failure does not disable indexing or retry that query', async () => {
  let calls = 0;
  using server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => ++calls === 1
    ? new Response('sensitive', { status: 503 })
    : Response.json({ data: [{ index: 0, embedding: [0, 1] }] }) });
  const remote = remoteEmbedder({ ...config, baseUrl: server.url.href });
  const service = new EmbeddingService({ model: WORKER_DEFAULT_EMBEDDING_MODEL, remote });
  await expect(service.embedQuery('query')).rejects.toThrow('Remote embedding failed');
  expect(await service.embedDocuments(['doc'])).toEqual([[Float32Array.of(0, 1)]]);
  expect(calls).toBe(2);
  await service.dispose();
});
