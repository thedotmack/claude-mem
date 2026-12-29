// SPDX-License-Identifier: Apache-2.0
// Layer 3 end to end, with every model stubbed and a real SQLite store:
// a prompt misses a job → the Stop archives the turn → layer 3 hands the work to
// the memory observer through the observer's own ingest and queue
// (ingestObservation → queueObservation) → the observer writes its observation →
// that observation becomes a learned how node → the corpus holds it → the next
// prompt for that job gets a note naming it, like any how node → opening its
// link returns the observer's words. "ok thanks" writes no miss and starts
// nothing. An agent's own top_of_mind call, and an agent's memory search that
// found nothing, are filed under the turn in progress in its project and
// re-observed after that turn's Stop; with no such turn they are only counted.
import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import express from 'express';
import type { Server } from 'node:http';
import { Database } from 'bun:sqlite';
import { SettingsDefaultsManager, type SettingsDefaults } from '../../../../src/shared/SettingsDefaultsManager.js';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { saveTranscriptText } from '../../../../src/services/sqlite/transcript-segments.js';
import { readArchivedTurn } from '../../../../src/services/sqlite/transcript-archive.js';
import { DataRoutes } from '../../../../src/services/worker/http/routes/DataRoutes.js';
import { TopOfMindRoutes } from '../../../../src/services/worker/http/routes/TopOfMindRoutes.js';
import { ingestSummarize, reobserveThroughObserver, setIngestContext } from '../../../../src/services/worker/http/shared.js';
import { resetConversationObservationState } from '../../../../src/services/worker/conversation-observation.js';
import { TOP_OF_MIND_REOBSERVE_TOOL, TopOfMindLayer3Service } from '../../../../src/services/top-of-mind/layer3.js';
import { TOP_OF_MIND_REOBSERVE_BACKUP } from '../../../../src/shared/top-of-mind-reobserve.js';
import { learnedNodeKey } from '../../../../src/services/top-of-mind/layer3-store.js';
import {
  TOP_OF_MIND_PROJECT, markTopOfMind, readTopOfMindItems, topOfMindHowItemId,
} from '../../../../src/services/top-of-mind/top-of-mind.js';
import { emptyCorpusState, renderCorpusPrefix, syncCorpusEntries } from '../../../../src/services/top-of-mind/corpus.js';
import { nativeContentSpec } from '../../../../src/services/sync/CloudSync.js';
import { HUB_HOLDS_BACK_TOP_OF_MIND_OBSERVATIONS_KEY } from '../../../../src/services/sync/sync-capabilities.js';
import { logger } from '../../../../src/utils/logger.js';
import { ModeManager } from '../../../../src/services/domain/ModeManager.js';

const CONTENT = 'content-e2e';
const JOB = 'rotate the signing key';
let store: SessionStore;
let sessionDbId: number;
let server: Server;
let base: string;
let settings: SettingsDefaults;
let answers: string[];
let layer3: TopOfMindLayer3Service;
let routes: TopOfMindRoutes;
/** What reached the observer's queue (SessionManager.queueObservation), as the observer's generator would claim it. */
let queued: Array<{ sessionDbId: number; data: { tool_name: string; tool_input: string; tool_response: string; prompt_number: number; toolUseId?: string } }>;
const observed = () => queued.filter(entry => entry.data.tool_name === TOP_OF_MIND_REOBSERVE_TOOL).length;
let spies: Array<ReturnType<typeof spyOn>> = [];

const post = (path: string, body: unknown) => fetch(`${base}${path}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

beforeEach(async () => {
  resetConversationObservationState();
  ModeManager.getInstance().loadMode('code');
  settings = { ...SettingsDefaultsManager.getAllDefaults(), CLAUDE_MEM_CONVERSATION_OBSERVER_ENABLED: 'false', CLAUDE_MEM_MEDIA_CAPTURE_ENABLED: 'false' };
  spies = [
    spyOn(SettingsDefaultsManager, 'loadFromFile').mockImplementation(() => settings),
    spyOn(logger, 'debug').mockImplementation(() => {}),
    spyOn(logger, 'info').mockImplementation(() => {}),
  ];
  store = new SessionStore(new Database(':memory:'));
  store.setLocalSyncDeviceId('device-a');
  sessionDbId = store.createSDKSession(CONTENT, 'proj', JOB, undefined, 'claude');
  store.updateMemorySessionId(sessionDbId, 'mem-e2e');
  // Something is in top of mind, so every prompt is asked.
  markTopOfMind(store, { kind: 'how', node: 'plan', text: 'plan a feature', setBy: 'owner' });
  answers = [];
  queued = [];
  const dbManager = { getSessionStore: () => store, getCloudSync: () => null };
  const app = express();
  app.use(express.json());
  routes = new TopOfMindRoutes(dbManager, async () => answers.shift() ?? '{"matches":[],"miss":""}', () => true, null);
  routes.setupRoutes(app);
  new DataRoutes({} as any, dbManager as any, {} as any, {} as any, {} as any, Date.now()).setupRoutes(app);
  server = await new Promise<Server>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const address = server.address();
  base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;

  layer3 = new TopOfMindLayer3Service({
    store: () => store, settings: () => settings,
    // The worker's own wiring: the observer's ingest and queue, nothing else.
    reobserve: reobserveThroughObserver,
    hasActiveOrPendingWork: () => false, isShuttingDown: () => false,
    // A long wait: the test reads the observer's answer itself, with checkAnswersNow.
    capture: () => {}, delayMs: 60_000,
  });
  routes.setAgentMissListener(missTurn => layer3.onAgentMiss(missTurn));
  setIngestContext({
    sessionManager: {
      queueSummarize: mock(() => 1), getSession: () => undefined, getConversationObserver: () => null,
      queueObservation: (sessionDbId: number, data: (typeof queued)[number]['data']) => { queued.push({ sessionDbId, data }); return queued.length; },
    } as any,
    dbManager: { getSessionStore: () => store } as any,
    eventBroadcaster: { broadcastSummarizeQueued: mock(() => {}), broadcastObservationQueued: mock(() => {}) } as any,
    ensureGeneratorRunning: mock(async () => {}),
    onTurnArchived: turn => layer3.onTurnArchived(turn),
  });
});

afterEach(async () => {
  layer3.stop();
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
  spies.forEach(spy => spy.mockRestore());
  store.close();
});

/** One turn: the hook's ask, the tools, then the Stop with the native transcript. */
async function turn(promptNumber: number, prompt: string, answer: string, toolInput?: string): Promise<unknown> {
  store.saveUserPrompt(CONTENT, promptNumber, prompt, sessionDbId);
  saveTranscriptText(store.db, { sessionDbId, promptNumber, role: 'user', text: prompt });
  answers.push(answer);
  const asked = await (await post('/api/top-of-mind/ask', {
    prompt, contentSessionId: CONTENT, promptNumber, project: 'proj', platformSource: 'claude', budgetMs: 5_000,
  })).json();
  const reply = 'Done.';
  await ingestSummarize({
    contentSessionId: CONTENT, platformSource: 'claude', lastAssistantMessage: reply,
    transcriptTurn: toolInput ? { partial: false, events: [
      { role: 'user', text: prompt },
      { role: 'tool_use', toolName: 'Bash', toolUseId: `t${promptNumber}`, text: toolInput },
      { role: 'tool_result', toolName: 'Bash', toolUseId: `t${promptNumber}`, text: 'rotated: key k2 is live' },
      { role: 'assistant', text: reply },
    ] } : undefined,
  } as any);
  return asked;
}

/**
 * The observer's generator, stubbed at its model call only: it claims the queued
 * re-observation and stores what it observed the way ResponseProcessor does
 * (observation rows, the tool-use link, the committed tool use).
 */
function observerProcessesQueue(): void {
  for (const { data } of queued.filter(entry => entry.data.tool_name === TOP_OF_MIND_REOBSERVE_TOOL)) {
    const id = store.storeObservation('mem-e2e', 'proj', {
      type: 'discovery', title: 'How the signing key is rotated', subtitle: null,
      narrative: 'Ran scripts/rotate-key.sh --env prod, then restarted the gateway; key k2 went live.',
      facts: ['Rotate with scripts/rotate-key.sh --env prod', 'Restart the gateway after'], concepts: [], files_read: [], files_modified: [],
    }, data.prompt_number, 0, Date.now()).id;
    store.linkToolUsesToObservation({ contentSessionId: CONTENT, platformSource: 'claude', toolUseIds: [data.toolUseId!], observationId: id, memorySessionId: 'mem-e2e' });
    store.markCommittedToolUses({ platformSource: 'claude', contentSessionId: CONTENT, toolUseIds: [data.toolUseId!] });
  }
}

describe('layer 3, end to end', () => {
  it('misses, hands the turn to the observer\'s queue, and the next prompt for the job answers from the observer\'s observation', async () => {
    // 1. The prompt asks for a job no how node covers: a miss, nothing shown.
    const first = await turn(1, 'Rotate the signing key for prod', `{"matches":[],"miss":"${JOB}"}`, 'scripts/rotate-key.sh --env prod && restart gateway');
    expect(first).toMatchObject({ context: '', asked: true, checked: true });
    expect(layer3.pendingCount()).toBe(1);
    await layer3.runNow();
    // The re-observation went through the observer's own ingest into its queue: one tool event, filed under the missed turn.
    expect(observed()).toBe(1);
    const [handOver] = queued;
    expect(handOver).toMatchObject({ sessionDbId, data: { tool_name: TOP_OF_MIND_REOBSERVE_TOOL, prompt_number: 1 } });
    // On its own: Bun's toMatchObject writes an asymmetric matcher into the object it checks.
    expect(handOver.data.toolUseId).toMatch(/^top-of-mind-layer3:/);
    expect(handOver.data.tool_response).toContain('scripts/rotate-key.sh --env prod');
    expect(handOver.data.tool_response).not.toContain('Rotate the signing key for prod');
    // Its page is not copied into the tool_uses backup, and it is not archived as past work.
    expect(store.db.prepare('SELECT tool_response FROM tool_uses WHERE tool_use_id = ?').get(handOver.data.toolUseId!)).toEqual({ tool_response: TOP_OF_MIND_REOBSERVE_BACKUP });
    const archived = readArchivedTurn(store.db, { projects: ['proj'], sessionDbId, promptNumber: 1, limit: 50 }).events;
    expect(archived.length).toBeGreaterThan(0);
    expect(archived.some(event => event.toolName === TOP_OF_MIND_REOBSERVE_TOOL)).toBe(false);
    // No node until the observer has written its observation; then it is learned.
    const node = learnedNodeKey(JOB);
    expect(readTopOfMindItems(store.db, 'device-a').some(item => item.node === node)).toBe(false);
    observerProcessesQueue();
    layer3.checkAnswersNow();
    const learned = readTopOfMindItems(store.db, 'device-a').find(item => item.node === node)!;
    expect(learned).toMatchObject({ kind: 'how', setBy: 'layer3', status: 'on', narrative: expect.stringContaining('- Rotate with scripts/rotate-key.sh --env prod\n- Restart the gateway after') });

    // 2. The corpus the next question is asked against ends with the learned node, with no label of its own.
    const state = emptyCorpusState();
    syncCorpusEntries(store.db, state, 'device-a');
    const last = state.entries.at(-1)!;
    expect(last.itemId).toBe(topOfMindHowItemId(node));
    expect(renderCorpusPrefix(state)).toContain('Ran scripts/rotate-key.sh --env prod, then restarted the gateway');
    expect(renderCorpusPrefix(state)).not.toContain('not confirmed');

    // 3. The next prompt for the job: the model matches the learned node; the note names it like any how node.
    const second = await turn(2, 'Rotate the signing key again', `{"matches":[{"id":"${learned.itemId}","fit":90}],"miss":""}`) as { context: string };
    expect(second.context).toContain(`How to ${JOB}`);
    expect(second.context).not.toContain('not confirmed');
    expect(second.context).toContain(`Open: top-of-mind:${node}`);
    // A matched how node is no miss: nothing new for layer 3.
    await layer3.runNow();
    expect(observed()).toBe(1);

    // 4. Opening the note's link returns the learned steps.
    const opened = await (await post('/api/observations/batch', { ids: [`top-of-mind:${node}`], countAccess: false })).json() as Array<{ narrative: string }>;
    expect(opened).toHaveLength(1);
    expect(opened[0].narrative).toContain('Ran scripts/rotate-key.sh --env prod, then restarted the gateway');

    // 5. The owner marks it again: a repeat, and the steps stay.
    markTopOfMind(store, { kind: 'how', node, text: JOB, setBy: 'owner' });
    const repeated = readTopOfMindItems(store.db, 'device-a').find(item => item.node === node)!;
    expect(repeated).toMatchObject({ setBy: 'owner', narrative: expect.stringContaining('Rotate with scripts/rotate-key.sh') });
  });

  it('files a hand-over under the missed turn by number: a later prompt, even one dated earlier, never takes it', async () => {
    const now = Date.now();
    store.saveUserPrompt(CONTENT, 1, 'Rotate the signing key for prod', sessionDbId);
    store.saveUserPrompt(CONTENT, 2, 'now something else', sessionDbId);
    // Prompt 2 began before prompt 1's Stop arrived, and carries an earlier producer time than prompt 1.
    store.db.prepare('UPDATE user_prompts SET created_at_epoch = ? WHERE content_session_id = ? AND prompt_number = ?').run(now - 10_000, CONTENT, 1);
    store.db.prepare('UPDATE user_prompts SET created_at_epoch = ? WHERE content_session_id = ? AND prompt_number = ?').run(now - 60_000, CONTENT, 2);
    const handOver = (promptNumber: number, toolUseId: string) => reobserveThroughObserver({
      contentSessionId: CONTENT, platformSource: 'claude', promptNumber, cwd: null, toolName: TOP_OF_MIND_REOBSERVE_TOOL, toolUseId,
      toolInput: { job: JOB, note: 'n' }, toolResponse: { events: [{ eventId: 1, promptNumber, role: 'assistant', text: 'Ran scripts/rotate-key.sh' }] },
    });
    expect(await handOver(1, 'top-of-mind-layer3:k:late')).toEqual({ queued: true });
    expect(queued.map(entry => entry.data.prompt_number)).toEqual([1]);
    // A turn with no stored prompt (fully private, or never seen) is not handed over.
    expect(await handOver(5, 'top-of-mind-layer3:k:gone')).toEqual({ queued: false, reason: 'private' });
    expect(queued).toHaveLength(1);
  });

  it('starts nothing for "ok thanks": no miss, no run, no records', async () => {
    const thanks = await turn(1, 'ok thanks', '{"matches":[],"miss":""}');
    expect(thanks).toMatchObject({ context: '', asked: true, checked: true });
    await layer3.runNow();
    expect(observed()).toBe(0);
    const rows = store.db.prepare(`SELECT COUNT(*) AS n FROM observations WHERE project = ? AND json_extract(metadata, '$.cmem_tom_v1.event') IN ('miss', 'layer3')`)
      .get(TOP_OF_MIND_PROJECT) as { n: number };
    expect(rows.n).toBe(0);
  });

  it('re-observes a miss from an agent\'s own top_of_mind call after the turn it ran in', async () => {
    // The turn in progress: its prompt is recorded, its Stop has not come yet.
    store.saveUserPrompt(CONTENT, 1, 'Ship the release', sessionDbId);
    answers.push(`{"matches":[],"miss":"${JOB}"}`);
    const res = await post('/api/top-of-mind/ask', { prompt: 'rotate the signing key', project: 'proj', format: 'text' });
    expect(res.status).toBe(200);
    await res.text();
    const miss = store.db.prepare(`SELECT json_extract(metadata, '$.cmem_tom_v1.prompt_number') AS prompt_number,
      json_extract(metadata, '$.cmem_tom_v1.content_session_id') AS session FROM observations WHERE json_extract(metadata, '$.cmem_tom_v1.event') = 'miss'`).all();
    expect(miss).toEqual([{ prompt_number: 1, session: CONTENT }]);
    // The turn's Stop: its work is archived and layer 3 hands it to the observer.
    await ingestSummarize({
      contentSessionId: CONTENT, platformSource: 'claude', lastAssistantMessage: 'Done.',
      transcriptTurn: { partial: false, events: [
        { role: 'user', text: 'Ship the release' },
        { role: 'tool_use', toolName: 'Bash', toolUseId: 'a1', text: 'scripts/rotate-key.sh --env prod' },
        { role: 'tool_result', toolName: 'Bash', toolUseId: 'a1', text: 'rotated: key k2 is live' },
        { role: 'assistant', text: 'Done.' },
      ] },
    } as any);
    await layer3.runNow();
    expect(observed()).toBe(1);
    expect(queued[0].data.prompt_number).toBe(1);
  });

  it('re-observes an agent\'s memory search that found nothing, under the turn it ran in, and never stores the user\'s prompt', async () => {
    store.saveUserPrompt(CONTENT, 1, 'Ship the release', sessionDbId);
    routes.recordAgentMiss('rotate the signing key <private>key k9</private>', 'proj');
    const rows = store.db.prepare(`SELECT json_extract(metadata, '$.cmem_tom_v1.prompt_number') AS prompt_number,
      json_extract(metadata, '$.cmem_tom_v1.job') AS job FROM observations WHERE json_extract(metadata, '$.cmem_tom_v1.event') = 'miss'`).all() as Array<{ prompt_number: number; job: string }>;
    expect(rows).toEqual([{ prompt_number: 1, job: JOB }]);
    await ingestSummarize({
      contentSessionId: CONTENT, platformSource: 'claude', lastAssistantMessage: 'Done.',
      transcriptTurn: { partial: false, events: [
        { role: 'tool_use', toolName: 'Bash', toolUseId: 'a1', text: 'scripts/rotate-key.sh --env prod' },
        { role: 'assistant', text: 'Done.' },
      ] },
    } as any);
    await layer3.runNow();
    expect(observed()).toBe(1);
  });

  it('re-observes an agent\'s miss that comes after its turn\'s Stop was already looked at', async () => {
    store.saveUserPrompt(CONTENT, 1, 'Ship the release', sessionDbId);
    await ingestSummarize({
      contentSessionId: CONTENT, platformSource: 'claude', lastAssistantMessage: 'Done.',
      transcriptTurn: { partial: false, events: [
        { role: 'tool_use', toolName: 'Bash', toolUseId: 'a1', text: 'scripts/rotate-key.sh --env prod' },
        { role: 'assistant', text: 'Done.' },
      ] },
    } as any);
    // The Stop's look: no miss yet, nothing handed over.
    await layer3.runNow();
    expect(observed()).toBe(0);
    // Another client in the project searches memory while the session sits idle.
    routes.recordAgentMiss(JOB, 'proj');
    await layer3.runNow();
    expect(observed()).toBe(1);
    expect(queued[0].data.prompt_number).toBe(1);
  });

  it('keeps a hook ask\'s own session when it has no prompt number, and only counts it', async () => {
    const other = store.createSDKSession('content-other', 'proj', 'other', undefined, 'claude');
    store.saveUserPrompt('content-other', 1, 'A later prompt elsewhere', other);
    answers.push(`{"matches":[],"miss":"${JOB}"}`);
    const res = await post('/api/top-of-mind/ask', { prompt: 'rotate the signing key', contentSessionId: CONTENT, project: 'proj', platformSource: 'claude', budgetMs: 5_000 });
    expect(res.status).toBe(200);
    await res.text();
    const miss = store.db.prepare(`SELECT json_extract(metadata, '$.cmem_tom_v1.prompt_number') AS prompt_number,
      json_extract(metadata, '$.cmem_tom_v1.content_session_id') AS session FROM observations WHERE json_extract(metadata, '$.cmem_tom_v1.event') = 'miss'`).all();
    expect(miss).toEqual([{ prompt_number: null, session: CONTENT }]);
  });

  it('stores nothing for an agent\'s miss in a turn whose whole prompt was private, even when another session has a public prompt', async () => {
    const other = store.createSDKSession('content-other', 'proj', 'other', undefined, 'claude');
    store.saveUserPrompt('content-other', 1, 'An earlier public prompt', other);
    store.db.prepare('UPDATE user_prompts SET created_at_epoch = ? WHERE session_db_id = ?').run(Date.now() - 60_000, other);
    // The turn in progress is this session's private one, begun after the other session's prompt.
    expect(store.savePrivatePromptTurn(CONTENT, sessionDbId, Date.now())).toBe(1);
    routes.recordAgentMiss(JOB, 'proj');
    answers.push(`{"matches":[],"miss":"${JOB}"}`);
    const res = await post('/api/top-of-mind/ask', { prompt: 'rotate the signing key', project: 'proj', format: 'text' });
    expect(res.status).toBe(200);
    await res.text();
    const rows = store.db.prepare(`SELECT COUNT(*) AS n FROM observations WHERE json_extract(metadata, '$.cmem_tom_v1.event') = 'miss'`).get() as { n: number };
    expect(rows.n).toBe(0);
  });

  it('records an agent\'s miss with no turn when no session in its project has a prompt, and hands nothing over', async () => {
    answers.push(`{"matches":[],"miss":"${JOB}"}`);
    const res = await post('/api/top-of-mind/ask', { prompt: 'rotate the signing key', project: 'other-project', format: 'text' });
    expect(res.status).toBe(200);
    await res.text();
    await layer3.runNow();
    expect(observed()).toBe(0);
    const miss = store.db.prepare(`SELECT json_extract(metadata, '$.cmem_tom_v1.prompt_number') AS prompt_number,
      json_extract(metadata, '$.cmem_tom_v1.content_session_id') AS session FROM observations WHERE json_extract(metadata, '$.cmem_tom_v1.event') = 'miss'`).all();
    expect(miss).toEqual([{ prompt_number: null, session: null }]);
  });

  it('puts the learned node and its run record in the upload readers without any owner step', async () => {
    await turn(1, 'Rotate the signing key for prod', `{"matches":[],"miss":"${JOB}"}`, 'scripts/rotate-key.sh --env prod && restart gateway');
    await layer3.runNow();
    observerProcessesQueue();
    layer3.checkAnswersNow();
    store.db.prepare('INSERT INTO sync_state (k, v) VALUES (?, ?)').run(HUB_HOLDS_BACK_TOP_OF_MIND_OBSERVATIONS_KEY, '1');
    const recovery = nativeContentSpec(store.db, 'observation');
    const ids = (store.db.prepare(`SELECT id FROM observations WHERE project = ? AND json_extract(metadata, '$.cmem_tom_v1.event') IN ('mark', 'layer3')
      AND json_extract(metadata, '$.cmem_tom_v1.set_by') IS NOT 'owner'`).all(TOP_OF_MIND_PROJECT) as Array<{ id: number }>).map(row => row.id);
    // The learned node's mark, and its reobserved and learned run records.
    expect(ids.length).toBe(3);
    for (const id of ids) expect(store.db.prepare(recovery.selectOneSql).get(String(id))).not.toBeNull();
  });
});
