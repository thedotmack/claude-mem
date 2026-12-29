// SPDX-License-Identifier: Apache-2.0
// An agent's own memory search that finds nothing is a top-of-mind miss: the
// MCP search tool sends the agent-search header with its checkout project, and
// the search route hands an empty first page to the listener (the worker wires
// it to TopOfMindRoutes.recordAgentMiss). A hook's or the viewer's search, a
// search that found something and a later empty page are not misses.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import type { AddressInfo } from 'net';
import type { Server } from 'node:http';
import express from 'express';
import { ModeManager } from '../../src/services/domain/ModeManager.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../src/services/sqlite/SessionSearch.js';
import { FormattingService } from '../../src/services/worker/FormattingService.js';
import { TimelineService } from '../../src/services/worker/TimelineService.js';
import { SearchManager } from '../../src/services/worker/SearchManager.js';
import { SearchRoutes } from '../../src/services/worker/http/routes/SearchRoutes.js';
import { AGENT_SEARCH_HEADER, agentSearchHeaders, readAgentSearchHeader } from '../../src/shared/agent-search-caller.js';

const project = 'agent-search-miss';
let db: Database;
let server: Server;
let base: string;
let heard: Array<{ query: string; project: string | undefined }>;

beforeAll(async () => {
  ModeManager.getInstance().loadMode('code');
  db = new Database(':memory:');
  const store = new SessionStore(db);
  const memory = store.getOrCreateManualSession(project);
  store.storeObservation(memory, project, {
    type: 'discovery', title: 'Tokenrefresh rotates every hour', subtitle: null, narrative: 'Tokenrefresh body',
    facts: [], concepts: [], files_read: [], files_modified: [],
  }, 1, 0, Date.now());
  const manager = new SearchManager(new SessionSearch(db), store, null, new FormattingService(), new TimelineService());
  const routes = new SearchRoutes(manager);
  routes.setEmptyAgentSearchListener((query, named) => { heard.push({ query, project: named }); });
  const app = express();
  routes.setupRoutes(app);
  server = app.listen(0, '127.0.0.1');
  if (!server.listening) await new Promise<void>(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
  db.close();
});

beforeEach(() => { heard = []; });

async function search(params: Record<string, string>, headers: Record<string, string> = {}): Promise<void> {
  const response = await fetch(`${base}/api/search?${new URLSearchParams(params)}`, { headers });
  expect(response.status).toBe(200);
  await response.text();
  await Bun.sleep(10);
}

describe('an agent\'s empty memory search', () => {
  it('is handed to the listener with the agent\'s checkout project', async () => {
    await search({ query: 'zebracrossing', project }, agentSearchHeaders('checkout-primary'));
    expect(heard).toEqual([{ query: 'zebracrossing', project: 'checkout-primary' }]);
  });

  it('is not a miss when it found something, came from a hook or the viewer, or was a later page', async () => {
    await search({ query: 'Tokenrefresh', project }, agentSearchHeaders(project));
    await search({ query: 'zebracrossing', project });
    await search({ query: 'zebracrossing', project, offset: '20' }, agentSearchHeaders(project));
    expect(heard).toEqual([]);
  });

  it('reads the header: absent means no agent, empty or unreadable means no project', () => {
    expect(readAgentSearchHeader(undefined)).toBeNull();
    expect(readAgentSearchHeader('')).toEqual({ project: undefined });
    expect(readAgentSearchHeader('%E0%A4%A')).toEqual({ project: undefined });
    expect(readAgentSearchHeader(agentSearchHeaders('my project/ü')[AGENT_SEARCH_HEADER])).toEqual({ project: 'my project/ü' });
  });
});
