import { afterEach, beforeEach, expect, it, spyOn } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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

it('rejects and evicts corrupted cached weights so the next start downloads again', async () => {
  const weights = join(dir, model.repo, model.revision, model.weights);
  mkdirSync(dirname(weights), { recursive: true });
  writeFileSync(weights, 'bad');
  const env = { fetch: async () => new Response('abc'), cacheDir: null, allowLocalModels: true };
  await expect(configureEmbeddingModelCache(env, dir, model)).rejects.toThrow('SHA-256');
  expect(existsSync(weights)).toBe(false);
  await configureEmbeddingModelCache(env, dir, model);
  expect(await (await env.fetch(url)).text()).toBe('abc');
});

it('clears the weights deadline at the headers and verifies the body separately', async () => {
  const schedule = spyOn(globalThis, 'setTimeout');
  const cancel = spyOn(globalThis, 'clearTimeout');
  try {
    const env = { fetch: async () => new Response('abc'), cacheDir: null, allowLocalModels: true };
    await configureEmbeddingModelCache(env, dir, model);
    const response = await env.fetch(url);
    const deadline = schedule.mock.results.find((_, index) => schedule.mock.calls[index][1] === 120_000)?.value;
    expect(deadline).toBeDefined();
    expect(cancel).toHaveBeenCalledWith(deadline);
    expect(await response.text()).toBe('abc');
  } finally {
    schedule.mockRestore();
    cancel.mockRestore();
  }
});
