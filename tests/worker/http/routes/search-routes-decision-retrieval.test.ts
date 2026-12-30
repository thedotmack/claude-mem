import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { SearchRoutes } from '../../../../src/services/worker/http/routes/SearchRoutes.js';
import { SearchManager } from '../../../../src/services/worker/SearchManager.js';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../../../src/services/sqlite/SessionSearch.js';
import { FormattingService } from '../../../../src/services/worker/FormattingService.js';
import { TimelineService } from '../../../../src/services/worker/TimelineService.js';

const PROJECT = 'decision-route';
const PROMPT = 'Why does the nightly deploy keep timing out?';
const ANSWER = 'Postgres lock wait limit raised for schema migrations';
const ENV_KEYS = ['CLAUDE_MEM_SEMANTIC_INJECT_RETRIEVAL', 'CLAUDE_MEM_DECISION_PROVIDER', 'CLAUDE_MEM_DECISION_API_KEY',
  'CLAUDE_MEM_DECISION_BASE_URL', 'CLAUDE_MEM_DECISION_MODEL', 'CLAUDE_MEM_SEMANTIC_INJECT_MIN_SCORE',
  'CLAUDE_MEM_SEARCH_RERANK_ENABLED', 'CLAUDE_MEM_SEMANTIC_INJECT_MAX_PER_SESSION'] as const;

function fixture() {
  const store = new SessionStore(':memory:');
  const add = (project: string, session: string, title: string, narrative: string, learned: string) => {
    const sid = store.createSDKSession(`content-${session}`, project, 'ask');
    store.ensureMemorySessionIdRegistered(sid, session);
    store.storeObservation(session, project, { type: 'discovery', title, subtitle: null, facts: [], narrative,
      concepts: [], files_read: [], files_modified: [] }, 1, 0, Date.now());
    store.storeSummary(session, project, { request: 'keep the release green', investigated: '', learned, completed: '', next_steps: '', notes: null }, 1, 0, Date.now());
  };
  // Keyword search finds the rows that repeat the prompt's words; the answer shares none of them.
  for (let n = 0; n < 6; n++) add(PROJECT, `memory-${n}`, `Nightly deploy log reviewed ${n}`, 'deploy keeps timing out, nothing changed', 'nothing new');
  add(PROJECT, 'memory-db', ANSWER, 'Schema migrations blocked on a table lock until its wait limit was raised.', 'schema migrations blocked on a Postgres lock');
  add('another-project', 'memory-other', 'Secret from another project', 'never leaves its project', 'another project lock timeout');
  const manager = new SearchManager(new SessionSearch(store.db), store, null, new FormattingService(), new TimelineService());
  let handler: any, searchHandler: any;
  new SearchRoutes(manager).setupRoutes({ use() {}, get(path: string, ...rest: any[]) { if (path === '/api/search') searchHandler = rest.at(-1); }, post(path: string, ...rest: any[]) { if (path === '/api/context/semantic') handler = rest.at(-1); } } as any);
  const ask = (body: Record<string, unknown> = {}): Promise<{ context: string; count: number }> => new Promise((resolve, reject) => {
    const res = { headersSent: false, locals: {}, status() { return res; }, json(value: any) { resolve(value); return res; } };
    handler({ path: '/api/context/semantic', body: { q: PROMPT, project: PROJECT, limit: 2, ...body }, query: {}, get() {} }, res, reject);
  });
  const search = (query: Record<string, string>): Promise<any> => new Promise((resolve, reject) => {
    const res = { headersSent: false, locals: {}, status() { return res; }, setHeader() {}, json(value: any) { resolve(value); return res; } };
    searchHandler({ path: '/api/search', body: {}, query, get() {}, headers: {} }, res, reject);
  });
  return { store, ask, search };
}

/** Gemini's Decisions API on fetch: yes is likely for the text that names the Postgres lock. */
function stubDecisions(status = 200) {
  const sent: any[] = [];
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    sent.push(body);
    const answers = Object.fromEntries(Object.entries(body.questions as Record<string, { instructions: string }>)
      .map(([id, q]) => [id, { noul: /Postgres lock/.test(q.instructions) ? 0.97 : 0.02 }]));
    return new Response(JSON.stringify({ answers }), { status });
  }) as unknown as typeof fetch;
  return sent;
}

describe('/api/context/semantic and /api/search with a decision provider', () => {
  const realFetch = globalThis.fetch;
  const saved: Record<string, string | undefined> = {};
  const stores: SessionStore[] = [];
  const open = () => { const f = fixture(); stores.push(f.store); return f; };
  beforeEach(() => {
    for (const key of ENV_KEYS) { saved[key] = process.env[key]; delete process.env[key]; }
    process.env.CLAUDE_MEM_SEMANTIC_INJECT_MAX_PER_SESSION = '0';
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    for (const key of ENV_KEYS) if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
    for (const store of stores.splice(0)) store.close();
  });

  function selectGemini() {
    process.env.CLAUDE_MEM_DECISION_PROVIDER = 'gemini';
    process.env.CLAUDE_MEM_DECISION_API_KEY = 'g-key';
  }

  it('injects the memory the provider picks, asking about actionability', async () => {
    selectGemini();
    process.env.CLAUDE_MEM_SEMANTIC_INJECT_RETRIEVAL = 'decision';
    const sent = stubDecisions();
    expect((await open().ask()).context).toContain(ANSWER);
    expect(Object.values<any>(sent[0].questions)[0].instructions).toContain('gotcha');
  });

  it('omits superseded keyword matches and other superseded notes from decision requests', async () => {
    selectGemini();
    process.env.CLAUDE_MEM_SEMANTIC_INJECT_RETRIEVAL = 'decision';
    const sent = stubDecisions();
    const { store, ask } = open();
    const successor = store.storeObservation('memory-db', PROJECT, {
      type: 'discovery', title: 'Current deploy policy', subtitle: null, facts: [], narrative: null,
      concepts: [], files_read: [], files_modified: [],
    }, 2).id;
    const obsolete = 'Nightly deploy log reviewed 0';
    for (const title of [obsolete, ANSWER]) {
      const row = store.db.query<{ id: number }, [string]>('SELECT id FROM observations WHERE title = ?').get(title)!;
      expect(store.markObservationSuperseded(row.id, successor)).toBe(true);
    }
    await ask();
    const requests = JSON.stringify(sent);
    expect(requests).toContain('Current deploy policy');
    expect(requests).not.toContain(obsolete);
    expect(requests).not.toContain(ANSWER);
  });

  it('injects nothing, not search results, when every memory is under the minimum score', async () => {
    selectGemini();
    process.env.CLAUDE_MEM_SEMANTIC_INJECT_RETRIEVAL = 'gemini';
    process.env.CLAUDE_MEM_SEMANTIC_INJECT_MIN_SCORE = '0.99';
    const sent = stubDecisions();
    expect(await open().ask()).toEqual({ context: '', count: 0 });
    expect(sent.length).toBeGreaterThan(0);
  });

  it.each([
    ['the provider fails', () => { selectGemini(); stubDecisions(500); }],
    ['its base URL is unsafe', () => { selectGemini(); process.env.CLAUDE_MEM_DECISION_BASE_URL = 'http://example.com'; stubDecisions(); }],
  ])('injects search\'s own result when %s', async (_case, arrange) => {
    const plain = await open().ask();
    expect(plain.count).toBeGreaterThan(0);
    process.env.CLAUDE_MEM_SEMANTIC_INJECT_RETRIEVAL = 'decision';
    process.env.CLAUDE_MEM_SEMANTIC_INJECT_MIN_SCORE = '0.99';
    arrange();
    expect(await open().ask()).toEqual(plain);
  });

  const QUERY = { query: 'deploy OR migrations', project: PROJECT, type: 'observations', format: 'json', orderBy: 'relevance' };

  it('leaves /api/search alone unless reranking is enabled', async () => {
    selectGemini();
    const sent = stubDecisions();
    await open().search({ ...QUERY, query: 'deploy' });
    expect(sent).toHaveLength(0);
  });

  it('reranks /api/search when enabled, and keeps the order when reranking fails', async () => {
    const plain = (await open().search({ ...QUERY, query: 'schema' })).observations;
    const before = (await open().search({ ...QUERY, query: 'deploy' })).observations.map((row: any) => row.title);
    selectGemini();
    process.env.CLAUDE_MEM_SEARCH_RERANK_ENABLED = 'true';
    stubDecisions(500);
    const failed = (await open().search({ ...QUERY, query: 'deploy' })).observations.map((row: any) => row.title);
    expect(failed).toEqual(before);
    expect(plain.length).toBeGreaterThan(0);
    const sent = stubDecisions();
    const reranked = (await open().search({ ...QUERY, query: 'deploy' })).observations;
    expect(sent.length).toBeGreaterThan(0);
    expect(reranked).toHaveLength(before.length);
  });
});
