import { mkdtemp, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { loadLocomo, loadPrs } from './datasets/legacy.js';
import { LANGUAGE_PAIRS, loadMemsearch } from './datasets/memsearch.js';
import type { EvalContext, EvalDataset, EvalQuery, RankQuery } from './lib/arm.js';
import { baseline, fuseLegs, keywordLeg } from './lib/baseline.js';
import { downloadIfMissing, writeAtomically } from './lib/files.js';
import { runRecencyComparison } from './lib/recency.js';
import { DOCUMENT_UNITS, PRECISIONS, REFERENCE_MODELS, WEIGHT_DTYPES, prepareReferences } from './lib/reference.js';
import { mrrAt, ndcgAt, pairedBootstrapCI, recallAt } from './metrics.js';

const CACHE_DIR = join(import.meta.dir, '.cache');
const RESULTS_DIR = join(import.meta.dir, 'results');
const LOCOMO_REVISION = '3eb6f2c585f5e1699204e3c3bdf7adc5c28cb376';
const LOCOMO_SHA256 = '79fa87e90f04081343b8c8debecb80a9a6842b76a7aa537dc9fdf651ea698ff4';
const LOCOMO_URL = `https://raw.githubusercontent.com/snap-research/locomo/${LOCOMO_REVISION}/data/locomo10.json`;
const DATASETS = ['memsearch', 'locomo', 'prs'] as const;

interface QueryScore {
  queryId: string;
  ndcg10: number;
  recall10: number;
  mrr10: number;
}

function labeledQueries({ queries, idByKey }: EvalContext) {
  return queries.flatMap(query => {
    const relevant = new Set(query.relevant.flatMap(key => {
      const id = idByKey.get(key);
      return id === undefined ? [] : [id];
    }));
    // Some LOCOMO questions cite turns absent from the released dialogue.
    return relevant.size ? [{ query, relevant }] : [];
  });
}

async function measure(queries: Array<{ query: EvalQuery; relevant: Set<number> }>, rank: RankQuery) {
  const perQuery: QueryScore[] = [];
  for (const { query, relevant } of queries) {
    const ranked = await rank(query);
    perQuery.push({
      queryId: query.key, ndcg10: ndcgAt(10, ranked, relevant),
      recall10: recallAt(10, ranked, relevant), mrr10: mrrAt(10, ranked, relevant),
    });
  }
  const mean = (metric: 'ndcg10' | 'recall10' | 'mrr10') =>
    perQuery.reduce((sum, row) => sum + row[metric], 0) / perQuery.length;
  return { ndcg10: mean('ndcg10'), recall10: mean('recall10'), mrr10: mean('mrr10'), perQuery };
}

async function timeQueries(queries: EvalQuery[], rank: RankQuery) {
  await rank(queries[0]);
  const latencies: number[] = [];
  for (const query of queries) {
    const started = performance.now();
    await rank(query);
    latencies.push(performance.now() - started);
  }
  latencies.sort((a, b) => a - b);
  return {
    count: queries.length,
    p50: latencies[Math.ceil(queries.length * 0.50) - 1],
    p95: latencies[Math.ceil(queries.length * 0.95) - 1],
  };
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      dataset: { type: 'string' },
      pair: { type: 'string' },
      arm: { type: 'string' },
      model: { type: 'string' },
      unit: { type: 'string' },
      precision: { type: 'string' },
      dtype: { type: 'string' },
      'time-queries': { type: 'boolean' },
    },
  });
  const [datasetArg, folder, ...extra] = values.dataset ? [values.dataset, ...positionals] : positionals;
  const dataset = DATASETS.find(name => name === datasetArg);
  const pair = LANGUAGE_PAIRS.find(name => name === (values.pair ?? 'en-en'));
  const arm = values.arm ?? 'baseline';
  const model = REFERENCE_MODELS.find(name => name === values.model);
  const unit = DOCUMENT_UNITS.find(name => name === values.unit);
  const precision = PRECISIONS.find(name => name === values.precision);
  const dtype = WEIGHT_DTYPES.find(name => name === (values.dtype ?? 'fp32'));
  const validArm = arm === 'baseline' || arm === 'product'
    ? !values.model && !values.unit && !values.precision && !values.dtype
    : arm === 'fused' ? model && (unit || values.unit === undefined) && !values.precision
    : arm === 'vector-only' && model && unit && precision;
  if (!dataset || !pair || !dtype || !validArm || extra.length || (dataset === 'memsearch' && folder)
    || (values['time-queries'] && arm !== 'fused')) {
    throw new Error([
      `Usage: search-fusion-eval.ts --dataset ${DATASETS.join('|')} --pair ${LANGUAGE_PAIRS.join('|')} [folder]`,
      '  --arm baseline|product',
      `  --arm fused --model ${REFERENCE_MODELS.join('|')} [--unit ${DOCUMENT_UNITS.join('|')}] [--dtype ${WEIGHT_DTYPES.join('|')}] [--time-queries]`,
      `  --arm vector-only --model ${REFERENCE_MODELS.join('|')} --unit ${DOCUMENT_UNITS.join('|')} --precision ${PRECISIONS.join('|')} [--dtype ${WEIGHT_DTYPES.join('|')}]`,
    ].join('\n'));
  }
  if (dataset === 'prs' && !folder) {
    throw new Error('Pass the folder containing prs.json for the prs dataset. See scripts/eval/README.md for the export command.');
  }
  if (dataset !== 'memsearch' && pair !== 'en-en') throw new Error(`${dataset} supports only en-en`);
  const workerDataDir = process.env.CLAUDE_MEM_DATA_DIR;
  if (!workerDataDir) throw new Error('Set CLAUDE_MEM_DATA_DIR=$(mktemp -d) before running the eval');

  // The SQLite modules resolve the product data directory when imported.
  const { openEvalContext } = await import('./lib/arm.js');
  const dataDir = folder ? resolve(folder) : CACHE_DIR;
  let data: EvalDataset;
  let locomoSource: { sha256: string; revision?: string } | undefined;
  switch (dataset) {
    case 'memsearch':
      data = await loadMemsearch(CACHE_DIR, pair);
      break;
    case 'locomo': {
      const locomoDir = folder ? dataDir : join(CACHE_DIR, LOCOMO_REVISION);
      const file = join(locomoDir, 'locomo10.json');
      if (!folder) await downloadIfMissing(file, LOCOMO_URL, LOCOMO_SHA256);
      const sha256 = createHash('sha256').update(await Bun.file(file).bytes()).digest('hex');
      locomoSource = { sha256, ...(!folder && { revision: LOCOMO_REVISION }) };
      console.error('LOCOMO input:', JSON.stringify(locomoSource));
      data = loadLocomo(locomoDir);
      break;
    }
    case 'prs':
      data = loadPrs(dataDir);
      break;
  }

  console.error(`${dataset} ${pair}: ${data.docs.length} documents, ${data.queries.length} queries`);
  const dbDir = arm === 'product' ? await mkdtemp(join(workerDataDir, 'search-eval-')) : undefined;
  let store: EvalContext['store'] | undefined;
  try {
    const context = openEvalContext(data, CACHE_DIR, dbDir && join(dbDir, 'claude-mem.db'));
    store = context.store;
    if (dataset !== 'memsearch' && folder && !values.arm && !values.pair) {
      await runRecencyComparison(dataset, context);
      return;
    }
    const queries = labeledQueries(context);
    if (!queries.length) throw new Error('No queries with labeled evidence to score');
    if (values['time-queries'] && queries.length < 200) throw new Error('Query timing requires at least 200 queries');

    console.log('| Dataset | Pair | Arm | Documents | Queries | nDCG@10 | Recall@10 | MRR@10 | Δ nDCG [95% CI] |');
    console.log('| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |');
    async function record(name: string, scores: Awaited<ReturnType<typeof measure>>, comparison?: {
      baseline: Awaited<ReturnType<typeof measure>>;
      rssBytes?: number;
      corpusInputs?: number;
      corpusEmbeddingMs?: number | null;
      queryLatencyMs?: Awaited<ReturnType<typeof timeQueries>>;
    }) {
      const { baseline: base, ...modelProfile } = comparison ?? {};
      // Both arms score the same labeled queries in this order.
      const delta = base && pairedBootstrapCI(
        scores.perQuery.map(row => row.ndcg10), base.perQuery.map(row => row.ndcg10), 2000, 1,
      );
      const result = {
        dataset, pair, arm: name, documents: data.docs.length, queries: queries.length, ...scores,
        ...(locomoSource && { locomoSource }),
        ...(delta && { deltaNdcg10: delta }),
        ...(Object.keys(modelProfile).length && { modelProfile }),
      };
      const output = join(RESULTS_DIR, `${dataset}-${pair}-${name}.json`);
      await writeAtomically(output, JSON.stringify(result, null, 2) + '\n');
      const f = (value: number) => value.toFixed(4);
      const interval = delta ? `${f(delta.meanDiff)} [${f(delta.low)}, ${f(delta.high)}]` : '—';
      console.log(`| ${dataset} | ${pair} | ${name} | ${result.documents} | ${result.queries} | ${f(result.ndcg10)} | ${f(result.recall10)} | ${f(result.mrr10)} | ${interval} |`);
      console.error(`Wrote ${output}`);
    }

    // Sample the candidate's RSS before anything can load the baseline's model.
    const reference = model && await prepareReferences(context, model, unit ? [unit] : DOCUMENT_UNITS, dtype);
    const base = await measure(queries, await baseline(context));
    if (arm === 'product') {
      await record('baseline', base);
      const { prepareProduct } = await import('./lib/product.js');
      const product = await prepareProduct(context);
      try {
        await record('product', await measure(queries, product.rank), { baseline: base });
      } finally {
        await product.close();
      }
      return;
    }
    if (!reference) {
      await record('baseline', base);
      return;
    }
    const keyword = keywordLeg(context);
    const weights = dtype === 'fp32' ? '' : `-${dtype}`;
    const suffix = arm === 'vector-only' ? '-vector-only' : values['time-queries'] ? '-timed' : '';
    for (const prepared of reference.prepared) {
      for (const format of precision ? [precision] : PRECISIONS) {
        const scores = await measure(queries, query => {
          const vector = prepared.rank(query, format);
          return arm === 'vector-only' ? vector.map(row => row.id) : fuseLegs(vector, keyword(query));
        });
        const queryLatencyMs = values['time-queries'] ? await timeQueries(
          queries.slice(0, 200).map(({ query }) => query),
          async query => {
            const [vector] = await reference.embedder.embed([query.text], 'query');
            return fuseLegs(prepared.rank(query, format, vector), keyword(query));
          },
        ) : undefined;
        await record(`${model}-${prepared.unit}-${format}${weights}${suffix}`, scores, {
          baseline: base, rssBytes: reference.rssBytes,
          corpusInputs: prepared.inputs, corpusEmbeddingMs: prepared.embeddingMs,
          queryLatencyMs,
        });
      }
    }
  } finally {
    store?.close();
    if (dbDir) await rm(dbDir, { recursive: true, force: true });
  }
}

await main();
