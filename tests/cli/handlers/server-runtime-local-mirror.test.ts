import { afterAll, afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import * as realHookSettings from '../../../src/shared/hook-settings.js';
import * as realRuntimeSelector from '../../../src/services/hooks/runtime-selector.js';
import * as realWorkerUtils from '../../../src/shared/worker-utils.js';
import * as realProjectName from '../../../src/utils/project-name.js';

const realHookSettingsSnapshot = { ...realHookSettings };
const realRuntimeSelectorSnapshot = { ...realRuntimeSelector };
const realWorkerUtilsSnapshot = { ...realWorkerUtils };
const realProjectNameSnapshot = { ...realProjectName };

let localMirrorEnabled = false;
let localInitResult: unknown;
let localInitFellBack = false;
const serverCalls: string[] = [];
const workerCalls: Array<{ path: string; method: string; body: unknown }> = [];

mock.module('../../../src/shared/hook-settings.js', () => ({
  ...realHookSettingsSnapshot,
  loadFromFileOnce: () => ({
    ...realHookSettingsSnapshot.loadFromFileOnce(),
    CLAUDE_MEM_LOCAL_MIRROR_ENABLED: localMirrorEnabled ? 'true' : 'false',
    CLAUDE_MEM_SEMANTIC_INJECT: 'true',
    CLAUDE_MEM_SEMANTIC_INJECT_LIMIT: '5',
    CLAUDE_MEM_SEMANTIC_INJECT_FORMAT: 'compact',
    CLAUDE_MEM_RULES_INJECT_MODE: 'off',
    CLAUDE_MEM_TOP_OF_MIND: 'false',
    CLAUDE_MEM_REPO_RECALL_PAUSED: 'true',
    CLAUDE_MEM_OBSERVE_BARE_PROMPTS: 'false',
    CLAUDE_MEM_EXCLUDED_PROJECTS: '',
  }),
}));

mock.module('../../../src/services/hooks/runtime-selector.js', () => ({
  ...realRuntimeSelectorSnapshot,
  resolveRuntimeContext: () => ({
    runtime: 'server',
    projectId: 'proj-1',
    serverBaseUrl: 'http://server.test',
    client: {
      startSession: async () => {
        serverCalls.push('startSession');
        return { session: { id: 'srv-1' } };
      },
      recordEvent: async () => {
        serverCalls.push('recordEvent');
        return { ok: true };
      },
      endSession: async () => {
        serverCalls.push('endSession');
        return { ok: true };
      },
      semanticContext: async () => {
        serverCalls.push('semanticContext');
        return { context: 'server context block', count: 1 };
      },
    },
  }),
}));

mock.module('../../../src/shared/worker-utils.js', () => ({
  ...realWorkerUtilsSnapshot,
  ensureWorkerRunning: async () => true,
  isWorkerFallback: () => false,
  executeWithWorkerFallback: async (path: string, method: string, body: unknown) => {
    workerCalls.push({ path, method, body });
    if (path === '/api/sessions/init') {
      return {
        sessionDbId: 77,
        promptNumber: 1,
        skipped: false,
        accessRequests: 'team request block',
      };
    }
    return { status: 'accepted' };
  },
  workerHttpRequest: async () => new Response('{"status":"ok"}', { status: 202 }),
}));

mock.module('../../../src/utils/project-name.js', () => ({
  ...realProjectNameSnapshot,
  getProjectContext: () => ({
    primary: 'mirror-test-project',
    parent: null,
    isWorktree: false,
    allProjects: ['mirror-test-project'],
  }),
}));

afterAll(() => {
  mock.module('../../../src/shared/hook-settings.js', () => realHookSettingsSnapshot);
  mock.module('../../../src/services/hooks/runtime-selector.js', () => realRuntimeSelectorSnapshot);
  mock.module('../../../src/shared/worker-utils.js', () => realWorkerUtilsSnapshot);
  mock.module('../../../src/utils/project-name.js', () => realProjectNameSnapshot);
});

import { fileEditHandler } from '../../../src/cli/handlers/file-edit.js';
import { observationHandler } from '../../../src/cli/handlers/observation.js';
import { recordSessionPrompt, sessionInitHandler, setSessionInitDependenciesForTesting } from '../../../src/cli/handlers/session-init.js';
import { summarizeHandler } from '../../../src/cli/handlers/summarize.js';
import { sessionEndHandler } from '../../../src/cli/handlers/session-end.js';
import { subagentStopHandler } from '../../../src/cli/handlers/subagent-stop.js';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';
import { validateSettings } from '../../../src/services/worker/http/routes/settings-validation.js';
import { logger } from '../../../src/utils/logger.js';
import { spooledEntries, useTempHookSpoolDataDir } from '../../helpers/temp-hook-spool.js';

describe('Server runtime local mirror opt-in', () => {
  let tempSpool: ReturnType<typeof useTempHookSpoolDataDir>;
  let loggerSpies: ReturnType<typeof spyOn>[] = [];

  beforeEach(() => {
    tempSpool = useTempHookSpoolDataDir();
    serverCalls.length = 0;
    workerCalls.length = 0;
    localMirrorEnabled = false;
    localInitFellBack = false;
    localInitResult = { sessionDbId: 77, promptNumber: 1, skipped: false, accessRequests: 'team request block' };
    setSessionInitDependenciesForTesting({
      loadFromFileOnce: () => ({
        ...realHookSettingsSnapshot.loadFromFileOnce(),
        CLAUDE_MEM_LOCAL_MIRROR_ENABLED: localMirrorEnabled ? 'true' : 'false',
        CLAUDE_MEM_SEMANTIC_INJECT: 'true',
        CLAUDE_MEM_SEMANTIC_INJECT_LIMIT: '5',
        CLAUDE_MEM_SEMANTIC_INJECT_FORMAT: 'compact',
        CLAUDE_MEM_RULES_INJECT_MODE: 'off',
        CLAUDE_MEM_TOP_OF_MIND: 'false',
        CLAUDE_MEM_REPO_RECALL_PAUSED: 'true',
        CLAUDE_MEM_OBSERVE_BARE_PROMPTS: 'false',
        CLAUDE_MEM_EXCLUDED_PROJECTS: '',
      }),
      resolveRuntimeContext: () => ({
        runtime: 'server',
        projectId: 'proj-1',
        serverBaseUrl: 'http://server.test',
        client: {
          startSession: async () => {
            serverCalls.push('startSession');
            return { session: { id: 'srv-1' } };
          },
          recordEvent: async () => {
            serverCalls.push('recordEvent');
            return { ok: true };
          },
          endSession: async () => {
            serverCalls.push('endSession');
            return { ok: true };
          },
          semanticContext: async () => {
            serverCalls.push('semanticContext');
            return { context: 'server context block', count: 1 };
          },
        } as unknown as realRuntimeSelector.ServerRuntimeContext['client'],
      }),
      executeWithWorkerFallback: async (path: string, method: string, body: unknown) => {
        workerCalls.push({ path, method, body });
        if (path === '/api/sessions/init') return localInitResult as never;
        return { status: 'accepted' } as never;
      },
      isWorkerFallback: () => localInitFellBack,
      shouldTrackProject: () => true,
    });
    loggerSpies = [
      spyOn(logger, 'debug').mockImplementation(() => {}),
      spyOn(logger, 'warn').mockImplementation(() => {}),
      spyOn(logger, 'info').mockImplementation(() => {}),
      spyOn(logger, 'error').mockImplementation(() => {}),
    ];
  });

  afterEach(() => {
    setSessionInitDependenciesForTesting();
    loggerSpies.forEach(s => s.mockRestore());
    tempSpool.restore();
  });

  it('defaults CLAUDE_MEM_LOCAL_MIRROR_ENABLED to false and validates booleans', () => {
    expect(SettingsDefaultsManager.getAllDefaults().CLAUDE_MEM_LOCAL_MIRROR_ENABLED).toBe('false');
    expect(validateSettings({ CLAUDE_MEM_LOCAL_MIRROR_ENABLED: 'true' }).valid).toBe(true);
    expect(validateSettings({ CLAUDE_MEM_LOCAL_MIRROR_ENABLED: 'false' }).valid).toBe(true);
    expect(validateSettings({ CLAUDE_MEM_LOCAL_MIRROR_ENABLED: '1' }).valid).toBe(false);
  });

  it('keeps server-runtime hooks remote-only when CLAUDE_MEM_LOCAL_MIRROR_ENABLED is off', async () => {
    await observationHandler.execute({
      sessionId: 'sess-mirror-off',
      cwd: process.cwd(),
      toolName: 'Read',
      toolInput: { file_path: 'README.md' },
      toolResponse: 'content',
      platform: 'claude-code',
    });
    const initRes = await sessionInitHandler.execute({
      sessionId: 'sess-mirror-off',
      cwd: process.cwd(),
      prompt: 'Please inspect the full server runtime configuration details',
      platform: 'claude-code',
    });
    await summarizeHandler.execute({
      sessionId: 'sess-mirror-off',
      cwd: process.cwd(),
      lastAssistantMessage: 'Done.',
      platform: 'claude-code',
    });
    await sessionEndHandler.execute({
      sessionId: 'sess-mirror-off',
      cwd: process.cwd(),
      platform: 'claude-code',
    });
    await subagentStopHandler.execute({
      sessionId: 'sess-mirror-off',
      agentId: 'agent-1',
      cwd: process.cwd(),
      platform: 'claude-code',
    });

    expect(serverCalls).toEqual(['recordEvent', 'startSession', 'semanticContext', 'startSession', 'recordEvent', 'endSession']);
    expect(workerCalls).toHaveLength(0);
    expect(await spooledEntries()).toHaveLength(0);
    expect(initRes.hookSpecificOutput?.additionalContext).toBe('server context block');
  });

  it('mirrors all server-runtime hooks locally when CLAUDE_MEM_LOCAL_MIRROR_ENABLED is true', async () => {
    localMirrorEnabled = true;

    await observationHandler.execute({
      sessionId: 'sess-mirror-on',
      cwd: process.cwd(),
      toolName: 'Read',
      toolInput: { file_path: 'README.md' },
      toolResponse: 'content',
      platform: 'claude-code',
    });
    const initRes = await sessionInitHandler.execute({
      sessionId: 'sess-mirror-on',
      cwd: process.cwd(),
      prompt: 'Please inspect the full server runtime configuration details',
      platform: 'claude-code',
    });
    await summarizeHandler.execute({
      sessionId: 'sess-mirror-on',
      cwd: process.cwd(),
      lastAssistantMessage: 'Done.',
      platform: 'claude-code',
    });
    await sessionEndHandler.execute({
      sessionId: 'sess-mirror-on',
      cwd: process.cwd(),
      platform: 'claude-code',
    });
    await subagentStopHandler.execute({
      sessionId: 'sess-mirror-on',
      agentId: 'agent-1',
      cwd: process.cwd(),
      platform: 'claude-code',
    });

    expect(serverCalls).toEqual(['recordEvent', 'startSession', 'semanticContext', 'startSession', 'recordEvent', 'endSession']);
    expect(workerCalls.some(c => c.path === '/api/sessions/init')).toBe(true);
    expect(workerCalls.some(c => c.path === '/api/context/semantic')).toBe(false);
    expect(initRes.hookSpecificOutput?.additionalContext).toContain('team request block');
    expect(initRes.hookSpecificOutput?.additionalContext).toContain('server context block');

    const entries = await spooledEntries();
    const kinds = entries.map(e => e.kind);
    expect(kinds).toContain('observation');
    expect(kinds).toContain('summarize');
    expect(kinds).toContain('session_end');
    expect(kinds).toContain('subagent_stop');
  });

  // The handler reads settings fresh because the transcript watcher calls it
  // too, so the cached settings stay off here and only the file changes.
  it.each([
    ['false', 0],
    ['true', 1],
  ] as const)('sends a file edit to the server once, with CLAUDE_MEM_LOCAL_MIRROR_ENABLED %s and %d local copies', async (mirror, localCopies) => {
    const settingsSpy = spyOn(SettingsDefaultsManager, 'loadFromFile').mockImplementation(() => ({
      ...SettingsDefaultsManager.getAllDefaults(),
      CLAUDE_MEM_LOCAL_MIRROR_ENABLED: mirror,
    }));
    const filePath = `${process.cwd()}/src/a.ts`;
    const edits = [{ oldText: 'before', newText: 'after' }];

    try {
      await fileEditHandler.execute({ sessionId: 'sess-file-edit', cwd: process.cwd(), filePath, edits, platform: 'cursor' });
    } finally {
      settingsSpy.mockRestore();
    }

    expect(serverCalls).toEqual(['recordEvent']);
    const entries = await spooledEntries();
    expect(entries).toHaveLength(localCopies);
    for (const entry of entries) {
      expect(entry).toMatchObject({
        kind: 'file_edit',
        payload: { contentSessionId: 'sess-file-edit', platformSource: 'cursor', toolName: 'write_file', toolInput: { filePath, edits } },
      });
    }
  });

  it.each([
    ['the worker is unreachable', { continue: true, reason: 'worker_unreachable' }, true],
    ['the worker sends a reply it cannot read', { unexpected: true }, false],
    ['the local session was deleted', { skipped: true, reason: 'session_deleted' }, false],
    ['the local worker skips a private prompt', { sessionDbId: 77, promptNumber: 1, skipped: true, reason: 'private' }, false],
  ] as const)('keeps the server context and the recorded prompt when %s', async (_case, reply, fellBack) => {
    localMirrorEnabled = true;
    localInitResult = reply;
    localInitFellBack = fellBack;
    const prompt = {
      sessionId: 'sess-mirror-local-failure',
      cwd: process.cwd(),
      prompt: 'Please inspect the full server runtime configuration details',
      platform: 'claude-code',
    };

    const result = await sessionInitHandler.execute(prompt);
    expect(result.hookSpecificOutput?.additionalContext).toBe('server context block');
    // The transcript watcher retries a prompt that was not recorded. The server has this one.
    await expect(recordSessionPrompt(prompt)).resolves.toMatchObject({ continue: true });
  });
});
