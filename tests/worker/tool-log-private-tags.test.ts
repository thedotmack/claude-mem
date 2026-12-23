import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SessionManager } from '../../src/services/worker/SessionManager.js';
import { logger } from '../../src/utils/logger.js';

// The queue line names the tool and its input. #6902 fixed the PostToolUse hook
// line to strip <private> blocks after redacting; this one ran redaction alone,
// so a Bash command carrying a private block reached the log, the viewer and a
// bug-report bundle. Same rule now: redact, then strip.

const CANARY = 'private-canary-2f4c';

let infoLines: string[] = [];
let spies: ReturnType<typeof spyOn>[] = [];

beforeEach(() => {
  infoLines = [];
  spies = ['info', 'debug', 'warn', 'error'].map((method) =>
    spyOn(logger, method as 'info').mockImplementation((...args: unknown[]) => {
      if (method === 'info' || method === 'debug') infoLines.push(String(args[1]));
    }),
  );
});

afterEach(() => {
  for (const spy of spies) spy.mockRestore();
});

describe('the queue log line keeps <private> tool input out of the log', () => {
  it('does not write the private block to the ENQUEUED line', () => {
    const root = mkdtempSync(join(tmpdir(), 'cm-queue-private-'));
    const store = new SessionStore(join(root, 'memory.db'), { syncOpsEnabled: false });
    const id = 'session-queue-private';
    const sessionDbId = store.createSDKSession(id, 'project', 'Ship it.', undefined, 'claude');
    store.saveUserPrompt(id, 1, 'Ship it.', sessionDbId);

    const dbManager = { getSessionStore: () => store, getSessionById: (key: number) => store.getSessionById(key) };
    const sessionManager = new SessionManager(dbManager as never);

    sessionManager.queueObservation(sessionDbId, {
      tool_name: 'Bash',
      tool_input: { command: `echo <private>${CANARY}</private>` },
      tool_response: 'ok',
      prompt_number: 1,
      cwd: root,
    });

    const log = infoLines.join('\n');
    expect(log).toContain('ENQUEUED');
    expect(log).not.toContain(CANARY);
    store.close();
  });
});
