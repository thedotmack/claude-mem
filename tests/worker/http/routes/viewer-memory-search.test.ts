import { afterEach, beforeEach, expect, it } from 'bun:test';
import express from 'express';
import { once } from 'node:events';
import type { Server } from 'node:http';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../../../src/services/sqlite/SessionSearch.js';
import { SearchManager } from '../../../../src/services/worker/SearchManager.js';
import { SearchRoutes } from '../../../../src/services/worker/http/routes/SearchRoutes.js';
import { TimelineService } from '../../../../src/services/worker/TimelineService.js';
import { FormattingService } from '../../../../src/services/worker/FormattingService.js';
import { ModeManager } from '../../../../src/services/domain/ModeManager.js';

const oldest = Date.UTC(2024, 0, 1);
let store: SessionStore;
let server: Server;
let url: string;

function seed(project: string, observations: [string, string, number][]) {
  const session = store.createSDKSession(`content-${project}`, project, 'needle');
  store.ensureMemorySessionIdRegistered(session, `memory-${project}`);
  for (const [type, title, epoch] of observations) {
    store.storeObservation(`memory-${project}`, project, {
      type, title, subtitle: null, narrative: 'needle', facts: [], concepts: [], files_read: [], files_modified: [],
    }, 1, 0, epoch);
  }
  store.storeSummary(`memory-${project}`, project, {
    request: 'needle summary', investigated: '', learned: '', completed: '', next_steps: '', notes: null,
  }, 1, 0, oldest);
  store.saveUserPrompt(`content-${project}`, 1, 'needle prompt', session);
}

beforeEach(async () => {
  ModeManager.getInstance().loadMode('code');
  store = new SessionStore(':memory:');
  seed('alpha', [['discovery', 'Known', oldest + 86400000], ['custom', 'Custom newest', oldest + 1000], ['bespoke', 'Custom oldest', oldest]]);
  seed('beta', [['custom', 'Wrong project', oldest]]);
  const app = express();
  const search = new SessionSearch(store.db);
  new SearchRoutes(new SearchManager(search, store, null, new FormattingService(), new TimelineService())).setupRoutes(app);
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected an ephemeral TCP port');
  url = `http://127.0.0.1:${address.port}/api/search`;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  store.close();
});

it('returns viewer JSON for each saved kind and preserves default text and plain JSON', async () => {
  const response = await fetch(`${url}?query=needle&project=alpha&format=json&viewer=true`);
  expect(response.status).toBe(200);
  const result = await response.json();
  expect(result.observations).toHaveLength(3);
  expect(result.sessions).toMatchObject([{ project: 'alpha', request: 'needle summary', matchedBy: 'keyword' }]);
  expect(result.prompts).toMatchObject([{ project: 'alpha', prompt_text: 'needle prompt', matchedBy: 'keyword' }]);
  const plain = await (await fetch(`${url}?query=needle&project=alpha&format=json`)).json();
  expect(plain.observations[0].matchedBy).toBeUndefined();
  const legacy = await (await fetch(`${url}?query=needle&project=alpha`)).json();
  expect(legacy.content).toEqual([{ type: 'text', text: expect.stringContaining('needle') }]);
});

it('applies Other, project and date filters before paginating observations', async () => {
  const base = `${url}?query=needle&viewer=true&format=json&type=observations,sessions&obs_other=true&project=alpha&dateEnd=2024-01-01&limit=1&orderBy=date_desc`;
  const first = await (await fetch(base)).json();
  expect(first.observations).toMatchObject([{ title: 'Custom newest', matchedBy: 'keyword' }]);
  expect(first.sessions).toHaveLength(1);
  const second = await (await fetch(`${base}&offset=1`)).json();
  expect(second.observations).toMatchObject([{ title: 'Custom oldest', matchedBy: 'keyword' }]);
  expect(second.sessions).toEqual([]);
  expect(second.prompts).toEqual([]);
  const eitherType = await (await fetch(`${url}?query=needle&viewer=true&format=json&type=observations&obs_type=discovery&obs_other=true&project=alpha`)).json();
  expect(eitherType.observations.map((row: { title: string }) => row.title).sort()).toEqual(['Custom newest', 'Custom oldest', 'Known']);
});
