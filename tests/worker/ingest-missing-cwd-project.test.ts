// Issue #4772: when neither cwd nor a project is available, the observation and
// advisor-call ingest paths must register the session's project as 'unknown' —
// the same fallback session init uses — instead of the empty string. Empty
// project rows make cloud sync quarantine every content line they produce
// ('summary.project must be a non-empty string'), and a late real init can
// only repair NULL/'' so the placeholder must stay repairable too.
import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { ingestAdvisorCalls, ingestObservation, ingestSummarize, setIngestContext } from '../../src/services/worker/http/shared.js';
import { logger } from '../../src/utils/logger.js';

let store: SessionStore;
let loggerSpies: Array<ReturnType<typeof spyOn>> = [];
let sessionManager: {
  queueObservation: ReturnType<typeof mock>;
  queueSummarize: ReturnType<typeof mock>;
  requestSessionWrapup: ReturnType<typeof mock>;
  getSession: () => undefined;
};
let eventBroadcaster: {
  broadcastObservationQueued: ReturnType<typeof mock>;
  broadcastSummarizeQueued: ReturnType<typeof mock>;
};
let ensureGeneratorRunning: ReturnType<typeof mock>;
let settingsSpies: Array<ReturnType<typeof spyOn>> = [];

function projectOf(contentSessionId: string): string | null | undefined {
  const row = store.db.prepare(
    'SELECT project FROM sdk_sessions WHERE content_session_id = ?'
  ).get(contentSessionId) as { project: string | null } | undefined;
  return row?.project;
}

beforeEach(() => {
  // Hermetic settings (#4774 review): ingest reads the real user settings file
  // and applies CLAUDE_MEM_* env overrides, so a developer with
  // CLAUDE_MEM_SKIP_TOOLS=Bash, a matching CLAUDE_MEM_SKIP_BASH_PATTERNS entry,
  // or an excluded project would see these tests skip ingest and fail. Pin
  // loadFromFile to the built-in defaults — no env merge, no user file.
  settingsSpies = [
    spyOn(SettingsDefaultsManager, 'loadFromFile').mockImplementation(
      () => SettingsDefaultsManager.getAllDefaults()
    ),
  ];
  loggerSpies = [
    spyOn(logger, 'debug').mockImplementation(() => {}),
    spyOn(logger, 'info').mockImplementation(() => {}),
    spyOn(logger, 'warn').mockImplementation(() => {}),
    spyOn(logger, 'error').mockImplementation(() => {}),
  ];
  store = new SessionStore(new Database(':memory:'));
  sessionManager = {
    queueObservation: mock(async () => {}),
    queueSummarize: mock(async () => {}),
    requestSessionWrapup: mock(async () => {}),
    getSession: () => undefined,
  };
  eventBroadcaster = {
    broadcastObservationQueued: mock(() => {}),
    broadcastSummarizeQueued: mock(() => {}),
  };
  ensureGeneratorRunning = mock(async () => {});
  setIngestContext({
    sessionManager: sessionManager as any,
    dbManager: { getSessionStore: () => store } as any,
    eventBroadcaster: eventBroadcaster as any,
    ensureGeneratorRunning,
  });
});

afterEach(() => {
  loggerSpies.forEach(spy => spy.mockRestore());
  settingsSpies.forEach(spy => spy.mockRestore());
  store.close();
});

describe('project resolution during ingest (#4772)', () => {
  it.each([
    ['obs-no-cwd', undefined, 'toolu_obs_nocwd'],
    ['obs-blank-cwd', '   ', 'toolu_obs_blank'],
  ])('observation ingest falls back to unknown for %s', async (contentSessionId, cwd, toolUseId) => {
    const result = await ingestObservation({
      contentSessionId,
      platformSource: 'claude',
      toolName: 'Bash',
      toolInput: { command: 'ls' },
      toolResponse: { stdout: 'x' },
      ...(cwd === undefined ? {} : { cwd }),
      toolUseId,
    });

    expect(result).toMatchObject({ ok: true });
    expect(projectOf(contentSessionId)).toBe('unknown');
    expect(store.queryToolUses({ contentSessionId }).map(row => row.project)).toEqual(['unknown']);
  });

  it('still checks a blank cwd against wildcard project exclusions', async () => {
    settingsSpies[0].mockImplementation(() => ({
      ...SettingsDefaultsManager.getAllDefaults(),
      CLAUDE_MEM_EXCLUDED_PROJECTS: '*',
    }));
    const result = await ingestObservation({
      contentSessionId: 'excluded-blank', cwd: '   ', toolName: 'Bash', toolUseId: 'toolu_excluded',
    });

    expect(result).toEqual({ ok: true, status: 'skipped', reason: 'project_excluded' });
    expect(projectOf('excluded-blank')).toBeUndefined();
    expect(sessionManager.queueObservation).not.toHaveBeenCalled();
  });

  it('uses a valid cwd for the tool even when the session has a different project', async () => {
    const contentSessionId = 'changed-checkout';
    store.createSDKSession(contentSessionId, 'original', 'first prompt');
    await ingestObservation({
      contentSessionId, platformSource: 'claude', cwd: '/workspace/current-checkout',
      toolName: 'Bash', toolUseId: 'toolu_current', toolInput: { command: 'ls' },
    });

    expect(store.queryToolUses({ contentSessionId }).map(row => row.project)).toEqual(['current-checkout']);
    expect(projectOf(contentSessionId)).toBe('original');
  });

  it('advisor-call ingest falls back to unknown when the payload has no cwd', async () => {
    const result = await ingestAdvisorCalls({
      contentSessionId: 'adv-no-cwd',
      platformSource: 'claude',
      calls: [{ toolUseId: 'srvtoolu_adv_nocwd', advice: 'Raise the retry budget.', occurredAtEpoch: 1 }],
    });

    expect(result).toMatchObject({ status: 'stored', stored: 1 });
    expect(projectOf('adv-no-cwd')).toBe('unknown');
  });

  it('a late init with a real project repairs an unknown-project session', async () => {
    await ingestObservation({
      contentSessionId: 'late-init-repair',
      platformSource: 'claude',
      toolName: 'Bash',
      toolInput: { command: 'ls' },
      toolResponse: { stdout: 'x' },
      toolUseId: 'toolu_repair',
    });
    expect(projectOf('late-init-repair')).toBe('unknown');

    // Session init arrives afterwards with the real project.
    store.createSDKSession('late-init-repair', '/real/project', 'first prompt');

    expect(projectOf('late-init-repair')).toBe('/real/project');
  });

  it('a no-cwd ingest never overwrites a real project with unknown', async () => {
    store.createSDKSession('init-first', '/real/project', 'first prompt');

    await ingestObservation({
      contentSessionId: 'init-first',
      platformSource: 'claude',
      toolName: 'Bash',
      toolInput: { command: 'ls' },
      toolResponse: { stdout: 'x' },
      toolUseId: 'toolu_init_first',
    });

    expect(projectOf('init-first')).toBe('/real/project');
  });

  it('a real project literally named unknown is never replaced by a later real project (#4774 review)', () => {
    // Path mode resolves a non-git checkout literally named `unknown` to the
    // project key 'unknown' — by project alone it is indistinguishable from the
    // no-cwd placeholder. The recorded launch cwd is what proves the row is a
    // real project, so the repair must leave it untouched.
    const sessionDbId = store.createSDKSession('real-unknown', 'unknown', 'first prompt');
    store.setSessionCwd(sessionDbId, '/work/unknown', 'path');

    store.createSDKSession('real-unknown', '/other/project', 'second prompt');

    expect(projectOf('real-unknown')).toBe('unknown');
  });

  it('a real project named unknown survives a later no-cwd observation ingest (#4774 review)', async () => {
    const sessionDbId = store.createSDKSession('real-unknown-obs', 'unknown', 'first prompt');
    store.setSessionCwd(sessionDbId, '/work/unknown', 'path');

    await ingestObservation({
      contentSessionId: 'real-unknown-obs',
      platformSource: 'claude',
      toolName: 'Bash',
      toolInput: { command: 'ls' },
      toolResponse: { stdout: 'x' },
      toolUseId: 'toolu_real_unknown',
    });

    expect(projectOf('real-unknown-obs')).toBe('unknown');
  });


});

describe('observer capture hard disable (#4965)', () => {
  beforeEach(() => {
    settingsSpies[0].mockImplementation(() => ({
      ...SettingsDefaultsManager.getAllDefaults(),
      CLAUDE_MEM_OBSERVER_ENABLED: 'false',
    }));
  });

  it('skips observation ingest before creating a session, queueing work, or starting a provider', async () => {
    const result = await ingestObservation({
      contentSessionId: 'disabled-observation',
      platformSource: 'claude',
      toolName: 'Bash',
      toolInput: { command: 'ls' },
      toolResponse: { stdout: 'x' },
      toolUseId: 'toolu_disabled',
    });

    expect(result).toEqual({ ok: true, status: 'skipped', reason: 'observer_disabled' });
    expect(projectOf('disabled-observation')).toBeUndefined();
    expect(sessionManager.queueObservation).not.toHaveBeenCalled();
    expect(ensureGeneratorRunning).not.toHaveBeenCalled();
  });

  it('skips summaries before queueing work or starting a provider', async () => {
    store.createSDKSession('disabled-summary', '/project', 'prompt', undefined, 'claude');

    const result = await ingestSummarize({
      contentSessionId: 'disabled-summary',
      platformSource: 'claude',
      lastAssistantMessage: 'answer',
    });

    expect(result).toEqual({ status: 'skipped', reason: 'observer_disabled' });
    expect(sessionManager.queueSummarize).not.toHaveBeenCalled();
    expect(ensureGeneratorRunning).not.toHaveBeenCalled();
  });
});

describe('missing-cwd log level depends on whether the session has a project', () => {
  function missingCwdCalls(spy: ReturnType<typeof spyOn>): unknown[][] {
    return spy.mock.calls.filter(call => String(call[1]).includes('Missing cwd'));
  }

  it('uses the initialized project on the same platform and logs at debug without a checkout', async () => {
    // ODS and other HTTP hosts have no checkout: init names the project and
    // every observation arrives without a cwd. That is expected, not a fault.
    const contentSessionId = 'ods-no-checkout';
    store.createSDKSession(contentSessionId, 'other-project', 'other prompt', undefined, 'claude');
    const sessionDbId = store.createSDKSession(contentSessionId, 'ods/abc123', 'first prompt', undefined, 'ods');

    const payload = {
      contentSessionId,
      platformSource: 'ods',
      toolName: 'ODSConversation',
      toolUseId: 'ods:turn-1:answer',
      toolInput: { request: 'x' },
      toolResponse: { answer: 'y' },
    };

    expect(await ingestObservation(payload)).toEqual({ ok: true, sessionDbId });
    expect(sessionManager.queueObservation).toHaveBeenCalledTimes(1);
    expect(missingCwdCalls(loggerSpies[3])).toHaveLength(0);
    expect(missingCwdCalls(loggerSpies[0])).toHaveLength(1);
    expect(store.getSessionById(sessionDbId)?.project).toBe('ods/abc123');
    const projects = () => store.queryToolUses({ contentSessionId }).map(row => row.project);
    expect(projects()).toEqual(['ods/abc123']);
    await ingestObservation(payload);
    expect(projects()).toEqual(['ods/abc123']);
  });

  it('a missing cwd with no project from init still logs an error', async () => {
    const result = await ingestObservation({
      contentSessionId: 'no-cwd-no-project',
      platformSource: 'claude',
      toolName: 'Bash',
      toolInput: { command: 'ls' },
      toolResponse: { stdout: 'x' },
    });

    expect(result).toMatchObject({ ok: true });
    expect(missingCwdCalls(loggerSpies[3])).toHaveLength(1);
  });
});
