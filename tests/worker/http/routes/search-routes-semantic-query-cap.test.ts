import { describe, it, expect, mock } from 'bun:test';
import type { Request, Response } from 'express';
import { SearchRoutes } from '../../../../src/services/worker/http/routes/SearchRoutes.js';
import { prepareSemanticInjectQuery, SEMANTIC_CONTEXT_MAX_QUERY_CHARS } from '../../../../src/shared/semantic-context.js';

type SemanticHandler = (req: Request, res: Response) => void;

function captureSemanticHandler(routes: SearchRoutes): SemanticHandler {
  let handler: SemanticHandler | undefined;
  const app = {
    use: mock(() => {}),
    get: mock(() => {}),
    post: mock((path: string, ...rest: any[]) => {
      if (path !== '/api/context/semantic') return;
      handler = rest[rest.length - 1];
    }),
  };
  routes.setupRoutes(app as any);
  if (!handler) throw new Error('Failed to capture /api/context/semantic handler');
  return handler;
}

function makeRequest(body: Record<string, unknown>): Request {
  return { path: '/api/context/semantic', body, query: {}, get: () => undefined } as any;
}

function makeResponse(): { res: Response; json: ReturnType<typeof mock> } {
  const json = mock(() => {});
  const res = { headersSent: false, locals: {}, json, status: mock(() => res) } as any;
  return { res: res as Response, json };
}

async function searchedQuery(body: Record<string, unknown>): Promise<string> {
  const search = mock(async () => ({ observations: [] }));
  const handler = captureSemanticHandler(new SearchRoutes({ search } as any));
  const response = makeResponse();
  handler(makeRequest(body), response.res);
  await new Promise(resolve => setImmediate(resolve));
  expect(response.json).toHaveBeenCalledWith({ context: '', count: 0 });
  expect(search).toHaveBeenCalledTimes(1);
  return search.mock.calls[0][0].query as string;
}

describe('/api/context/semantic query preparation (#7399)', () => {
  it('searches the report inside a subagent hand-back, not the wrapper tags', async () => {
    const handBack = '<agent-message from="Explore">\n[Subagent hand-back]\nThe report follows: found the worker pool leak near the reader retirement path.\n</agent-message>';
    const query = await searchedQuery({ q: handBack });
    expect(query).not.toContain('<agent-message');
    expect(query).not.toContain('</agent-message>');
    expect(query).toContain('found the worker pool leak near the reader retirement path.');
  });

  it('caps an over-long query to SEMANTIC_CONTEXT_MAX_QUERY_CHARS', async () => {
    const query = await searchedQuery({ q: 'timeout checkpoint worker thread '.repeat(400) });
    expect(query).toHaveLength(SEMANTIC_CONTEXT_MAX_QUERY_CHARS);
  });

  it('leaves an ordinary query untouched', async () => {
    const ordinary = 'Find relevant past work on the context reader retirement path';
    const query = await searchedQuery({ q: ordinary });
    expect(query).toBe(ordinary);
  });

  it('keeps a query at the cap boundary unchanged', async () => {
    const exact = 'w'.repeat(SEMANTIC_CONTEXT_MAX_QUERY_CHARS);
    const query = await searchedQuery({ q: exact });
    expect(query).toBe(exact);
  });

  it('reads a prompt full of unclosed tags in linear time', () => {
    // 1 MB of tag openings that never close. A pattern that rescans to the end
    // for each one needs over 10 s here; the linear one needs a few ms.
    const malformed = '<agent-message '.repeat(70_000);
    const startedAt = performance.now();
    expect(prepareSemanticInjectQuery(malformed)).toHaveLength(SEMANTIC_CONTEXT_MAX_QUERY_CHARS);
    expect(performance.now() - startedAt).toBeLessThan(1_000);
  });
});
