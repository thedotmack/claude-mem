import { afterEach, beforeEach, expect, it, spyOn } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { prepareEmbeddingModel } from '../../../src/services/vector/embedding-model-cache.js';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'claude-mem-model-cache-')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const ABC = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
const model = { repo: 'test/model', revision: 'fixed', files: { 'tokenizer_config.json': ABC, 'onnx/model_quantized.onnx': ABC } };
const pathOf = (file: string) => join(dir, model.revision, model.repo, file);
const newEnv = () => ({ localModelPath: '', allowLocalModels: false, allowRemoteModels: true });
const write = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};

it('downloads pinned files once, then loads them without any request', async () => {
  const urls: string[] = [];
  const progressFiles: string[] = [];
  const env = newEnv();
  await prepareEmbeddingModel(env, dir, model, file => { progressFiles.push(file); }, async url => {
    urls.push(url);
    return new Response('abc');
  });
  expect(urls).toEqual(Object.keys(model.files).map(file => `https://huggingface.co/test/model/resolve/fixed/${file}`));
  expect(progressFiles).toEqual(Object.keys(model.files));
  expect(env).toEqual({ localModelPath: join(dir, 'fixed'), allowLocalModels: true, allowRemoteModels: false });

  await prepareEmbeddingModel(newEnv(), dir, model, undefined, async () => { throw new Error('No request is allowed'); });
});

it('lets transformers.js load a cached tokenizer without a request', async () => {
  const { AutoTokenizer, env } = await import('@huggingface/transformers');
  const contents = {
    'config.json': JSON.stringify({ model_type: 'bert' }),
    'tokenizer_config.json': JSON.stringify({ tokenizer_class: 'PreTrainedTokenizer', unk_token: '[UNK]' }),
    'tokenizer.json': JSON.stringify({
      version: '1.0', truncation: null, padding: null, added_tokens: [], normalizer: null,
      pre_tokenizer: { type: 'Whitespace' }, post_processor: null, decoder: null,
      model: { type: 'WordLevel', vocab: { '[UNK]': 0, hello: 1 }, unk_token: '[UNK]' },
    }),
  };
  const files = Object.fromEntries(Object.entries(contents).map(([file, text]) => [file, createHash('sha256').update(text).digest('hex')]));
  for (const [file, text] of Object.entries(contents)) write(pathOf(file), text);
  const before = { localModelPath: env.localModelPath, allowLocalModels: env.allowLocalModels, allowRemoteModels: env.allowRemoteModels, fetch: env.fetch };
  const requests: string[] = [];
  const network = spyOn(globalThis, 'fetch').mockImplementation((async (url: string) => {
    requests.push(String(url));
    throw new Error('No network');
  }) as unknown as typeof fetch);
  env.fetch = globalThis.fetch;
  try {
    await prepareEmbeddingModel(env, dir, { repo: model.repo, revision: model.revision, files });
    const tokenizer = await AutoTokenizer.from_pretrained(model.repo, { revision: model.revision });
    expect(tokenizer.encode('hello')).toEqual([1]);
    expect(requests).toEqual([]);
  } finally {
    Object.assign(env, before);
    network.mockRestore();
  }
});

it.each(Object.keys(model.files))('replaces a cached file that does not match its digest (%s)', async file => {
  for (const name of Object.keys(model.files)) write(pathOf(name), name === file ? 'bad' : 'abc');
  const urls: string[] = [];
  await prepareEmbeddingModel(newEnv(), dir, model, undefined, async url => {
    urls.push(url);
    return new Response('abc');
  });
  expect(urls).toHaveLength(1);
  expect(urls[0]).toEndWith(file);
  expect(readFileSync(pathOf(file), 'utf8')).toBe('abc');
});

it('keeps nothing from a wrong or failed download, and clears a partial file left by a killed host', async () => {
  const weights = pathOf('onnx/model_quantized.onnx');
  write(pathOf('tokenizer_config.json'), 'abc');
  write(`${weights}.partial-1`, 'half');
  for (const [response, message] of [[new Response('bad'), 'SHA-256'], [new Response('no', { status: 503 }), 'HTTP 503']] as const) {
    const env = newEnv();
    await expect(prepareEmbeddingModel(env, dir, model, undefined, async () => response)).rejects.toThrow(message);
    expect(env.allowRemoteModels).toBe(true);
    expect(readdirSync(dirname(weights))).toEqual([]);
  }
});

it('names the download when the network fails', async () => {
  await expect(prepareEmbeddingModel(newEnv(), dir, model, undefined, async () => { throw new Error('ECONNRESET'); }))
    .rejects.toThrow('Could not download the search model from https://huggingface.co/test/model/resolve/fixed/tokenizer_config.json: ECONNRESET');
});

it('clears the deadline for an answer once the headers arrive', async () => {
  const schedule = spyOn(globalThis, 'setTimeout');
  const cancel = spyOn(globalThis, 'clearTimeout');
  try {
    await prepareEmbeddingModel(newEnv(), dir, model, undefined, async () => new Response('abc'));
    const deadline = schedule.mock.results.find((_, index) => schedule.mock.calls[index][1] === 120_000)?.value;
    expect(deadline).toBeDefined();
    expect(cancel).toHaveBeenCalledWith(deadline);
  } finally {
    schedule.mockRestore();
    cancel.mockRestore();
  }
});

/** A body that delivers one chunk and then never ends, like the stalled download in upstream issue 7343. */
const bodyThatStops = (chunk: string): Response => new Response(new ReadableStream<Uint8Array>({
  start(controller) { controller.enqueue(new TextEncoder().encode(chunk)); },
}));

it('keeps a body that sent every byte but never announced its end', async () => {
  const env = newEnv();
  await prepareEmbeddingModel(env, dir, model, undefined, async () => bodyThatStops('abc'), 100);
  expect(readFileSync(pathOf('tokenizer_config.json'), 'utf8')).toBe('abc');
  expect(readFileSync(pathOf('onnx/model_quantized.onnx'), 'utf8')).toBe('abc');
  expect(env).toEqual({ localModelPath: join(dir, 'fixed'), allowLocalModels: true, allowRemoteModels: false });
  expect(readdirSync(join(dir, model.revision, model.repo)).filter(name => name.includes('partial'))).toEqual([]);
});

it('fails a body that stops mid-file, names the stall, and leaves no partial behind', async () => {
  const weights = pathOf('onnx/model_quantized.onnx');
  let downloads = 0;
  const env = newEnv();
  await expect(prepareEmbeddingModel(env, dir, model, undefined,
    async () => (downloads++ === 0 ? new Response('abc') : bodyThatStops('half')), 100))
    .rejects.toThrow(`Could not download the search model from https://huggingface.co/test/model/resolve/fixed/onnx/model_quantized.onnx: stalled after 4 bytes`);
  expect(env.allowRemoteModels).toBe(true);
  expect(readFileSync(pathOf('tokenizer_config.json'), 'utf8')).toBe('abc');
  expect(readdirSync(dirname(weights))).toEqual([]);
});
