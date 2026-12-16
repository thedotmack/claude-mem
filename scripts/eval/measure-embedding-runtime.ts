import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { EMBEDDING_MODELS } from '../../src/services/vector/models.js';
import { loadMemsearch } from './datasets/memsearch.js';
import { assertTokenBudget } from './lib/embedding.js';
import { sampleWithSeed } from './lib/random.js';
import { fieldTexts } from './lib/fragments.js';
import { chunkDocument, DOCUMENT_UNITS, documentText, REFERENCE_MODELS, WEIGHT_DTYPES } from './lib/reference.js';

const { values } = parseArgs({
  options: {
    model: { type: 'string' },
    dtype: { type: 'string' },
    unit: { type: 'string', default: 'document' },
    'no-arena': { type: 'boolean' },
    'no-pattern': { type: 'boolean' },
    'one-thread': { type: 'boolean' },
    'no-graph-opt': { type: 'boolean' },
    timing: { type: 'boolean' },
  },
});
const name = REFERENCE_MODELS.find(model => model === values.model);
const dtype = WEIGHT_DTYPES.find(weight => weight === values.dtype);
const unit = DOCUMENT_UNITS.find(candidate => candidate === values.unit);
if (!name || !dtype || !unit) {
  throw new Error(`Use --model ${REFERENCE_MODELS.join('|')} --dtype ${WEIGHT_DTYPES.join('|')} --unit ${DOCUMENT_UNITS.join('|')}`);
}
if (!process.env.CLAUDE_MEM_DATA_DIR) throw new Error('Set CLAUDE_MEM_DATA_DIR=$(mktemp -d) before running the probe');

const model = EMBEDDING_MODELS[name];
const cacheDir = join(import.meta.dir, '.cache');
const { docs, queries } = await loadMemsearch(cacheDir, 'en-en');
const documents = sampleWithSeed(docs, 100, 1);
const questions = queries.slice(0, 200).map(query => model.queryPrefix + query.text);
const sessionOptions = {
  ...(values['no-arena'] ? { enableCpuMemArena: false } : {}),
  ...(values['no-pattern'] ? { enableMemPattern: false } : {}),
  ...(values['one-thread'] ? { intraOpNumThreads: 1 } : {}),
  ...(values['no-graph-opt'] ? { graphOptimizationLevel: 'disabled' as const } : {}),
};

function memory() {
  // Bun reports phys_footprint as rss on macOS. Capture both so the earlier
  // Bun results can still be compared with the actual resident-set readings.
  const bunRssBytes = process.memoryUsage.rss();
  if (process.platform !== 'darwin') return { rssBytes: bunRssBytes, bunRssBytes };
  const result = Bun.spawnSync(['/bin/ps', '-o', 'rss=', '-p', String(process.pid)]);
  const kib = Number(result.stdout.toString().trim());
  if (result.exitCode !== 0 || !Number.isInteger(kib) || kib <= 0) throw new Error('ps could not read RSS');
  return { rssBytes: kib * 1024, bunRssBytes };
}

const beforeImport = memory();
const { AutoModel, AutoTokenizer, FeatureExtractionPipeline, env } = await import('@huggingface/transformers');
const afterImport = memory();
env.cacheDir = join(cacheDir, 'models');
const tokenizer = await AutoTokenizer.from_pretrained(model.repo);
const sessionModel = await AutoModel.from_pretrained(model.repo, { dtype, device: 'cpu', session_options: sessionOptions });
const extractor = new FeatureExtractionPipeline({ task: 'feature-extraction', tokenizer, model: sessionModel });
const afterLoad = memory();
const pooling = { pooling: model.pooling, normalize: true } as const;

let passageCount: number;
let afterDocuments: ReturnType<typeof memory>;
let timing: { documentsPerSecond: number; queryMsP50: number; queryMsP95: number; queryDigest: string } | undefined;
try {
  const passageTokens = (text: string) => tokenizer.encode(model.passagePrefix + text).length;
  const passages = documents.flatMap(doc => unit === 'field' ? fieldTexts(doc) : chunkDocument(
    documentText(doc), passageTokens, model.maxTokens,
  )).map(text => model.passagePrefix + text);
  passageCount = passages.length;
  if (documents.length !== 100 || questions.length !== 200) throw new Error('Incomplete benchmark sample');
  assertTokenBudget(questions, text => tokenizer.encode(text), model.maxTokens, 'Query');
  assertTokenBudget(passages, text => tokenizer.encode(text), model.maxTokens, 'Passage');

  async function embedPassages() {
    for (let start = 0; start < passages.length; start += 4) {
      (await extractor(passages.slice(start, start + 4), pooling)).dispose();
    }
  }

  await embedPassages();
  afterDocuments = memory();
  if (values.timing) {
    const passageStart = performance.now();
    await embedPassages();
    const documentsPerSecond = documents.length * 1000 / (performance.now() - passageStart);
    (await extractor(questions[0], pooling)).dispose();
    const queryMs: number[] = [];
    const digest = createHash('sha256');
    for (const text of questions) {
      const started = performance.now();
      const output = await extractor(text, pooling);
      queryMs.push(performance.now() - started);
      digest.update(output.data as Float32Array);
      output.dispose();
    }
    queryMs.sort((a, b) => a - b);
    const percentile = (fraction: number) => queryMs[Math.ceil(queryMs.length * fraction) - 1];
    timing = {
      documentsPerSecond, queryMsP50: percentile(0.50), queryMsP95: percentile(0.95), queryDigest: digest.digest('hex'),
    };
  }
} finally {
  // Pipeline.dispose() calls model.dispose(), which releases each ONNX session.
  await extractor.dispose();
}
const afterDispose = memory();

console.log(JSON.stringify({
  model: name, dtype, unit, sessionOptions, documents: documents.length, passages: passageCount,
  queries: values.timing ? questions.length : 0,
  memory: { beforeImport, afterImport, afterLoad, afterDocuments, afterDispose },
  timing,
}));
