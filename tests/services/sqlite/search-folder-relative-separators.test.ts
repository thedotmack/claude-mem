import { afterEach, expect, test } from 'bun:test';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { SearchOrchestrator } from '../../../src/services/worker/search/SearchOrchestrator.js';

let store: SessionStore;
afterEach(() => store?.close());

function seed(file: string, label: string, modified = false, project = 'project') {
  const memory = `memory-${label}`;
  const session = store.createSDKSession(`content-${label}`, project, 'synthetic prompt');
  store.ensureMemorySessionIdRegistered(session, memory);
  const observation = store.storeObservation(memory, project, {
    type: 'discovery', title: label, subtitle: null, narrative: 'synthetic file evidence',
    facts: [], concepts: [], files_read: modified ? [] : [file], files_modified: modified ? [file] : [],
  }, 1).id;
  const summary = store.importSessionSummary({
    memory_session_id: memory, project, request: label, investigated: null,
    learned: null, completed: null, next_steps: null, notes: null,
    files_read: modified ? null : JSON.stringify([file]),
    files_edited: modified ? JSON.stringify([file]) : null,
    prompt_number: 1, discovery_tokens: 0,
    created_at: '2026-10-30T00:00:00Z', created_at_epoch: 1793318400000,
  }).id;
  return { observation, summary };
}

for (const query of ['C:/repo/src/feature', 'C:\\repo\\src\\feature', 'src/feature', 'src\\feature']) {
  test(`folder lookup preserves relative backslash evidence: ${JSON.stringify(query)}`, async () => {
    store = new SessionStore(':memory:');
    const read = seed('src\\feature\\main.ts', 'read');
    const edited = seed('src\\feature\\edit.ts', 'edited', true);
    seed('src\\feature\\nested\\deep.ts', 'nested');
    seed('src\\feature-old\\other.ts', 'sibling');
    seed('src\\feature\\other-project.ts', 'foreign', false, 'other');
    const orchestrator = new SearchOrchestrator(new SessionSearch(store.db), store, null);
    const result = await orchestrator.findByFile(query, { project: 'project', isFolder: true });
    expect(result.observations.map(row => row.id).sort((a, b) => a - b)).toEqual([read.observation, edited.observation]);
    expect(result.sessions.map(row => row.id).sort((a, b) => a - b)).toEqual([read.summary, edited.summary]);
    expect(result.usedVector).toBe(false);
  });
}

test('a UNC path on either side identifies Windows folder evidence', async () => {
  store = new SessionStore(':memory:');
  const read = seed('\\\\Server\\Share\\RÉSUMÉ\\main.ts', 'read');
  const edited = seed('RÉSUMÉ/edit.ts', 'edited', true);
  seed('\\\\Server\\Share\\RÉSUMÉ\\nested\\deep.ts', 'nested');
  seed('\\\\Server\\Other\\RÉSUMÉ\\main.ts', 'other-share');
  const search = new SearchOrchestrator(new SessionSearch(store.db), store, null);

  const absolute = await search.findByFile('\\\\server\\share\\résumé', { project: 'project', isFolder: true });
  expect(absolute.observations.map(row => row.id).sort()).toEqual([read.observation, edited.observation].sort());
  expect(absolute.sessions.map(row => row.id).sort()).toEqual([read.summary, edited.summary].sort());

  const relative = await search.findByFile('share/résumé', { project: 'project', isFolder: true });
  expect(relative.observations.map(row => row.id)).toEqual([read.observation]);
  expect(relative.sessions.map(row => row.id)).toEqual([read.summary]);
});

test('folder candidates keep percent, underscore, quotes and backslashes literal', async () => {
  store = new SessionStore(':memory:');
  const wanted = seed('src\\a_10%"quoted\\main.ts', 'wanted', true);
  seed('src\\aX10more"quoted\\other.ts', 'wildcard');
  seed('src\\a_10%"quoted\\nested\\deep.ts', 'nested');
  const orchestrator = new SearchOrchestrator(new SessionSearch(store.db), store, null);
  for (const query of ['C:/repo/src/a_10%"quoted', 'C:\\repo\\src\\a_10%"quoted', 'src/a_10%"quoted', 'src\\a_10%"quoted']) {
    const result = await orchestrator.findByFile(query, { project: 'project', isFolder: true });
    expect(result.observations.map(row => row.id)).toEqual([wanted.observation]);
    expect(result.sessions.map(row => row.id)).toEqual([wanted.summary]);
    const next = await orchestrator.findByFile(query, { project: 'project', isFolder: true, limit: 1, offset: 1 });
    expect(next.observations).toEqual([]);
    expect(next.sessions).toEqual([]);
  }
});

for (const query of ['src/feature', './src/feature', '.\\src\\feature', '/repo/src/feature', 'C:\\repo\\src\\feature']) {
  test(`folder lookup treats a leading current-directory segment consistently: ${JSON.stringify(query)}`, async () => {
    store = new SessionStore(':memory:');
    const read = seed('./src/feature/main.ts', 'dot-read');
    const edited = seed('.\\src\\feature\\edit.ts', 'dot-edited', true);
    const plain = seed('src/feature/plain.ts', 'plain');
    const mixed = seed('src\\feature/mixed.ts', 'mixed', true);
    seed('./src/feature/nested/deep.ts', 'nested');
    seed('./src/feature-old/other.ts', 'sibling');
    seed('./src/feature/other-project.ts', 'foreign', false, 'other');
    const orchestrator = new SearchOrchestrator(new SessionSearch(store.db), store, null);
    const result = await orchestrator.findByFile(query, { project: 'project', isFolder: true });
    expect(result.observations.map(row => row.id).sort((a, b) => a - b))
      .toEqual([read.observation, edited.observation, plain.observation, mixed.observation]);
    expect(result.sessions.map(row => row.id).sort((a, b) => a - b))
      .toEqual([read.summary, edited.summary, plain.summary, mixed.summary]);
  });
}

test('repeated separators reach the direct-child check before folder pagination', async () => {
  store = new SessionStore(':memory:');
  const read = seed('.//src///feature/read.ts', 'read');
  const edited = seed('C:\\repo\\src\\/feature\\edit.ts', 'edited', true);
  seed('src//feature/nested/deep.ts', 'nested');
  seed('lib//feature/sibling.ts', 'sibling');
  seed('src//feature/foreign.ts', 'foreign', false, 'other');
  const search = new SessionSearch(store.db);
  const orchestrator = new SearchOrchestrator(search, store, null);
  const options = { project: 'project', isFolder: true };
  for (const folder of ['src/feature', 'C:\\repo\\src\\feature']) {
    const page = await orchestrator.findByFile(folder, { ...options, limit: 1, offset: 1 });
    expect(page.observations.map(row => row.id)).toEqual([read.observation]);
    expect(page.sessions.map(row => row.id)).toEqual([read.summary]);
    expect(search.findFileObservationIds(folder, options)).toEqual(new Set([read.observation, edited.observation]));
  }
});

test('a relative folder still requires every segment of the requested path', async () => {
  store = new SessionStore(':memory:');
  const child = seed('src/feature/read.ts', 'child');
  seed('feature/other.ts', 'shorter');
  const search = new SessionSearch(store.db);
  const result = search.findByFile('src/feature', { project: 'project', isFolder: true });
  expect(result.observations.map(row => row.id)).toEqual([child.observation]);
  expect(result.sessions.map(row => row.id)).toEqual([child.summary]);
});
