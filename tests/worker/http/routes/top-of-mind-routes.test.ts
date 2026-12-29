// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import express from 'express';
import type { Server } from 'node:http';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { DataRoutes } from '../../../../src/services/worker/http/routes/DataRoutes.js';
import { TopOfMindRoutes } from '../../../../src/services/worker/http/routes/TopOfMindRoutes.js';
import { TOP_OF_MIND_PROMPT_MAX_CHARS, TOP_OF_MIND_SYSTEM_PROMPT } from '../../../../src/services/top-of-mind/ask.js';
import { markTopOfMind, readTopOfMind } from '../../../../src/services/top-of-mind/top-of-mind.js';
import { stableDocumentId } from '../../../../src/services/sync/CanonicalContent.js';
import { __resetTelemetryForTests } from '../../../../src/services/telemetry/telemetry.js';
import { postHogCaptureCalls } from '../../../preload';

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
    const tables = store.db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND (name LIKE '%work_state%' OR name = 'observations')").all() as { name: string }[];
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
    expect(TOP_OF_MIND_SYSTEM_PROMPT.startsWith("You check a list of the user's standing rules and tools")).toBe(true);
    expect(TOP_OF_MIND_SYSTEM_PROMPT).toContain('Include every item that clearly applies to this prompt, however many');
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
    // The abandoned request reports its telemetry on a later turn of the loop: let it, or the next test counts it.
    for (let turn = 0; turn < 2; turn++) await new Promise(resolve => setImmediate(resolve));
  });
});

describe('top_of_mind_asked telemetry', () => {
  const savedTelemetry = process.env.CLAUDE_MEM_TELEMETRY;
  const savedDoNotTrack = process.env.DO_NOT_TRACK;

  beforeEach(() => {
    __resetTelemetryForTests();
    process.env.CLAUDE_MEM_TELEMETRY = '1';
    delete process.env.DO_NOT_TRACK;
    postHogCaptureCalls.length = 0;
  });
  afterEach(() => {
    if (savedTelemetry === undefined) delete process.env.CLAUDE_MEM_TELEMETRY;
    else process.env.CLAUDE_MEM_TELEMETRY = savedTelemetry;
    if (savedDoNotTrack === undefined) delete process.env.DO_NOT_TRACK;
    else process.env.DO_NOT_TRACK = savedDoNotTrack;
    __resetTelemetryForTests();
  });

  const sent = () => postHogCaptureCalls.filter(call => call.event === 'top_of_mind_asked');
  const props = (index = 0) => sent()[index].properties as Record<string, unknown>;
  /** The event goes out after the reply, on the next turn of the loop. */
  async function settle(count: number): Promise<void> {
    for (let i = 0; i < 150 && sent().length < count; i++) await Bun.sleep(5);
    await Bun.sleep(10);
  }

  it('sends the wait, the outcome and the count of lines shown, and no prompt, rule, item id or project', async () => {
    const rule = markTopOfMind(store, { observation: ids[0], kind: 'rule', text: 'Never rerun paid experiments' });
    if (!rule.ok) throw new Error('mark failed');
    answer = async () => {
      await Bun.sleep(30);
      return JSON.stringify({ matches: [{ id: rule.item.itemId, fit: 90 }] });
    };
    const body = await (await post('/api/top-of-mind/ask', {
      prompt: 'rerun the corpus tests SECRET-PROMPT', project: 'secret-project', contentSessionId: 'session-secret',
      platformSource: 'claude', agentId: 'agent-secret', budgetMs: 5000,
    })).json();
    expect(body.shown).toHaveLength(1);
    await settle(1);
    expect(sent()).toHaveLength(1);
    const properties = props();
    expect(properties.outcome).toBe('answered');
    expect(properties.shown_count).toBe(1);
    expect(properties.duration_ms).toBeGreaterThanOrEqual(25);
    expect(properties.duration_ms).toBeLessThan(5000);
    expect(properties.wait_under_1s).toBe(1);
    expect(properties.wait_10s_plus).toBe(0);
    expect(properties.$process_person_profile).toBe(false);
    const encoded = JSON.stringify(sent());
    for (const text of ['SECRET-PROMPT', 'rerun the corpus', 'Never rerun', rule.item.itemId, 'secret-project', 'session-secret', 'agent-secret']) {
      expect(encoded).not.toContain(text);
    }
  });

  it('tells nothing fit, a late answer and a failed one apart', async () => {
    markTopOfMind(store, { observation: ids[0], kind: 'rule', text: 'Never rerun paid experiments' });
    answer = async () => '{"matches":[]}';
    await post('/api/top-of-mind/ask', { prompt: 'rerun the tests', budgetMs: 5000 });
    await settle(1);
    answer = () => new Promise(resolve => setTimeout(() => resolve('{"matches":[]}'), 3000));
    await post('/api/top-of-mind/ask', { prompt: 'rerun the tests', budgetMs: 800 });
    await settle(2);
    answer = async () => null;
    await post('/api/top-of-mind/ask', { prompt: 'rerun the tests', budgetMs: 5000 });
    await settle(3);
    answer = async () => 'not json';
    await post('/api/top-of-mind/ask', { prompt: 'rerun the tests', budgetMs: 5000 });
    await settle(4);
    expect(sent().map((_, i) => props(i).outcome)).toEqual(['no_match', 'timed_out', 'error', 'error']);
    expect(sent().map((_, i) => props(i).shown_count)).toEqual([0, 0, 0, 0]);
    expect(props(1).duration_ms).toBeGreaterThanOrEqual(250);
  });

  it('records a budget too small to ask as skipped_budget, with no model call', async () => {
    markTopOfMind(store, { observation: ids[0], kind: 'rule', text: 'Never rerun paid experiments' });
    await post('/api/top-of-mind/ask', { prompt: 'rerun the tests', budgetMs: 400 });
    await settle(1);
    expect(asked).toEqual([]);
    expect(sent().map((_, i) => props(i).outcome)).toEqual(['skipped_budget']);
  });

  it('records a hook that stops waiting as cancelled, once, with its wait', async () => {
    markTopOfMind(store, { observation: ids[0], kind: 'rule', text: 'Never rerun paid experiments' });
    answer = (_q, signal) => new Promise((resolve) => {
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
    await Bun.sleep(40);
    clientAbort.abort();
    await requestPromise;
    await settle(1);
    expect(sent()).toHaveLength(1);
    expect(props().outcome).toBe('cancelled');
    expect(props().shown_count).toBe(0);
    expect(props().duration_ms).toBeGreaterThanOrEqual(30);
    expect(props().duration_ms).toBeLessThan(9_000);
  });

  it('sends nothing for an empty list, an empty prompt, the setting off, or an agent\'s own top_of_mind call', async () => {
    await post('/api/top-of-mind/ask', { prompt: 'rerun the tests', budgetMs: 5000 });
    markTopOfMind(store, { observation: ids[0], kind: 'rule', text: 'Never rerun paid experiments' });
    await post('/api/top-of-mind/ask', { prompt: '   ', budgetMs: 5000 });
    await post('/api/top-of-mind/ask', { prompt: '<private>only private</private>', budgetMs: 5000 });
    // The MCP tool sends no budget: an agent asking is not a prompt's wait.
    await post('/api/top-of-mind/ask', { prompt: 'rerun the tests', format: 'text' });
    expect(asked).toHaveLength(1);
    enabled = false;
    await post('/api/top-of-mind/ask', { prompt: 'rerun the tests', budgetMs: 5000 });
    await settle(1);
    expect(sent()).toEqual([]);
  });

  it('sends nothing when telemetry is off', async () => {
    markTopOfMind(store, { observation: ids[0], kind: 'rule', text: 'Never rerun paid experiments' });
    process.env.DO_NOT_TRACK = '1';
    await post('/api/top-of-mind/ask', { prompt: 'rerun the tests', budgetMs: 5000 });
    await settle(1);
    delete process.env.DO_NOT_TRACK;
    process.env.CLAUDE_MEM_TELEMETRY = '0';
    await post('/api/top-of-mind/ask', { prompt: 'rerun the tests', budgetMs: 5000 });
    await settle(1);
    expect(asked).toHaveLength(2);
    expect(sent()).toEqual([]);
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

  it('marks a how node and lists the graph as a tree', async () => {
    const top = await post('/api/top-of-mind/mark', { kind: 'how', node: 'plan', text: 'plan', setBy: 'owner', format: 'text' });
    expect(await top.text()).toStartWith('Marked as top of mind: [how] plan (item tom_');
    const child = await post('/api/top-of-mind/mark', { kind: 'how', node: 'plan/a-fresh-idea', parent: 'plan', title: 'a fresh idea', text: '/make-plan' });
    expect(child.status).toBe(200);
    const list = await (await fetch(`${base}/api/top-of-mind`)).json();
    expect(list.howNodes.map((node: { node: string }) => node.node).sort()).toEqual(['plan', 'plan/a-fresh-idea']);
    const text = await (await fetch(`${base}/api/top-of-mind?format=text`)).text();
    expect(text).toContain('- plan (top-of-mind:plan)\n  - a fresh idea: /make-plan (top-of-mind:plan/a-fresh-idea)');
    expect((await post('/api/top-of-mind/mark', { kind: 'how', node: 'plan', parent: 'plan/a-fresh-idea', text: 'plan' })).status).toBe(400);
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
    // Only the worker's own layer 3 run writes a learned node.
    expect((await post('/api/top-of-mind/mark', { kind: 'how', node: 'learned-x-abc123', text: 'x', setBy: 'layer3' })).status).toBe(400);
    expect((await post('/api/top-of-mind/mark', { observation: ids[0], kind: 'habit', text: 'x' })).status).toBe(400);
    expect(store.db.prepare('SELECT COUNT(*) AS n FROM work_state_entries').get()).toEqual({ n: 0 });
    expect(store.db.prepare("SELECT COUNT(*) AS n FROM observations WHERE project = '__top_of_mind__'").get()).toEqual({ n: 0 });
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

  it('opens a node by its top-of-mind: link and an observation by its doc id, counting one open each', async () => {
    const node = markTopOfMind(store, { kind: 'how', node: 'publish-a-blog-post', text: 'A choice comes first' });
    if (!node.ok) throw new Error('mark failed');
    const res = await post('/api/observations/batch', { ids: ['top-of-mind:publish-a-blog-post', ids[0]] });
    expect(res.status).toBe(200);
    const rows = await res.json() as Array<{ id: number }>;
    expect(rows.map(row => row.id).sort((a, b) => a - b)).toEqual([ids[0], node.observationId!].sort((a, b) => a - b));
    for (let i = 0; i < 50 && eventsOf().length === 0; i++) await Bun.sleep(10);
    expect(eventsOf().map(e => [e.event, e.itemId])).toEqual([['open', node.item.itemId]]);

    const docId = stableDocumentId('observation', 'device-a', String(ids[1]));
    const byDocId = await (await post('/api/observations/batch', { ids: [docId] })).json() as Array<{ id: number }>;
    expect(byDocId.map(row => row.id)).toEqual([ids[1]]);
    const missing = await post('/api/observations/batch', { ids: ['top-of-mind:not-on-this-device'] });
    expect(missing.status).toBe(404);
    expect((await missing.json()).error).toContain('Not on this device: top-of-mind:not-on-this-device');
  });

  it('records nothing with countAccess: false', async () => {
    markTopOfMind(store, { observation: ids[1], kind: 'rule', text: 'A rule' });
    const res = await post('/api/observations/batch', { ids: [ids[1]], countAccess: false });
    await res.json();
    await Bun.sleep(30);
    expect(eventsOf()).toEqual([]);
  });
});
