import { afterAll, afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { ModeManager } from '../../../src/services/domain/ModeManager.js';
import { Database } from 'bun:sqlite';
import { logger } from '../../../src/utils/logger.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { ingestObservation, setIngestContext } from '../../../src/services/worker/http/shared.js';

/**
 * #1468: the first GStack command a session runs switches it to code--gstack,
 * before that command's observation is recorded.
 */

const ENV = ['CLAUDE_MEM_SKIP_TOOLS', 'CLAUDE_MEM_SKIP_BASH_PATTERNS', 'CLAUDE_MEM_EXCLUDED_PROJECTS', 'CLAUDE_MEM_SKIP_SUBAGENT_OBSERVATIONS'];
let previous: Array<string | undefined>;
let store: SessionStore;
let calls: string[];
let setSessionMode: ReturnType<typeof mock>;
let spies: ReturnType<typeof spyOn>[] = [];

const base = { contentSessionId: 'gstack-ingest', platformSource: 'claude', cwd: '/tmp/gstack-ingest-project', toolResponse: { stdout: '' } };

beforeEach(() => {
  ModeManager.getInstance().loadMode('code');
  previous = ENV.map(key => process.env[key]);
  process.env.CLAUDE_MEM_SKIP_TOOLS = '';
  process.env.CLAUDE_MEM_SKIP_BASH_PATTERNS = '';
  process.env.CLAUDE_MEM_EXCLUDED_PROJECTS = '';
  process.env.CLAUDE_MEM_SKIP_SUBAGENT_OBSERVATIONS = 'false';
  spies = (['info', 'debug', 'warn'] as const).map(level => spyOn(logger, level).mockImplementation(() => {}));
  store = new SessionStore(new Database(':memory:'));
  calls = [];
  setSessionMode = mock((_id: number, mode: string) => { calls.push(`mode:${mode}`); return true; });
  setIngestContext({
    sessionManager: {
      queueObservation: (_id: number, message: { toolUseId?: string }) => { calls.push(`queue:${message.toolUseId}`); return 1; },
      setSessionMode,
    } as any,
    dbManager: { getSessionStore: () => store } as any,
    eventBroadcaster: { broadcastObservationQueued: () => {} } as any,
  });
  const id = store.createSDKSession(base.contentSessionId, 'gstack-ingest-project', '', undefined, 'claude');
  store.saveUserPrompt(base.contentSessionId, 1, 'run office hours', id);
});

afterEach(() => {
  store.close();
  spies.forEach(spy => spy.mockRestore());
  ENV.forEach((key, i) => previous[i] === undefined ? delete process.env[key] : process.env[key] = previous[i]);
});

afterAll(() => {
  ModeManager.getInstance().loadMode('code');
});

describe('GStack switch on ingest', () => {
  it('switches the session to code--gstack when a GStack command is captured', async () => {
    const result = await ingestObservation({
      ...base,
      toolName: 'Bash',
      toolUseId: 'gstack-preamble',
      toolInput: { command: '~/.claude/skills/gstack/bin/gstack-update-check 2>/dev/null || true' },
      enqueuedAtEpochMs: Date.now(),
    });
    expect(result.ok).toBe(true);
    expect(setSessionMode).toHaveBeenCalledTimes(1);
    expect(setSessionMode.mock.calls[0][1]).toBe('code--gstack');
    expect(setSessionMode.mock.calls[0][2]).toBe('gstack');
    expect(calls).toEqual(['queue:gstack-preamble', 'mode:code--gstack']);
  });

  it('keeps a global mode that already records GStack', async () => {
    ModeManager.getInstance().loadMode('gstack');
    try {
      await ingestObservation({
        ...base,
        toolName: 'Bash',
        toolUseId: 'gstack-preamble-global',
        toolInput: { command: '~/.claude/skills/gstack/bin/gstack-config get proactive' },
        enqueuedAtEpochMs: Date.now(),
      });
      expect(setSessionMode).not.toHaveBeenCalled();
    } finally {
      ModeManager.getInstance().loadMode('code');
    }
  });

  it('leaves the mode alone for ordinary commands', async () => {
    await ingestObservation({
      ...base,
      toolName: 'Bash',
      toolUseId: 'plain',
      toolInput: { command: 'npm test' },
      enqueuedAtEpochMs: Date.now(),
    });
    expect(setSessionMode).not.toHaveBeenCalled();
  });
});
