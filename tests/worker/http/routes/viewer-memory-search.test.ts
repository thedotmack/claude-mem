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

it('keeps repeated observation types when Other is selected', async () => {
  store.db.query("UPDATE observations SET type = 'bugfix' WHERE title = 'Known'").run();
  store.db.query("UPDATE observations SET type = 'feature' WHERE title = 'Custom newest'").run();
  const result = await (await fetch(`${url}?query=needle&viewer=true&format=json&type=observations&project=alpha&obs_type=bugfix&obs_type=feature&obs_other=true`)).json();
  expect(result.observations.map((row: { type: string }) => row.type).sort()).toEqual(['bespoke', 'bugfix', 'feature']);
});

it('looks up copied IDs exactly across each selected kind within the project', async () => {
  const id = store.db.query<{ id: number }, []>("SELECT id FROM observations WHERE title = 'Known'").get()!.id;
  const result = await (await fetch(`${url}?query=%23${id}&viewer=true&format=json&project=alpha`)).json();
  expect(result.observations).toMatchObject([{ id, title: 'Known' }]);
  expect(result.sessions).toMatchObject([{ id, project: 'alpha' }]);
  expect(result.prompts).toMatchObject([{ id, project: 'alpha' }]);
  const other = await (await fetch(`${url}?query=%23${id}&viewer=true&format=json&project=beta&type=observations`)).json();
  expect(other.observations).toEqual([]);
});

it('includes observation file matches alongside indexed text matches', async () => {
  store.db.query("UPDATE observations SET files_modified = ? WHERE title = 'Known'").run(JSON.stringify(['src/visible-file.ts']));
  store.db.query("UPDATE observations SET narrative = ? WHERE title = 'Custom newest'").run('needle visible-file.ts');
  const base = `${url}?query=needle%20visible-file.ts&viewer=true&format=json&project=alpha&type=observations&limit=1`;
  const first = await (await fetch(base)).json();
  expect(first.observations).toMatchObject([{ title: 'Custom newest', matchedBy: 'keyword' }]);
  const second = await (await fetch(`${base}&offset=1`)).json();
  expect(second.observations).toMatchObject([{ title: 'Known', matchedBy: 'keyword' }]);
});

it('returns only validated image references on viewer observations', async () => {
  const media = { version: 1, attachments: [{ id: '3f8a1c2e-5b6d-4e7f-8a9b-123456789abc', label: 'event1_image1', inspection: 'inspected' }] };
  const setMetadata = store.db.query('UPDATE observations SET metadata = ? WHERE title = ?');
  setMetadata.run(JSON.stringify({ cmem_media_v1: media }), 'Known');
  setMetadata.run(JSON.stringify({ cmem_media_v1: { ...media, version: 2 } }), 'Custom newest');
  const result = await (await fetch(`${url}?query=needle&viewer=true&format=json&project=alpha`)).json();
  expect(result.observations.find((row: { title: string }) => row.title === 'Known').media).toEqual(media);
  expect(result.observations.find((row: { title: string }) => row.title === 'Custom newest').media).toBeUndefined();
});
