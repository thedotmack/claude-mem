import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SettingsDefaultsManager, type SettingsDefaults } from '../../src/shared/SettingsDefaultsManager.js';
import type { ModeConfig } from '../../src/services/domain/types.js';
import type { ObserverHealthState } from '../../src/shared/observer-health.js';
import { saveTranscriptText } from '../../src/services/sqlite/transcript-segments.js';
import {
  MAX_CONCURRENT_CONVERSATION_OBSERVATIONS,
  isConversationObservationRunning,
  observeConversationTurn,
  resetConversationObservationState,
  type ConversationObserverCall,
  type ConversationObserverInput,
} from '../../src/services/worker/conversation-observation.js';

const codeMode = JSON.parse(readFileSync(join(import.meta.dir, '../../plugin/modes/code.json'), 'utf8')) as ModeConfig;

const REPLY = `<observation>
  <type>correction</type>
  <title>User corrected the release order</title>
  <subtitle>Childhood comes after the release</subtitle>
  <facts><fact>Release before the 24-hour watch</fact></facts>
  <narrative>The assistant had the order wrong and accepted the fix.</narrative>
  <concepts><concept>gotcha</concept></concepts>
</observation>`;

const healthy: ObserverHealthState = {
  consecutiveFailures: 0, failingSinceAt: null, lastErrorAt: null, lastErrorMessage: null, lastErrorProvider: null,
  lastSuccessAt: null, lastErrorCode: null, lastErrorAction: null, lastErrorUrl: null, lastErrorRequestId: null, quotaCooldown: null,
};

describe('observeConversationTurn (TITANS)', () => {
  let store: SessionStore;
  let sessionDbId: number;
  let settings: SettingsDefaults;
  let calls: ConversationObserverInput[];
  let observer: ConversationObserverCall;

  beforeEach(() => {
    resetConversationObservationState();
    store = new SessionStore(':memory:');
    sessionDbId = store.createSDKSession('titans-session', 'titans-project', 'first prompt');
    store.updateMemorySessionId(sessionDbId, 'mem-titans');
    saveTranscriptText(store.db, { sessionDbId, promptNumber: 1, role: 'user', text: 'No, childhood comes after the release.' });
    settings = { ...SettingsDefaultsManager.getAllDefaults() };
    calls = [];
    observer = async input => {
      calls.push(input);
      return { text: REPLY, model: 'test-model', provider: 'gemini' };
    };
  });

  afterEach(() => {
    store.close();
  });

  const run = (
    overrides: Partial<Parameters<typeof observeConversationTurn>[0]> = {},
    assistantText = 'Understood, release first.',
    turn: { sessionDbId?: number; promptNumber?: number; observedModel?: string } = {},
  ) =>
    observeConversationTurn(
      { store, settings, observer, readHealth: () => healthy, mode: () => codeMode, ...overrides },
      { sessionDbId: turn.sessionDbId ?? sessionDbId, promptNumber: turn.promptNumber ?? 1, observedModel: turn.observedModel, assistantText },
    );

  it('sends one request and stores what it notes under the session’s turn', async () => {
    const outcome = await run({}, undefined, { observedModel: 'host-model' });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.prompt).toContain('childhood comes after the release');
    expect(outcome.status).toBe('stored');
    const rows = store.db.prepare('SELECT type, prompt_number, memory_session_id FROM observations').all() as Array<{ type: string; prompt_number: number; memory_session_id: string }>;
    expect(rows).toEqual([{ type: 'correction', prompt_number: 1, memory_session_id: 'mem-titans' }]);
    const row = store.db.query<{ metadata: string; generated_by_model: string }, []>(
      'SELECT metadata, generated_by_model FROM observations').get()!;
    expect(row.generated_by_model).toBe('test-model');
    expect(JSON.parse(row.metadata)).toMatchObject({
      platformSource: 'claude',
      cmem_provenance_v1: { producer: 'conversation-observer', provider: 'gemini', observedModel: 'host-model' },
    });
  });

  it('does not inherit a prior Stop model or infer a provider from the platform', async () => {
    store.setSessionObservedMetadata(sessionDbId, 'earlier-model');
    await run({ observer: async () => ({ text: REPLY }) });
    const row = store.db.query<{ metadata: string; generated_by_model: string | null }, []>(
      'SELECT metadata, generated_by_model FROM observations').get()!;
    expect(row.generated_by_model).toBeNull();
    expect(JSON.parse(row.metadata).cmem_provenance_v1).toEqual({ producer: 'conversation-observer' });
  });

  it('stores two grants for the same action and skips a duplicate Stop', async () => {
    const times = ['2026-06-01T10:01:00Z', '2026-06-01T10:03:00Z'];
    saveTranscriptText(store.db, { sessionDbId, promptNumber: 2, role: 'user', text: 'Review both staging runs.' });
    const grant = (time: string) => `<observation><type>approval</type><title>Approval for staging</title>
      <facts><fact>Approver qa-7</fact><fact>${time}</fact><fact>Reason unknown</fact></facts>
      <narrative>qa-7 approved staging only.</narrative></observation>`;
    const observe = () => run({ observer: async () => ({ text: times.map(grant).join('\n') }) },
      times.map(t => `I, qa-7, approve staging only at ${t}.`).join(' '), { promptNumber: 2 });
    expect((await observe()).status).toBe('stored');
    expect(await observe()).toEqual({ status: 'skipped', reason: 'already_observed' });
    const rows = store.db.prepare("SELECT facts, agent_id FROM observations WHERE type = 'approval' ORDER BY id")
      .all() as Array<{ facts: string; agent_id: string | null }>;
    expect(rows.map(row => JSON.parse(row.facts))).toEqual(times.map(t => ['Approver qa-7', t, 'Reason unknown']));
    expect(rows.map(row => row.agent_id)).toEqual([null, null]);
  });

  it('spends nothing when the conversation observer is off', async () => {
    settings.CLAUDE_MEM_CONVERSATION_OBSERVER_ENABLED = 'false';
    expect(await run()).toEqual({ status: 'skipped', reason: 'disabled' });
    expect(calls).toHaveLength(0);
  });

  it('spends nothing when capture or transcripts are off', async () => {
    settings.CLAUDE_MEM_TRANSCRIPT_SEGMENTS_ENABLED = 'false';
    expect((await run()).status).toBe('skipped');
    settings.CLAUDE_MEM_TRANSCRIPT_SEGMENTS_ENABLED = 'true';
    settings.CLAUDE_MEM_OBSERVER_ENABLED = 'false';
    expect((await run()).status).toBe('skipped');
    expect(calls).toHaveLength(0);
  });

  it('spends nothing while the observer is unhealthy or in a quota cooldown', async () => {
    const now = Date.now();
    const unhealthy = { ...healthy, consecutiveFailures: 3, lastErrorAt: now };
    expect(await run({ readHealth: () => unhealthy })).toEqual({ status: 'skipped', reason: 'observer_unhealthy' });

    const cooling = { ...healthy, quotaCooldown: { until: now + 60_000 } as ObserverHealthState['quotaCooldown'] };
    expect(await run({ readHealth: () => cooling, now: () => now })).toEqual({ status: 'skipped', reason: 'quota_cooldown' });
    expect(calls).toHaveLength(0);
  });

  it('spends nothing without both sides of the turn or an observer session', async () => {
    expect(await run({}, '   ')).toEqual({ status: 'skipped', reason: 'no_words' });
    store.updateMemorySessionId(sessionDbId, null);
    expect(await run()).toEqual({ status: 'skipped', reason: 'no_memory_session' });
    expect(await run({ observer: null })).toEqual({ status: 'skipped', reason: 'no_observer' });
    expect(calls).toHaveLength(0);
  });

  it('skips a turn while one request for the session is running, and never queues it', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const slow: ConversationObserverCall = async input => {
      calls.push(input);
      await gate;
      return { text: '' };
    };

    saveTranscriptText(store.db, { sessionDbId, promptNumber: 2, role: 'user', text: 'And bump the version too.' });
    const first = run({ observer: slow });
    expect(isConversationObservationRunning(sessionDbId)).toBe(true);
    expect(await run({ observer: slow }, 'Will do.', { promptNumber: 2 })).toEqual({ status: 'skipped', reason: 'busy' });
    release();
    expect(await first).toEqual({ status: 'skipped', reason: 'nothing_noted' });
    expect(isConversationObservationRunning(sessionDbId)).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it('never pays twice for the same turn', async () => {
    expect((await run()).status).toBe('stored');
    expect(await run()).toEqual({ status: 'skipped', reason: 'already_observed' });
    expect(calls).toHaveLength(1);
  });

  it('caps how many sessions observe at once', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const slow: ConversationObserverCall = async input => {
      calls.push(input);
      await gate;
      return { text: '' };
    };
    const ids = Array.from({ length: MAX_CONCURRENT_CONVERSATION_OBSERVATIONS + 1 }, (_, i) => {
      const id = store.createSDKSession(`titans-cap-${i}`, 'titans-project', 'prompt');
      store.updateMemorySessionId(id, `mem-cap-${i}`);
      saveTranscriptText(store.db, { sessionDbId: id, promptNumber: 1, role: 'user', text: 'words' });
      return id;
    });

    const running = ids.slice(0, MAX_CONCURRENT_CONVERSATION_OBSERVATIONS).map(id => run({ observer: slow }, 'reply', { sessionDbId: id }));
    expect(await run({ observer: slow }, 'reply', { sessionDbId: ids.at(-1)! })).toEqual({ status: 'skipped', reason: 'busy' });
    release();
    await Promise.all(running);
    expect(calls).toHaveLength(MAX_CONCURRENT_CONVERSATION_OBSERVATIONS);
  });

  it('swallows a failed request and makes no second one', async () => {
    const failing: ConversationObserverCall = async input => {
      calls.push(input);
      throw new Error('429 quota exhausted');
    };
    expect(await run({ observer: failing })).toEqual({ status: 'skipped', reason: 'failed' });
    expect(calls).toHaveLength(1);
    expect(isConversationObservationRunning(sessionDbId)).toBe(false);
  });
});
