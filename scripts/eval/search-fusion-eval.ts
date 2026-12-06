import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { loadLocomo, loadPrs } from './datasets/legacy.js';
import { LANGUAGE_PAIRS, loadMemsearch } from './datasets/memsearch.js';
import type { EvalArm } from './lib/arm.js';
import { baseline } from './lib/baseline.js';
import { downloadIfMissing, writeAtomically } from './lib/files.js';
import { runRecencyComparison } from './lib/recency.js';
import { mrrAt, ndcgAt, recallAt } from './metrics.js';

const CACHE_DIR = join(import.meta.dir, '.cache');
const RESULTS_DIR = join(import.meta.dir, 'results');
const LOCOMO_URL = 'https://raw.githubusercontent.com/snap-research/locomo/main/data/locomo10.json';
const DATASETS = ['memsearch', 'locomo', 'prs'] as const;
const arms = { baseline } satisfies Record<string, EvalArm>;

interface QueryScore {
  queryId: string;
  ndcg10: number;
  recall10: number;
  mrr10: number;
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      dataset: { type: 'string' },
      pair: { type: 'string' },
      arm: { type: 'string' },
    },
  });
  const [datasetArg, folder, ...extra] = values.dataset ? [values.dataset, ...positionals] : positionals;
  const dataset = DATASETS.find(name => name === datasetArg);
  const pair = LANGUAGE_PAIRS.find(name => name === (values.pair ?? 'en-en'));
  const armName = Object.keys(arms).find((name): name is keyof typeof arms => name === (values.arm ?? 'baseline'));
  if (!dataset || !pair || !armName || extra.length || (dataset === 'memsearch' && folder)) {
    throw new Error(`Usage: search-fusion-eval.ts --dataset ${DATASETS.join('|')} --pair ${LANGUAGE_PAIRS.join('|')} --arm ${Object.keys(arms).join('|')} [folder]`);
  }
  if (dataset !== 'memsearch' && pair !== 'en-en') throw new Error(`${dataset} supports only en-en`);
  if (!process.env.CLAUDE_MEM_DATA_DIR) throw new Error('Set CLAUDE_MEM_DATA_DIR=$(mktemp -d) before running the eval');

  // The SQLite modules resolve the product data directory when imported.
  const { openEvalContext } = await import('./lib/arm.js');
  let dataDir = folder ? resolve(folder) : CACHE_DIR;
  if (dataset === 'locomo' && !await Bun.file(join(dataDir, 'locomo10.json')).exists()) {
    dataDir = CACHE_DIR;
    await downloadIfMissing(join(dataDir, 'locomo10.json'), LOCOMO_URL);
  }
  const data = dataset === 'memsearch' ? await loadMemsearch(CACHE_DIR, pair)
    : dataset === 'locomo' ? loadLocomo(dataDir) : loadPrs(dataDir);

  console.error(`${dataset} ${pair}: ${data.docs.length} documents, ${data.queries.length} queries`);
  const context = openEvalContext(data, CACHE_DIR);
  try {
    if (dataset !== 'memsearch' && folder && !values.arm && !values.pair) {
      await runRecencyComparison(dataset, context);
      return;
    }
    const rank = await arms[armName](context);
    const scores: QueryScore[] = [];
    for (const query of data.queries) {
      const evidence = query.relevant.flatMap(key => {
        const id = context.idByKey.get(key);
        return id === undefined ? [] : [id];
      });
      // Some LOCOMO questions cite turns absent from the released dialogue.
      if (!evidence.length) continue;
      const relevant = new Set(evidence);
      const ranked = await rank(query);
      scores.push({
        queryId: query.key, ndcg10: ndcgAt(10, ranked, relevant),
        recall10: recallAt(10, ranked, relevant), mrr10: mrrAt(10, ranked, relevant),
      });
    }
    if (!scores.length) throw new Error('No queries with labeled evidence to score');
    const mean = (metric: 'ndcg10' | 'recall10' | 'mrr10') =>
      scores.reduce((sum, row) => sum + row[metric], 0) / scores.length;
    const result = {
      dataset, pair, arm: armName, documents: data.docs.length, queries: scores.length,
      ndcg10: mean('ndcg10'), recall10: mean('recall10'), mrr10: mean('mrr10'), perQuery: scores,
    };
    const output = join(RESULTS_DIR, `${dataset}-${pair}-${armName}.json`);
    await writeAtomically(output, JSON.stringify(result, null, 2) + '\n');
    console.log('| Dataset | Pair | Arm | Documents | Queries | nDCG@10 | Recall@10 | MRR@10 |');
    console.log('| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |');
    console.log(`| ${dataset} | ${pair} | ${armName} | ${result.documents} | ${result.queries} | ${result.ndcg10.toFixed(3)} | ${result.recall10.toFixed(3)} | ${result.mrr10.toFixed(3)} |`);
    console.error(`Wrote ${output}`);
  } finally {
    context.store.close();
  }
}

await main();
