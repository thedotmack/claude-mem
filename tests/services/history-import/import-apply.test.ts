import { afterEach, beforeAll, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { ModeManager } from '../../../src/services/domain/ModeManager.js';
import { DreamError } from '../../../src/services/history-import/dynamic-observation.js';
import { applyHistoricalChatImport, ChatImportError } from '../../../src/services/history-import/import-apply.js';
import { runHistoricalChatImport } from '../../../src/services/history-import/cli.js';
import { ObserverCoverageRoutes } from '../../../src/services/worker/http/routes/ObserverCoverageRoutes.js';
import type { ConversationObserverInput } from '../../../src/services/worker/conversation-observation.js';
import { OBSERVER_HEALTH_FILENAME } from '../../../src/shared/observer-health.js';
import { paths } from '../../../src/shared/paths.js';

// Repository-style sentences stand in for chat turns. The observer reply only cites a passage ID it was shown.
const typed = 'The release will use the new database format.';
const answered = 'The team will validate the migration on Friday.';

let dir: string;
let store: SessionStore;
let settings = SettingsDefaultsManager.getAllDefaults();
let health: any;
let sent: ConversationObserverInput[];
let lines: string[];
let savedExcluded: string | undefined;

beforeAll(() => { ModeManager.getInstance().loadMode('code'); });
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cmem-import-apply-'));
  store = new SessionStore(':memory:');
  settings = { ...SettingsDefaultsManager.getAllDefaults() };
  health = null; sent = []; lines = [];
  // Never read the developer's own settings for exclusions.
  savedExcluded = process.env.CLAUDE_MEM_EXCLUDED_PROJECTS;
  process.env.CLAUDE_MEM_EXCLUDED_PROJECTS = '';
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
  if (savedExcluded === undefined) delete process.env.CLAUDE_MEM_EXCLUDED_PROJECTS;
  else process.env.CLAUDE_MEM_EXCLUDED_PROJECTS = savedExcluded;
});

function exportChat(userText = typed, replyText = answered) {
  const at = (minutes: number) => new Date(Date.now() - 60 * 60_000 + minutes * 60_000).toISOString();
  writeFileSync(join(dir, 'conversations.json'), JSON.stringify([{ uuid: 'c1', name: 'Release', chat_messages: [
    { uuid: 'm1', sender: 'human', text: userText, created_at: at(0) },
    { uuid: 'm2', sender: 'assistant', text: replyText, created_at: at(1) },
  ] }]));
}

// The person's own Claude-Mem observer, as SessionManager.getConversationObserver() hands it over.
const configured = () => async (input: ConversationObserverInput) => {
  sent.push(input);
  const id = /"id":"(T\d+\.\d+)"/.exec(input.prompt)?.[1];
  return { text: `<observation><source_id>${id}</source_id><type>discovery</type></observation>`, model: 'configured-model', provider: 'gemini' as const };
};

function deps(extra: Partial<Parameters<typeof applyHistoricalChatImport>[1]> = {}) {
  return {
    store, settings: () => settings, configured, readHealth: () => health, emit: (line: string) => { lines.push(line); },
    ...extra,
  };
}
const request = (...more: string[]) => ({ args: ['conversations.json', '--project', 'Orchard', '--apply', ...more], cwd: dir });
const count = (table: string) => (store.db.query(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;

test('applies every turn on the configured observer, under the imported session, and never calls Ollama', async () => {
  const ollama: string[] = [];
  const daemon = createServer((req, res) => { ollama.push(req.url ?? ''); res.end('{}'); });
  daemon.listen(0, '127.0.0.1');
  await once(daemon, 'listening');
  const savedHost = process.env.OLLAMA_HOST;
  process.env.OLLAMA_HOST = '127.0.0.1:' + (daemon.address() as { port: number }).port;
  try {
    exportChat();
    expect(await applyHistoricalChatImport(request('--proof'), deps())).toBe(0);
    expect(sent).toHaveLength(2);
    const session = store.db.query('SELECT id, project, platform_source FROM sdk_sessions').get() as any;
    expect(session).toMatchObject({ project: 'Orchard', platform_source: 'claude' });
    expect(sent.map(input => [input.purpose, input.sessionDbId, input.project])).toEqual([
      ['history_replay', session.id, 'Orchard'], ['history_replay', session.id, 'Orchard'],
    ]);
    const rows = store.db.query('SELECT facts, generated_by_model, metadata FROM observations ORDER BY id').all() as any[];
    expect(rows.map(row => [JSON.parse(row.facts), row.generated_by_model])).toEqual([
      [[typed], 'configured-model'], [[answered], 'configured-model'],
    ]);
    for (const row of rows) {
      expect(JSON.parse(row.metadata)).toMatchObject({
        importSource: { provider: 'claude' }, platformSource: 'claude',
        cmem_provenance_v1: { producer: 'history-import', provider: 'gemini' },
      });
    }
    expect(lines[0]).toBe('Replaying transcript turns on your Claude-Mem observer.');
    expect(lines).toContain('2 new observations, 0 previously processed turns, 0 turns without a new observation; 2 observer requests.');
    expect(ollama).toEqual([]);
    // A rerun reuses completed turns and sends nothing.
    sent = [];
    expect(await applyHistoricalChatImport(request(), deps())).toBe(0);
    expect(sent).toEqual([]);
  } finally {
    if (savedHost === undefined) delete process.env.OLLAMA_HOST; else process.env.OLLAMA_HOST = savedHost;
    daemon.close();
  }
});

test('<private> text never reaches the observer', async () => {
  exportChat(`${typed} <private>The door code is 4417.</private>`);
  await applyHistoricalChatImport(request(), deps());
  expect(sent).toHaveLength(2);
  expect(sent.map(input => input.prompt).join('\n')).not.toContain('4417');
});

test('the off switch, ill health, a quota cooldown and a missing observer stop before any request and leave nothing behind', async () => {
  exportChat();
  settings.CLAUDE_MEM_OBSERVER_ENABLED = 'false';
  await expect(applyHistoricalChatImport(request(), deps())).rejects.toBeInstanceOf(DreamError);
  settings.CLAUDE_MEM_OBSERVER_ENABLED = 'true';
  for (const state of [{ quotaCooldown: { until: Date.now() + 60_000 } },
    { consecutiveFailures: 99, lastErrorAt: Date.now(), lastSuccessAt: null }]) {
    health = state;
    await expect(applyHistoricalChatImport(request(), deps())).rejects.toBeInstanceOf(DreamError);
  }
  health = null;
  await expect(applyHistoricalChatImport(request(), deps({ configured: () => null }))).rejects.toBeInstanceOf(ChatImportError);
  expect(sent).toEqual([]);
  expect(count('sdk_sessions')).toBe(0);
  expect(count('history_replay_receipts')).toBe(0);
});

test('a provider error stops the run without passing its text on, and completed turns are kept', async () => {
  exportChat();
  let calls = 0;
  const failing = () => async (input: ConversationObserverInput) => {
    if (++calls === 2) throw new Error('provider said: ' + input.prompt);
    return configured()(input);
  };
  const run = applyHistoricalChatImport(request(), deps({ configured: failing }));
  await expect(run).rejects.toBeInstanceOf(ChatImportError);
  await expect(applyHistoricalChatImport(request(), deps({ configured: failing }))).resolves.toBe(0);
  expect(count('observations')).toBe(2);
});

test('the worker route streams report lines and refuses non-local callers', async () => {
  // The route reads observer health from the shared test data folder: start it clean.
  rmSync(join(paths.dataDir(), OBSERVER_HEALTH_FILENAME), { force: true });
  exportChat();
  const app = express();
  app.use(express.json());
  const sessions = { getConversationObserver: () => configured() };
  new ObserverCoverageRoutes({ getSessionStore: () => store } as never, sessions as never).setupRoutes(app);
  const server = app.listen(0, '127.0.0.1');
  try {
    if (!server.listening) await once(server, 'listening');
    const port = (server.address() as { port: number }).port;
    const post = (body: unknown, headers = {}) => fetch(`http://127.0.0.1:${port}/api/observer/import-chats`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
    });
    expect((await post(request(), { 'X-Forwarded-For': '127.0.0.1' })).status).toBe(403);
    expect((await post({ args: [], cwd: dir })).status).toBe(400);
    expect(sent).toEqual([]);
    const response = await post(request());
    expect(response.headers.get('content-type')).toContain('application/x-ndjson');
    const events = (await response.text()).trim().split('\n').map(line => JSON.parse(line));
    expect(events.at(-1)).toEqual({ result: { exitCode: 0 } });
    expect(events.some(event => event.line?.includes('observer requests'))).toBe(true);
    expect(sent).toHaveLength(2);
  } finally {
    server.close();
  }
});

test('the CLI previews in its own process and sends an applied import only to the local worker', async () => {
  exportChat();
  const settingsPath = join(dir, 'settings.json');
  writeFileSync(settingsPath, '{}');
  const calls: Array<[string, any]> = [];
  const printed: string[] = [];
  const cli = { cwd: dir, settingsPath, workerSettingsPath: settingsPath, resolveWorkerBaseUrl: () => 'http://127.0.0.1:37777',
    print: (line: string) => { printed.push(line); },
    request: (async (path: string, init: any) => {
      calls.push([path, JSON.parse(init.body)]);
      return new Response('{"line":"1 new observations"}\n{"result":{"exitCode":0}}\n',
        { headers: { 'Content-Type': 'application/x-ndjson' } });
    }) as never };
  await runHistoricalChatImport(['conversations.json', '--project', 'Orchard'], cli);
  expect(calls).toEqual([]);
  expect(printed.at(-1)).toBe('Preview complete. Add --apply to generate observations with your Claude-Mem observer.');
  await runHistoricalChatImport(request().args, cli);
  expect(calls).toEqual([['/api/observer/import-chats', request()]]);
  expect(printed.at(-1)).toBe('1 new observations');
  writeFileSync(settingsPath, JSON.stringify({ CLAUDE_MEM_WORKER_URL: 'https://remote.example' }));
  await expect(runHistoricalChatImport(request().args, cli)).rejects.toThrow('local SQLite worker');
  await expect(runHistoricalChatImport([...request().args, '--model', 'llama3'], cli)).rejects.toThrow();
  expect(calls).toHaveLength(1);
});
