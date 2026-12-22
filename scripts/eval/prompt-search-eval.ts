/**
 * Offline eval for prompt search in relevance order. See scripts/eval/README.md.
 *
 * Corpus: every LOCOMO dialogue turn is one user prompt, dated with its
 * session; each conversation is one project. Prompt search has no full-text
 * index, so its keyword leg is the real SessionSearch.searchUserPrompts: every
 * query term must appear as a substring.
 *
 * Queries are short keyword queries, built two ways:
 * - "question terms": the two content words of a LOCOMO question (categories
 *   1-4) that are rarest in its conversation. The relevant prompts are the
 *   question's evidence turns.
 * - "known item": a sampled prompt, and one or two of its content words drawn
 *   with probability proportional to tf * idf (Azzopardi et al., 2007). The
 *   relevant prompt is the sampled one.
 *
 * Modes: `quality` (one project per conversation, about 600 prompts each),
 * `pooled` (all 5,882 prompts in one project, the history of a heavy user),
 * and `perf`.
 *
 * Rankings compared, each read to KEYWORD_LEG_CANDIDATES / SEMANTIC_LEG_CANDIDATES:
 * - "keyword, date": newest match first, what relevance order returned before;
 * - "keyword, bm25": searchUserPrompts in relevance order;
 * - "fused, date" and "fused, bm25": fuseByReciprocalRank of the vector leg
 *   (LocalEmbedder, all-MiniLM-L6-v2) and that keyword leg, using the
 *   worker's voting windows.
 *
 * `perf` times both orders on a synthetic store of 100,000 prompts.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../src/services/sqlite/SessionSearch.js';
import { LocalEmbedder } from '../../src/services/vector/LocalEmbedder.js';
import { SEARCH_CONSTANTS } from '../../src/services/worker/search/types.js';
import { RRF_K, fuseByReciprocalRank } from '../../src/shared/reciprocal-rank-fusion.js';

interface Prompt { key: string; project: string; text: string; createdAt: number }
interface Query { project: string; text: string; relevant: string[]; group: string }

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const STOPWORDS = new Set(('the and for are but not you all any can had her was one our out has him his how its may '
  + 'new now old see two way who did get got let put say she too use that with have this will your from they know want '
  + 'been good much some time very when come here just like long make many more only over such take than them well were '
  + 'what which would about after again also being could does doing each even into most other should their there these '
  + 'those through under until where while ever what when where which who whom why how').split(' '));

function parseLocomoDate(text: string): number {
  const m = /^(\d{1,2}):(\d{2})\s*(am|pm) on (\d{1,2}) (\w+),? (\d{4})$/i.exec(text.trim());
  if (!m) throw new Error(`unparsed LOCOMO date: ${text}`);
  const hour = (Number(m[1]) % 12) + (m[3].toLowerCase() === 'pm' ? 12 : 0);
  return Date.UTC(Number(m[6]), MONTHS.indexOf(m[5].slice(0, 3).toLowerCase()), Number(m[4]), hour, Number(m[2]));
}

const contentWords = (text: string) => (text.toLowerCase().match(/[a-z0-9']+/g) ?? [])
  .map(word => word.replace(/'s$/, '').replace(/'/g, ''))
  .filter(word => word.length >= 3 && !STOPWORDS.has(word));

// Seeded, so runs are comparable.
let seed = 42;
const rand = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;

function loadLocomo(dir: string, pooled = false): { prompts: Prompt[]; queries: Query[] } {
  seed = 42;
  const samples = JSON.parse(readFileSync(join(dir, 'locomo10.json'), 'utf8'));
  const prompts: Prompt[] = [];
  const queries: Query[] = [];
  samples.forEach((sample: any, index: number) => {
    const project = pooled ? 'locomo-all' : `locomo-${index}`;
    const keyPrefix = `locomo-${index}`;
    const conv = sample.conversation;
    const own: Prompt[] = [];
    for (let s = 1; conv[`session_${s}`]; s++) {
      const start = parseLocomoDate(conv[`session_${s}_date_time`]);
      conv[`session_${s}`].forEach((turn: any, t: number) => {
        const text = turn.blip_caption ? `${turn.text} [shares ${turn.blip_caption}]` : turn.text;
        own.push({ key: `${keyPrefix}:${turn.dia_id}`, project, text: `${turn.speaker}: ${text}`, createdAt: start + t * 1000 });
      });
    }
    prompts.push(...own);
    // Document frequency of each content word within the conversation.
    const df = new Map<string, number>();
    for (const prompt of own) for (const word of new Set(contentWords(prompt.text))) df.set(word, (df.get(word) ?? 0) + 1);
    const idf = (word: string) => Math.log(own.length / (df.get(word) ?? 0.5));

    for (const qa of sample.qa) {
      if (![1, 2, 3, 4].includes(qa.category) || !qa.evidence?.length) continue;
      const words = [...new Set(contentWords(qa.question))].filter(word => df.has(word))
        .sort((a, b) => idf(b) - idf(a) || a.localeCompare(b));
      if (words.length < 2) continue;
      queries.push({
        project, text: `${words[0]} ${words[1]}`, group: 'question terms',
        relevant: qa.evidence.flatMap((e: string) => e.split(/[;,\s]+/)).filter(Boolean).map((e: string) => `${keyPrefix}:${e}`),
      });
    }

    // Known-item queries: 100 prompts per conversation with 6+ content words.
    const candidates = own.filter(prompt => new Set(contentWords(prompt.text)).size >= 6);
    for (let i = 0; i < 100 && candidates.length > 0; i++) {
      const target = candidates.splice(Math.floor(rand() * candidates.length), 1)[0];
      const counts = new Map<string, number>();
      for (const word of contentWords(target.text)) counts.set(word, (counts.get(word) ?? 0) + 1);
      const chosen: string[] = [];
      while (chosen.length < 2) {
        const pool = [...counts.entries()].filter(([word]) => !chosen.includes(word));
        const weights = pool.map(([word, tf]) => tf * idf(word));
        let pick = rand() * weights.reduce((a, w) => a + w, 0);
        let j = 0;
        while (j < pool.length - 1 && (pick -= weights[j]) > 0) j++;
        chosen.push(pool[j][0]);
      }
      queries.push({ project, text: chosen.join(' '), group: 'known item, 2 terms', relevant: [target.key] });
      queries.push({ project, text: chosen[0], group: 'known item, 1 term', relevant: [target.key] });
    }
  });
  return { prompts, queries };
}

function seedStore(store: SessionStore, prompts: Prompt[]): Map<string, number> {
  const idByKey = new Map<string, number>();
  const sessions = new Map<string, { dbId: number; next: number }>();
  for (const prompt of prompts) {
    let session = sessions.get(prompt.project);
    if (!session) {
      session = { dbId: store.createSDKSession(`content-${prompt.project}`, prompt.project, 'eval'), next: 1 };
      sessions.set(prompt.project, session);
    }
    const id = store.saveUserPrompt(`content-${prompt.project}`, session.next++, prompt.text, session.dbId,
      undefined, undefined, prompt.createdAt);
    idByKey.set(prompt.key, id);
  }
  return idByKey;
}

async function embedAll(embedder: LocalEmbedder, texts: string[], cachePath: string): Promise<Float32Array[]> {
  const dims = embedder.dims;
  if (existsSync(cachePath)) {
    const buf = readFileSync(cachePath);
    const all = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
    if (all.length === texts.length * dims) return texts.map((_, i) => all.subarray(i * dims, (i + 1) * dims));
  }
  const out = new Float32Array(texts.length * dims);
  for (let i = 0; i < texts.length; i += 64) {
    const vectors = await embedder.embed(texts.slice(i, i + 64));
    vectors.forEach((v, j) => out.set(v, (i + j) * dims));
  }
  writeFileSync(cachePath, Buffer.from(out.buffer));
  return texts.map((_, i) => out.subarray(i * dims, (i + 1) * dims));
}

const dot = (a: Float32Array, b: Float32Array) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };

function metrics(ranked: string[], relevant: Set<string>) {
  const at = (n: number) => ranked.slice(0, n).filter(k => relevant.has(k)).length / relevant.size;
  let dcg = 0;
  ranked.slice(0, 10).forEach((k, i) => { if (relevant.has(k)) dcg += 1 / Math.log2(i + 2); });
  let idcg = 0;
  for (let i = 0; i < Math.min(10, relevant.size); i++) idcg += 1 / Math.log2(i + 2);
  const first = ranked.slice(0, 10).findIndex(k => relevant.has(k));
  return { r1: at(1), r10: at(10), ndcg10: dcg / idcg, mrr10: first < 0 ? 0 : 1 / (first + 1) };
}

const percentile = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];

async function quality(dataDir: string, pooled: boolean) {
  const { prompts, queries } = loadLocomo(dataDir, pooled);
  console.error(`locomo prompts: ${prompts.length} prompts, ${queries.length} queries`);
  const store = new SessionStore(':memory:');
  const search = new SessionSearch(store.db);
  const idByKey = seedStore(store, prompts);
  const keyById = new Map([...idByKey].map(([key, id]) => [id, key]));

  // The same text the existing eval embeds for an observation narrative, so
  // the cached vectors (locomo-parts.f32) apply.
  const embedder = new LocalEmbedder();
  const promptVectors = await embedAll(embedder, prompts.map(p => p.text), join(dataDir, 'locomo-parts.f32'));
  const queryVectors = await embedAll(embedder, queries.map(q => q.text), join(dataDir, `prompt-queries${pooled ? '-pooled' : ''}.f32`));

  const indexesByProject = new Map<string, number[]>();
  prompts.forEach((p, i) => (indexesByProject.get(p.project) ?? indexesByProject.set(p.project, []).get(p.project)!).push(i));
  const policies = ['keyword, date', 'keyword, bm25', 'vector', 'fused, date', 'fused, bm25'] as const;
  const totals = new Map<string, Map<string, { n: number; r1: number; r10: number; ndcg10: number; mrr10: number }>>();
  const matchSizes = new Map<string, number[]>();
  const evidenceMatched = new Map<string, number>();
  queries.forEach((query, qi) => {
    const relevant = new Set(query.relevant.filter(k => idByKey.has(k)));
    if (relevant.size === 0) return;
    const options = { project: query.project, limit: SEARCH_CONSTANTS.KEYWORD_LEG_CANDIDATES };
    const byDate = search.searchUserPrompts(query.text, { ...options, orderBy: 'date_desc' });
    const byScore = search.searchUserPrompts(query.text, { ...options, orderBy: 'relevance' });
    const all = search.searchUserPrompts(query.text, { project: query.project, limit: 100000, orderBy: 'date_desc' });
    (matchSizes.get(query.group) ?? matchSizes.set(query.group, []).get(query.group)!).push(all.length);
    if (all.some(row => relevant.has(keyById.get(row.id)!))) evidenceMatched.set(query.group, (evidenceMatched.get(query.group) ?? 0) + 1);

    const vector = (indexesByProject.get(query.project) ?? [])
      .map(i => ({ id: idByKey.get(prompts[i].key)!, created_at_epoch: prompts[i].createdAt, sim: dot(promptVectors[i], queryVectors[qi]) }))
      .sort((a, b) => b.sim - a.sim).slice(0, SEARCH_CONSTANTS.SEMANTIC_LEG_CANDIDATES);
    const fuse = (keyword: typeof byScore) => fuseByReciprocalRank<{ id: number; created_at_epoch: number }>(
      [vector, keyword], RRF_K,
    );
    const ids = (rows: Array<{ id: number }>) => rows.map(row => keyById.get(row.id)!);
    const ranked: Record<(typeof policies)[number], string[]> = {
      'keyword, date': ids(byDate),
      'keyword, bm25': ids(byScore),
      vector: ids(vector),
      'fused, date': ids(fuse(byDate)),
      'fused, bm25': ids(fuse(byScore)),
    };
    for (const group of [query.group, `${query.group}, match set > 10`]) {
      if (group.endsWith('> 10') && all.length <= 10) continue;
      if (!totals.has(group)) totals.set(group, new Map());
      for (const policy of policies) {
        const m = metrics(ranked[policy], relevant);
        const t = totals.get(group)!.get(policy) ?? { n: 0, r1: 0, r10: 0, ndcg10: 0, mrr10: 0 };
        t.n++; t.r1 += m.r1; t.r10 += m.r10; t.ndcg10 += m.ndcg10; t.mrr10 += m.mrr10;
        totals.get(group)!.set(policy, t);
      }
    }
  });

  console.log(`## locomo prompts${pooled ? ', all 10 conversations in one project' : ', one project per conversation'}: ${prompts.length} prompts, ${queries.length} queries`);
  for (const [group, sizes] of [...matchSizes.entries()].sort()) {
    sizes.sort((a, b) => a - b);
    console.log(`${group}: ${sizes.length} queries; keyword matches per query p50 ${percentile(sizes, 0.5)}, p90 ${percentile(sizes, 0.9)}; `
      + `relevant prompt among the matches for ${evidenceMatched.get(group) ?? 0}`);
  }
  for (const [group, byPolicy] of [...totals.entries()].sort()) {
    console.log(`\n### ${group} (n=${byPolicy.get(policies[0])!.n})\n`);
    console.log('| policy | R@1 | R@10 | nDCG@10 | MRR@10 |\n| --- | --- | --- | --- | --- |');
    for (const policy of policies) {
      const t = byPolicy.get(policy)!;
      console.log(`| ${policy} | ${(t.r1 / t.n).toFixed(3)} | ${(t.r10 / t.n).toFixed(3)} | ${(t.ndcg10 / t.n).toFixed(3)} | ${(t.mrr10 / t.n).toFixed(3)} |`);
    }
  }
  store.close();
}

// 100,000 prompts in 10 projects, built from LOCOMO turns; 2% are long
// pastes of 5,000 to 20,000 characters. Both orders run the same queries.
function perf(dataDir: string) {
  const { prompts } = loadLocomo(dataDir);
  const turns = prompts.map(p => p.text);
  const dir = mkdtempSync(join(tmpdir(), 'prompt-perf-'));
  const store = new SessionStore(join(dir, 'perf.db'));
  const search = new SessionSearch(store.db);
  const synthetic: Prompt[] = [];
  for (let i = 0; i < 100_000; i++) {
    let text = turns[Math.floor(rand() * turns.length)];
    if (rand() < 0.02) {
      const target = 5000 + Math.floor(rand() * 15000);
      while (text.length < target) text += '\n' + turns[Math.floor(rand() * turns.length)];
    }
    synthetic.push({ key: `p${i}`, project: `perf-${i % 10}`, text, createdAt: Date.UTC(2026, 0, 1) + i * 60_000 });
  }
  store.db.run('BEGIN');
  seedStore(store, synthetic);
  store.db.run('COMMIT');
  const vocab = [...new Set(turns.flatMap(contentWords))];
  const queries = Array.from({ length: 200 }, (_, i) => ({
    project: `perf-${i % 10}`,
    text: i % 2 === 0 ? vocab[Math.floor(rand() * vocab.length)]
      : `${vocab[Math.floor(rand() * vocab.length)]} ${vocab[Math.floor(rand() * vocab.length)]}`,
  }));
  // Common single words too: the largest match sets.
  for (const word of ['really', 'great', 'thanks', 'time', 'love']) queries.push({ project: 'perf-0', text: word });
  console.log(`## perf: ${synthetic.length} prompts in 10 projects, ${queries.length} queries, limit 100`);
  console.log('| order | p50 ms | p90 ms | p99 ms | max ms |\n| --- | --- | --- | --- | --- |');
  for (const orderBy of ['date_desc', 'relevance'] as const) {
    const times: number[] = [];
    for (const query of queries) {
      const t0 = performance.now();
      search.searchUserPrompts(query.text, { project: query.project, limit: 100, orderBy });
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    console.log(`| ${orderBy === 'date_desc' ? 'date' : 'bm25'} | ${percentile(times, 0.5).toFixed(1)} | ${percentile(times, 0.9).toFixed(1)} | ${percentile(times, 0.99).toFixed(1)} | ${times[times.length - 1].toFixed(1)} |`);
  }
  store.close();
  rmSync(dir, { recursive: true, force: true });
}

const [mode, dataDir] = process.argv.slice(2);
if (mode === 'perf') perf(dataDir);
else await quality(dataDir, mode === 'pooled');
