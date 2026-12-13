/**
 * Adaptive post-filtering for ChromaSync.queryChroma().
 *
 * Chroma brute-forces the metadata-matched candidate set rather than using the
 * HNSW graph, so cost scales with how many documents the `where` clause matches
 * (~30-50us each). Measured on a 347k-doc collection:
 *
 *     unfiltered, n_results 100..2000   0.15 - 0.29s   (flat)
 *     where {project: rxinform-cli}     6.10s          (208k docs matched)
 *
 * Over-fetching unfiltered is therefore effectively free, and filtering client
 * side is ~20x faster whenever the filter is not very selective.
 *
 * The fallback matters as much as the fast path: SearchManager deliberately
 * pushes `project` into the where clause so large projects cannot crowd small
 * ones out of the top-N. So when the over-fetch does NOT yield enough matches --
 * exactly the "small project got crowded out" case -- we must fall back to the
 * real filtered query, which is cheap precisely because that filter is selective.
 */
import { afterAll, afterEach, describe, it, expect, beforeEach, mock } from 'bun:test';
// Capture the current exports before mock.module mutates the live namespace, and
// re-register them in afterAll so these mocks do not leak into later files
// (bun's mock.module is process-global; mock.restore() does NOT undo it).
import * as realChromaMcpManager from '../../../src/services/sync/ChromaMcpManager.js';
import * as realLogger from '../../../src/utils/logger.js';

const realChromaMcpManagerSnapshot = { ...realChromaMcpManager };
const realLoggerSnapshot = { ...realLogger };

interface Call { tool: string; args: any }
let calls: Call[] = [];

interface CorpusDoc {
  id: string;
  sqlite_id?: number;
  project: string;
  merged_into_project?: string;
  doc_type: string;
  platform_source: string;
}

// Synthetic corpus: `big` dominates, `tiny` is a sliver -- the real shape.
// `big-old` is a project that was merged into `big`, so only the dual-project
// clause ({project} OR {merged_into_project}) reaches it.
const CORPUS: CorpusDoc[] = [];
for (let i = 0; i < 1000; i++) {
  const project = i % 50 === 0 ? 'tiny' : i % 7 === 0 ? 'big-old' : 'big';
  CORPUS.push({
    id: `obs_${i}_fact_0`,
    sqlite_id: i,
    project,
    // addDocuments strips empty metadata, so unmerged docs have no such key.
    ...(project === 'big-old' ? { merged_into_project: 'big' } : {}),
    doc_type: i % 10 === 9 ? 'session_summary' : 'observation',
    platform_source: i % 3 === 0 ? 'codex' : 'claude',
  });
}

function matches(where: any, meta: any): boolean {
  if (!where) return true;
  if (where.$and) return where.$and.every((clause: any) => matches(clause, meta));
  if (where.$or) return where.$or.some((clause: any) => matches(clause, meta));
  return Object.entries(where).every(([k, v]: [string, any]) => {
    if (v && typeof v === 'object') {
      if ('$eq' in v) return meta[k] === v.$eq;
      if ('$in' in v) return v.$in.includes(meta[k]);
      return false;
    }
    return meta[k] === v;
  });
}

// Stand-in for chroma: honours `where` and `include`, caps at n_results, preserves order.
function fakeQuery(args: any) {
  const n = args.n_results ?? 10;
  const ranked = args.query_texts?.[0] === 'tiny topic'
    ? [...CORPUS.filter(d => d.project === 'tiny'), ...CORPUS.filter(d => d.project !== 'tiny')]
    : CORPUS;
  const hits = ranked.filter(d => matches(args.where, d)).slice(0, n);
  const include: string[] = args.include ?? ['documents', 'metadatas', 'distances'];
  return {
    ids: [hits.map(d => d.id)],
    metadatas: include.includes('metadatas') ? [hits.map(({ id: _id, ...metadata }) => metadata)] : null,
    distances: include.includes('distances') ? [hits.map((_, i) => i * 0.001)] : null,
    documents: include.includes('documents') ? [hits.map(d => `${d.id}: ${'x'.repeat(2048)}`)] : null,
  };
}

mock.module('../../../src/services/sync/ChromaMcpManager.js', () => ({
  ChromaMcpManager: {
    getInstance: () => ({
      callTool: async (tool: string, args: any) => {
        calls.push({ tool, args });
        return tool === 'chroma_query_documents' ? fakeQuery(args) : null;
      },
    }),
  },
}));

mock.module('../../../src/utils/logger.js', () => ({
  logger: { info: () => {}, debug: () => {}, warn: () => {}, error: () => {}, failure: () => {} },
}));

import { ChromaSync, type ChromaQueryProgress } from '../../../src/services/sync/ChromaSync.js';

afterAll(() => {
  mock.module('../../../src/services/sync/ChromaMcpManager.js', () => realChromaMcpManagerSnapshot);
  mock.module('../../../src/utils/logger.js', () => realLoggerSnapshot);
});

const queryCalls = () => calls.filter(c => c.tool === 'chroma_query_documents');

// The project scoping SearchManager and ChromaSearchStrategy put on every
// project search (SearchManager.buildDocTypeWhereFilter and search()).
const dualProject = (project: string) => ({
  $or: [{ project }, { merged_into_project: project }],
});

let sync: ChromaSync;

describe('ChromaSync.queryChroma adaptive post-filtering', () => {
  beforeEach(() => {
    calls = [];
    sync = new ChromaSync('claude-mem');
  });

  it('does not send a where clause to chroma for a non-selective filter', async () => {
    await sync.queryChroma('anything', 10, { project: 'big' });

    const qs = queryCalls();
    expect(qs.length).toBe(1);
    expect(qs[0].args.where).toBeUndefined();
    // and it must over-fetch, or there is nothing to filter down from
    expect(qs[0].args.n_results).toBeGreaterThan(10);
  });

  it('still returns only rows matching the filter', async () => {
    const out = await sync.queryChroma('anything', 10, { project: 'big' });

    expect(out.ids.length).toBeGreaterThan(0);
    expect(out.metadatas.every((m: any) => m.project === 'big')).toBe(true);
  });

  it('falls back to a real filtered query when the over-fetch is too sparse', async () => {
    // 'tiny' is 1-in-50, so an over-fetch cannot supply 100 of them.
    await sync.queryChroma('anything', 100, { project: 'tiny' });

    const qs = queryCalls();
    expect(qs.length).toBe(2);
    expect(qs[0].args.where).toBeUndefined();          // tried the fast path
    expect(qs[1].args.where).toEqual({ project: 'tiny' }); // then asked chroma properly
  });

  it('evaluates an $in membership clause client-side, as chroma does', async () => {
    const where = { project: { $in: ['big', 'tiny'] } };
    const out = await sync.queryChroma('anything', 20, where);

    const qs = queryCalls();
    expect(qs.length).toBe(1);
    expect(qs[0].args.where).toBeUndefined();
    const exact = CORPUS.filter(d => matches(where, d)).slice(0, 20).map(d => Number(d.id.split('_')[1]));
    expect(out.ids).toEqual(exact);
  });

  it('sends other operator filters straight to chroma rather than guessing', async () => {
    // $ne / $nin are not shapes we evaluate client-side; correctness beats speed.
    for (const where of [{ project: { $ne: 'big' } }, { project: { $nin: ['big'] } }]) {
      calls = [];
      await sync.queryChroma('anything', 10, where);
      const qs = queryCalls();
      expect(qs.length).toBe(1);
      expect(qs[0].args.where).toEqual(where);
    }
  });

  it('is unchanged when there is no filter at all', async () => {
    await sync.queryChroma('anything', 10);

    const qs = queryCalls();
    expect(qs.length).toBe(1);
    expect(qs[0].args.where).toBeUndefined();
    expect(qs[0].args.n_results).toBe(10);
  });

  it('requests only metadatas and distances on both fast and filtered fallback paths', async () => {
    await sync.queryChroma('anything', 100, { project: 'tiny' });

    const qs = queryCalls();
    expect(qs[0].args.include).toEqual(['metadatas', 'distances']);
    expect(qs[1].args.include).toEqual(['metadatas', 'distances']);
  });

  it('keeps a 10,000-candidate fallback metadata-only without truncating the budget', async () => {
    const originalLength = CORPUS.length;
    try {
      for (let i = originalLength; i < 10_000; i++) {
        CORPUS.push({ id: `obs_${i}_fact_0`, project: 'big',
          doc_type: 'observation', platform_source: 'claude' });
      }
      const out = await sync.queryChroma('large corpus', 10_000);
      const qs = queryCalls();
      expect(qs.length).toBe(1);
      expect(qs[0].args.n_results).toBe(10_000);
      expect(qs[0].args.include).toEqual(['metadatas', 'distances']);
      expect(out.ids).toEqual(CORPUS.map(d => Number(d.id.split('_')[1])));
      expect(out.metadatas.length).toBe(10_000);
      expect(out.distances.length).toBe(10_000);
    } finally {
      CORPUS.splice(originalLength);
    }
  });

  it('never takes the fast path for a limit of zero', async () => {
    await sync.queryChroma('anything', 0, { project: 'big' });

    const qs = queryCalls();
    expect(qs.length).toBe(1);
    expect(qs[0].args.where).toEqual({ project: 'big' });
  });
});

describe('ChromaSync.queryChroma with the dual-project $or scoping', () => {
  beforeEach(() => {
    calls = [];
    sync = new ChromaSync('claude-mem');
  });

  it('evaluates the $or project clause client-side, including merged projects', async () => {
    const out = await sync.queryChroma('anything', 100, dualProject('big'));

    const qs = queryCalls();
    expect(qs.length).toBe(1);
    expect(qs[0].args.where).toBeUndefined();
    expect(out.ids.length).toBe(100);
    expect(out.metadatas.every((m: any) => m.project === 'big' || m.merged_into_project === 'big')).toBe(true);
    // Documents from the project that was merged into `big` come through too.
    expect(out.metadatas.some((m: any) => m.project === 'big-old')).toBe(true);
    expect(out.metadatas.some((m: any) => m.project === 'tiny')).toBe(false);
  });

  it('matches what chroma returns for the same $or clause', async () => {
    const where = dualProject('big');
    const fast = await sync.queryChroma('anything', 20, where);

    const exact = CORPUS.filter(d => matches(where, d)).slice(0, 20).map(d => Number(d.id.split('_')[1]));
    expect(fast.ids).toEqual(exact);
  });

  it('handles the full SearchManager shape: doc_type AND dual-project AND platform_source', async () => {
    const where = {
      $and: [{ doc_type: 'observation' }, dualProject('big'), { platform_source: 'claude' }],
    };

    const out = await sync.queryChroma('anything', 50, where);

    const qs = queryCalls();
    expect(qs.length).toBe(1);
    expect(qs[0].args.where).toBeUndefined();
    expect(out.ids.length).toBe(50);
    expect(out.metadatas.every((m: any) =>
      m.doc_type === 'observation' &&
      (m.project === 'big' || m.merged_into_project === 'big') &&
      m.platform_source === 'claude'
    )).toBe(true);
  });

  it('keeps the fast path for the case-variant project scoping every search path uses (#3531)', async () => {
    // buildProjectWhereFilter hands chroma every stored spelling of the project.
    const spellings = { $in: ['big', 'BIG'] };
    const where = { $or: [{ project: spellings }, { merged_into_project: spellings }] };
    const out = await sync.queryChroma('anything', 20, where);

    const qs = queryCalls();
    expect(qs.length).toBe(1);
    expect(qs[0].args.where).toBeUndefined();
    const exact = CORPUS.filter(d => matches(where, d)).slice(0, 20).map(d => Number(d.id.split('_')[1]));
    expect(out.ids).toEqual(exact);
    expect(out.metadatas.some((m: any) => m.project === 'big-old')).toBe(true);
  });

  it('falls back to chroma with the exact $or clause when the project is too small', async () => {
    await sync.queryChroma('anything', 100, dualProject('tiny'));

    const qs = queryCalls();
    expect(qs.length).toBe(2);
    expect(qs[0].args.where).toBeUndefined();
    expect(qs[1].args.where).toEqual(dualProject('tiny'));
  });

  it('sends shapes chroma itself rejects straight to chroma, so they fail as before', async () => {
    // Several keys in one clause, and an $or with a single clause, are invalid
    // chroma filters; evaluating them here would hide the error.
    const invalidFilters = [
      { project: 'big', doc_type: 'observation' },
      { $or: [{ project: 'big' }] },
      { $and: [] },
      { project: null },
      // chroma wants a non-empty $in list of values that all share one type.
      { project: { $in: [] } },
      { project: { $in: ['big', 7] } },
      { project: { $in: 'big' } },
    ];

    for (const where of invalidFilters) {
      calls = [];
      await sync.queryChroma('anything', 10, where as Record<string, any>);
      const qs = queryCalls();
      expect(qs.length).toBe(1);
      expect(qs[0].args.where).toEqual(where);
    }
  });
});

describe('ChromaSync.queryChroma unfiltered window memo', () => {
  const memoOf = (instance: ChromaSync) =>
    (instance as unknown as { thinUnfilteredWindows: Map<string, { size: number; matches: number }> }).thinUnfilteredWindows;

  beforeEach(() => {
    calls = [];
    sync = new ChromaSync('claude-mem');
  });

  it('skips the same unfiltered window after it falls short', async () => {
    // First call learns that 'tiny' cannot fill the limit: over-fetch + fallback.
    await sync.queryChroma('anything', 100, { project: 'tiny' });
    expect(queryCalls().length).toBe(2);

    // Second identical call must skip the doomed over-fetch entirely.
    calls = [];
    await sync.queryChroma('anything', 100, { project: 'tiny' });
    const qs = queryCalls();
    expect(qs.length).toBe(1);
    expect(qs[0].args.where).toEqual({ project: 'tiny' });

    // A larger limit still uses the same capped 2,000-document window.
    calls = [];
    await sync.queryChroma('anything', 200, { project: 'tiny' });
    expect(queryCalls().map(call => call.args.where)).toEqual([{ project: 'tiny' }]);
  });

  it('keeps using the fast path for a filter that fills the limit', async () => {
    await sync.queryChroma('anything', 10, { project: 'big' });
    calls = [];
    await sync.queryChroma('anything', 10, { project: 'big' });

    const qs = queryCalls();
    expect(qs.length).toBe(1);
    expect(qs[0].args.where).toBeUndefined();
  });

  it('does not send a later query to the filtered fallback because another query missed', async () => {
    const where = { $and: [{ doc_type: 'observation' }, dualProject('tiny')] };
    await sync.queryChroma('anything', 10, where);
    expect(queryCalls().some(call => call.args.where)).toBe(true);

    calls = [];
    const result = await sync.queryChroma('tiny topic', 10, where);
    expect(result.ids).toEqual(Array.from({ length: 10 }, (_, i) => 50 * i));
    expect(queryCalls().map(call => call.args.where)).toEqual([undefined]);
  });

  it('tries a wider unfiltered window when the previous one fell short', async () => {
    const where = { project: 'tiny' };
    await sync.queryChroma('anything', 5, where);
    calls = [];
    await sync.queryChroma('anything', 10, where);
    expect(queryCalls()[0].args.where).toBeUndefined();
    expect(queryCalls()[0].args.n_results).toBe(200);
  });

  it('retries the fast path when a smaller limit could now be satisfied', async () => {
    await sync.queryChroma('anything', 100, { project: 'tiny' });  // learns 20 survivors
    calls = [];
    await sync.queryChroma('anything', 5, { project: 'tiny' });    // 20 >= 5, worth trying

    const qs = queryCalls();
    expect(qs[0].args.where).toBeUndefined();
  });

  it('forgets a filter once the fast path fills the limit for it again', async () => {
    await sync.queryChroma('anything', 100, { project: 'tiny' });
    expect(memoOf(sync).get(JSON.stringify(['anything', { project: 'tiny' }]))).toEqual({ size: 2000, matches: 20 });

    // Limit 1 over-fetches 20 documents, and the first one is `tiny`.
    calls = [];
    const out = await sync.queryChroma('anything', 1, { project: 'tiny' });

    expect(queryCalls().length).toBe(1);
    expect(out.ids).toEqual([0]);
    expect(memoOf(sync).size).toBe(0);
  });

  it('clears the memo when it reaches its cap instead of growing without bound', async () => {
    // Each unknown project is selective (no survivors), so each one is memoized.
    for (let i = 0; i < 256; i++) {
      await sync.queryChroma('anything', 1, { project: `absent-${i}` });
    }
    expect(memoOf(sync).size).toBe(256);

    await sync.queryChroma('anything', 1, { project: 'absent-256' });

    expect(memoOf(sync).size).toBe(1);
    expect(memoOf(sync).has(JSON.stringify(['anything', { project: 'absent-256' }]))).toBe(true);
  });
});

/**
 * The filtered fallback narrowed to the caller's SQLite rows (#5091). Chroma
 * pays for every document a `where` member matches, and the `doc_type` clause
 * every search sends matches most of the collection, so a small project's
 * fallback cost 13-20s. `sqlite_id: {$in}` matches only those rows' fragments.
 */
describe('ChromaSync.queryChroma narrowed filtered fallback (#5091)', () => {
  // SQLite ids are per table, so a summary and a prompt from `big` share each
  // `tiny` observation's id, and they rank above it.
  const TINY_IDS = CORPUS.filter(d => d.project === 'tiny').map(d => d.sqlite_id as number);
  const SHARED_ID_DOCS: CorpusDoc[] = TINY_IDS.flatMap(id => [
    { id: `summary_${id}_request`, sqlite_id: id, project: 'big', doc_type: 'session_summary', platform_source: 'claude' },
    { id: `prompt_${id}`, sqlite_id: id, project: 'big', doc_type: 'user_prompt', platform_source: 'claude' },
  ]);
  const tinyObservations = { $and: [{ doc_type: 'observation' }, dualProject('tiny')] };
  const narrowed = { sqlite_id: { $in: TINY_IDS } };
  const exactIds = (where: any, limit: number) =>
    CORPUS.filter(d => matches(where, d)).slice(0, limit).map(d => Number(d.id.split('_')[1]));

  beforeEach(() => {
    calls = [];
    sync = new ChromaSync('claude-mem');
    CORPUS.unshift(...SHARED_ID_DOCS);
  });

  afterEach(() => {
    CORPUS.splice(0, SHARED_ID_DOCS.length);
  });

  it('sends a small project\'s fallback as sqlite_id $in, without the doc_type and project clauses', async () => {
    const rowIds = mock((_maxIds: number) => TINY_IDS);
    const out = await sync.queryChroma('anything', 100, tinyObservations, undefined, rowIds);

    const qs = queryCalls();
    expect(qs.length).toBe(2);
    expect(qs[0].args.where).toBeUndefined();
    expect(qs[1].args.where).toEqual(narrowed);
    expect(qs[1].args.include).toEqual(['metadatas', 'distances']);
    expect(rowIds).toHaveBeenCalledTimes(1);
    // The same rows the plain filter returns; the summaries and prompts that
    // share the ids are dropped client-side.
    expect(out.ids).toEqual(exactIds(tinyObservations, 100));
    expect(out.metadatas.every((m: any) => m.doc_type === 'observation' && m.project === 'tiny')).toBe(true);
  });

  it('narrows directly once the filter is known to be selective', async () => {
    await sync.queryChroma('anything', 100, tinyObservations, undefined, () => TINY_IDS);
    calls = [];
    await sync.queryChroma('anything', 100, tinyObservations, undefined, () => TINY_IDS);

    const qs = queryCalls();
    expect(qs.length).toBe(1);
    expect(qs[0].args.where).toEqual(narrowed);
  });

  it('counts unique rows before cutting a complete narrowed fragment window', async () => {
    const first = CORPUS.find(d => d.project === 'tiny')!;
    const at = CORPUS.indexOf(first);
    const fragments = Array.from({ length: 120 }, (_, i) => ({
      ...first, id: `obs_${first.sqlite_id}_fact_${i + 1}`,
    }));
    CORPUS.splice(at, 0, ...fragments);
    try {
      const progress: ChromaQueryProgress = {};
      const out = await sync.queryChroma('anything', 100, tinyObservations, progress, () => TINY_IDS);

      expect(out.ids).toEqual(TINY_IDS);
      expect(out.metadatas.map(m => m.sqlite_id)).toEqual(TINY_IDS);
      expect(out.distances[0]).toBe(at * 0.001);
      expect(progress.exhausted).toBe(true);
      expect(queryCalls().map(q => q.args.where)).toEqual([undefined, narrowed]);
    } finally {
      CORPUS.splice(at, fragments.length);
    }
  });

  it('reports exhaustion only when the window held every candidate and the matches ran out', async () => {
    // 20 matches among 60 candidates: the window is short, nothing more exists.
    const all: ChromaQueryProgress = {};
    await sync.queryChroma('anything', 100, tinyObservations, all, () => TINY_IDS);
    expect(all.exhausted).toBe(true);

    // 5 of the 20 matches fill the limit, so a wider window could still add rows.
    const some: ChromaQueryProgress = {};
    const out = await sync.queryChroma('anything', 5, tinyObservations, some, () => TINY_IDS);
    expect(out.ids).toEqual(exactIds(tinyObservations, 5));
    expect(some.exhausted).toBe(false);
  });

  it('falls back without the doc_type clause when the window is too thin to prove the top matches', async () => {
    // Limit 2 asks for 40 candidates, and the 40 shared-id documents rank first.
    // The fallback after the narrowed window drops `doc_type` (#5354) and
    // filters it client-side; the rows are the plain filter's top matches.
    const out = await sync.queryChroma('anything', 2, tinyObservations, undefined, () => TINY_IDS);

    expect(queryCalls().map(q => q.args.where)).toEqual([undefined, narrowed, dualProject('tiny')]);
    expect(out.ids).toEqual(exactIds(tinyObservations, 2));
  });

  it('sends the fallback without the doc_type clause when the scope has too many rows to list', async () => {
    const rowIds = mock((_maxIds: number) => null);
    await sync.queryChroma('anything', 100, tinyObservations, undefined, rowIds);

    expect(rowIds).toHaveBeenCalledTimes(1);
    expect(rowIds.mock.calls[0][0]).toBeGreaterThan(0);
    expect(queryCalls().map(q => q.args.where)).toEqual([undefined, dualProject('tiny')]);
  });

  it('sends the fallback without the doc_type clause when listing the rows fails', async () => {
    await sync.queryChroma('anything', 100, tinyObservations, undefined, () => {
      throw new Error('database is closed');
    });

    expect(queryCalls().map(q => q.args.where)).toEqual([undefined, dualProject('tiny')]);
  });

  it('answers an empty scope without a second chroma query', async () => {
    const progress: ChromaQueryProgress = {};
    const out = await sync.queryChroma('anything', 100, tinyObservations, progress, () => []);

    expect(queryCalls().length).toBe(1);
    expect(out.ids).toEqual([]);
    expect(progress.exhausted).toBe(true);
  });

  it('does not list rows when the over-fetch fills the limit', async () => {
    const rowIds = mock((_maxIds: number) => TINY_IDS);
    await sync.queryChroma('anything', 10, { project: 'big' }, undefined, rowIds);

    expect(rowIds).not.toHaveBeenCalled();
  });

  it('does not narrow a filter it cannot evaluate client-side', async () => {
    const rowIds = mock((_maxIds: number) => TINY_IDS);
    const where = { project: { $ne: 'big' } };
    await sync.queryChroma('anything', 10, where, undefined, rowIds);

    expect(rowIds).not.toHaveBeenCalled();
    expect(queryCalls().map(q => q.args.where)).toEqual([where]);
  });
});

/**
 * The doc_type-free filtered fallback (#5354). When the narrowed row-id
 * fallback cannot run -- the scope has more rows than the cap, the listing
 * fails, or the caller passes no listing at all -- the plain fallback used to
 * send the caller's whole `where`, and its `doc_type` member matches most of
 * the collection (2.85M of 3.09M documents in the report), which blocks
 * chroma-mcp for minutes. The fallback now leaves `doc_type` out of the
 * clause it sends and applies the full clause client-side instead, the same
 * split #4682 uses for fragment lookups. The remaining clauses (the project
 * scoping, a platform clause) still go to chroma: they match only the rows of
 * one project or platform.
 */
describe('ChromaSync.queryChroma doc_type-free filtered fallback (#5354)', () => {
  const tinyObservations = { $and: [{ doc_type: 'observation' }, dualProject('tiny')] };
  const exactIds = (where: any, limit: number) =>
    CORPUS.filter(d => matches(where, d)).slice(0, limit).map(d => Number(d.id.split('_')[1]));
  const wheresSent = () => queryCalls().map(q => q.args.where);
  const noDocTypeSent = () =>
    queryCalls().every(q => !JSON.stringify(q.args.where ?? {}).includes('doc_type'));

  beforeEach(() => {
    calls = [];
    sync = new ChromaSync('claude-mem');
  });

  it('does not send doc_type to chroma when the scope is too large to narrow by row ids', async () => {
    // The listing returns null past the row-id cap: the report's shape, a
    // project with more rows than the narrowed fallback can list.
    const out = await sync.queryChroma('anything', 100, tinyObservations, undefined, () => null);

    expect(wheresSent()).toEqual([undefined, dualProject('tiny')]);
    expect(noDocTypeSent()).toBe(true);
    expect(out.ids).toEqual(exactIds(tinyObservations, 100));
    expect(out.metadatas.every((m: any) => m.doc_type === 'observation' && m.project === 'tiny')).toBe(true);
  });

  it('keeps the project and platform clauses server-side while doc_type moves client-side', async () => {
    const where = {
      $and: [{ doc_type: 'observation' }, dualProject('tiny'), { platform_source: 'claude' }],
    };
    const out = await sync.queryChroma('anything', 100, where, undefined, () => null);

    expect(wheresSent()).toEqual([
      undefined,
      { $and: [dualProject('tiny'), { platform_source: 'claude' }] },
    ]);
    expect(noDocTypeSent()).toBe(true);
    expect(out.ids).toEqual(exactIds(where, 100));
    expect(out.metadatas.every((m: any) => m.platform_source === 'claude')).toBe(true);
  });

  it('filters a doc_type-only fallback client-side instead of sending the clause', async () => {
    const where = { doc_type: 'session_summary' };
    const out = await sync.queryChroma('anything', 101, where);

    expect(wheresSent()).toEqual([undefined, undefined]);
    expect(out.ids).toEqual(exactIds(where, 101));
    expect(out.metadatas.every((m: any) => m.doc_type === 'session_summary')).toBe(true);
  });

  it('still sends the plain where when doc_type sits under an $or', async () => {
    // Dropping one side of an $or would change what the clause matches, so
    // this shape keeps the exact server-side query rather than guessing.
    const where = { $or: [{ doc_type: 'observation' }, { project: 'tiny' }] };
    const out = await sync.queryChroma('anything', 950, where);

    expect(wheresSent()).toEqual([undefined, where]);
    expect(out.ids).toEqual(exactIds(where, 950));
  });

  it('still sends the plain where when an $or branch is doc_type alone', async () => {
    // The $and branch holds nothing but doc_type leaves. Stripping them
    // leaves the branch empty, and dropping an empty branch from an $or
    // loses every observation outside the other branch's project -- the
    // branch is one side of the union, so the rewrite is blocked outright.
    const where = {
      $or: [{ $and: [{ doc_type: 'observation' }, { doc_type: 'observation' }] }, { project: 'tiny' }],
    };
    const out = await sync.queryChroma('anything', 950, where);

    expect(wheresSent()).toEqual([undefined, where]);
    expect(out.ids).toEqual(exactIds(where, 950));
  });

  it('falls through to the plain query when a full stripped window holds too few matches', async () => {
    // 60 wrong-type candidates fill the stripped query's whole window
    // (limit 3 over-fetches 60), so the fallback cannot prove the top
    // matches are inside it and must give up; the real matches sit past
    // the window, and only the plain query -- doc_type and all -- reaches
    // them.
    const added: CorpusDoc[] = [];
    for (let i = 0; i < 60; i++) {
      added.push({ id: `obs_${9000 + i}_fact_0`, sqlite_id: 9000 + i, project: 'late', doc_type: 'observation', platform_source: 'claude' });
    }
    for (let i = 0; i < 10; i++) {
      added.push({ id: `obs_${9060 + i}_fact_0`, sqlite_id: 9060 + i, project: 'late', doc_type: 'session_summary', platform_source: 'claude' });
    }
    CORPUS.push(...added);
    try {
      const where = { $and: [{ doc_type: 'session_summary' }, { project: 'late' }] };
      const out = await sync.queryChroma('anything', 3, where);

      expect(wheresSent()).toEqual([undefined, { project: 'late' }, where]);
      expect(out.ids).toEqual([9060, 9061, 9062]);
      expect(out.metadatas.every((m: any) => m.doc_type === 'session_summary' && m.project === 'late')).toBe(true);
    } finally {
      CORPUS.splice(CORPUS.length - added.length);
    }
  });

  it('does not ask the same full stripped window twice for one query and filter', async () => {
    // Search widens its limit in steps, and past the over-fetch cap every step
    // asks the same window. A window that held too few matches cannot hold
    // more on the next step, so it must not cost a second query.
    const added: CorpusDoc[] = [];
    for (let i = 0; i < 60; i++) {
      added.push({ id: `obs_${9300 + i}_fact_0`, sqlite_id: 9300 + i, project: 'repeat', doc_type: 'observation', platform_source: 'claude' });
    }
    for (let i = 0; i < 10; i++) {
      added.push({ id: `obs_${9360 + i}_fact_0`, sqlite_id: 9360 + i, project: 'repeat', doc_type: 'session_summary', platform_source: 'claude' });
    }
    CORPUS.push(...added);
    try {
      const where = { $and: [{ doc_type: 'session_summary' }, { project: 'repeat' }] };
      await sync.queryChroma('anything', 3, where);
      expect(wheresSent()).toEqual([undefined, { project: 'repeat' }, where]);

      calls = [];
      const repeated = await sync.queryChroma('anything', 3, where);
      expect(wheresSent()).toEqual([where]);
      expect(repeated.ids).toEqual([9360, 9361, 9362]);

      // Another query ranks another window, so what this one learned does not apply.
      calls = [];
      await sync.queryChroma('something else', 3, where);
      expect(wheresSent()).toEqual([undefined, { project: 'repeat' }, where]);
    } finally {
      CORPUS.splice(CORPUS.length - added.length);
    }
  });

  it('reports progress.exhausted from the stripped window, full and short', async () => {
    const added: CorpusDoc[] = [];
    for (let i = 0; i < 60; i++) {
      added.push({ id: `obs_${9100 + i}_fact_0`, sqlite_id: 9100 + i, project: 'full', doc_type: 'observation', platform_source: 'claude' });
    }
    for (let i = 0; i < 2; i++) {
      added.push({ id: `obs_${9200 + i}_fact_0`, sqlite_id: 9200 + i, project: 'short', doc_type: 'observation', platform_source: 'claude' });
    }
    CORPUS.push(...added);
    try {
      // Full window and the limit filled: candidates may sit past the
      // window, so the search is not exhausted.
      const fullProgress: ChromaQueryProgress = {};
      const fullOut = await sync.queryChroma('anything', 3,
        { $and: [{ doc_type: 'observation' }, { project: 'full' }] }, fullProgress);
      expect(fullOut.ids).toEqual([9100, 9101, 9102]);
      expect(fullProgress.exhausted).toBe(false);

      // Short window: every candidate came back and the matches ran out
      // before the limit, so nothing more can be found.
      const shortProgress: ChromaQueryProgress = {};
      const shortOut = await sync.queryChroma('anything', 3,
        { $and: [{ doc_type: 'observation' }, { project: 'short' }] }, shortProgress);
      expect(shortOut.ids).toEqual([9200, 9201]);
      expect(shortProgress.exhausted).toBe(true);
    } finally {
      CORPUS.splice(CORPUS.length - added.length);
    }
  });
});
