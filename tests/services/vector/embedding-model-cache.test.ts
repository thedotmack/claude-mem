import { afterEach, beforeEach, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { configureEmbeddingModelCache } from '../../../src/services/vector/embedding-model-cache.js';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'claude-mem-model-cache-')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const model = {
  repo: 'test/model',
  revision: 'fixed',
  weights: 'onnx/model_quantized.onnx',
  sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
};
const url = 'https://huggingface.co/test/model/resolve/fixed/onnx/model_quantized.onnx';

it('rejects a download with the wrong digest before the body finishes', async () => {
  const env = { fetch: async () => new Response('bad'), cacheDir: null, allowLocalModels: true };
  await configureEmbeddingModelCache(env, dir, model);
  const response = await env.fetch(url);
  await expect(response.arrayBuffer()).rejects.toThrow('SHA-256');
});

it('rejects corrupted cached weights as well', async () => {
  const weights = join(dir, model.repo, model.revision, model.weights);
  mkdirSync(dirname(weights), { recursive: true });
  writeFileSync(weights, 'bad');
  const env = { fetch: async () => new Response('abc'), cacheDir: null, allowLocalModels: true };
  await expect(configureEmbeddingModelCache(env, dir, model)).rejects.toThrow('SHA-256');
});

it('verifies cached weights across multiple reads and a partial final read', async () => {
  const weights = join(dir, model.repo, model.revision, model.weights);
  mkdirSync(dirname(weights), { recursive: true });
  const contents = Buffer.concat([Buffer.alloc(1024 * 1024, 17), Buffer.from('abc')]);
  writeFileSync(weights, contents);
  const sha256 = createHash('sha256').update(contents).digest('hex');
  const env = { fetch: async () => { throw new Error('Unexpected download'); }, cacheDir: null, allowLocalModels: true };
  await configureEmbeddingModelCache(env, dir, { ...model, sha256 });
});
