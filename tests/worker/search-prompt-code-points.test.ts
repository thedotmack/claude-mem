import { afterEach, beforeEach, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { ModeManager } from '../../src/services/domain/ModeManager.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../src/services/sqlite/SessionSearch.js';
import { FormattingService, branchTag } from '../../src/services/worker/FormattingService.js';
import { ProgressiveMemorySearch } from '../../src/services/worker/ProgressiveMemorySearch.js';
import { TimelineService } from '../../src/services/worker/TimelineService.js';
import { SearchManager } from '../../src/services/worker/SearchManager.js';

// A search result goes into the agent's conversation. Half an emoji there makes
// the API refuse the request: "no low surrogate in string".
const project = 'prompt-code-points';
const at = Date.UTC(2026, 11, 1, 9, 0);
const formatter = new FormattingService();
let db: Database;
let store: SessionStore;
let manager: SearchManager;

beforeEach(() => {
  ModeManager.getInstance().loadMode('code');
  db = new Database(':memory:');
  store = new SessionStore(db);
  manager = new SearchManager(new SessionSearch(db), store, null, formatter, new TimelineService());
});
afterEach(() => db.close());

/** A prompt whose emoji starts at UTF-16 offset `cut - 1`, so a cut at `cut` would halve it. */
const straddling = (cut: number, emoji = '🚀') => `deploy ${'a'.repeat(cut - 8)}${emoji}${'b'.repeat(120)}`;

function savePrompt(text: string): void {
  const memory = store.getOrCreateManualSession(project);
  const session = db.query('SELECT id, content_session_id FROM sdk_sessions WHERE memory_session_id = ?').get(memory) as { id: number; content_session_id: string };
  store.saveUserPrompt(session.content_session_id, 1, text, session.id, undefined, undefined, at);
}

test('search text leaves out an emoji its prompt cut lands on', async () => {
  const prompt = straddling(57);
  savePrompt(prompt);

  const { text } = (await manager.search({ query: 'deploy', project })).content[0];

  expect(text.isWellFormed()).toBe(true);
  expect(text).toContain(`| ${prompt.slice(0, 56)}... |`);
  const indexRow = formatter.formatUserPromptIndex({ id: 1, prompt_text: prompt, created_at_epoch: at } as any, 0);
  expect(indexRow).toContain(`| ${prompt.slice(0, 56)}... |`);
});

test('timeline text leaves out an emoji its prompt cut lands on', async () => {
  const prompt = straddling(100);
  savePrompt(prompt);

  const { text } = (await manager.timeline({ anchor: new Date(at).toISOString(), project })).content[0];

  expect(text.isWellFormed()).toBe(true);
  expect(text).toContain(`> ${prompt.slice(0, 99)}...\n`);
});

test('shallow search leaves out an emoji its prompt cut lands on', async () => {
  const prompt = straddling(160);
  savePrompt(prompt);

  const { index } = await new ProgressiveMemorySearch(manager, store).run({ query: 'deploy', project });

  expect(index.map(row => row.title)).toEqual([prompt.slice(0, 159)]);
});

test('a branch label leaves out an emoji its cut lands on', () => {
  expect(branchTag(`${'a'.repeat(99)}🚀`)).toBe(` [branch ${'a'.repeat(99)}]`);
});

test('a prompt cut between whole characters keeps its full length', async () => {
  // The emoji ends exactly at the cut, so nothing is halved and nothing is dropped.
  savePrompt(straddling(56));

  const { text } = (await manager.search({ query: 'deploy', project })).content[0];

  expect(text).toContain(`| ${straddling(56).slice(0, 57)}... |`);
  expect(text).toContain('🚀...');
});
