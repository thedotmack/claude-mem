import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { saveTranscriptText } from '../../../src/services/sqlite/transcript-segments.js';
import { saveArchivedTurn } from '../../../src/services/sqlite/transcript-archive.js';
import { listSourceObservationIds } from '../../../src/services/sqlite/transcript-meta.js';
import { TITANS_HISTORY_NOTICE, TitansBackfill } from '../../../src/services/history-import/titans-backfill.js';
import { ObserverCoverageRoutes } from '../../../src/services/worker/http/routes/ObserverCoverageRoutes.js';
import { SessionCompletionHandler } from '../../../src/services/worker/session/SessionCompletionHandler.js';
import { LIVE_OBSERVER_HANDOFF_TIMEOUT_MS } from '../../../src/shared/live-observer-handoff.js';
import { parseTitansReply } from '../../../src/services/history-import/titans-inference.js';

const mode = JSON.parse(readFileSync(join(import.meta.dir, '../../../plugin/modes/code.json'), 'utf8'));
const answer = '<observation><type>correction</type><title>Archive first</title><narrative>Order reversed.</narrative></observation>';
const epoch = Date.parse('2021-03-01T00:00:00Z');
const no = () => false;
let store: SessionStore;
let home: string; // Never scan the developer's own Claude Code and Codex transcripts.
let settings = SettingsDefaultsManager.getAllDefaults();
let sdk: number;
let prompts: string[];
let notified: number[];
let notices: string[];
let paid: number;
let reply: (prompt: string) => Promise<string>;
let runner: TitansBackfill;
let health: any = null;
// The person's own Claude-Mem observer, as SessionManager.getConversationObserver() hands it over.
function make(extra: Partial<ConstructorParameters<typeof TitansBackfill>[0]> = {}) {
  return new TitansBackfill({
    store, home, shutdown: no, active: no, mode: () => mode, settings: () => settings, health: () => health,
    notify: message => { notices.push(message); },
    configured: () => async input => {
      paid++;
      prompts.push(input.prompt);
      return { text: await reply(input.prompt), model: 'configured' };
    },
    ...extra,
  });
}
const settle = async (n = 5) => { for (let i = 0; i < n; i++) await new Promise<void>(resolve => setImmediate(resolve)); };
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'titans-backfill-'));
  prompts = []; notified = []; notices = []; paid = 0; health = null;
  settings = { ...SettingsDefaultsManager.getAllDefaults() };
  reply = async () => answer;
  store = new SessionStore(':memory:', { onSearchDocumentSaved: (kind, id) => {
    if (kind === 'observation') notified.push(id);
  } });
  sdk = store.createSDKSession('host', 'orchard', 'First');
  store.updateMemorySessionId(sdk, 'mem');
  runner = make();
});
afterEach(() => {
  store.close();
  rmSync(home, { recursive: true, force: true });
});

function add(n: number, text = 'Archive first', response = 'Understood', sessionDbId = sdk) {
  const id = store.saveUserPrompt(store.getSessionById(sessionDbId)!.content_session_id, n, text, sessionDbId,
    undefined, undefined, epoch + n);
  saveTranscriptText(store.db, { sessionDbId, promptNumber: n, role: 'user', text });
  if (response) saveTranscriptText(store.db, { sessionDbId, promptNumber: n, role: 'assistant', text: response });
  return id;
}
const receipts = () => store.db.query('SELECT source_key FROM history_replay_receipts').all();
const rows = () => store.db.query('SELECT id, project, prompt_number, created_at_epoch, generated_by_model FROM observations ORDER BY id').all();

test('preview, fill earlier holes, preserve original dates and projects, and reuse terminal skips after restart', async () => {
  add(1);
  add(2);
  add(3, 'routine');
  store.storeObservations('mem', 'orchard', parseTitansReply(answer)!, null, 2);
  const another = store.createSDKSession('host', 'second', 'Hi', undefined, 'codex');
  add(1, 'Separate', 'Reply', another);
  notified = [];
  reply = async prompt => prompt.includes('>routine<') ? '<skip/>' : answer;
  expect(await runner.run({ apply: false }, no)).toMatchObject({ eligible: 3, calls: 0, existing: 1 });
  expect(receipts()).toEqual([]);
  expect(await runner.run({ apply: true, limit: 1 }, no)).toMatchObject({ completed: 1, limited: true });
  expect(await make().run({ apply: true }, no)).toMatchObject({ completed: 2, stored: 1, nothingNoted: 1 });
  expect(rows().slice(1)).toEqual(['orchard', 'second'].map((project, i) => ({
    project, prompt_number: 1, created_at_epoch: epoch + 1, generated_by_model: 'configured', id: i + 2,
  })));
  expect(notified).toEqual([2,3]);
  store.db.run('DELETE FROM observations WHERE id=2');
  expect(await make().run({ apply: true }, no)).toMatchObject({ calls: 0, existing: 4 });
  expect(receipts()).toHaveLength(3);
  expect(paid).toBe(3);
});

test('preview counts turns and windows without selecting the observer', async () => {
  add(1);
  add(2);
  add(3);
  const preview = make({ configured: () => { throw new Error('preview selected the observer'); } });
  expect(await preview.run({ apply: false }, no)).toMatchObject({ scanned: 3, eligible: 3, windows: 3, calls: 0 });
  expect(receipts()).toEqual([]);
});

test('reads the entire archive across pages and preserves the middle of a long reply without including tools', async () => {
  store.saveUserPrompt('host', 1, 'ask', sdk);
  saveArchivedTurn(store.db, { sessionDbId: sdk, promptNumber: 1, events: [
    { role: 'user', text: 'ask' }, { role: 'assistant', text: 'intermediate' },
    ...Array.from({ length: 66 }, () => ({ role: 'tool_result' as const, text: 'DO_NOT_SEND' })),
    { role: 'assistant', text: 'x'.repeat(13500) + 'CENTRE' + 'y'.repeat(13000) + 'end' },
  ] });
  expect(await runner.run({ apply: true }, no)).toMatchObject({ stored: 1, completed: 1 });
  const text = prompts.map(p => p.match(/<assistant>([\s\S]*?)<\/assistant>/)![1]).join('');
  expect(text).toBe('intermediate\n' + 'x'.repeat(13500) + 'CENTRE' + 'y'.repeat(13000) + 'end');
  expect(prompts.join('')).not.toContain('DO_NOT_SEND');
  expect(receipts()).toHaveLength(1);
});

// #8430: the count after the first finished session kept the worker from answering health checks.
// #8430: one live handoff takes several turns of the event loop and has a short default window.
const EVENT_LOOP_TURNS = 8;
async function slowestHandoffDuring(scan: Promise<unknown>) {
  let scanning = true;
  void scan.finally(() => { scanning = false; });
  let slowest = 0, handoffs = 0;
  while (scanning) {
    const startedAt = performance.now();
    await settle(EVENT_LOOP_TURNS);
    slowest = Math.max(slowest, performance.now() - startedAt);
    handoffs++;
  }
  await scan;
  return { slowest, handoffs };
}

test('a count someone starts leaves live handoffs well inside their time', async () => {
  for (let n = 1; n <= 40; n++) add(n);
  const original = store.isBeforeSessionDeletion.bind(store);
  store.isBeforeSessionDeletion = (...args) => {
    const until = performance.now() + 15;
    while (performance.now() < until) { /* a turn with a large archive */ }
    return original(...args);
  };
  const { slowest, handoffs } = await slowestHandoffDuring(runner.run({ apply: false }, no));
  expect(handoffs).toBeGreaterThan(5);
  expect(slowest).toBeLessThan(LIVE_OBSERVER_HANDOFF_TIMEOUT_MS / 2);
});

test('the count never looks up observations a turn came from', async () => {
  store.saveUserPrompt('host', 1, 'ask', sdk);
  saveArchivedTurn(store.db, { sessionDbId: sdk, promptNumber: 1, events: [
    { role: 'user', text: 'ask' }, { role: 'assistant', text: 'Understood' },
  ] });
  const queries: string[] = [];
  const original = store.db.query.bind(store.db);
  store.db.query = ((sql: string) => { queries.push(sql); return original(sql); }) as typeof store.db.query;
  expect(await runner.run({ apply: false }, no)).toMatchObject({ eligible: 1 });
  expect(queries.length).toBeGreaterThan(0);
  expect(queries.filter(sql => /JOIN observations|transcript_meta/.test(sql))).toEqual([]);
});

test('observations of an archived turn are found by session, not by walking the project', () => {
  saveArchivedTurn(store.db, { sessionDbId: sdk, promptNumber: 1, events: [{ role: 'user', text: 'ask' }] });
  store.storeObservations('mem', 'Orchard', parseTitansReply(answer)!, null, 1);
  let lookup = '';
  const original = store.db.query.bind(store.db);
  store.db.query = ((sql: string) => { if (sql.includes('JOIN observations')) lookup = sql; return original(sql); }) as typeof store.db.query;
  expect(listSourceObservationIds(store.db, sdk, 1)).toEqual([1]); // The project still matches in any case.
  const plan = original<{ detail: string }, [number, number]>('EXPLAIN QUERY PLAN ' + lookup).all(sdk, 1).map(row => row.detail).join('\n');
  expect(plan).toContain('idx_observations_sdk_session');
});

test('a prompt recorded with the file open in VS Code gets its native reply, and only the typed words are observed', async () => {
  const openFile = '<ide_opened_file>The user opened the file /app/a.ts in the IDE. This may or may not be related to the current task.</ide_opened_file>';
  const cwd = join(home, 'orchard');
  const transcripts = join(home, '.claude', 'projects', 'orchard');
  for (const dir of [cwd, transcripts]) mkdirSync(dir, { recursive: true });
  store.setSessionCwd(sdk, cwd);
  store.saveUserPrompt('host', 1, openFile + '\nArchive first', sdk, undefined, undefined, epoch);
  const row = (role: string, ...texts: string[]) => JSON.stringify({ type: role, sessionId: 'host', cwd,
    timestamp: new Date(epoch).toISOString(), message: { role, content: texts.map(text => ({ type: 'text', text })) } });
  writeFileSync(join(transcripts, 'host.jsonl'), [row('user', openFile, 'Archive first'), row('assistant', 'Understood')].join('\n'));
  expect(await runner.run({ apply: true }, no)).toMatchObject({ native: 1, stored: 1 });
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toContain('>Archive first<');
});

test('opt-outs, private, agent, replicated, excluded, incomplete and active turns never reach a model', async () => {
  add(1);
  for (const field of ['CLAUDE_MEM_OBSERVER_ENABLED','CLAUDE_MEM_TRANSCRIPT_SEGMENTS_ENABLED',
    'CLAUDE_MEM_TRANSCRIPT_ARCHIVE_ENABLED','CLAUDE_MEM_CONVERSATION_OBSERVER_ENABLED'] as const) {
    settings[field] = 'false';
    await expect(runner.run({ apply: true }, no)).rejects.toThrow();
    settings[field] = 'true';
  }
  settings.CLAUDE_MEM_WORKER_URL = 'https://remote.example';
  await expect(runner.run({ apply: true }, no)).rejects.toThrow();
  settings.CLAUDE_MEM_WORKER_URL = '';
  expect((await make({ active: () => true }).run({ apply: true }, no)).busy).toBe(1);
  for (const excluded of ['orchard', '/work/orchard']) {
    store.setSessionCwd(sdk, '/work/orchard');
    settings.CLAUDE_MEM_EXCLUDED_PROJECTS = excluded;
    expect((await runner.run({ apply: true }, no)).eligible).toBe(0);
  }
  settings.CLAUDE_MEM_EXCLUDED_PROJECTS = '';
  store.db.run('INSERT INTO private_prompt_turns VALUES (?,1,?)', [sdk, epoch]);
  add(2, 'no reply', '');
  store.db.run('UPDATE user_prompts SET origin_device_id=? WHERE id=?', ['remote', add(3)]);
  store.db.run("UPDATE user_prompts SET submitted_by_agent_id='task' WHERE id=?", [add(4)]);
  expect((await runner.run({ apply: true }, no)).calls).toBe(0);
  expect(prompts).toHaveLength(0);
  expect(receipts()).toHaveLength(0);
});

test('ignore malformed, deleted, edited and newly disabled turns without saving or checkpointing them', async () => {
  const id = add(1);
  reply = async () => 'nothing here';
  expect((await runner.run({ apply: true }, no)).failed).toBe(1);
  reply = async () => {
    saveTranscriptText(store.db, { sessionDbId: sdk, promptNumber: 1, role: 'assistant', text: 'different' });
    return answer;
  };
  expect((await runner.run({ apply: true }, no)).changed).toBe(1);
  reply = async () => { settings.CLAUDE_MEM_OBSERVER_ENABLED = 'false'; return answer; };
  expect((await runner.run({ apply: true }, no)).changed).toBe(1);
  settings.CLAUDE_MEM_OBSERVER_ENABLED = 'true';
  reply = async () => { store.db.run('DELETE FROM user_prompts WHERE id=?', [id]); return answer; };
  expect((await runner.run({ apply: true }, no)).changed).toBe(1);
  expect(receipts()).toEqual([]);
  expect(rows()).toEqual([]);
});

test('each window keeps its own provider and model, including an unidentified reply', async () => {
  add(1, 'ask', 'a'.repeat(8500));
  const replay = make({ configured: () => async () => {
    const text = answer.replace('Archive first', 'Fragment ' + (++paid));
    return paid === 1 ? { text, provider: 'gemini', model: 'first-model' }
      : paid === 2 ? { text, provider: 'codex', model: 'codex-default' }
      : { text: '<skip/>' };
  } });
  expect(await replay.run({ apply: true }, no)).toMatchObject({ stored: 2 });
  expect(store.db.query(`SELECT generated_by_model, json_extract(metadata, '$.cmem_provenance_v1.provider') AS provider
    FROM observations ORDER BY id`).all()).toEqual([
    { generated_by_model: 'first-model', provider: 'gemini' },
    { generated_by_model: null, provider: 'codex' },
  ]);
  expect(receipts()).toHaveLength(1);
});

test('one failed window or receipt rolls back the whole turn', async () => {
  add(1, 'ask', 'a'.repeat(8500));
  reply = async () => prompts.length === 2 ? '<observation>' : answer;
  expect((await runner.run({ apply: true }, no)).failed).toBe(1);
  expect(rows()).toEqual([]);
  expect(receipts()).toEqual([]);
  store.db.exec("CREATE TRIGGER fail_receipt BEFORE INSERT ON history_replay_receipts BEGIN SELECT RAISE(ABORT,'rollback'); END");
  await expect(runner.run({ apply: true }, no)).rejects.toThrow('rollback');
  expect(rows()).toEqual([]);
  expect(notified).toEqual([]);
  store.db.exec('DROP TRIGGER fail_receipt');
  expect((await make().run({ apply: true }, no)).stored).toBe(1);
});

test('exclusions saved as a JSON list neither stop a run nor lose their folders', async () => {
  add(1);
  // Every read parses settings.json again, so the list is a new array each time.
  const excluding = (...patterns: string[]) => make({
    settings: () => ({ ...settings, CLAUDE_MEM_EXCLUDED_PROJECTS: [...patterns] as never }),
  });
  expect((await excluding('orchard').run({ apply: true }, no)).eligible).toBe(0);
  expect(paid).toBe(0);
  expect(await excluding('meadow').run({ apply: true }, no)).toMatchObject({ calls: 1, stored: 1, stopped: false });
});

test('an optional request limit reserves complete windows; cooldown, ill health and the off switch stop before any request; no retry', async () => {
  add(1, 'long', 'z'.repeat(9000)); add(2); add(3);
  for (const options of [{ apply: false, maxPaidSends: 1 }, { apply: true, maxPaidSends: 51 },
    { apply: true, model: 'other' }, { apply: true, maxPaidSends: 0 }]) {
    await expect(runner.run(options as never, no)).rejects.toThrow();
  }
  const input = { apply: true, maxPaidSends: 1 };
  for (const state of [{ quotaCooldown: { until: Date.now() + 60000 } },
    { consecutiveFailures: 99, lastErrorAt: Date.now(), lastSuccessAt: null }]) {
    health = state;
    expect((await runner.run(input, no)).stopped).toBe(true);
  }
  health = null;
  settings.CLAUDE_MEM_OBSERVER_ENABLED = 'false';
  await expect(runner.run(input, no)).rejects.toThrow();
  settings.CLAUDE_MEM_OBSERVER_ENABLED = 'true';
  await expect(make({ configured: () => null }).run(input, no)).rejects.toThrow('Configured observer unavailable');
  expect(paid).toBe(0);
  expect(await runner.run(input, no)).toMatchObject({ calls: 1, limited: true, stored: 1 });
  expect(rows()[0]).toMatchObject({ prompt_number: 2, generated_by_model: 'configured' });
  reply = async () => { throw new Error('interrupted'); };
  await expect(runner.run(input, no)).rejects.toThrow('interrupted');
  expect(paid).toBe(2);
  expect(receipts()).toHaveLength(1);
});

test('upgrade only freezes a boundary. Session end shows the command once, and counts and sends nothing', async () => {
  add(1);
  runner.onSessionCompleted();
  runner.prepare();
  add(2, 'live turn');
  runner = make();
  runner.prepare(); // restart before first completion
  const handler = new SessionCompletionHandler({} as never, { broadcastSessionCompleted() {} } as never,
    { getSessionStore: () => store } as never, () => runner.onSessionCompleted());
  await handler.finalizeSession(sdk);
  runner.onSessionCompleted();
  await settle();
  expect(paid).toBe(0);
  expect(rows()).toEqual([]);
  expect(receipts()).toEqual([]);
  expect(notices).toEqual([TITANS_HISTORY_NOTICE]);
  expect(notices[0]).toContain('Nothing was counted or sent');
  expect(notices[0]).toContain('npx claude-mem observer backfill-titans --apply');
  expect(store.db.query('SELECT through_prompt,finished FROM titans_history').get()).toEqual({ through_prompt: 1, finished: 1 });
  const another = make();
  another.prepare();
  another.onSessionCompleted();
  await settle();
  expect(notices).toHaveLength(1);
  expect(paid).toBe(0);
  // The person running the command is what sends.
  expect(await another.run({ apply: true, maxPaidSends: 1 }, no)).toMatchObject({ calls: 1, stored: 1 });
  expect(paid).toBe(1);
});

test('loopback endpoint authorizes only JSON and streams counts, never transcript words', async () => {
  add(1, 'sensitive');
  const app = express();
  app.use(express.json());
  new ObserverCoverageRoutes({} as never, undefined, undefined, runner).setupRoutes(app);
  const server = app.listen(0, '127.0.0.1');
  try {
    if (!server.listening) await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing port');
    const request = (input: unknown, headers = {}) => fetch('http://127.0.0.1:' + address.port + '/api/observer/backfill-titans', {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(input),
    });
    expect((await request({ apply: true }, { 'X-Forwarded-For': '127.0.0.1' })).status).toBe(403);
    expect((await request({ apply: true }, { 'Sec-Fetch-Site': 'cross-site' })).status).toBe(403);
    expect((await request({ apply: true, maxPaidSends: 501 })).status).toBe(400);
    expect((await request({ apply: false, maxPaidSends: 1 })).status).toBe(400);
    expect(prompts).toEqual([]);
    const preview = await request({ apply: false });
    expect((await preview.json() as any).result.calls).toBe(0);
    const response = await request({ apply: true });
    const text = await response.text();
    expect(text).not.toContain('sensitive');
    const lines = text.trim().split('\n').map(line => JSON.parse(line));
    expect(lines[0].progress.calls).toBe(1);
    expect(lines[1].result.stored).toBe(1);
  } finally {
    server.close();
  }
});

test('automatic pass never sends, not to the configured observer and not to Ollama', async () => {
  // Any request to a local Ollama daemon would land here.
  const ollama: string[] = [];
  const daemon = createServer((req, res) => { ollama.push(req.url ?? ''); res.end('{}'); });
  daemon.listen(0, '127.0.0.1');
  await once(daemon, 'listening');
  const saved = process.env.OLLAMA_HOST;
  process.env.OLLAMA_HOST = '127.0.0.1:' + (daemon.address() as { port: number }).port;
  try {
    add(1);
    let selected = 0;
    const automatic = make({ workspaceAccount: () => 'mine', configured: () => { selected++; return null; } });
    automatic.prepare();
    automatic.onSessionCompleted();
    await settle();
    expect(notices).toEqual([TITANS_HISTORY_NOTICE]);
    expect(selected).toBe(0);
    expect(paid).toBe(0);
    expect(rows()).toEqual([]);
    expect(ollama).toEqual([]);
  } finally {
    if (saved === undefined) delete process.env.OLLAMA_HOST; else process.env.OLLAMA_HOST = saved;
    daemon.close();
  }
});

test('the automatic pass never resumes: no later session end, healthy observer or quota reset sends anything', async () => {
  add(1); add(2);
  settings.CLAUDE_MEM_CONVERSATION_OBSERVER_ENABLED = 'false';
  runner.prepare();
  runner.onSessionCompleted();
  await settle();
  expect(notices).toEqual([]);
  expect(store.db.query('SELECT finished FROM titans_history').get()).toEqual({ finished: 0 });
  settings.CLAUDE_MEM_CONVERSATION_OBSERVER_ENABLED = 'true';
  health = { quotaCooldown: { until: Date.now() - 1 } };
  const restarted = make();
  restarted.prepare();
  restarted.onSessionCompleted();
  restarted.onSessionCompleted();
  await settle(10);
  expect(notices).toEqual([TITANS_HISTORY_NOTICE]);
  expect(paid).toBe(0);
  expect(rows()).toEqual([]);
  expect(receipts()).toEqual([]);
});

test('a run someone starts leaves a busy session alone', async () => {
  add(1);
  expect(await make({ active: () => true }).run({ apply: true }, no)).toMatchObject({ busy: 1, calls: 0 });
});

// #8430: counting after the first finished session starved live capture for over 28 minutes.
test('the automatic notice reads no past turn', async () => {
  for (let n = 1; n <= 3; n++) add(n);
  runner.prepare();
  const queries: string[] = [];
  const original = store.db.query.bind(store.db);
  store.db.query = ((sql: string) => { queries.push(sql); return original(sql); }) as typeof store.db.query;
  runner.onSessionCompleted();
  await settle(10);
  expect(notices).toEqual([TITANS_HISTORY_NOTICE]);
  expect(queries).toEqual([]);
});

test('a full page of missing or private turns does not hide later history', async () => {
  for (let i = 1; i <= 129; i++) store.saveUserPrompt('host', i, '', sdk);
  add(130);
  expect(await runner.run({ apply: true }, no)).toMatchObject({ scanned: 130, eligible: 1, stored: 1 });
  expect(rows()[0]).toMatchObject({ prompt_number: 130 });
});
