// Replay the same ranked semantic IDs against two keyword voting policies.
// Uses the worker's SQLite search and fusion code. No embedding host or downloads.
import { z } from 'zod';
import { SearchOrchestrator } from '../../src/services/worker/search/SearchOrchestrator.js';
import { SEARCH_CONSTANTS } from '../../src/services/worker/search/types.js';
import { fuseByReciprocalRank } from '../../src/shared/reciprocal-rank-fusion.js';
import { openEvalContext } from './lib/arm.js';

const key = z.string().min(1);
const fixture = z.object({
  docs: z.array(z.object({
    key, title: z.string(), subtitle: z.string().nullable().optional(), narrative: z.string().nullable(),
    facts: z.array(z.string()).optional(), createdAt: z.number().int(),
  }).strict()).min(1),
  queries: z.array(z.object({
    key, group: key, text: z.string().trim().min(1), target: key,
    semantic: z.array(key).max(SEARCH_CONSTANTS.SEMANTIC_LEG_CANDIDATES),
  }).strict()).min(1),
}).strict();

function validated(input: unknown) {
  const data = fixture.parse(input);
  const docs = new Set(data.docs.map(doc => doc.key));
  if (docs.size !== data.docs.length) throw new Error('Duplicate document key');
  const queries = new Set<string>();
  for (const q of data.queries) {
    if (queries.has(q.key)) throw new Error(`Duplicate query key: ${q.key}`);
    queries.add(q.key);
    if (new Set(q.semantic).size !== q.semantic.length) throw new Error(`Repeated candidate in ${q.key}`);
    for (const id of [q.target, ...q.semantic]) {
      if (!docs.has(id)) throw new Error(`Unknown document ${id} in ${q.key}`);
    }
  }
  return data;
}

function rank(rows: { id: number }[], target: number) {
  const index = rows.findIndex(row => row.id === target);
  return index < 0 ? null : index + 1;
}

type Outcome = { key: string; ranks: { semantic: number | null; keyword: number | null; full: number | null; current: number | null } };

function compare(rows: Outcome[], cutoff: number) {
  const hit = (position: number | null) => position !== null && position <= cutoff;
  const count = (leg: keyof Outcome['ranks']) => rows.filter(row => hit(row.ranks[leg])).length;
  const changes = (gain: boolean) => rows.filter(({ ranks }) =>
    hit(ranks.current) === gain && hit(ranks.full) !== gain).map(row => row.key);
  return {
    semantic: count('semantic'), keyword: count('keyword'), full: count('full'), current: count('current'),
    gained: changes(true), lost: changes(false),
  };
}

export async function replayFusion(input: unknown) {
  const { docs, queries } = validated(input);
  const project = 'fusion-replay';
  const { store, search, idByKey, docById } = openEvalContext({
    docs: docs.map(doc => ({ ...doc, project })), queries: [],
  }, '', ':memory:', { sessionPerDocument: true });
  try {
    if (docById.size !== docs.length) throw new Error('Two document keys resolved to one stored observation');
    const orchestrator = new SearchOrchestrator(search, store, null);
    // Both policies see the same semantic shortlist. Run real SQLite matching on
    // the same snapshot and let the worker decide which keyword votes to mute.
    const keywordLimit = SEARCH_CONSTANTS.KEYWORD_LEG_CANDIDATES;
    const cases = [];
    const byGroup = new Map<string, Outcome[]>();
    for (const q of queries) {
      const target = idByKey.get(q.target)!;
      const semantic = store.getObservationsByIds(q.semantic.map(k => idByKey.get(k)!), { orderBy: 'relevance' });
      const { rows: keyword, widened } = search.searchObservationsWithMatch(q.text, {
        project, orderBy: 'relevance', limit: keywordLimit,
      });
      const full = fuseByReciprocalRank([semantic, keyword]).slice(0, keywordLimit);
      const fused = await orchestrator.fuseWithKeywordMatches({
        query: q.text, project, searchType: 'observations', orderBy: 'relevance', limit: keywordLimit,
      }, {
        usedVector: true, strategy: 'vector', results: { observations: semantic, sessions: [], prompts: [] },
      });
      const current = fused.results.observations;
      const first = (rows: { id: number }[]) => rows.length ? docById.get(rows[0].id)!.key : null;
      const result = {
        key: q.key, group: q.group, target: q.target, widened,
        ranks: {
          semantic: rank(semantic, target), keyword: rank(keyword, target),
          full: rank(full, target), current: rank(current, target),
        },
        first: { full: first(full), current: first(current) },
      };
      cases.push(result);
      const group = byGroup.get(q.group) ?? [];
      group.push(result);
      byGroup.set(q.group, group);
    }
    const groups = [...byGroup].map(([group, rows]) => ({
      group, count: rows.length, top1: compare(rows, 1), top3: compare(rows, 3),
    }));
    return { groups, cases };
  } finally {
    store.close();
  }
}

if (import.meta.main) {
  const [file, ...rest] = Bun.argv.slice(2);
  if (!file || rest.length) throw new Error('Usage: bun scripts/eval/replay-fusion.ts fixture.json');
  const report = await replayFusion(await Bun.file(file).json());
  console.log(JSON.stringify(report, null, 2));
}
