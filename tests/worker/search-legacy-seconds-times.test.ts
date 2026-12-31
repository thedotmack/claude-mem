import { afterEach, beforeEach, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import type { AddressInfo } from 'net';
import express from 'express';
import { ModeManager } from '../../src/services/domain/ModeManager.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../src/services/sqlite/SessionSearch.js';
import { FormattingService } from '../../src/services/worker/FormattingService.js';
import { TimelineService } from '../../src/services/worker/TimelineService.js';
import { SearchManager } from '../../src/services/worker/SearchManager.js';
import { SearchRoutes } from '../../src/services/worker/http/routes/SearchRoutes.js';
import { formatDate, formatDateTime, formatSystemLocaleDateTime, formatTime } from '../../src/shared/timeline-formatting.js';

// Older installs left some epoch columns in seconds; `created_at` holds the same instant as text.
const project = 'legacy-seconds-times';
const at = Date.UTC(2025, 5, 15, 14, 30);
const formatter = new FormattingService();
let db: Database;
let store: SessionStore;
let manager: SearchManager;
let memory: string;

beforeEach(() => {
  ModeManager.getInstance().loadMode('code');
  db = new Database(':memory:');
  store = new SessionStore(db);
  manager = new SearchManager(new SessionSearch(db), store, null, formatter, new TimelineService());
  memory = store.getOrCreateManualSession(project);
});
afterEach(() => db.close());

function inSeconds(table: 'observations' | 'session_summaries' | 'user_prompts', id: number, epoch: number): number {
  db.query(`UPDATE ${table} SET created_at_epoch = ? WHERE id = ?`).run(epoch / 1000, id);
  return id;
}

function seedObservation(title: string, epoch: number, files_read: string[] = []): number {
  return store.storeObservation(memory, project, {
    type: 'bugfix', title, subtitle: null, narrative: `${title} body`,
    facts: [], concepts: [], files_read, files_modified: [],
  }, 1, 0, epoch).id;
}

test('index and search rows show a seconds row at the time of its milliseconds twin', () => {
  const rows = (created_at_epoch: number) => {
    const observation = { id: 1, type: 'bugfix', title: 'Recorded', created_at_epoch } as any;
    const session = { id: 2, request: 'Recorded', created_at_epoch } as any;
    const prompt = { id: 3, prompt_text: 'Recorded', created_at_epoch } as any;
    return [
      formatter.formatObservationIndex(observation, 0),
      formatter.formatSessionIndex(session, 0),
      formatter.formatUserPromptIndex(prompt, 0),
      formatter.formatObservationSearchRow(observation, '').row,
      formatter.formatSessionSearchRow(session, '').row,
      formatter.formatUserPromptSearchRow(prompt, '').row,
    ];
  };
  expect(rows(at / 1000)).toEqual(rows(at));
  for (const row of rows(at / 1000)) expect(row).toContain(`| ${formatTime(at)} |`);
});

test('search text shows a seconds row at its own time under its day', async () => {
  const legacy = inSeconds('observations', seedObservation('Tokenrefresh legacy row', at), at);
  const current = seedObservation('Tokenrefresh current row', at + 60_000);

  const text = (await manager.search({ query: 'Tokenrefresh', project, orderBy: 'date_asc' })).content[0].text;

  expect(text).toContain(`### ${formatDate(at)}`);
  expect(text).toContain(`| #${legacy} | ${formatTime(at)} |`);
  expect(text).toContain(`| #${current} | ${formatTime(at + 60_000)} |`);
});

test('timeline keeps seconds rows on their real day and time', async () => {
  const legacy = inSeconds('observations', seedObservation('Legacy anchor', at), at);
  const summary = inSeconds('session_summaries', store.storeSummary(memory, project, {
    request: 'Legacy summary', investigated: '', learned: '', completed: '', next_steps: '', notes: null,
  }, 1, 0, at + 60_000).id, at + 60_000);
  const session = db.query('SELECT id, content_session_id FROM sdk_sessions WHERE memory_session_id = ?').get(memory) as { id: number; content_session_id: string };
  const prompt = inSeconds('user_prompts', store.saveUserPrompt(session.content_session_id, 1, 'Legacy prompt', session.id, undefined, undefined, at + 120_000), at + 120_000);
  const current = seedObservation('Current row', at + 180_000);

  const text = (await manager.timeline({ anchor: legacy, depth_before: 0, depth_after: 3, project })).content[0].text;

  expect(text.match(/^### .*$/gm)).toEqual([`### ${formatDate(at)}`]);
  expect(text).toContain(`| #${legacy} | ${formatTime(at)} |`);
  expect(text).toContain(`**🎯 #S${summary}** Legacy summary (${formatDateTime(at + 60_000)})`);
  expect(text).toContain(`**💬 User Prompt #P${prompt}** (turn 1, ${formatDateTime(at + 120_000)})`);
  expect(text).toContain(`| #${current} | ${formatTime(at + 180_000)} |`);
});

test('timeline anchor search dates a seconds row by its real instant', async () => {
  inSeconds('observations', seedObservation('Tokenrefresh legacy row', at), at);

  const text = (await manager.getTimelineByQuery({ query: 'Tokenrefresh', mode: 'interactive', project })).content[0].text;

  expect(text).toContain(`- Date: ${formatSystemLocaleDateTime(at)}`);
});

test.each([false, true])('timeline selects the closest rows across units (seconds anchor=%s)', async seconds => {
  const anchor = seedObservation('Centerneedle', at);
  if (seconds) inSeconds('observations', anchor, at);
  const neighbors: number[] = [];
  for (const delta of [-1000, 1000]) {
    const near = seedObservation(`Near ${delta}`, at + delta);
    neighbors.push(near);
    if (!seconds) inSeconds('observations', near, at + delta);
    const far = seedObservation(`Far ${delta}`, at + 5 * delta);
    if (seconds) inSeconds('observations', far, at + 5 * delta);
  }

  for (const target of [{ anchor }, { query: 'Centerneedle' }]) {
    const text: string = (await manager.timeline({ ...target, project, depth_before: 1, depth_after: 1 })).content[0].text;
    const ids = Array.from(text.matchAll(/^\| #(\d+) \|/gm), match => Number(match[1]));
    expect(ids).toEqual([neighbors[0], anchor, neighbors[1]]);
  }
});

test('session and ISO anchors keep the same mixed-unit turn and nearest cross-kind neighbors', async () => {
  seedObservation('Earlier observation', at - 500);
  seedObservation('Same turn', at);
  const summary = inSeconds('session_summaries', store.storeSummary(memory, project, {
    request: 'Turn summary', investigated: '', learned: '', completed: '', next_steps: '', notes: null,
  }, 1, 0, at).id, at);
  const session = db.query('SELECT id, content_session_id FROM sdk_sessions WHERE memory_session_id = ?').get(memory) as { id: number; content_session_id: string };
  const prompt = store.saveUserPrompt(session.content_session_id, 1, 'Next prompt', session.id, undefined, undefined, at + 1000);
  inSeconds('user_prompts', prompt, at + 1000);
  seedObservation('Distant observation', at + 2000);

  for (const anchor of [`S${summary}`, new Date(at).toISOString()]) {
    const text = (await manager.timeline({ anchor, project, depth_before: 1, depth_after: 1 })).content[0].text;
    expect(text.match(/Earlier observation|Same turn|Turn summary|Next prompt|Distant observation/g))
      .toEqual(['Earlier observation', 'Same turn', 'Turn summary', 'Next prompt']);
  }
});

// A summary stored in seconds between two observations stored in milliseconds, one minute apart.
function seedMergedKinds(): { oldest: string; middle: string; newest: string } {
  const oldest = seedObservation('Oldest observation', at, ['src/file.ts']);
  const middle = inSeconds('session_summaries', store.storeSummary(memory, project, {
    request: 'Middle summary', investigated: '', learned: '', completed: '', next_steps: '', notes: null,
    files_read: ['src/file.ts'],
  }, 1, 0, at + 60_000).id, at + 60_000);
  const newest = seedObservation('Newest observation', at + 120_000, ['src/file.ts']);
  return { oldest: `#${oldest}`, middle: `#S${middle}`, newest: `#${newest}` };
}

const rowIds = (text: string) => Array.from(text.matchAll(/^\| (#S?\d+) \|/gm), match => match[1]);

test('date-ordered search merges a seconds row by its instant before applying the limit', async () => {
  const { oldest, middle, newest } = seedMergedKinds();
  const search = async (args: object) => rowIds((await manager.search({ project, ...args })).content[0].text);

  expect(await search({ orderBy: 'date_desc' })).toEqual([newest, middle, oldest]);
  expect(await search({ orderBy: 'date_asc' })).toEqual([oldest, middle, newest]);
  expect(await search({ orderBy: 'date_desc', limit: 2 })).toEqual([newest, middle]);
  expect(await search({ orderBy: 'date_asc', limit: 1 })).toEqual([oldest]);
});

test('file search merges a seconds row by its instant', async () => {
  const { oldest, middle, newest } = seedMergedKinds();
  const app = express();
  new SearchRoutes(manager).setupRoutes(app);
  const server = app.listen(0, '127.0.0.1');
  if (!server.listening) await new Promise<void>(resolve => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  const byFile = async (orderBy: string) => {
    const query = new URLSearchParams({ filePath: 'src/file.ts', project, orderBy });
    const response = await fetch(`http://127.0.0.1:${port}/api/search/by-file?${query}`);
    return rowIds((await response.json() as { content: Array<{ text: string }> }).content[0].text);
  };
  try {
    expect(await byFile('date_desc')).toEqual([newest, middle, oldest]);
    expect(await byFile('date_asc')).toEqual([oldest, middle, newest]);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
