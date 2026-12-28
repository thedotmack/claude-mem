// SPDX-License-Identifier: Apache-2.0
// Layer 3 end to end, with every model stubbed and a real SQLite store:
// a prompt misses a job → the Stop archives the turn → layer 3 re-reads it and
// writes a learned how node → the corpus holds it → the next prompt for that
// job gets a note naming it, labelled as learned → opening its link returns the
// steps. "ok thanks" writes no miss and starts nothing; an agent's own
// top_of_mind call has no turn and only counts as skipped_no_turn.
import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import express from 'express';
import type { Server } from 'node:http';
import { Database } from 'bun:sqlite';
import { SettingsDefaultsManager, type SettingsDefaults } from '../../../../src/shared/SettingsDefaultsManager.js';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { saveTranscriptText } from '../../../../src/services/sqlite/transcript-segments.js';
import { DataRoutes } from '../../../../src/services/worker/http/routes/DataRoutes.js';
import { TopOfMindRoutes } from '../../../../src/services/worker/http/routes/TopOfMindRoutes.js';
import { ingestSummarize, setIngestContext } from '../../../../src/services/worker/http/shared.js';
import { resetConversationObservationState } from '../../../../src/services/worker/conversation-observation.js';
import { TopOfMindLayer3Service } from '../../../../src/services/top-of-mind/layer3.js';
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
let observed: number;
let spies: Array<ReturnType<typeof spyOn>> = [];

const post = (path: string, body: unknown) => fetch(`${base}${path}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

beforeEach(async () => {
  resetConversationObservationState();
  ModeManager.getInstance().loadMode('code');
  settings = { ...SettingsDefaultsManager.getAllDefaults(), CLAUDE_MEM_CONVERSATION_OBSERVER_ENABLED: 'false' };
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
  observed = 0;
  const dbManager = { getSessionStore: () => store, getCloudSync: () => null };
  const app = express();
  app.use(express.json());
  new TopOfMindRoutes(dbManager, async () => answers.shift() ?? '{"matches":[],"miss":""}', () => true, null).setupRoutes(app);
  new DataRoutes({} as any, dbManager as any, {} as any, {} as any, {} as any, Date.now()).setupRoutes(app);
  server = await new Promise<Server>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const address = server.address();
  base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;

  layer3 = new TopOfMindLayer3Service({
    store: () => store, settings: () => settings,
    // Local Ollama, stubbed: it finds the step in the archived tool call and quotes it.
    localObserver: async () => ({
      model: 'local-test',
      async observe(_system, evidence) {
        observed++;
        const events = (JSON.parse(evidence) as { events: Array<{ eventId: number; text: string }> }).events;
        const event = events.find(entry => entry.text.includes('scripts/rotate-key.sh --env prod'));
        return JSON.stringify({ findings: event ? [
          { text: 'Run scripts/rotate-key.sh --env prod', evidence: [{ eventId: event.eventId, quote: 'scripts/rotate-key.sh --env prod' }], sourceObservationIds: [] },
          { text: 'Restart the gateway', evidence: [{ eventId: event.eventId, quote: 'scripts/rotate-key.sh --env prod && restart gateway' }], sourceObservationIds: [] },
        ] : [] });
      },
    }),
    configured: () => null, readHealth: () => null, hasActiveOrPendingWork: () => false, isShuttingDown: () => false,
    capture: () => {}, delayMs: 5,
  });
  setIngestContext({
    sessionManager: { queueSummarize: mock(() => 1), getSession: () => undefined, getConversationObserver: () => null } as any,
    dbManager: { getSessionStore: () => store } as any,
    eventBroadcaster: { broadcastSummarizeQueued: mock(() => {}) } as any,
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

describe('layer 3, end to end', () => {
  it('misses, re-observes after the turn, writes a learned node, and the next prompt for the job answers from it', async () => {
    // 1. The prompt asks for a job no how node covers: a miss, nothing shown.
    const first = await turn(1, 'Rotate the signing key for prod', `{"matches":[],"miss":"${JOB}"}`, 'scripts/rotate-key.sh --env prod && restart gateway');
    expect(first).toMatchObject({ context: '', asked: true, checked: true });
    expect(layer3.pendingCount()).toBe(1);
    await layer3.runNow();
    expect(observed).toBe(1);
    const node = learnedNodeKey(JOB);
    const learned = readTopOfMindItems(store.db, 'device-a').find(item => item.node === node)!;
    expect(learned).toMatchObject({ kind: 'how', setBy: 'layer3', status: 'on', narrative: expect.stringContaining('1. Run scripts/rotate-key.sh --env prod\n2. Restart the gateway') });

    // 2. The corpus the next question is asked against ends with the learned node, labelled.
    const state = emptyCorpusState();
    syncCorpusEntries(store.db, state, 'device-a');
    const last = state.entries.at(-1)!;
    expect(last.itemId).toBe(topOfMindHowItemId(node));
    expect(renderCorpusPrefix(state)).toContain('learned, not confirmed');

    // 3. The next prompt for the job: the model matches the learned node; the note names it, labelled.
    const second = await turn(2, 'Rotate the signing key again', `{"matches":[{"id":"${learned.itemId}","fit":90}],"miss":""}`) as { context: string };
    expect(second.context).toContain(`How to ${JOB}`);
    expect(second.context).toContain('(learned from past work, not confirmed)');
    expect(second.context).toContain(`Open: top-of-mind:${node}`);
    // A matched how node is no miss: nothing new for layer 3.
    await layer3.runNow();
    expect(observed).toBe(1);

    // 4. Opening the note's link returns the learned steps.
    const opened = await (await post('/api/observations/batch', { ids: [`top-of-mind:${node}`], countAccess: false })).json() as Array<{ narrative: string }>;
    expect(opened).toHaveLength(1);
    expect(opened[0].narrative).toContain('1. Run scripts/rotate-key.sh --env prod');

    // 5. The owner marks it: the label goes, the steps stay.
    markTopOfMind(store, { kind: 'how', node, text: JOB, setBy: 'owner' });
    const confirmed = readTopOfMindItems(store.db, 'device-a').find(item => item.node === node)!;
    expect(confirmed).toMatchObject({ setBy: 'owner', narrative: expect.stringContaining('1. Run scripts/rotate-key.sh') });
    syncCorpusEntries(store.db, state, 'device-a');
    expect(state.entries.at(-1)!.text).not.toContain('learned, not confirmed');
  });

  it('starts nothing for "ok thanks": no miss, no run, no records', async () => {
    const thanks = await turn(1, 'ok thanks', '{"matches":[],"miss":""}');
    expect(thanks).toMatchObject({ context: '', asked: true, checked: true });
    await layer3.runNow();
    expect(observed).toBe(0);
    const rows = store.db.prepare(`SELECT COUNT(*) AS n FROM observations WHERE project = ? AND json_extract(metadata, '$.cmem_tom_v1.event') IN ('miss', 'layer3')`)
      .get(TOP_OF_MIND_PROJECT) as { n: number };
    expect(rows.n).toBe(0);
  });

  it('runs nothing for a miss from an agent\'s own top_of_mind call: it has no turn to re-read', async () => {
    answers.push(`{"matches":[],"miss":"${JOB}"}`);
    const res = await post('/api/top-of-mind/ask', { prompt: 'rotate the signing key', project: 'proj', format: 'text' });
    expect(res.status).toBe(200);
    await res.text();
    await Bun.sleep(20);
    await layer3.runNow();
    expect(observed).toBe(0);
    expect(store.db.prepare(`SELECT COUNT(*) AS n FROM observations WHERE json_extract(metadata, '$.cmem_tom_v1.event') = 'miss'`).get()).toEqual({ n: 1 });
  });

  it('puts the learned node and its run record in the upload readers without any owner step', async () => {
    await turn(1, 'Rotate the signing key for prod', `{"matches":[],"miss":"${JOB}"}`, 'scripts/rotate-key.sh --env prod && restart gateway');
    await layer3.runNow();
    store.db.prepare('INSERT INTO sync_state (k, v) VALUES (?, ?)').run(HUB_HOLDS_BACK_TOP_OF_MIND_OBSERVATIONS_KEY, '1');
    const recovery = nativeContentSpec(store.db, 'observation');
    const ids = (store.db.prepare(`SELECT id FROM observations WHERE project = ? AND json_extract(metadata, '$.cmem_tom_v1.event') IN ('mark', 'layer3')
      AND json_extract(metadata, '$.cmem_tom_v1.set_by') IS NOT 'owner'`).all(TOP_OF_MIND_PROJECT) as Array<{ id: number }>).map(row => row.id);
    expect(ids.length).toBe(2);
    for (const id of ids) expect(store.db.prepare(recovery.selectOneSql).get(String(id))).not.toBeNull();
  });
});
