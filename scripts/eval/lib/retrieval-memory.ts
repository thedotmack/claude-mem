import type { SearchManager, SearchTelemetryEnvelope } from '../../../src/services/worker/SearchManager.js';
import { estimateTokens } from '../../../src/shared/timeline-formatting.js';
import { mrrAt, ndcgAt } from '../metrics.js';
import {
  MEMORIES, SEARCH_CASES, TIMELINE_CASES, epochOf, refOf,
  type FixtureRow, type ProjectName, type RetrievalFixture,
} from './retrieval-fixture.js';

/** One case and which of its questions came out right. */
export interface CaseResult {
  id: string;
  group: string;
  checks: Record<string, boolean>;
  ms?: number;
  tokens?: number;
  /** Rows that belong to the other project. Any is a leak. */
  otherProject: string[];
  detail?: Record<string, unknown>;
}

/** What the mem-search skill tells an agent to ask for. */
const SEARCH_LIMIT = 20;
const TIMELINE_DEPTH = 3;

const textOf = (result: { content: Array<{ text: string }> }): string => result.content.map(part => part.text).join('\n');

async function timed<T>(run: () => Promise<T>): Promise<{ value: T; ms: number }> {
  const started = performance.now();
  const value = await run();
  return { value, ms: performance.now() - started };
}

/** The rows an agent sees in a search or timeline answer, in the order it reads them. */
function readRows(text: string, { byRef }: RetrievalFixture): Array<FixtureRow & { marked: boolean }> {
  return text.split('\n').flatMap(line => {
    const ref = /^\| #([SP]?\d+) \|/.exec(line)?.[1]
      ?? /^\*\*🎯 #(S\d+)\*\*/.exec(line)?.[1]
      // The selected prompt is quoted above the timeline; its own row is the marker in time order.
      ?? (line.includes('<- **ANCHOR**') ? undefined : /^\*\*💬 (?:User Prompt )?#(P\d+)\*\*/.exec(line)?.[1]);
    if (!ref) return [];
    const row = byRef.get(ref);
    if (!row) throw new Error(`The answer names a row that is not in the fixture: ${line}`);
    return [{ ...row, marked: line.includes('<- **ANCHOR**') || line.endsWith('selected prompt above') }];
  });
}

const strangers = (rows: readonly FixtureRow[], project: ProjectName): string[] =>
  rows.filter(row => row.project !== project).map(row => row.key);

interface SearchAnswer { ranked: FixtureRow[]; shown: FixtureRow[]; ms: number; tokens: number }

async function search(manager: SearchManager, fixture: RetrievalFixture, query: string, project: ProjectName, wantsMeaning: boolean): Promise<SearchAnswer> {
  const args = { query, project: MEMORIES.projects[project], limit: SEARCH_LIMIT };
  const telemetry: SearchTelemetryEnvelope = {};
  const { value, ms } = await timed(() => manager.search(args, telemetry));
  if (wantsMeaning && !telemetry.vector_available) throw new Error(`Search by meaning did not run for "${query}": ${telemetry.fallback_reason}`);
  const text = textOf(value);
  const { observations } = await manager.search({ ...args, format: 'json' }) as { observations: Array<{ id: number }> };
  return {
    ranked: observations.map(row => fixture.byRef.get(String(row.id))!),
    shown: readRows(text, fixture), ms, tokens: estimateTokens(text),
  };
}

export async function scoreSearch(manager: SearchManager, fixture: RetrievalFixture, wantsMeaning: boolean): Promise<CaseResult[]> {
  const results: CaseResult[] = [];
  // The first search also prepares statements and loads the model.
  await search(manager, fixture, 'warm up', 'main', wantsMeaning);
  for (const { key, group, project = 'main', query, right, old = [] } of SEARCH_CASES) {
    const { ranked, shown, ms, tokens } = await search(manager, fixture, query, project, wantsMeaning);
    const place = (name: string) => ranked.findIndex(row => row.key === name);
    const relevant = new Set(right.map(name => fixture.byKey.get(name)!.id));
    const ids = ranked.map(row => row.id);
    const top5 = ranked.slice(0, 5).map(row => row.key);
    const checks: Record<string, boolean> = right.length === 0 ? {} : {
      first: ranked.length > 0 && right.includes(ranked[0].key),
      top5: right.every(name => top5.includes(name)),
      ...(old.length > 0 && {
        newest: right.every(name => place(name) >= 0 && old.every(before => place(before) < 0 || place(name) < place(before))),
      }),
    };
    results.push({
      id: `search/${key}`, group, checks, ms, tokens, otherProject: strangers([...ranked, ...shown], project),
      detail: {
        query, right, rows: shown.length, top: ranked.slice(0, 10).map(row => row.key),
        ...(right.length > 0 && { ndcg10: ndcgAt(10, ids, relevant), mrr10: mrrAt(10, ids, relevant) }),
      },
    });
  }
  return results;
}

interface TimelineAnswer { rows: ReturnType<typeof readRows>; ms: number; tokens: number }

async function timeline(manager: SearchManager, fixture: RetrievalFixture, args: Record<string, unknown>, project: ProjectName, wantsMeaning: boolean, depth = TIMELINE_DEPTH): Promise<TimelineAnswer> {
  const { value, ms } = await timed(() => manager.timeline({
    ...args, project: MEMORIES.projects[project], depth_before: depth, depth_after: depth,
  }));
  // Keywords also answer when search by meaning finds nothing. That is a result; an index that went away is not.
  if (wantsMeaning && value.keywordFallback) {
    const { state } = await manager.getMeaningSearchStatus();
    if (state !== 'ready') throw new Error(`Search by meaning is ${state}, so the timeline fell back to keywords for ${JSON.stringify(args)}`);
  }
  const text = textOf(value);
  return { rows: readRows(text, fixture), ms, tokens: estimateTokens(text) };
}

export async function scoreTimeline(manager: SearchManager, fixture: RetrievalFixture, wantsMeaning: boolean): Promise<CaseResult[]> {
  const results: CaseResult[] = [];
  for (const { key, project = 'main', query, at, depth, anchor, before, after } of TIMELINE_CASES) {
    const target = at === undefined ? undefined : fixture.byKey.get(at);
    const args = query !== undefined ? { query }
      : { anchor: target ? refOf(target) : new Date(epochOf(at!)).toISOString() };
    const { rows, ms, tokens } = await timeline(manager, fixture, args, project, wantsMeaning, depth);
    const keys = rows.map(row => row.key);
    let onAnchor: boolean;
    if (anchor) {
      onAnchor = rows.find(row => row.marked)?.key === anchor;
    } else {
      // A time has no row of its own: it is right when it falls between the two labelled neighbours.
      const next = rows.findIndex(row => row.epoch > epochOf(at!));
      onAnchor = next > 0 && keys[next - 1] === before.at(-1) && keys[next] === after[0];
    }
    results.push({
      id: `timeline/${key}`, group: query !== undefined ? 'query' : 'anchor', ms, tokens, otherProject: strangers(rows, project),
      checks: {
        anchor: onAnchor,
        neighbours: [...before, ...after].every(name => keys.includes(name)),
        order: rows.length > 0 && rows.every((row, i) => i === 0 || rows[i - 1].epoch <= row.epoch),
      },
      detail: { ...args, expected: [...before, ...(anchor ? [anchor] : []), ...after], rows: keys },
    });
  }
  return results;
}

/** Search, then the timeline around the top hit: has the agent now been shown every labelled memory? */
export async function scoreThreeSteps(manager: SearchManager, fixture: RetrievalFixture, wantsMeaning: boolean): Promise<CaseResult[]> {
  const targets = [
    ...SEARCH_CASES.filter(item => item.right.length > 0)
      .map(({ key, group, project, query, right }) => ({ id: key, group, project, query, wanted: right })),
    ...TIMELINE_CASES.flatMap(({ key, project, query, anchor, before, after }) => query === undefined ? []
      : [{ id: key, group: 'story', project, query, wanted: [...before, anchor!, ...after] }]),
  ];
  const results: CaseResult[] = [];
  for (const { id, group, project = 'main', query, wanted } of targets) {
    const found = await search(manager, fixture, query, project, wantsMeaning);
    const around = found.ranked.length > 0
      ? await timeline(manager, fixture, { anchor: found.ranked[0].id }, project, wantsMeaning) : { rows: [], ms: 0, tokens: 0 };
    const rows = [...found.shown, ...around.rows];
    const keys = new Set(rows.map(row => row.key));
    results.push({
      id: `three-steps/${id}`, group, checks: { reachable: wanted.every(name => keys.has(name)) },
      ms: found.ms + around.ms, tokens: found.tokens + around.tokens, otherProject: strangers(rows, project),
      detail: { query, notShown: wanted.filter(name => !keys.has(name)) },
    });
  }
  return results;
}
