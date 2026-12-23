// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import express from 'express';
import type { Server } from 'node:http';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { DataRoutes } from '../../../../src/services/worker/http/routes/DataRoutes.js';
import { TopOfMindRoutes } from '../../../../src/services/worker/http/routes/TopOfMindRoutes.js';
import { TOP_OF_MIND_PROMPT_MAX_CHARS, TOP_OF_MIND_SYSTEM_PROMPT } from '../../../../src/services/top-of-mind/ask.js';
import { markTopOfMind, readTopOfMind } from '../../../../src/services/top-of-mind/top-of-mind.js';

let store: SessionStore;
let ids: number[];
let server: Server;
let base: string;
let asked: string[];
let sources: unknown[];
let signals: Array<AbortSignal | undefined>;
let answer: (question: string, signal?: AbortSignal) => Promise<string | null>;
let enabled: boolean;
let notified: number;

async function listen(app: express.Application): Promise<void> {
  server = await new Promise<Server>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const address = server.address();
  base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
}

beforeEach(async () => {
  store = new SessionStore(':memory:', { syncOpsEnabled: false });
  store.setLocalSyncDeviceId('device-a');
  const session = store.createSDKSession('content-1', 'proj', 'ask', undefined, 'claude');
  store.ensureMemorySessionIdRegistered(session, 'memory-1');
  ids = [1, 2, 3].map(n => store.storeObservation('memory-1', 'proj', {
    type: 'discovery', title: `Note ${n}`, subtitle: null, narrative: `Finding ${n}`,
    facts: [], concepts: [], files_read: [], files_modified: [],
  }, 1, 0, Date.parse('2026-12-01T00:00:00Z') + n).id);
  asked = [];
  sources = [];
  signals = [];
  enabled = true;
  notified = 0;
  answer = async () => '{"matches":[]}';
  const dbManager = { getSessionStore: () => store, getCloudSync: () => ({ notify: () => { notified++; } }) };
  const app = express();
  app.use(express.json());
  new TopOfMindRoutes(
    dbManager,
    async (question, _budgetMs, source, signal) => {
      asked.push(question);
      sources.push(source);
      signals.push(signal);
      return answer(question, signal);
    },
    () => enabled,
  ).setupRoutes(app);
  new DataRoutes({} as any, dbManager as any, {} as any, {} as any, {} as any, Date.now()).setupRoutes(app);
  await listen(app);
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
  store.close();
});

const post = (path: string, body: unknown) => fetch(`${base}${path}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

describe('POST /api/top-of-mind/ask', () => {
  it('asks no model when top of mind is empty', async () => {
    const res = await post('/api/top-of-mind/ask', { prompt: 'make a video for the release', budgetMs: 5000 });
    expect(await res.json()).toEqual({ context: '', asked: false, checked: true, shown: [] });
    expect(asked).toEqual([]);
    const text = await post('/api/top-of-mind/ask', { prompt: 'make a video', format: 'text' });
    expect(await text.text()).toBe('Nothing in top of mind fits this prompt.');
    expect(asked).toEqual([]);
  });

  it('asks no model for an empty prompt, or when the setting is off', async () => {
    markTopOfMind(store, { observation: ids[0], kind: 'rule', text: 'Never rerun paid experiments' });
    await post('/api/top-of-mind/ask', { prompt: '   ' });
    enabled = false;
    await post('/api/top-of-mind/ask', { prompt: 'rerun the corpus tests' });
    expect(asked).toEqual([]);
  });

  it('says it did not check, instead of that nothing fits, when it is off or the model gives no answer', async () => {
    markTopOfMind(store, { observation: ids[0], kind: 'rule', text: 'Never rerun paid experiments' });
    const text = async () => (await post('/api/top-of-mind/ask', { prompt: 'rerun the corpus tests', format: 'text' })).text();
    expect(await text()).toBe('Nothing in top of mind fits this prompt.');
    answer = async () => null;
    expect(await text()).toStartWith('Top of mind was not checked');
    answer = async () => { throw new Error('HTTP 402'); };
    expect(await text()).toStartWith('Top of mind was not checked');
    answer = async () => 'Sorry, I cannot help with that.';
    expect(await text()).toStartWith('Top of mind was not checked');
    enabled = false;
    expect(await text()).toStartWith('Top of mind was not checked');
  });

  it('keeps private text out of the question and out of a saved mark', async () => {
    const marked = await post('/api/top-of-mind/mark', {
      observation: ids[0], kind: 'tool', text: 'Deploys <private>ACME-HIDDEN</private>go here', skill: 'deploy <private>ACME-HIDDEN</private>skill',
    });
    expect(marked.status).toBe(200);
    const tables = store.db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE '%work_state%'").all() as { name: string }[];
    const saved = JSON.stringify(tables.map(({ name }) => store.db.query(`SELECT * FROM "${name}"`).all()));
    expect(saved).toContain('Deploys');
    expect(saved).not.toContain('ACME-HIDDEN');
    await post('/api/top-of-mind/ask', { prompt: 'deploy it <private>ACME-HIDDEN</private>now' });
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('deploy it');
    expect(asked[0]).not.toContain('ACME-HIDDEN');
    await post('/api/top-of-mind/ask', { prompt: '<private>ACME-HIDDEN</private>' });
    expect(asked).toHaveLength(1);
  });

  it('keeps an emoji whole where a long prompt is cut', async () => {
    markTopOfMind(store, { observation: ids[0], kind: 'rule', text: 'Never rerun paid experiments' });
    const kept = 'a'.repeat(TOP_OF_MIND_PROMPT_MAX_CHARS - 1);
    await post('/api/top-of-mind/ask', { prompt: `${kept}🚀 ship it` });
    expect(asked).toHaveLength(1);
    expect(asked[0]).toStartWith(`Prompt:\n${kept}\n\nTop of mind:\n`);
  });

  it('asks as the session: its host and its own Claude account', async () => {
    markTopOfMind(store, { observation: ids[0], kind: 'rule', text: 'Never rerun paid experiments' });
    await post('/api/top-of-mind/ask', { prompt: 'rerun', platformSource: 'codex', observerClaudeConfigDir: null });
    await post('/api/top-of-mind/ask', { prompt: 'rerun' });
    expect(sources).toEqual([{ platformSource: 'codex', observerClaudeConfigDir: null }, {}]);
  });

  it('shows the matches that fit, in the contract lines, and records one shown event per line', async () => {
    const rule = markTopOfMind(store, { observation: ids[0], kind: 'rule', text: 'Never rerun paid experiments' });
    const tool = markTopOfMind(store, { observation: ids[1], kind: 'tool', text: 'Release videos: the OpenRouter video script', skill: 'make-a-video' });
    if (!rule.ok || !tool.ok) throw new Error('mark failed');
    answer = async () => JSON.stringify({ matches: [
      { id: rule.item.itemId, fit: 61 }, { id: tool.item.itemId, fit: 88 }, { id: 'tom_unknown', fit: 99 },
    ] });
    const res = await post('/api/top-of-mind/ask', {
      prompt: 'make a video for the 17.13 release', project: 'proj', contentSessionId: 's-1', platformSource: 'claude', agentId: 'a-1', budgetMs: 5000,
    });
    const body = await res.json();
    expect(body.context).toBe([
      'Top of mind for this prompt:',
      '- Tool (88% fit): Release videos: the OpenRouter video script Steps: make-a-video',
      '- Rule: Never rerun paid experiments',
    ].join('\n'));
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('Prompt:\nmake a video for the 17.13 release\n\nTop of mind:\n- tom_');
    expect(asked[0]).toContain(`- ${tool.item.itemId} [tool] Release videos: the OpenRouter video script`);
    const { events } = readTopOfMind(store.db, 'device-a');
    expect(events.map(e => [e.event, e.itemId, e.position, e.contentSessionId, e.sourceProject, e.platformSource, e.agentId])).toEqual([
      ['shown', tool.item.itemId, 0, 's-1', 'proj', 'claude', 'a-1'],
      ['shown', rule.item.itemId, 1, 's-1', 'proj', 'claude', 'a-1'],
    ]);
    expect(new Set(events.map(e => e.readId)).size).toBe(1);
    expect(notified).toBeGreaterThan(0);
    expect(TOP_OF_MIND_SYSTEM_PROMPT.startsWith("You check a short list of the user's standing rules and tools")).toBe(true);
  });

  it('shows nothing when the answer is late, broken, or below the fit line', async () => {
    markTopOfMind(store, { observation: ids[0], kind: 'rule', text: 'Never rerun paid experiments' });
    answer = () => new Promise(resolve => setTimeout(() => resolve('{"matches":[]}'), 3000));
    const started = Date.now();
    const late = await (await post('/api/top-of-mind/ask', { prompt: 'rerun the tests', budgetMs: 800 })).json();
    expect(late.context).toBe('');
    expect(Date.now() - started).toBeLessThan(2500);
    answer = async () => 'not json';
    expect((await (await post('/api/top-of-mind/ask', { prompt: 'rerun the tests' })).json()).context).toBe('');
    answer = async () => { throw new Error('HTTP 429'); };
    expect((await (await post('/api/top-of-mind/ask', { prompt: 'rerun the tests' })).json()).context).toBe('');
    expect(readTopOfMind(store.db, 'device-a').events).toEqual([]);
  });

  it('skips the model when the reply margin leaves no budget', async () => {
    markTopOfMind(store, { observation: ids[0], kind: 'rule', text: 'Never rerun paid experiments' });
    const res = await post('/api/top-of-mind/ask', { prompt: 'rerun the tests', budgetMs: 400 });
    expect(await res.json()).toEqual({ context: '', asked: false, checked: false, shown: [] });
    expect(asked).toEqual([]);
  });

  it('aborts in-flight work on deadline expiry and swallows late rejections without unhandledRejection', async () => {
    markTopOfMind(store, { observation: ids[0], kind: 'rule', text: 'Never rerun paid experiments' });
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
    process.on('unhandledRejection', onUnhandled);
    try {
      answer = () => new Promise((_, reject) => setTimeout(() => reject(new Error('late timeout rejection')), 150));
      const res = await post('/api/top-of-mind/ask', { prompt: 'rerun the tests', budgetMs: 550 });
      expect(await res.json()).toEqual({ context: '', asked: true, checked: false, shown: [] });
      expect(signals[0]?.aborted).toBe(true);
      await Bun.sleep(220);
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('aborts in-flight work when the HTTP client disconnects before the budget runs out', async () => {
    markTopOfMind(store, { observation: ids[0], kind: 'rule', text: 'Never rerun paid experiments' });
    let release!: () => void;
    answer = (_q, signal) => new Promise((resolve) => {
      release = () => resolve('{"matches":[]}');
      signal?.addEventListener('abort', () => resolve(null), { once: true });
    });
    const clientAbort = new AbortController();
    const requestPromise = fetch(`${base}/api/top-of-mind/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'rerun the tests', budgetMs: 10_000 }),
      signal: clientAbort.signal,
    }).catch(() => null);
    for (let i = 0; i < 50 && signals.length === 0; i++) await Bun.sleep(10);
    expect(signals).toHaveLength(1);
    expect(signals[0]?.aborted).toBe(false);

    clientAbort.abort();
    await requestPromise;
    for (let i = 0; i < 50 && !signals[0]?.aborted; i++) await Bun.sleep(10);
    expect(signals[0]?.aborted).toBe(true);
    release();
  });
});

describe('POST /api/top-of-mind/mark and GET /api/top-of-mind', () => {
  it('marks by local id, then counts a second mark as a repeat, and lists top of mind ranked', async () => {
    const first = await post('/api/top-of-mind/mark', { observation: ids[0], kind: 'tool', text: 'Images: use the saved image credentials', skill: 'make-an-image', setBy: 'owner' });
    expect(first.status).toBe(200);
    expect((await first.json()).created).toBe(true);
    const again = await post('/api/top-of-mind/mark', { observation: String(ids[0]), kind: 'tool', text: 'Images: use the saved image credentials', format: 'text' });
    expect(await again.text()).toStartWith('Recorded a repeat of: [tool] Images: use the saved image credentials');
    const list = await (await fetch(`${base}/api/top-of-mind`)).json();
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ kind: 'tool', skill: 'make-an-image', status: 'on' });
    expect(list.items[0].score).toBeGreaterThan(0);
    const text = await (await fetch(`${base}/api/top-of-mind?format=text`)).text();
    expect(text).toStartWith('Top of mind, highest first:\n1. [tool] Images: use the saved image credentials');
  });

  it('says an item turned back on is back, not a repeat', async () => {
    await post('/api/top-of-mind/mark', { observation: ids[0], kind: 'rule', text: 'A rule' });
    await post('/api/top-of-mind/mark', { observation: ids[0], kind: 'rule', text: 'A rule', status: 'off', format: 'text' });
    const back = await post('/api/top-of-mind/mark', { observation: ids[0], kind: 'rule', text: 'A rule', format: 'text' });
    expect(await back.text()).toStartWith('Back in top of mind: [rule] A rule');
    expect(readTopOfMind(store.db, 'device-a').events).toEqual([]);
  });

  it('refuses a bad mark without writing', async () => {
    expect((await post('/api/top-of-mind/mark', { observation: 999_999, kind: 'rule', text: 'x' })).status).toBe(400);
    expect((await post('/api/top-of-mind/mark', { observation: ids[0], kind: 'habit', text: 'x' })).status).toBe(400);
    expect(store.db.prepare('SELECT COUNT(*) AS n FROM work_state_entries').get()).toEqual({ n: 0 });
  });
});

describe('opens of marked observations (POST /api/observations/batch)', () => {
  const eventsOf = () => readTopOfMind(store.db, 'device-a').events;

  it('records an open event only for an opened observation that is a marked item with status on', async () => {
    const marked = markTopOfMind(store, { observation: ids[1], kind: 'rule', text: 'Ship it means babysit then version-bump' });
    markTopOfMind(store, { observation: ids[2], kind: 'rule', text: 'Turned off' });
    markTopOfMind(store, { observation: ids[2], kind: 'rule', text: 'Turned off', status: 'off' });
    const res = await post('/api/observations/batch', { ids: [ids[0], ids[1], ids[2]], projects: ['proj'], contentSessionId: 's-9', agentId: 'agent-2' });
    expect(res.status).toBe(200);
    await res.json();
    for (let i = 0; i < 50 && eventsOf().length === 0; i++) await Bun.sleep(10);
    const events = eventsOf();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ event: 'open', itemId: marked.ok ? marked.item.itemId : '', contentSessionId: 's-9', agentId: 'agent-2', sourceProject: 'proj' });
    const readIds = (store.db.prepare('SELECT DISTINCT read_id FROM observation_opens').all() as Array<{ read_id: string }>).map(row => row.read_id);
    expect(readIds).toEqual([events[0].readId!]);
  });

  it('records nothing with countAccess: false', async () => {
    markTopOfMind(store, { observation: ids[1], kind: 'rule', text: 'A rule' });
    const res = await post('/api/observations/batch', { ids: [ids[1]], countAccess: false });
    await res.json();
    await Bun.sleep(30);
    expect(eventsOf()).toEqual([]);
  });
});
