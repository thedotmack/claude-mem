import { afterEach, beforeEach, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { ModeManager } from '../../src/services/domain/ModeManager.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../src/services/sqlite/SessionSearch.js';
import { FormattingService } from '../../src/services/worker/FormattingService.js';
import { TimelineService } from '../../src/services/worker/TimelineService.js';
import { SearchManager } from '../../src/services/worker/SearchManager.js';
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

function seedObservation(title: string, epoch: number): number {
  return store.storeObservation(memory, project, {
    type: 'bugfix', title, subtitle: null, narrative: `${title} body`,
    facts: [], concepts: [], files_read: [], files_modified: [],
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
  inSeconds('user_prompts', store.saveUserPrompt(session.content_session_id, 1, 'Legacy prompt', session.id, undefined, undefined, at + 120_000), at + 120_000);
  const current = seedObservation('Current row', at + 180_000);

  const text = (await manager.timeline({ anchor: legacy, depth_before: 0, depth_after: 3, project })).content[0].text;

  expect(text.match(/^### .*$/gm)).toEqual([`### ${formatDate(at)}`]);
  expect(text).toContain(`| #${legacy} | ${formatTime(at)} |`);
  expect(text).toContain(`**🎯 #S${summary}** Legacy summary (${formatDateTime(at + 60_000)})`);
  expect(text).toContain(`**💬 User Prompt #1** (${formatDateTime(at + 120_000)})`);
  expect(text).toContain(`| #${current} | ${formatTime(at + 180_000)} |`);
});

test('timeline anchor search dates a seconds row by its real instant', async () => {
  inSeconds('observations', seedObservation('Tokenrefresh legacy row', at), at);

  const text = (await manager.getTimelineByQuery({ query: 'Tokenrefresh', mode: 'interactive', project })).content[0].text;

  expect(text).toContain(`- Date: ${formatSystemLocaleDateTime(at)}`);
});
