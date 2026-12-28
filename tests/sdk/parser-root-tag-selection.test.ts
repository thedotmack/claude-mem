import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { hasUnfinishedObservationBlock, parseAgentXml } from '../../src/sdk/parser.js';
import { ModeManager } from '../../src/services/domain/ModeManager.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SessionManager } from '../../src/services/worker/SessionManager.js';
import { processAgentResponse, snapshotResponseContext } from '../../src/services/worker/agents/ResponseProcessor.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import { logger } from '../../src/utils/logger.js';
import type { DatabaseManager } from '../../src/services/worker/DatabaseManager.js';
import type { WorkerRef } from '../../src/services/worker/agents/types.js';

const modeState = ModeManager.getInstance() as unknown as { activeMode: unknown; activeModeId: unknown };

describe('parseAgentXml exact root open-tag selection', () => {
  let previousMode: unknown;
  let previousModeId: unknown;

  beforeEach(() => {
    previousMode = modeState.activeMode;
    previousModeId = modeState.activeModeId;
    ModeManager.getInstance().loadMode('code');
  });

  afterEach(() => {
    modeState.activeMode = previousMode;
    modeState.activeModeId = previousModeId;
  });

  it('ignores a leading hyphenated summary tag before a valid observation', () => {
    const raw =
      'Updated <summary-card> layout.\n' +
      '<observation><type>bugfix</type><title>Fix summary card</title></observation>';

    const result = parseAgentXml(raw);

    expect(result.valid).toBe(true);
    if (!result.valid) throw new Error('Expected valid observation result');
    expect(result.summary).toBeNull();
    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({
      type: 'bugfix',
      title: 'Fix summary card',
    });
    expect(hasUnfinishedObservationBlock(raw)).toBe(false);
  });

  it('ignores a leading hyphenated self-closing observation tag before a valid summary', () => {
    const raw =
      'See <observation-log/>.\n' +
      '<summary><request>Fix parser</request><completed>Done</completed></summary>';

    const result = parseAgentXml(raw);

    expect(result.valid).toBe(true);
    if (!result.valid) throw new Error('Expected valid summary result');
    expect(result.observations).toEqual([]);
    expect(result.summary).toMatchObject({
      request: 'Fix parser',
      completed: 'Done',
    });
    expect(hasUnfinishedObservationBlock(raw)).toBe(false);
  });

  it('ignores leading hyphenated prefix tags before a valid skip_summary sentinel', () => {
    for (const prefix of ['Skip <summary-card>.', 'Skip <observation-log/>.']) {
      const raw = `${prefix}\n<skip_summary reason="noise" />`;
      const result = parseAgentXml(raw);

      expect(result.valid, prefix).toBe(true);
      if (!result.valid) throw new Error(`Expected valid skip result for ${prefix}`);
      expect(result.observations).toEqual([]);
      expect(result.summary).toMatchObject({
        skipped: true,
        skip_reason: 'noise',
      });
      expect(hasUnfinishedObservationBlock(raw)).toBe(false);
    }
  });

  it('ignores attribute-bearing, self-closing, dotted, namespaced, and non-XML-whitespace prefix tags', () => {
    for (const prefix of [
      '<summary id="1">',
      '<summary/>',
      '<summary />',
      '<summary.panel>',
      '<summary:card>',
      '<summary\u00a0>',
    ]) {
      const raw = `Note ${prefix}.\n<observation><type>bugfix</type><title>Fix card</title></observation>`;
      const result = parseAgentXml(raw);
      expect(result.valid, prefix).toBe(true);
      if (!result.valid) throw new Error(`Expected valid observation for prefix ${prefix}`);
      expect(result.summary).toBeNull();
      expect(result.observations.map(obs => obs.title)).toEqual(['Fix card']);
    }

    for (const prefix of [
      '<observation id="1">',
      '<observation/>',
      '<observation />',
      '<observation.log>',
      '<observation:item>',
      '<observation\u00a0>',
    ]) {
      const raw = `Note ${prefix}.\n<summary><request>Fix parser</request><completed>Done</completed></summary>`;
      const result = parseAgentXml(raw);
      expect(result.valid, prefix).toBe(true);
      if (!result.valid) throw new Error(`Expected valid summary for prefix ${prefix}`);
      expect(result.observations).toEqual([]);
      expect(result.summary).toMatchObject({ request: 'Fix parser', completed: 'Done' });
    }

    for (const prefix of ['<summary id="1">', '<summary />', '<observation id="1">', '<observation/>']) {
      const raw = `Skip ${prefix}.\n<skip_summary reason="noise" />`;
      const result = parseAgentXml(raw);
      expect(result.valid, prefix).toBe(true);
      if (!result.valid) throw new Error(`Expected valid skip for prefix ${prefix}`);
      expect(result.summary).toMatchObject({ skipped: true, skip_reason: 'noise' });
    }
  });

  it('still accepts XML-whitespace-padded and mixed-case real root tags after prefix tags', () => {
    const obsRaw =
      'Updated <Summary-Card> layout.\n' +
      '<Observation ><type>bugfix</type><title>Fix summary card</title></Observation >';
    const obsResult = parseAgentXml(obsRaw);
    expect(obsResult.valid).toBe(true);
    if (!obsResult.valid) throw new Error('Expected valid mixed-case observation');
    expect(obsResult.observations.map(obs => obs.title)).toEqual(['Fix summary card']);

    const sumRaw =
      'See <Observation-Log/>.\n' +
      '<Summary\n><request>Fix parser</request><completed>Done</completed></Summary\n>';
    const sumResult = parseAgentXml(sumRaw);
    expect(sumResult.valid).toBe(true);
    if (!sumResult.valid) throw new Error('Expected valid mixed-case summary');
    expect(sumResult.summary).toMatchObject({ request: 'Fix parser', completed: 'Done' });
  });

  it('keeps unsupported standalone root tag forms rejected', () => {
    for (const raw of [
      '<observation id="1"><type>bugfix</type><title>Unsupported attr</title></observation>',
      '<summary id="1"><request>Unsupported attr</request><completed>Done</completed></summary>',
      '<observation/>',
      '<summary/>',
      '<summary-card><request>Not a summary</request><completed>Done</completed></summary-card>',
    ]) {
      expect(parseAgentXml(raw), raw).toEqual({ valid: false });
    }
  });

  it('preserves real root precedence and unfinished-block rejection controls', () => {
    const obsBeforeSummary = parseAgentXml(
      '<observation><type>bugfix</type><title>First root</title></observation>\n' +
      '<summary><request>Second root</request><completed>Done</completed></summary>'
    );
    expect(obsBeforeSummary.valid).toBe(true);
    if (!obsBeforeSummary.valid) throw new Error('Expected observation to win');
    expect(obsBeforeSummary.summary).toBeNull();
    expect(obsBeforeSummary.observations.map(obs => obs.title)).toEqual(['First root']);

    const summaryBeforeObs = parseAgentXml(
      '<summary><request>First root</request><completed>Done</completed></summary>\n' +
      '<observation><type>bugfix</type><title>Second root</title></observation>'
    );
    expect(summaryBeforeObs.valid).toBe(true);
    if (!summaryBeforeObs.valid) throw new Error('Expected summary to win');
    expect(summaryBeforeObs.observations).toEqual([]);
    expect(summaryBeforeObs.summary).toMatchObject({ request: 'First root', completed: 'Done' });

    const skipBeforeObs = parseAgentXml(
      '<skip_summary reason="noise" />\n' +
      '<observation><type>bugfix</type><title>After skip</title></observation>'
    );
    expect(skipBeforeObs.valid).toBe(true);
    if (!skipBeforeObs.valid) throw new Error('Expected skip_summary to win');
    expect(skipBeforeObs.observations).toEqual([]);
    expect(skipBeforeObs.summary).toMatchObject({ skipped: true, skip_reason: 'noise' });

    const unfinishedObsWithSkip = '<observation><type>bugfix</type><title>Cut off <skip_summary reason="noise" />';
    expect(parseAgentXml(unfinishedObsWithSkip)).toEqual({ valid: false });
    expect(hasUnfinishedObservationBlock(unfinishedObsWithSkip)).toBe(true);

    const unfinishedSummaryWithObs =
      '<summary><request>Cut off <observation><type>bugfix</type><title>Quoted</title></observation>';
    expect(parseAgentXml(unfinishedSummaryWithObs)).toEqual({ valid: false });
  });
});

describe('processAgentResponse with leading non-root tags', () => {
  let previousMode: unknown;
  let previousModeId: unknown;
  let store: SessionStore;
  let db: DatabaseManager;
  let manager: SessionManager;
  let session: ReturnType<SessionManager['initializeSession']>;
  let messages: ReturnType<SessionManager['getMessageIterator']>;
  let settingsSpy: ReturnType<typeof spyOn>;
  let warnSpy: ReturnType<typeof spyOn>;
  let errorSpy: ReturnType<typeof spyOn>;
  let worker: WorkerRef;
  const broadcast = mock(() => {});
  const interaction = mock(() => {});
  const status = mock(() => {});

  beforeEach(() => {
    previousMode = modeState.activeMode;
    previousModeId = modeState.activeModeId;
    ModeManager.getInstance().loadMode('code');

    settingsSpy = spyOn(SettingsDefaultsManager, 'loadFromFile').mockImplementation(() => ({
      ...SettingsDefaultsManager.getAllDefaults(),
      CLAUDE_MEM_FOLDER_CLAUDEMD_ENABLED: 'false',
      CLAUDE_MEM_TELEGRAM_ENABLED: 'false',
      CLAUDE_MEM_NOTION_ENABLED: 'false',
      CLAUDE_MEM_HINDSIGHT_ENABLED: 'false',
      CLAUDE_MEM_GBRAIN_ENABLED: 'false',
      CLAUDE_MEM_GROK_BOT_AWARENESS_ENABLED: 'false',
      CLAUDE_MEM_GROK_BOT_INJECT_ENABLED: 'false',
      CLAUDE_MEM_GROK_BOT_WEBHOOK_URL: '',
      CLAUDE_MEM_LINE_ANCHORS_ENABLED: 'false',
    }));
    warnSpy = spyOn(logger, 'warn').mockImplementation(() => {});
    errorSpy = spyOn(logger, 'error').mockImplementation(() => {});
    broadcast.mockClear();
    interaction.mockClear();
    status.mockClear();
    worker = {
      sseBroadcaster: { broadcast },
      recordAiInteraction: interaction,
      broadcastProcessingStatus: status,
    };
    store = new SessionStore(':memory:');
    db = {
      getSessionById: (id: number) => store.getSessionById(id),
      getSessionStore: () => store,
      getCloudSync: () => null,
    } as unknown as DatabaseManager;
    manager = new SessionManager(db);
    const sid = store.createSDKSession('root-tag-selection', 'test-project', 'Fix parser root tag selection');
    session = manager.initializeSession(sid, undefined, 1);
    session.memorySessionId = 'root-tag-memory';
    store.ensureMemorySessionIdRegistered(sid, session.memorySessionId);
    messages = manager.getMessageIterator(sid);
  });

  afterEach(async () => {
    session.abortController.abort();
    await messages.return(undefined);
    manager.removeSessionImmediate(session.sessionDbId);
    store.close();
    warnSpy.mockRestore();
    errorSpy.mockRestore();
    settingsSpy.mockRestore();
    modeState.activeMode = previousMode;
    modeState.activeModeId = previousModeId;
  });

  const respond = (text: string) =>
    processAgentResponse(text, session, db, manager, worker, 10, null, 'SDK', undefined, undefined, {
      ...snapshotResponseContext(session),
      promptNumber: manager.getClaimedMessages(session.sessionDbId)[0]?.prompt_number ?? session.lastPromptNumber,
    });

  it('persists an observation preceded by <summary-card> instead of rejecting for retry', async () => {
    manager.queueObservation(session.sessionDbId, {
      tool_name: 'Edit',
      tool_input: { file_path: 'src/sdk/parser.ts' },
      tool_response: 'ok',
      prompt_number: 1,
      toolUseId: 'root-tag-obs-1',
    });
    expect((await messages.next()).value.type).toBe('observation');
    session.lastGeneratorSource = 'ingest';

    const raw =
      'Updated <summary-card> layout.\n' +
      '<observation><type>bugfix</type><title>Fix summary card</title></observation>';
    const result = await respond(raw);

    expect(result).not.toBeNull();
    expect(result?.observationIds).toHaveLength(1);
    expect(store.getObservationById(result!.observationIds[0])).toMatchObject({
      type: 'bugfix',
      title: 'Fix summary card',
    });
    expect(broadcast).toHaveBeenCalledTimes(1);
    expect(manager.getTotalQueueDepth()).toBe(0);
    expect(session.abortController.signal.aborted).toBe(false);
    expect(session.abortReason ?? null).toBeNull();
    expect(errorSpy.mock.calls.filter(args => args[0] === 'PARSER')).toEqual([]);
  });

  it('persists a summary preceded by <observation-log/> instead of rejecting for retry', async () => {
    manager.queueSummarize(session.sessionDbId, 'Synthetic assistant response', 1);
    expect((await messages.next()).value.type).toBe('summarize');
    session.lastGeneratorSource = 'summarize';

    const raw =
      'See <observation-log/>.\n' +
      '<summary><request>Fix parser</request><completed>Done</completed></summary>';
    const result = await respond(raw);

    expect(result?.summaryId).toBeGreaterThan(0);
    const summaries = store.db.query('SELECT request, completed FROM session_summaries ORDER BY id').all();
    expect(summaries).toEqual([{ request: 'Fix parser', completed: 'Done' }]);
    expect(session.lastSummaryStored).toBe(true);
    expect(broadcast).toHaveBeenCalledTimes(1);
    expect(manager.getTotalQueueDepth()).toBe(0);
    expect(session.abortController.signal.aborted).toBe(false);
    expect(session.abortReason ?? null).toBeNull();
    expect(errorSpy.mock.calls.filter(args => args[0] === 'PARSER')).toEqual([]);
  });

  it('settles a skip_summary preceded by <summary-card> without storing or retrying', async () => {
    manager.queueSummarize(session.sessionDbId, 'Synthetic assistant response', 1);
    expect((await messages.next()).value.type).toBe('summarize');
    session.lastGeneratorSource = 'summarize';

    const raw =
      'Skip <summary-card>.\n' +
      '<skip_summary reason="noise" />';
    const result = await respond(raw);

    expect(result?.observationIds).toEqual([]);
    expect(result?.summaryId).toBeNull();
    expect(store.db.query('SELECT id FROM session_summaries').all()).toEqual([]);
    expect(store.db.query('SELECT id FROM observations').all()).toEqual([]);
    expect(session.lastSummaryStored).toBe(false);
    expect(broadcast).not.toHaveBeenCalled();
    expect(manager.getTotalQueueDepth()).toBe(0);
    expect(session.abortController.signal.aborted).toBe(false);
    expect(session.abortReason ?? null).toBeNull();
    expect(errorSpy.mock.calls.filter(args => args[0] === 'PARSER')).toEqual([]);
  });
});
