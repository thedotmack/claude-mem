#!/usr/bin/env bun
/**
 * npm run eval:retrieval: did the right memories come back, how fast, and what
 * did it cost? Covers search, timeline and top of mind on an invented project.
 * See scripts/eval/README.md.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type { SearchManager } from '../../src/services/worker/SearchManager.js';
import * as report from './lib/retrieval-report.js';
import { Refusal, type Baseline, type Mode } from './lib/retrieval-report.js';
import type { AskPlan, SavedAnswer } from './lib/retrieval-top-of-mind.js';

const CACHE_DIR = join(import.meta.dir, '.cache');
const RESULTS_DIR = join(import.meta.dir, 'results');
const BASELINE_FILE = join(import.meta.dir, 'retrieval-baseline.json');

const USAGE = `Usage: npm run eval:retrieval -- [options]
  --quick              keywords only, no downloads, a few seconds (what CI runs)
  --public             also score search on the public memsearch questions
  --ask <model>        also ask this OpenRouter model the top-of-mind question (repeat it to compare models).
                       Costs money. Needs OPENROUTER_API_KEY
  --max-usd <amount>   stop before asking when it could cost more than this (default 0.50)
  --replay <file>      score the answers saved in an earlier result. With --ask, only prompts never answered are asked
  --json <file>        where to write the full result (default scripts/eval/results/)
  --baseline <file>    compare with this file (default scripts/eval/retrieval-baseline.json)
  --update-baseline    save this run as the new baseline`;

function readOptions(argv: string[]) {
  try {
    const { values } = parseArgs({
      args: argv,
      options: {
        quick: { type: 'boolean', default: false }, public: { type: 'boolean', default: false },
        ask: { type: 'string', multiple: true, default: [] }, 'max-usd': { type: 'string', default: '0.50' },
        replay: { type: 'string' }, json: { type: 'string' }, baseline: { type: 'string', default: BASELINE_FILE },
        'update-baseline': { type: 'boolean', default: false }, help: { type: 'boolean', default: false },
      },
    });
    const maxUsd = Number(values['max-usd']);
    if (!Number.isFinite(maxUsd) || maxUsd < 0) throw new Error(`--max-usd must be an amount in dollars, not ${values['max-usd']}`);
    return { ...values, ask: [...new Set(values.ask)], maxUsd };
  } catch (error) {
    throw new Refusal(`${error instanceof Error ? error.message : error}\n${USAGE}`);
  }
}

/** Nothing of the person's own setup takes part, and nothing is reported. Must run before any src module loads. */
function isolate(dataDir: string): void {
  // Empty, so every setting has its shipped default, also in a folder kept from an earlier run.
  writeFileSync(join(dataDir, 'settings.json'), '{}\n');
  for (const name of Object.keys(process.env)) if (name.startsWith('CLAUDE_MEM_')) delete process.env[name];
  Object.assign(process.env, { CLAUDE_MEM_DATA_DIR: dataDir, CLAUDE_MEM_TELEMETRY: '0', DO_NOT_TRACK: '1', TZ: 'UTC' });
}

const readJson = (file: string): any => JSON.parse(readFileSync(file, 'utf8'));
function writeJson(file: string, value: unknown): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

async function runPublic(dataDir: string) {
  const child = Bun.spawn([process.execPath, join(import.meta.dir, 'search-fusion-eval.ts'),
    '--dataset', 'memsearch', '--pair', 'en-en', '--arm', 'product'],
  { env: { ...process.env, CLAUDE_MEM_DATA_DIR: dataDir }, stdio: ['ignore', 'inherit', 'inherit'] });
  if (await child.exited !== 0) throw new Error('The public search eval failed.');
  const { perQuery: _perQuery, ...scores } = readJson(join(RESULTS_DIR, 'memsearch-en-en-product.json'));
  return scores as { queries: number; ndcg10: number; recall10: number; mrr10: number };
}

/** Returns the exit code: 0 as good as the baseline, 1 worse. */
export async function main(argv: string[]): Promise<number> {
  const options = readOptions(argv);
  if (options.help) { console.log(USAGE); return 0; }
  const mode: Mode = options.quick ? 'quick' : 'default';
  const asking = options.ask.length > 0;
  const apiKey = process.env.OPENROUTER_API_KEY?.trim() ?? '';
  if (asking && !apiKey) throw new Refusal('--ask needs OPENROUTER_API_KEY. Nothing was asked.');
  // A run that pays for answers gets a file of its own, so the next run cannot write over them.
  const stamp = new Date().toISOString().slice(0, 19).replace(/:/g, '-');
  const output = options.json ? resolve(options.json) : join(RESULTS_DIR, `retrieval-${mode}${asking ? `-ask-${stamp}` : ''}.json`);
  if (asking && existsSync(output)) throw new Refusal(`${output} exists and may hold paid answers. Name another file with --json.`);
  let saved: SavedAnswer[] = [];
  if (options.replay) {
    try { saved = readJson(options.replay).topOfMindQuestion?.answers ?? []; }
    catch { throw new Refusal(`Could not read ${options.replay}.`); }
    if (saved.length === 0) throw new Refusal(`${options.replay} holds no saved answers.`);
  }

  const cacheRoot = join(CACHE_DIR, 'retrieval');
  if (!options.quick) mkdirSync(cacheRoot, { recursive: true });
  const workDir = mkdtempSync(options.quick ? join(tmpdir(), 'claude-mem-retrieval-') : join(cacheRoot, 'run-'));
  // The log is written until the end, so the folder goes when the process does.
  process.on('exit', () => {
    try { rmSync(workDir, { recursive: true, force: true }); }
    catch { /* Windows can still hold the log open; the folder is temporary either way. */ }
  });
  isolate(options.quick ? workDir : cacheRoot);

  const { ModeManager } = await import('../../src/services/domain/ModeManager.js');
  const { openRetrievalFixture } = await import('./lib/retrieval-fixture.js');
  const { scoreSearch, scoreThreeSteps, scoreTimeline } = await import('./lib/retrieval-memory.js');
  const top = await import('./lib/retrieval-top-of-mind.js');
  ModeManager.getInstance().loadMode('code');

  const topFixture = top.openTopOfMindFixture();
  let plan: AskPlan | null = null;
  if (asking || saved.length > 0) {
    plan = { models: asking ? options.ask : [...new Set(saved.map(entry => entry.model))], saved };
    if (asking) {
      const prices = await top.fetchModelPrices(options.ask);
      plan.live = {
        apiKey, prices, maxUsd: options.maxUsd,
        onAnswer: answers => writeJson(output, { mode, unfinished: true, topOfMindQuestion: { answers } }),
      };
      const { questions, usd } = top.planCost(topFixture, plan);
      console.log(`Asking ${options.ask.join(', ')}: ${questions} questions, at most about $${usd.toFixed(4)} (limit $${options.maxUsd.toFixed(2)})\n`);
      if (usd > options.maxUsd) throw new Refusal('That is above the limit, so nothing was asked. Allow it with --max-usd, or name fewer models.');
    }
  }

  const fixture = openRetrievalFixture(CACHE_DIR, options.quick ? undefined : join(workDir, 'claude-mem.db'));
  let close = async () => {};
  try {
    let manager: SearchManager;
    if (options.quick) {
      const worker = await import('../../src/services/worker/SearchManager.js');
      const { FormattingService } = await import('../../src/services/worker/FormattingService.js');
      const { TimelineService } = await import('../../src/services/worker/TimelineService.js');
      manager = new worker.SearchManager(fixture.context.search, fixture.store, null, new FormattingService(), new TimelineService());
    } else {
      console.error('Preparing search by meaning. The first run downloads the local model and its runtime, about 210 MB.');
      const { prepareProduct } = await import('./lib/product.js');
      const product = await prepareProduct(fixture.context);
      ({ manager, close } = product);
    }
    const byMeaning = !options.quick;
    const results = [
      ...await scoreSearch(manager, fixture, byMeaning), ...await scoreTimeline(manager, fixture, byMeaning),
      ...await scoreThreeSteps(manager, fixture, byMeaning), ...top.scoreTopOfMindList(topFixture),
    ];
    const question = plan && await top.scoreTopOfMindQuestion(topFixture, plan);
    const publicScores = options.public ? await runPublic(cacheRoot) : undefined;

    console.log(report.formatReport(mode, results, question));
    if (publicScores) {
      console.log(`\nPublic questions (memsearch, ${publicScores.queries}): recall@10 ${publicScores.recall10.toFixed(3)}, MRR@10 ${publicScores.mrr10.toFixed(3)}, nDCG@10 ${publicScores.ndcg10.toFixed(3)}`);
    }
    writeJson(output, {
      mode, ...report.toBaseline(results), search: report.summarizeSearch(results.filter(result => result.id.startsWith('search/'))), results,
      ...(question && {
        topOfMindQuestion: { spent: question.spent, models: question.models.map(report.summarizeQuestion), results: question.models, answers: question.answers },
      }),
      ...(publicScores && { public: publicScores }),
    });
    console.log(`\nFull result: ${output}`);

    const leaked = results.some(result => result.otherProject.length > 0);
    const baseline: Baseline = existsSync(options.baseline) ? readJson(options.baseline) : { quick: null, default: null };
    if (options['update-baseline']) {
      if (leaked) throw new Refusal('Rows of the other project came back. That is never a baseline, so none was saved.');
      baseline[mode] = report.toBaseline(results);
      writeJson(options.baseline, baseline);
      console.log(`Saved as the ${mode} baseline in ${options.baseline}`);
      return 0;
    }
    const before = baseline[mode];
    if (!before) {
      console.log(`No baseline for this mode yet. Save this run as one with --update-baseline.`);
      return leaked ? 1 : 0;
    }
    const comparison = report.compareToBaseline(before, results);
    console.log(report.formatComparison(comparison));
    return leaked || comparison.dropped.length > 0 ? 1 : 0;
  } finally {
    await close();
    fixture.store.close();
    topFixture.store.close();
  }
}

if (import.meta.main) {
  try {
    process.exit(await main(process.argv.slice(2)));
  } catch (error) {
    console.error(error instanceof Refusal ? error.message : error);
    process.exit(2);
  }
}
