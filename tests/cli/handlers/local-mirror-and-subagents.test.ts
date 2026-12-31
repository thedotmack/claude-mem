import { afterAll, afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import * as realHookSettings from '../../../src/shared/hook-settings.js';
import * as realWorkerUtils from '../../../src/shared/worker-utils.js';
import * as realRuntimeSelector from '../../../src/services/hooks/runtime-selector.js';
import * as realObservedBilling from '../../../src/shared/observed-billing.js';
import { logger } from '../../../src/utils/logger.js';
import { spooledEntries, useTempHookSpoolDataDir } from '../../helpers/temp-hook-spool.js';

const realHookSettingsSnapshot = { ...realHookSettings };
const realWorkerUtilsSnapshot = { ...realWorkerUtils };
const realRuntimeSelectorSnapshot = { ...realRuntimeSelector };
const realObservedBillingSnapshot = { ...realObservedBilling };

let mockSettings: Record<string, string> = {
  CLAUDE_MEM_EXCLUDED_PROJECTS: '',
  CLAUDE_MEM_SKIP_TOOLS: '',
  CLAUDE_MEM_SKIP_SUBAGENT_OBSERVATIONS: 'false',
  CLAUDE_MEM_SKIP_AGENT_TYPES: '',
  CLAUDE_MEM_LOCAL_MIRROR_ENABLED: 'true',
  CLAUDE_MEM_CAPTURE_SUBAGENT_SUMMARIES: 'true',
  CLAUDE_MEM_CAPTURE_ADVISOR_CALLS: 'true',
  CLAUDE_MEM_OBSERVER_ENABLED: 'true',
};

const serverCalls: string[] = [];

mock.module('../../../src/shared/hook-settings.js', () => ({
  loadFromFileOnce: () => mockSettings,
}));

mock.module('../../../src/shared/observed-billing.js', () => ({
  claudeJsonPath: () => '/tmp/fake/.claude.json',
  detectObservedBilling: () => undefined,
}));

mock.module('../../../src/shared/worker-utils.js', () => ({
  ...realWorkerUtilsSnapshot,
  workerHttpRequest: () => Promise.resolve(new Response('{"status":"draining"}', { status: 202 })),
}));

mock.module('../../../src/services/hooks/runtime-selector.js', () => ({
  ...realRuntimeSelectorSnapshot,
  resolveRuntimeContext: () => ({
    runtime: 'server',
    projectId: 'proj-mirror',
    serverBaseUrl: 'http://server.test',
    client: {
      startSession: async () => { serverCalls.push('startSession'); return { session: { id: 'srv-1' } }; },
      recordEvent: async () => { serverCalls.push('recordEvent'); return {}; },
      endSession: async () => { serverCalls.push('endSession'); return {}; },
    },
  }),
  logServerFallback: () => {},
}));

const { observationHandler } = await import('../../../src/cli/handlers/observation.js');
const { summarizeHandler } = await import('../../../src/cli/handlers/summarize.js');
const { sessionEndHandler } = await import('../../../src/cli/handlers/session-end.js');
const { subagentStopHandler } = await import('../../../src/cli/handlers/subagent-stop.js');

let tempSpool: ReturnType<typeof useTempHookSpoolDataDir>;
let loggerSpies: Array<ReturnType<typeof spyOn>> = [];

beforeEach(() => {
  tempSpool = useTempHookSpoolDataDir();
  serverCalls.length = 0;
  mockSettings = {
    CLAUDE_MEM_EXCLUDED_PROJECTS: '',
    CLAUDE_MEM_SKIP_TOOLS: '',
    CLAUDE_MEM_SKIP_SUBAGENT_OBSERVATIONS: 'false',
    CLAUDE_MEM_SKIP_AGENT_TYPES: '',
    CLAUDE_MEM_LOCAL_MIRROR_ENABLED: 'true',
    CLAUDE_MEM_CAPTURE_SUBAGENT_SUMMARIES: 'true',
    CLAUDE_MEM_CAPTURE_ADVISOR_CALLS: 'true',
    CLAUDE_MEM_OBSERVER_ENABLED: 'true',
  };
  loggerSpies = (['info', 'debug', 'warn', 'error', 'dataIn'] as const)
    .map(level => spyOn(logger, level).mockImplementation(() => {}));
});

afterEach(() => {
  loggerSpies.forEach(s => s.mockRestore());
  tempSpool.restore();
});

afterAll(() => {
  mock.module('../../../src/shared/hook-settings.js', () => realHookSettingsSnapshot);
  mock.module('../../../src/shared/worker-utils.js', () => realWorkerUtilsSnapshot);
  mock.module('../../../src/services/hooks/runtime-selector.js', () => realRuntimeSelectorSnapshot);
  mock.module('../../../src/shared/observed-billing.js', () => realObservedBillingSnapshot);
});

describe('local mirroring & subagent capture in server runtime', () => {
  it('mirrors server-mode subagent observations locally to the spool', async () => {
    await observationHandler.execute({
      sessionId: 'sess-mirror-1',
      cwd: '/tmp/proj',
      platform: 'claude-code',
      toolName: 'TodoWrite',
      toolInput: { todos: ['verify'] },
      toolResponse: { ok: true },
      agentId: 'sub-1',
      agentType: 'Explore',
    });

    expect(serverCalls).toEqual(['recordEvent']);
    const entries = await spooledEntries('observation');
    expect(entries).toHaveLength(1);
    expect(entries[0].payload).toMatchObject({
      contentSessionId: 'sess-mirror-1',
      toolName: 'TodoWrite',
      agentId: 'sub-1',
      agentType: 'Explore',
    });
  });

  it('captures subagent summarize events and mirrors them locally in server runtime', async () => {
    await summarizeHandler.execute({
      sessionId: 'sess-mirror-2',
      cwd: '/tmp/proj',
      platform: 'claude-code',
      agentId: 'sub-2',
      agentType: 'Plan',
      lastAssistantMessage: 'Subagent finished architecture summary.',
    });

    expect(serverCalls).toEqual(['startSession', 'recordEvent', 'endSession']);
    const entries = await spooledEntries('summarize');
    expect(entries).toHaveLength(1);
    expect(entries[0].payload).toMatchObject({
      contentSessionId: 'sess-mirror-2',
      agentId: 'sub-2',
      lastAssistantMessage: 'Subagent finished architecture summary.',
    });
  });

  it('mirrors session_end and subagent_stop events locally even in server runtime', async () => {
    await sessionEndHandler.execute({
      sessionId: 'sess-mirror-3',
      cwd: '/tmp/proj',
      platform: 'claude-code',
    });
    await subagentStopHandler.execute({
      sessionId: 'sess-mirror-3',
      cwd: '/tmp/proj',
      platform: 'claude-code',
      agentId: 'sub-3',
      agentType: 'Explore',
    });

    expect(await spooledEntries('session_end')).toHaveLength(1);
    expect(await spooledEntries('subagent_stop')).toHaveLength(1);
  });
});
