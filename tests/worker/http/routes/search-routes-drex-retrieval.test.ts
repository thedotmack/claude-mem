import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SearchRoutes } from '../../../../src/services/worker/http/routes/SearchRoutes.js';
import { SearchManager } from '../../../../src/services/worker/SearchManager.js';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../../../src/services/sqlite/SessionSearch.js';
import { FormattingService } from '../../../../src/services/worker/FormattingService.js';
import { TimelineService } from '../../../../src/services/worker/TimelineService.js';

const PROJECT = 'drex-route';
const PROMPT = 'Why does the nightly deploy keep timing out?';
const ANSWER = 'Postgres lock wait limit raised for schema migrations';
const manifest = JSON.parse(readFileSync(join(import.meta.dir, '..', '..', '..', '..', 'package.json'), 'utf8'));
const ENV_KEYS = ['CLAUDE_MEM_SEMANTIC_INJECT_RETRIEVAL', 'CLAUDE_MEM_DREX_API_KEY', 'CLAUDE_MEM_DREX_BASE_URL', 'CLAUDE_MEM_SEMANTIC_INJECT_MAX_PER_SESSION'] as const;

type Sent = { url: string; headers: Record<string, string>; body: any };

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
  let handler: any;
  new SearchRoutes(manager).setupRoutes({ use() {}, get() {}, post(path: string, ...rest: any[]) { if (path === '/api/context/semantic') handler = rest.at(-1); } } as any);
  const ask = (body: Record<string, unknown> = {}): Promise<{ context: string; count: number }> => new Promise((resolve, reject) => {
    const res = { headersSent: false, locals: {}, status() { return res; }, json(value: any) { resolve(value); return res; } };
    handler({ path: '/api/context/semantic', body: { q: PROMPT, project: PROJECT, limit: 2, ...body }, query: {}, get() {} }, res, reject);
  });
  return { store, ask };
}

/** Drex on fetch: yes is likely for the text that names the Postgres lock. */
function stubDrex(respond?: (sent: Sent, init: RequestInit) => Promise<Response>) {
  const sent: Sent[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const entry = { url: String(url), headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) };
    sent.push(entry);
    if (respond) return respond(entry, init);
    const answers = Object.fromEntries(Object.entries(entry.body.questions as Record<string, { instructions: string }>)
      .map(([id, q]) => [id, { noul: /Postgres lock/.test(q.instructions) ? 0.97 : 0.02 }]));
    return new Response(JSON.stringify({ answers }), { status: 200 });
  }) as typeof fetch;
  return sent;
}

describe('/api/context/semantic with Drex retrieval', () => {
  const realFetch = globalThis.fetch;
  const saved: Record<string, string | undefined> = {};
  let store: SessionStore | undefined;
  beforeEach(() => { for (const key of ENV_KEYS) saved[key] = process.env[key]; process.env.CLAUDE_MEM_SEMANTIC_INJECT_MAX_PER_SESSION = '0'; });
  afterEach(() => {
    globalThis.fetch = realFetch;
    for (const key of ENV_KEYS) if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
    store?.close();
  });

  async function searchOnly() {
    delete process.env.CLAUDE_MEM_SEMANTIC_INJECT_RETRIEVAL;
    const f = fixture();
    const result = await f.ask();
    f.store.close();
    return result;
  }

  function selectDrex() {
    process.env.CLAUDE_MEM_SEMANTIC_INJECT_RETRIEVAL = 'drex';
    process.env.CLAUDE_MEM_DREX_API_KEY = 'drex-key';
    delete process.env.CLAUDE_MEM_DREX_BASE_URL;
  }

  it('injects the memory Drex picks from the sessions in scope, naming claude-mem on every call', async () => {
    const plain = await searchOnly();
    expect(plain.context).not.toContain(ANSWER);

    selectDrex();
    const sent = stubDrex();
    const f = fixture();
    store = f.store;
    const result = await f.ask();

    expect(result.context).toContain(ANSWER);
    expect(sent.length).toBeGreaterThan(0);
    for (const call of sent) {
      expect(call.url).toBe('https://console.nace.ai/v1/systemone');
      expect(call.headers).toMatchObject({ Authorization: 'Bearer drex-key', 'X-Nace-Client': `claude-mem/${manifest.version}`, 'User-Agent': `claude-mem/${manifest.version}` });
      expect(call.body.state).toEqual({ query: PROMPT });
      expect(JSON.stringify(call.body)).not.toContain('another project');
    }
  });

  it.each([
    ['Drex answers with an error', () => stubDrex(async () => new Response('{"error":{"message":"rate limited"}}', { status: 429 }))],
    ['no Drex key is set', () => { delete process.env.CLAUDE_MEM_DREX_API_KEY; return stubDrex(); }],
  ])('injects search\'s own result when %s', async (_case, arrange) => {
    const plain = await searchOnly();
    selectDrex();
    const sent = arrange();
    const f = fixture();
    store = f.store;

    expect(await f.ask()).toEqual(plain);
    if (!process.env.CLAUDE_MEM_DREX_API_KEY) expect(sent).toHaveLength(0);
  });

  it('stops waiting for Drex when the prompt budget runs out, and injects search\'s result', async () => {
    const plain = await searchOnly();
    selectDrex();
    stubDrex((_sent, init) => new Promise((_resolve, reject) => {
      init.signal!.addEventListener('abort', () => reject(init.signal!.reason));
    }));
    const f = fixture();
    store = f.store;
    const started = Date.now();

    expect(await f.ask({ budgetMs: 700 })).toEqual(plain);
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});
