import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type { LocalEmbedder } from '../../../src/services/vector/LocalEmbedder.js';
import { writeAtomically } from './files.js';

export async function useEvalModelCache(cacheDir: string) {
  const { env, AutoTokenizer } = await import('@huggingface/transformers');
  env.cacheDir = join(cacheDir, 'models');
  return AutoTokenizer;
}

export function embeddingCacheKey(embedder: LocalEmbedder, texts: string[], role: 'query' | 'passage'): string {
  return createHash('sha256').update(JSON.stringify([embedder.encodingIdentity, role, texts])).digest('hex');
}

export function assertTokenBudget(
  texts: string[], encode: (text: string) => { length: number }, maxTokens: number, label: string,
): void {
  if (texts.some(text => encode(text).length > maxTokens)) throw new Error(`${label} exceeds model token cap`);
}

export async function embedAll(
  embedder: LocalEmbedder,
  texts: string[],
  cacheDir: string,
  role: 'query' | 'passage',
) {
  const { dims } = embedder;
  const hash = embeddingCacheKey(embedder, texts, role);
  const cachePath = join(cacheDir, `${role}-${hash}.f32`);
  const file = Bun.file(cachePath);
  const expectedBytes = texts.length * dims * Float32Array.BYTES_PER_ELEMENT;
  let all: Float32Array;
  let embeddingMs: number | null = null;
  if (await file.exists() && file.size === expectedBytes) {
    all = new Float32Array(await file.arrayBuffer());
  } else {
    await useEvalModelCache(cacheDir);
    all = new Float32Array(texts.length * dims);
    const batchSize = 64;
    const started = performance.now();
    for (let i = 0; i < texts.length; i += batchSize) {
      const vectors = await embedder.embed(texts.slice(i, i + batchSize), role);
      vectors.forEach((vector, j) => all.set(vector, (i + j) * dims));
      if ((i / batchSize) % 20 === 0) console.error(`embedded ${Math.min(i + batchSize, texts.length)}/${texts.length} ${role} texts`);
    }
    embeddingMs = performance.now() - started;
    await writeAtomically(cachePath, new Uint8Array(all.buffer));
  }
  return { vectors: texts.map((_, i) => all.subarray(i * dims, (i + 1) * dims)), embeddingMs };
}

export function dot(a: Float32Array, b: Float32Array | Int8Array): number {
  let score = 0;
  for (let i = 0; i < a.length; i++) score += a[i] * b[i];
  return score;
}
