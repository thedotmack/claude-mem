import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';
import { museCodeAdapter } from '../../../src/cli/adapters/muse-code.js';
import { getEventHandler } from '../../../src/cli/handlers/index.js';
import { contextHandler } from '../../../src/cli/handlers/context.js';
import type { NormalizedHookInput } from '../../../src/cli/types.js';

const fixture = JSON.parse(
  readFileSync(join(import.meta.dir, '..', '..', 'fixtures', 'hosts', 'muse-code-hooks.json'), 'utf-8'),
);

// Muse sends no transcript, so the subagent counts as fresh and gets the timeline.
function museSubagentStart(): NormalizedHookInput {
  const { env, payload } = fixture.payloads.SubagentStartUser;
  Object.assign(process.env, env);
  return { ...museCodeAdapter.normalizeInput(payload), platform: 'muse-code' };
}

describe('Muse Code SubagentStart', () => {
  let contextSpy: ReturnType<typeof spyOn>;
  const savedEnv = { session: process.env.MUSE_SESSION_ID, thread: process.env.MUSE_THREAD_ID };

  beforeEach(() => {
    contextSpy = spyOn(contextHandler, 'execute');
  });
  afterEach(() => {
    contextSpy.mockRestore();
    for (const [key, value] of [['MUSE_SESSION_ID', savedEnv.session], ['MUSE_THREAD_ID', savedEnv.thread]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('gives the subagent the memory timeline, newlines intact', async () => {
    const timeline = '# Memory\n\n| id | title |\r\n| 1 | Rate table |';
    contextSpy.mockImplementation(async () => ({
      hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: timeline },
    }));

    const result = await getEventHandler('subagent-context').execute(museSubagentStart());

    expect(museCodeAdapter.formatOutput(result)).toEqual({
      hookSpecificOutput: { hookEventName: 'SubagentStart', additionalContext: timeline },
    });
    expect(contextSpy).toHaveBeenCalledTimes(1);
  });

  it('sends no hookSpecificOutput when there is no timeline', async () => {
    contextSpy.mockImplementation(async () => ({
      hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: '' },
    }));

    const result = await getEventHandler('subagent-context').execute(museSubagentStart());

    expect(result.hookSpecificOutput).toBeUndefined();
    expect(museCodeAdapter.formatOutput(result)).toEqual({});
  });
});
