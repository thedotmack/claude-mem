/**
 * Offline retrieval eval for the worker's relevance search (#6539). See
 * scripts/eval/README.md for the data, the commands and the last results.
 *
 * Keyword leg: the real SessionSearch over FTS5, read to KEYWORD_LEG_CANDIDATES,
 * with no date window, as a typed search reads it.
 * Vector leg: LocalEmbedder with all-MiniLM-L6-v2, whose vectors match Chroma's
 * default embedding. Documents are embedded the way ChromaSync indexes an
 * observation: one document per narrative, the title only without one; an
 * observation ranks by its nearest document.
 *
 * Every observation keeps its real date (the LOCOMO session date, the PR merge
 * date). "Now" is the newest observation of the query's project.
 *
 * Rankings compared:
 * - "keyword": the keyword leg alone;
 * - "vector 90d": fuseByReciprocalRank with RRF_K, the vector leg limited to
 *   the default 90-day window the way ChromaSearchStrategy applies it: widen
 *   100..1600 candidates until a page of PAGE rows survives the window;
 * - "no window": the same fusion, the vector leg's first 100 rows of any age;
 * - "decay": "no window" with each fused score times age^-0.5, the ACT-R decay
 *   of src/services/reinforcement/rank.ts;
 * - "recency list": "no window" plus a third ranked list, the fused rows
 *   newest first;
 * - "rrf k=5": "no window" with a smaller k, for a later change.
 */
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../src/services/sqlite/SessionSearch.js';
import { LocalEmbedder } from '../../src/services/vector/LocalEmbedder.js';
import { SEARCH_CONSTANTS } from '../../src/services/worker/search/types.js';
import { RRF_K, fuseByReciprocalRank } from '../../src/shared/reciprocal-rank-fusion.js';

interface Doc { key: string; project: string; title: string; narrative: string | null; createdAt: number }
interface Query { project: string; text: string; relevant: string[]; group: string }

const DAY_MS = 24 * 60 * 60 * 1000;
const PAGE = SEARCH_CONSTANTS.DEFAULT_LIMIT;
const BASELINE_VECTOR_CANDIDATES = 100;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

// LOCOMO session dates read like "1:56 pm on 8 May, 2023".
function parseLocomoDate(text: string): number {
  const m = /^(\d{1,2}):(\d{2})\s*(am|pm) on (\d{1,2}) (\w+),? (\d{4})$/i.exec(text.trim());
  if (!m) throw new Error(`unparsed LOCOMO date: ${text}`);
  const month = MONTHS.indexOf(m[5].slice(0, 3).toLowerCase());
  const hour = (Number(m[1]) % 12) + (m[3].toLowerCase() === 'pm' ? 12 : 0);
  return Date.UTC(Number(m[6]), month, Number(m[4]), hour, Number(m[2]));
}

function loadLocomo(dir: string): { docs: Doc[]; queries: Query[] } {
  const samples = JSON.parse(readFileSync(join(dir, 'locomo10.json'), 'utf8'));
  const docs: Doc[] = [];
  const queries: Query[] = [];
  samples.forEach((sample: any, index: number) => {
    const project = `locomo-${index}`;
    const conv = sample.conversation;
    for (let s = 1; conv[`session_${s}`]; s++) {
      const date = conv[`session_${s}_date_time`] ?? '';
      const start = parseLocomoDate(date);
      conv[`session_${s}`].forEach((turn: any, t: number) => {
        const text = turn.blip_caption ? `${turn.text} [shares ${turn.blip_caption}]` : turn.text;
        docs.push({
          key: `${project}:${turn.dia_id}`, project,
          title: `${turn.speaker} on ${date}`, narrative: `${turn.speaker}: ${text}`,
          createdAt: start + t * 1000,
        });
      });
    }
    for (const qa of sample.qa) {
      if (![1, 2, 3, 4].includes(qa.category) || !qa.evidence?.length) continue;
      queries.push({
        project, text: qa.question, group: `locomo-cat${qa.category}`,
        relevant: qa.evidence.flatMap((e: string) => e.split(/[;,\s]+/)).filter(Boolean).map((e: string) => `${project}:${e}`),
      });
    }
  });
  return { docs, queries };
}

// Identifier lookups: every merged claude-mem PR is one observation (title,
// body as narrative); a query is a code identifier quoted in backticks in at
// most five PRs, and the PRs whose text contains it are the relevant set.
function loadPrs(dir: string): { docs: Doc[]; queries: Query[] } {
  const prs = JSON.parse(readFileSync(join(dir, 'prs.json'), 'utf8'));
  const project = 'claude-mem-prs';
  const docs: Doc[] = prs.map((pr: any) => ({
    key: `pr-${pr.number}`, project, title: pr.title, narrative: pr.body?.trim() || null,
    createdAt: Date.parse(pr.mergedAt),
  }));
  const textOf = (doc: Doc) => `${doc.title}\n${doc.narrative ?? ''}`;
  const identifiers = new Set<string>();
  for (const doc of docs) {
    for (const match of textOf(doc).matchAll(/`([A-Za-z_][A-Za-z0-9_.]{5,40})`/g)) {
      const id = match[1];
      if (/[a-z][A-Z]|_|\./.test(id) && !/^\d/.test(id)) identifiers.add(id);
    }
  }
  const queries: Query[] = [];
  for (const id of [...identifiers].sort()) {
    const relevant = docs.filter(doc => textOf(doc).includes(id)).map(doc => doc.key);
    if (relevant.length >= 1 && relevant.length <= 5) queries.push({ project, text: id, relevant, group: 'pr-identifier' });
  }
  // A fixed, seeded sample keeps runs comparable.
  let seed = 42;
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  const sampled = queries.map(q => ({ q, r: rand() })).sort((a, b) => a.r - b.r).slice(0, 600).map(x => x.q);
  return { docs, queries: sampled };
}

function chromaDocuments(doc: Doc): string[] {
  return doc.narrative ? [doc.narrative] : [doc.title];
}

async function embedAll(embedder: LocalEmbedder, texts: string[], cachePath: string): Promise<Float32Array[]> {
  const dims = embedder.dims;
  if (existsSync(cachePath)) {
    const buf = readFileSync(cachePath);
    const all = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
    if (all.length === texts.length * dims) {
      return texts.map((_, i) => all.subarray(i * dims, (i + 1) * dims));
    }
  }
  const out = new Float32Array(texts.length * dims);
  const batch = 64;
  for (let i = 0; i < texts.length; i += batch) {
    const vectors = await embedder.embed(texts.slice(i, i + batch));
    vectors.forEach((v, j) => out.set(v, (i + j) * dims));
    if ((i / batch) % 20 === 0) console.error(`embedded ${Math.min(i + batch, texts.length)}/${texts.length}`);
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
  return { r5: at(5), r10: at(10), ndcg10: dcg / idcg, mrr10: first < 0 ? 0 : 1 / (first + 1) };
}

async function main() {
  const [dataset, dataDir] = process.argv.slice(2);
  const { docs, queries } = dataset === 'locomo' ? loadLocomo(dataDir) : loadPrs(dataDir);
  console.error(`${dataset}: ${docs.length} documents, ${queries.length} queries`);

  const store = new SessionStore(':memory:');
  const search = new SessionSearch(store.db);
  const idByKey = new Map<string, number>();
  const keyById = new Map<number, string>();
  const sessions = new Map<string, string>();
  docs.forEach((doc, index) => {
    if (!sessions.has(doc.project)) {
      const dbId = store.createSDKSession(`content-${doc.project}`, doc.project, 'eval');
      store.ensureMemorySessionIdRegistered(dbId, `memory-${doc.project}`);
      sessions.set(doc.project, `memory-${doc.project}`);
    }
    const { id } = store.storeObservation(sessions.get(doc.project)!, doc.project, {
      type: 'discovery', title: doc.title, subtitle: null, facts: [], narrative: doc.narrative,
      concepts: [], files_read: [], files_modified: [],
    }, index + 1, 0, doc.createdAt, undefined, { skipTitleDedup: true });
    idByKey.set(doc.key, id);
    keyById.set(id, doc.key);
  });

  const embedder = new LocalEmbedder();
  const partTexts: string[] = [];
  const partOwner: number[] = [];
  docs.forEach(doc => chromaDocuments(doc).forEach(text => { partTexts.push(text); partOwner.push(idByKey.get(doc.key)!); }));
  const partVectors = await embedAll(embedder, partTexts, join(dataDir, `${dataset}-parts.f32`));
  const queryVectors = await embedAll(embedder, queries.map(q => q.text), join(dataDir, `${dataset}-queries.f32`));
  const projectOf = new Map(docs.map(doc => [idByKey.get(doc.key)!, doc.project]));
  const epochOf = new Map(docs.map(doc => [idByKey.get(doc.key)!, doc.createdAt]));

  const nowOf = new Map<string, number>();
  for (const doc of docs) nowOf.set(doc.project, Math.max(nowOf.get(doc.project) ?? 0, doc.createdAt));
  const policies = ['keyword', 'vector 90d', 'no window', 'decay', 'recency list', 'rrf k=5'] as const;
  const totals = new Map<string, Map<string, { n: number; r5: number; r10: number; ndcg10: number; mrr10: number }>>();
  const ftsMs: number[] = [];
  let keywordEmpty = 0;
  queries.forEach((query, qi) => {
    const best = new Map<number, number>();
    partVectors.forEach((vector, pi) => {
      const owner = partOwner[pi];
      if (projectOf.get(owner) !== query.project) return;
      const sim = dot(vector, queryVectors[qi]);
      if (sim > (best.get(owner) ?? -Infinity)) best.set(owner, sim);
    });
    const now = nowOf.get(query.project)!;
    const byRelevance = [...best.entries()].sort((a, b) => b[1] - a[1])
      .map(([id]) => ({ id, created_at_epoch: epochOf.get(id)! }));
    const vector = byRelevance.slice(0, BASELINE_VECTOR_CANDIDATES);
    // ChromaSearchStrategy: drop rows older than the window, and widen the
    // candidate window until a page survives, at most 1600 rows.
    const windowStart = now - SEARCH_CONSTANTS.RECENCY_WINDOW_MS;
    let candidates = BASELINE_VECTOR_CANDIDATES;
    let windowed = byRelevance.slice(0, candidates).filter(row => row.created_at_epoch >= windowStart);
    while (windowed.length < PAGE && candidates < byRelevance.length && candidates < 1600) {
      candidates = Math.min(candidates * 2, 1600);
      windowed = byRelevance.slice(0, candidates).filter(row => row.created_at_epoch >= windowStart);
    }
    const t0 = performance.now();
    const keyword = search.searchObservations(query.text, {
      project: query.project, limit: SEARCH_CONSTANTS.KEYWORD_LEG_CANDIDATES, orderBy: 'relevance',
    });
    ftsMs.push(performance.now() - t0);
    if (keyword.length === 0) keywordEmpty++;
    const ids = (rows: Array<{ id: number }>) => rows.map(row => row.id);
    const fused = fuseByReciprocalRank([vector, keyword], RRF_K);
    const rrfScore = (id: number, lists: Array<Array<{ id: number }>>) => lists.reduce((sum, list) => {
      const rank = list.findIndex(row => row.id === id);
      return rank < 0 ? sum : sum + 1 / (RRF_K + rank + 1);
    }, 0);
    const age = (id: number) => Math.max(1, Math.floor((now - epochOf.get(id)!) / DAY_MS));
    const decayed = fused.map(row => ({ row, score: rrfScore(row.id, [vector, keyword]) * Math.pow(age(row.id), -0.5) }))
      .sort((a, b) => b.score - a.score).map(entry => entry.row);
    const newestFirst = [...fused].sort((a, b) => b.created_at_epoch - a.created_at_epoch || b.id - a.id);
    const ranked: Record<(typeof policies)[number], number[]> = {
      keyword: ids(keyword),
      'vector 90d': ids(fuseByReciprocalRank([windowed, keyword], RRF_K)),
      'no window': ids(fused),
      decay: ids(decayed),
      'recency list': ids(fuseByReciprocalRank([vector, keyword, newestFirst], RRF_K)),
      'rrf k=5': ids(fuseByReciprocalRank([vector, keyword], 5)),
    };
    const relevant = new Set(query.relevant.filter(k => idByKey.has(k)));
    if (relevant.size === 0) return;
    const ages = [...relevant].map(k => now - epochOf.get(idByKey.get(k)!)!);
    const ageGroup = ages.every(a => a > SEARCH_CONSTANTS.RECENCY_WINDOW_MS) ? 'evidence all older than 90 days'
      : ages.every(a => a <= SEARCH_CONSTANTS.RECENCY_WINDOW_MS) ? 'evidence all within 90 days'
        : 'evidence mixed';
    for (const group of [query.group, ageGroup, 'all']) {
      if (!totals.has(group)) totals.set(group, new Map());
      for (const policy of policies) {
        const m = metrics(ranked[policy].map(id => keyById.get(id)!), relevant);
        const t = totals.get(group)!.get(policy) ?? { n: 0, r5: 0, r10: 0, ndcg10: 0, mrr10: 0 };
        t.n++; t.r5 += m.r5; t.r10 += m.r10; t.ndcg10 += m.ndcg10; t.mrr10 += m.mrr10;
        totals.get(group)!.set(policy, t);
      }
    }
  });

  ftsMs.sort((a, b) => a - b);
  console.log(`## ${dataset}: ${docs.length} documents, ${queries.length} queries`);
  console.log(`keyword leg empty for ${keywordEmpty} queries; keyword search p50 ${ftsMs[Math.floor(ftsMs.length / 2)].toFixed(2)} ms, p95 ${ftsMs[Math.floor(ftsMs.length * 0.95)].toFixed(2)} ms`);
  for (const [group, byPolicy] of [...totals.entries()].sort()) {
    console.log(`\n### ${group} (n=${byPolicy.get(policies[0])!.n})\n`);
    console.log('| policy | R@5 | R@10 | nDCG@10 | MRR@10 |\n| --- | --- | --- | --- | --- |');
    for (const policy of policies) {
      const t = byPolicy.get(policy)!;
      console.log(`| ${policy} | ${(t.r5 / t.n).toFixed(3)} | ${(t.r10 / t.n).toFixed(3)} | ${(t.ndcg10 / t.n).toFixed(3)} | ${(t.mrr10 / t.n).toFixed(3)} |`);
    }
  }
  store.close();
}

await main();
