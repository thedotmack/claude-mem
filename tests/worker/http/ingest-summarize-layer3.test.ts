// Layer 3 and TITANS ride on the summary ingest path. A turn the user kept
// private, or a checkout they excluded, leaves no transcript and costs no
// conversation-observer call; a live turn keeps its reply and makes one call.
import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { setImmediate } from 'node:timers/promises';
import { SettingsDefaultsManager, type SettingsDefaults } from '../../../src/shared/SettingsDefaultsManager.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { loadContextConfig } from '../../../src/services/context/ContextConfigLoader.js';
import { queryObservationsMulti } from '../../../src/services/context/ObservationCompiler.js';
import { readArchivedTurn, searchArchivedEvents } from '../../../src/services/sqlite/transcript-archive.js';
import { keepTurnTranscript } from '../../../src/services/worker/transcript-capture.js';
import { getTranscriptText, saveTranscriptText } from '../../../src/services/sqlite/transcript-segments.js';
import { ingestSummarize, requireIngestContext, setIngestContext } from '../../../src/services/worker/http/shared.js';
import { getProjectContext } from '../../../src/utils/project-name.js';
import { resetConversationObservationState } from '../../../src/services/worker/conversation-observation.js';
import { logger } from '../../../src/utils/logger.js';
import { ModeManager } from '../../../src/services/domain/ModeManager.js';

const CONTENT = 'layer3-ingest';
let store: SessionStore;
let sessionDbId: number;
let settings: SettingsDefaults;
let observer: ReturnType<typeof mock>;
let spies: Array<ReturnType<typeof spyOn>> = [];

beforeEach(() => {
  resetConversationObservationState();
  ModeManager.getInstance().loadMode('code');
  settings = { ...SettingsDefaultsManager.getAllDefaults() };
  spies = [
    spyOn(SettingsDefaultsManager, 'loadFromFile').mockImplementation(() => settings),
    spyOn(logger, 'debug').mockImplementation(() => {}),
    spyOn(logger, 'info').mockImplementation(() => {}),
    spyOn(logger, 'warn').mockImplementation(() => {}),
    spyOn(logger, 'error').mockImplementation(() => {}),
  ];
  store = new SessionStore(new Database(':memory:'));
  sessionDbId = store.createSDKSession(CONTENT, 'layer3-project', 'Ship it');
  store.updateMemorySessionId(sessionDbId, 'mem-layer3-ingest');
  observer = mock(async () => ({ text: '' }));
  setIngestContext({
    sessionManager: {
      queueSummarize: mock(async () => 1),
      requestSessionWrapup: mock(async () => {}),
      getSession: () => undefined,
      getConversationObserver: () => observer,
    } as any,
    dbManager: { getSessionStore: () => store } as any,
    eventBroadcaster: { broadcastSummarizeQueued: mock(() => {}), broadcastObservationQueued: mock(() => {}) } as any,
    ensureGeneratorRunning: mock(async () => {}),
  });
});

afterEach(() => {
  spies.forEach(spy => spy.mockRestore());
  store.close();
});

const summarize = (extra: Record<string, unknown> = {}) => ingestSummarize({
  contentSessionId: CONTENT, platformSource: 'claude', lastAssistantMessage: 'Released and tagged.', ...extra,
} as any);

describe('summary ingest feeds Layer 3 and TITANS', () => {
  it('keeps the reply and asks the conversation observer once for a live turn', async () => {
    store.saveUserPrompt(CONTENT, 1, 'Ship it', sessionDbId);
    saveTranscriptText(store.db, { sessionDbId, promptNumber: 1, role: 'user', text: 'Ship it' });

    const outcome = await summarize();
    await setImmediate();

    expect(outcome.status).toBe('accepted');
    expect(getTranscriptText(store.db, sessionDbId, 1, 'assistant')).toBe('Released and tagged.');
    expect(observer).toHaveBeenCalledTimes(1);
  });

  it('keeps a correction off main while the Stop commit is unmerged', async () => {
    const prompt = 'No, orders use v2 on this branch.';
    store.saveUserPrompt(CONTENT, 1, prompt, sessionDbId);
    saveTranscriptText(store.db, { sessionDbId, promptNumber: 1, role: 'user', text: prompt });
    observer.mockResolvedValue({ text: `<observation>
      <type>correction</type><title>Orders use v2</title>
      <concepts><concept>gotcha</concept></concepts>
    </observation>` });

    const commitSha = 'a'.repeat(40);
    await summarize({ branch: 'feature/orders', commitSha, lastAssistantMessage: 'I will use v2 here.' });
    await setImmediate();

    const config = loadContextConfig();
    expect(queryObservationsMulti(store, ['layer3-project'], config, 'claude')).toMatchObject([
      { type: 'correction', title: 'Orders use v2' },
    ]);
    expect(queryObservationsMulti(store, ['layer3-project'], config, 'claude', {
      repoRoot: '/repo', branch: 'main', headSha: 'b'.repeat(40), hiddenCommitShas: [commitSha],
    })).toEqual([]);
    expect(store.db.query('SELECT branch, commit_sha FROM observations').get())
      .toEqual({ branch: 'feature/orders', commit_sha: commitSha });
  });

  it.each(['live', 'spooled'])('keeps a Codex correction in the project that sent the %s Stop', async kind => {
    const prompt = 'No, use the staging endpoint here.';
    const sid = store.createSDKSession('moved', 'original', prompt, undefined, 'codex');
    store.updateMemorySessionId(sid, 'mem-moved');
    store.saveUserPrompt('moved', 1, prompt, sid);
    saveTranscriptText(store.db, { sessionDbId: sid, promptNumber: 1, role: 'user', text: prompt });
    observer.mockResolvedValue({ text: `<observation>
      <type>correction</type><title>Use staging</title>
      <concepts><concept>gotcha</concept></concepts>
    </observation>` });

    // The checkout name can end in a space. Only a blank cwd is absent.
    const cwd = kind === 'spooled' ? '/workspace/resumed ' : undefined;
    const project = cwd ? getProjectContext(cwd).primary : 'resumed';
    const active = { project: cwd ? 'next' : project };
    const deps = requireIngestContext();
    await ingestSummarize({
      contentSessionId: 'moved', platformSource: 'codex', cwd, lastAssistantMessage: 'I will use staging.',
    }, {
      ...deps,
      sessionManager: { ...deps.sessionManager, getSession: () => active } as any,
      ensureGeneratorRunning: async () => { active.project = 'next'; },
    });
    await setImmediate();

    expect(observer).toHaveBeenCalledTimes(1);
    expect(observer.mock.calls[0][0]).toMatchObject({ project });
    expect(store.db.query('SELECT project FROM observations').all()).toEqual([{ project }]);
    const config = loadContextConfig();
    expect(queryObservationsMulti(store, [project], config, 'codex')).toMatchObject([{ title: 'Use staging' }]);
    expect(queryObservationsMulti(store, ['original', 'next'], config, 'codex')).toEqual([]);
  });

  it("asks the conversation observer with the session's own mode", async () => {
    store.saveUserPrompt(CONTENT, 1, 'Ship it', sessionDbId);
    saveTranscriptText(store.db, { sessionDbId, promptNumber: 1, role: 'user', text: 'Ship it' });
    setIngestContext({
      sessionManager: {
        queueSummarize: mock(async () => 1),
        requestSessionWrapup: mock(async () => {}),
        getSession: () => ({ modeOverride: 'code--gstack' }),
        getConversationObserver: () => observer,
      } as any,
      dbManager: { getSessionStore: () => store } as any,
      eventBroadcaster: { broadcastSummarizeQueued: mock(() => {}), broadcastObservationQueued: mock(() => {}) } as any,
      ensureGeneratorRunning: mock(async () => {}),
    });

    await summarize();
    await setImmediate();

    expect(observer).toHaveBeenCalledTimes(1);
    // A GStack-only concept: the global code mode has none of these.
    expect((observer.mock.calls[0][0] as { prompt: string }).prompt).toContain('narrowest-wedge');
  });

  it('keeps nothing and calls nothing for a private turn', async () => {
    store.saveUserPrompt(CONTENT, 1, '', sessionDbId);

    expect(await summarize()).toEqual({ status: 'skipped', reason: 'private' });
    await setImmediate();

    expect(getTranscriptText(store.db, sessionDbId, 1, 'assistant')).toBe('');
    expect(observer).not.toHaveBeenCalled();
  });

  it('keeps nothing and calls nothing for an excluded checkout', async () => {
    store.saveUserPrompt(CONTENT, 1, 'Ship it', sessionDbId);
    settings = { ...settings, CLAUDE_MEM_EXCLUDED_PROJECTS: '/work/secret' };

    expect(await summarize({ cwd: '/work/secret' })).toEqual({ status: 'skipped', reason: 'project_excluded' });
    await setImmediate();

    expect(getTranscriptText(store.db, sessionDbId, 1, 'assistant')).toBe('');
    expect(observer).not.toHaveBeenCalled();
  });

  it('makes no observer call for an expired turn', async () => {
    store.saveUserPrompt(CONTENT, 1, 'Ship it', sessionDbId);
    saveTranscriptText(store.db, { sessionDbId, promptNumber: 1, role: 'user', text: 'Ship it' });

    expect(await summarize({ enqueuedAtEpochMs: 1 })).toEqual({ status: 'skipped', reason: 'expired_live_capture' });
    await setImmediate();

    expect(observer).not.toHaveBeenCalled();
  });

  it('calls nothing when the conversation observer is off', async () => {
    store.saveUserPrompt(CONTENT, 1, 'Ship it', sessionDbId);
    saveTranscriptText(store.db, { sessionDbId, promptNumber: 1, role: 'user', text: 'Ship it' });
    settings = { ...settings, CLAUDE_MEM_CONVERSATION_OBSERVER_ENABLED: 'false' };

    expect((await summarize()).status).toBe('accepted');
    await setImmediate();

    expect(getTranscriptText(store.db, sessionDbId, 1, 'assistant')).toBe('Released and tagged.');
    expect(observer).not.toHaveBeenCalled();
  });
});

describe('default transcript evidence at Stop', () => {
  const address = () => ({ sessionDbId, promptNumber: 1, projects: ['layer3-project'] });
  const read = () => readArchivedTurn(store.db, address());
  const stop = (prompt = 'Ship it') => summarize({ transcriptTurn: { partial: false, events: [
    { role: 'user', text: prompt },
    { role: 'assistant', text: 'Checking the release.' },
    { role: 'tool_use', toolName: 'Bash', toolUseId: 'first', text: '{"command":"deploy"}' },
    { role: 'tool_result', toolName: 'Bash', toolUseId: 'first', text: 'timeout <private>hidden</private> on canary' },
    { role: 'tool_use', toolName: 'Bash', toolUseId: 'retry', text: '{"command":"deploy --retry"}' },
    { role: 'tool_result', toolName: 'Bash', toolUseId: 'retry', text: 'ok' },
    { role: 'assistant', text: 'Released and tagged.' },
  ] } });
  function start(prompt = 'Ship it') {
    store.saveUserPrompt(CONTENT, 1, prompt, sessionDbId);
    keepTurnTranscript(store.db, settings, { ...address(), role: 'user', text: prompt });
  }

  it('finds an intermediate failure with zero saved observations and no additional inference', async () => {
    start();
    expect((await stop()).status).toBe('accepted');
    await setImmediate();
    expect(observer).toHaveBeenCalledTimes(1);
    const page = read();
    expect(page.partial).toBe(false);
    expect(page.events).toHaveLength(7);
    const hits = searchArchivedEvents(store.db, { projects: address().projects, query: 'why did the canary timeout?' });
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ sequence: 4, role: 'tool_result', toolUseId: 'first', sourceObservationIds: [] });
    expect(hits[0].excerpt).not.toContain('hidden');
    expect(page.events[4].toolUseId).toBe('retry');
  });

  it('filters excluded calls and their results together', async () => {
    settings.CLAUDE_MEM_SKIP_TOOLS = 'Bash';
    start();
    await stop();
    expect(read().events.map(e => e.role)).toEqual(['user', 'assistant', 'assistant']);
    expect(read().partial).toBe(true);
  });

  it('leaves session-memory files out, whether their path is relative or absolute', async () => {
    start();
    const readCall = (id: string, file_path: string) => [
      { role: 'tool_use', toolName: 'Read', toolUseId: id, text: JSON.stringify({ file_path }) },
      { role: 'tool_result', toolName: 'Read', toolUseId: id, text: 'contents of ' + file_path },
    ];
    await summarize({ transcriptTurn: { partial: false, events: [
      { role: 'user', text: 'Ship it' },
      ...readCall('relative', 'session-memory/foo.md'), ...readCall('absolute', '/home/me/session-memory/foo.md'),
      ...readCall('source', 'src/session-memory.ts'),
      { role: 'assistant', text: 'Released and tagged.' },
    ] } });
    expect(read().events.flatMap(e => e.toolUseId ?? [])).toEqual(['source', 'source']);
    expect(read().partial).toBe(true);
  });

  it('keeps live fragments when the native prompt belongs to a different turn', async () => {
    start();
    await stop('Wrong turn');
    expect(read().events.map(e => e.text)).toEqual(['Ship it', 'Released and tagged.']);
    expect(read().partial).toBe(true);
  });

  it('discards private turns even when a native transcript is supplied', async () => {
    start('');
    expect(await stop()).toEqual({ status: 'skipped', reason: 'private' });
    expect(read().events).toEqual([]);
  });

  for (const key of ['CLAUDE_MEM_TRANSCRIPT_SEGMENTS_ENABLED', 'CLAUDE_MEM_TRANSCRIPT_ARCHIVE_ENABLED'] as const) {
    it('does not keep the full turn when ' + key + ' is off', async () => {
      settings[key] = 'false';
      start();
      await stop();
      expect(read().events).toEqual([]);
    });
  }
});
