// An unparseable dateStart/dateEnd used to resolve to NaN: SQLite bound it as
// NULL (no rows), the Chroma path's `!NaN` check skipped the filter (all rows).
// The search routes now reject it with a 400 INVALID_DATE.
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { Request, Response } from 'express';
import { SearchRoutes } from '../../../../src/services/worker/http/routes/SearchRoutes.js';
import { SearchManager } from '../../../../src/services/worker/SearchManager.js';
import { SessionSearch } from '../../../../src/services/sqlite/SessionSearch.js';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { FormattingService } from '../../../../src/services/worker/FormattingService.js';
import { ModeManager } from '../../../../src/services/domain/ModeManager.js';
import { TimelineService } from '../../../../src/services/worker/TimelineService.js';

type Handler = (req: Request, res: Response) => void;

let store: SessionStore;
let handlers: Map<string, Handler>;

let priorMode: unknown;
let priorModeId: unknown;

beforeEach(() => {
  const modes = ModeManager.getInstance();
  priorMode = Reflect.get(modes, 'activeMode');
  priorModeId = Reflect.get(modes, 'activeModeId');
  modes.loadMode('code');
  store = new SessionStore(':memory:');
  const search = new SessionSearch(store.db);
  for (const n of [1, 2, 3, 4]) {
    const sessionDbId = store.createSDKSession(`content-${n}`, 'page-project', 'prompt');
    store.ensureMemorySessionIdRegistered(sessionDbId, `mem-${n}`);
    store.storeObservation(`mem-${n}`, 'page-project', {
      type: 'discovery', title: `zebrafish-${n}`, subtitle: null, facts: [], narrative: `zebrafish narrative ${n}`,
      concepts: [], files_read: ['src/page.ts'], files_modified: [],
    }, 1);
  }
  const formatter = new FormattingService();
  const manager = new SearchManager(search, store, null as any, formatter, new TimelineService());
  handlers = new Map();
  new SearchRoutes(manager).setupRoutes({
    use: () => {},
    get: (path: string, handler: Handler) => { handlers.set(path, handler); },
    post: () => {},
  } as any);
});

afterEach(() => {
  Reflect.set(ModeManager.getInstance(), 'activeMode', priorMode);
  Reflect.set(ModeManager.getInstance(), 'activeModeId', priorModeId);
  store.close();
});

async function request(path: string, query: Record<string, unknown>): Promise<{ status: number; body: any }> {
  let status = 200;
  let body: any;
  let responded!: () => void;
  const response = new Promise<void>(resolve => { responded = resolve; });
  const res = {
    headersSent: false,
    locals: {},
    status(code: number) { status = code; return res; },
    json(payload: unknown) { body = payload; responded(); return res; },
    send(payload: unknown) { body = payload; responded(); return res; },
    setHeader() { return res; },
  };
  handlers.get(path)!({ path, query, body: {}, get: () => undefined } as any, res as any);
  await response;
  return { status, body };
}

const textOf = (body: any): string => body?.content?.[0]?.text ?? '';

describe('invalid date bounds on the search routes', () => {
  for (const key of ['dateStart', 'dateEnd', 'date_from', 'date_to']) {
    it(`${key}=not-a-date is a 400 INVALID_DATE, not an empty or unfiltered result`, async () => {
      const { status, body } = await request('/api/search', { query: 'zebrafish', [key]: 'not-a-date' });
      expect(status).toBe(400);
      expect(body.code).toBe('INVALID_DATE');
    });
  }

  it('also rejects it on the timeline and observations routes', async () => {
    for (const path of ['/api/timeline', '/api/search/observations']) {
      expect(handlers.has(path)).toBe(true);
      const { status, body } = await request(path, { query: 'zebrafish', dateStart: '2025-13-45' });
      expect(status).toBe(400);
      expect(body.code).toBe('INVALID_DATE');
    }
  });

  it('refuses a range that ends before it starts instead of finding nothing', async () => {
    for (const path of ['/api/search', '/api/timeline', '/api/search/observations']) {
      const { status, body } = await request(path, { query: 'zebrafish', dateStart: '2999-01-02', dateEnd: '2000-01-01' });
      expect(status).toBe(400);
      expect(body.code).toBe('INVALID_DATE');
      expect(body.error).toContain('start date is after the end date');
    }
    const oneDay = new Date().toISOString().slice(0, 10);
    expect((await request('/api/search', { query: 'zebrafish', dateStart: oneDay, dateEnd: oneDay })).status).toBe(200);
  });

  it('keeps accepting valid date-only and ISO bounds', async () => {
    const { status, body } = await request('/api/search', {
      query: 'zebrafish', dateStart: '2000-01-01', dateEnd: '2999-12-31T00:00:00Z',
    });
    expect(status).toBe(200);
    expect(textOf(body)).toContain('zebrafish');
  });

  // HTTP and MCP deliver every query value as a string, and the mem-search
  // skill documents dateStart/dateEnd as "YYYY-MM-DD or epoch ms".
  it('accepts epoch ms bounds that arrive as strings', async () => {
    const now = Date.now();
    const inRange = await request('/api/search', {
      query: 'zebrafish', dateStart: String(now - 86_400_000), dateEnd: String(now + 86_400_000),
    });
    expect(inRange.status).toBe(200);
    expect(textOf(inRange.body)).toContain('zebrafish');

    const outOfRange = await request('/api/search', {
      query: 'zebrafish', dateStart: String(now + 86_400_000),
    });
    expect(outOfRange.status).toBe(200);
    expect(textOf(outOfRange.body)).not.toContain('zebrafish narrative');
  });

  it('rejects a digit-string bound that overflows to Infinity', async () => {
    const { status, body } = await request('/api/search', { query: 'zebrafish', dateEnd: '9'.repeat(309) });
    expect(status).toBe(400);
    expect(body.code).toBe('INVALID_DATE');
  });

});

const hits = (body: any): number => ((body?.content?.[0]?.text ?? '') as string).match(/zebrafish-\d/g)?.length ?? 0;

it.each(['/api/search', '/api/search/observations', '/api/search/by-file'])('shares one clock formatter per nonempty response from %s', async path => {
  const query = path.endsWith('/by-file') ? { filePath: 'src/page.ts' } : { project: 'page-project' };
  const Native = Intl.DateTimeFormat;
  let clocks = 0;
  Intl.DateTimeFormat = new Proxy(Native, {
    construct(target, args) {
      if (args[1]?.hour && !args[1]?.month) clocks++;
      return Reflect.construct(target, args);
    },
  });
  try {
    for (const n of [1, 2]) {
      const { status, body } = await request(path, query);
      expect(status).toBe(200);
      expect(hits(body)).toBe(4);
      expect(clocks).toBe(n);
    }
    const empty = await request(path, { ...query, project: 'missing' });
    expect(empty.status).toBe(200);
    expect(hits(empty.body)).toBe(0);
    expect(clocks).toBe(2);
  } finally { Intl.DateTimeFormat = Native; }
});

describe('limit and offset on the search routes', () => {
  for (const [key, value] of [
    ['limit', '-1'], ['limit', 'abc'], ['limit', '0'], ['limit', '1.5'], ['limit', '1e2'], ['limit', ['1', '2']],
    ['offset', '-1'], ['offset', 'abc'], ['offset', '1.5'],
  ] as const) {
    it(`${key}=${JSON.stringify(value)} is a 400 INVALID_PAGINATION`, async () => {
      const { status, body } = await request('/api/search', { query: 'zebrafish', [key]: value });
      expect(status).toBe(400);
      expect(body.code).toBe('INVALID_PAGINATION');
    });
  }

  it('is rejected on /api/timeline and /api/search/observations too', async () => {
    for (const path of ['/api/timeline', '/api/search/observations']) {
      const { status, body } = await request(path, { query: 'zebrafish', limit: '-1' });
      expect(status).toBe(400);
      expect(body.code).toBe('INVALID_PAGINATION');
    }
  });

  it('still honors a valid limit and offset, and treats empty values as absent', async () => {
    expect(hits((await request('/api/search', { query: 'zebrafish' })).body)).toBe(4);
    expect(hits((await request('/api/search', { query: 'zebrafish', limit: '2' })).body)).toBe(2);
    expect(hits((await request('/api/search', { query: 'zebrafish', limit: '2', offset: '3' })).body)).toBe(1);
    const empty = await request('/api/search', { query: 'zebrafish', limit: '', offset: '' });
    expect(empty.status).toBe(200);
    expect(hits(empty.body)).toBe(4);
  });
});
