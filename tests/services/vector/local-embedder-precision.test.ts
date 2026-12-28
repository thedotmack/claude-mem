import { afterEach, expect, it } from 'bun:test';
import { LocalEmbedder } from '../../../src/services/vector/LocalEmbedder.js';
import { EMBEDDING_MODELS } from '../../../src/services/vector/models.js';

const granite = EMBEDDING_MODELS['granite-embedding-97m-multilingual-r2'];
const realArch = process.arch;
afterEach(() => { Object.defineProperty(process, 'arch', { value: realArch }); });

async function sessionOptions(arch: string, dtype: 'q8' | 'fp32', threads?: number): Promise<unknown> {
  Object.defineProperty(process, 'arch', { value: arch });
  let loaded: { session_options?: unknown } = {};
  const loadTransformers = async () => ({
    AutoTokenizer: { from_pretrained: async () => ({}) },
    AutoModel: { from_pretrained: async (_repo: string, options: typeof loaded) => { loaded = options; return {}; } },
  }) as unknown as typeof import('@huggingface/transformers');
  await new LocalEmbedder({ ...granite, dtype }, threads, { loadTransformers }).ready();
  return loaded.session_options;
}

// Without this option the q8 model gives every text nearly the same vector on
// an x86 CPU without VNNI (#7537).
it('asks for the multiply that cannot overflow for 8-bit weights on x86', async () => {
  const precise = { extra: { session: { x64quantprecision: '1' } } };
  expect(await sessionOptions('x64', 'q8', 2)).toEqual({ intraOpNumThreads: 2, ...precise });
  expect(await sessionOptions('x64', 'q8', 0)).toEqual(precise);
});

it('leaves other processors and full-precision weights as they were', async () => {
  expect(await sessionOptions('arm64', 'q8', 2)).toEqual({ intraOpNumThreads: 2 });
  expect(await sessionOptions('x64', 'fp32', 2)).toEqual({ intraOpNumThreads: 2 });
  expect(await sessionOptions('x64', 'fp32', 0)).toBeUndefined();
});
