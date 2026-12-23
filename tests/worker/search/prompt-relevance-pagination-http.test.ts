// GET /api/search?type=prompts&query=…&limit=2&offset=2 returned 6 prompts:
// the route passed limit and offset on as strings, and prompt search by
// relevance sliced its BM25 ranking with `offset + limit` ('2' + '2' = '22').
// Real route, real SQLite; Chroma is off, as on an install without it.
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { SearchManager } from '../../../src/services/worker/SearchManager.js';
import { FormattingService } from '../../../src/services/worker/FormattingService.js';
import { TimelineService } from '../../../src/services/worker/TimelineService.js';
import { SearchRoutes } from '../../../src/services/worker/http/routes/SearchRoutes.js';

let store: SessionStore;
let server: Server;
let baseUrl: string;

beforeAll(async () => {
  store = new SessionStore(':memory:');
  const sessionDbId = store.createSDKSession('content-prompts', 'prompt-project', 'ask');
  store.ensureMemorySessionIdRegistered(sessionDbId, 'memory-prompts');
  const start = Date.now() - 60_000;
  // Term frequency differs per prompt, so BM25, not the date, sets the order.
  for (let n = 1; n <= 8; n++) {
    store.saveUserPrompt('content-prompts', n, `${'widget '.repeat(n % 3 + 1)}prompt ${n}`, sessionDbId, undefined, undefined, start + n * 1000);
  }
  const manager = new SearchManager(new SessionSearch(store.db), store, null, new FormattingService(), new TimelineService());
  const app = express();
  new SearchRoutes(manager).setupRoutes(app);
  server = app.listen(0, '127.0.0.1');
  if (!server.listening) await new Promise(resolve => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  store.close();
});

async function promptNumbers(params: Record<string, string>): Promise<number[]> {
  const response = await fetch(`${baseUrl}/api/search?${new URLSearchParams({ query: 'widget', format: 'json', ...params })}`);
  expect(response.status).toBe(200);
  const body = await response.json() as { prompts: Array<{ prompt_number: number }> };
  return body.prompts.map(prompt => prompt.prompt_number);
}

describe('prompt search by relevance over HTTP', () => {
  it('returns one page of `limit` prompts at a nonzero offset', async () => {
    const ranking = await promptNumbers({ type: 'prompts', limit: '8' });
    expect(ranking).toHaveLength(8);

    expect(await promptNumbers({ type: 'prompts', limit: '2', offset: '2' })).toEqual(ranking.slice(2, 4));
    expect(await promptNumbers({ type: 'prompts', limit: '3', offset: '5' })).toEqual(ranking.slice(5, 8));
    // The all-category search reads prompts through the same ranking.
    expect(await promptNumbers({ limit: '2', offset: '2' })).toEqual(ranking.slice(2, 4));
  });

  it('keeps the first page unchanged', async () => {
    const ranking = await promptNumbers({ type: 'prompts', limit: '8' });
    // Prompts holding "widget" more often rank first; the newest breaks a tie.
    expect(ranking).toEqual([8, 5, 2, 7, 4, 1, 6, 3]);

    expect(await promptNumbers({ type: 'prompts', limit: '2', offset: '0' })).toEqual([8, 5]);
    expect(await promptNumbers({ type: 'prompts', limit: '2' })).toEqual([8, 5]);
  });
});
