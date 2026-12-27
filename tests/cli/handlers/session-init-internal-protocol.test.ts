import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import express from 'express';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { claudeCodeAdapter } from '../../../src/cli/adapters/claude-code.js';
import { sessionInitHandler, setSessionInitDependenciesForTesting } from '../../../src/cli/handlers/session-init.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import type { DatabaseManager } from '../../../src/services/worker/DatabaseManager.js';
import { SessionManager } from '../../../src/services/worker/SessionManager.js';
import { SessionRoutes } from '../../../src/services/worker/http/routes/SessionRoutes.js';
import { setIngestContext } from '../../../src/services/worker/http/shared.js';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';
import { buildCompactionNote } from '../../../src/shared/compaction-note.js';

// Through the real adapter, session-init handler, session routes and SQLite.
// Internal protocol messages arriving beside reminders or wrapped in a message
// tag must not replace the latest user request in the compaction note (#8281).
describe('internal protocol payloads after a user request', () => {
  const cleanup: Array<() => unknown> = [];
  let store: SessionStore;
  let cwd: string;
  let post: (route: string, body: unknown) => Promise<unknown>;

  beforeEach(async () => {
    cwd = mkdtempSync(join(tmpdir(), 'claude-mem-internal-protocol-'));
    cleanup.push(() => rmSync(cwd, { recursive: true, force: true }));
    const settings = spyOn(SettingsDefaultsManager, 'loadFromFile')
      .mockImplementation(() => SettingsDefaultsManager.getAllDefaults());
    cleanup.push(() => settings.mockRestore());
    store = new SessionStore(':memory:');
    cleanup.push(() => store.close());
    const dbManager = {
      getSessionStore: () => store,
      getSessionById: (id: number) => store.getSessionById(id),
      getCloudSync: () => null,
    } as unknown as DatabaseManager;
    const sessionManager = new SessionManager(dbManager);
    cleanup.push(() => sessionManager.shutdownAll());
    const broadcaster = { broadcastNewPrompt() {}, broadcastSessionStarted() {}, broadcastObservationQueued() {} } as never;
    const routes = new SessionRoutes(sessionManager, dbManager, {} as never, {} as never, {} as never,
      broadcaster, {} as never, {} as never);
    routes.ensureGeneratorRunning = async () => {};
    setIngestContext({ sessionManager, dbManager, eventBroadcaster: broadcaster, ensureGeneratorRunning: async () => {} });
    const app = express();
    app.use(express.json());
    routes.setupRoutes(app);
    const server = app.listen(0, '127.0.0.1');
    cleanup.push(() => new Promise<void>(resolve => server.close(() => resolve())));
    await new Promise<void>((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
    const { port } = server.address() as { port: number };
    post = async (route, body) => {
      const response = await fetch(`http://127.0.0.1:${port}${route}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      expect(response.ok).toBe(true);
      return response.json();
    };
    setSessionInitDependenciesForTesting({
      shouldTrackProject: () => true,
      loadFromFileOnce: () => ({ CLAUDE_MEM_SEMANTIC_INJECT: 'false' }),
      resolveRuntimeContext: () => ({ runtime: 'worker' }),
      isWorkerFallback: () => false,
      readHookEnvironment: () => ({}),
      executeWithWorkerFallback: async (apiPath: string, _method: string, body: unknown) => post(apiPath, body),
    });
  });

  afterEach(async () => {
    setSessionInitDependenciesForTesting();
    for (const release of cleanup.splice(0).reverse()) await release();
  });

  const submit = (prompt: string) => sessionInitHandler.execute({
    ...claudeCodeAdapter.normalizeInput({ session_id: 'protocol', cwd, hook_event_name: 'UserPromptSubmit', prompt }),
    platform: 'claude-code',
  });

  const cases: Array<[string, string]> = [
    ['a bare notification', '<task-notification><summary>1</summary></task-notification>'],
    ['a notification with a reminder', '<task-notification><summary>1</summary></task-notification>\n<system-reminder>2</system-reminder>'],
    ['an agent message', '<agent-message>3</agent-message>'],
    ['a cross-session message', '<cross-session-message>4</cross-session-message>'],
  ];

  for (const [name, payload] of cases) {
    it(`keeps the user's request latest after ${name}`, async () => {
      await submit('A');
      await submit(payload);
      const recorded = store.db.query<Record<string, string>, []>(
        'SELECT prompt_text FROM user_prompts ORDER BY id').all().map(row => row.prompt_text);
      expect(recorded).toEqual(['A']);
      const history = store.getMainThreadPrompts('protocol', 'claude');
      expect(history).not.toBeNull();
      const note = buildCompactionNote({ ...history!, renderWorkState: () => '', characterLimit: 4000 });
      expect(note).toContain('First and latest recorded request (prompt #1)');
      expect(note).toContain('> A');
      expect(note).not.toContain('task-notification');
      expect(note).not.toContain('agent-message');
      expect(note).not.toContain('cross-session-message');
    });
  }

  it('keeps a person quoting a wrapper as their own prompt', async () => {
    await submit('A');
    await submit('please summarize this: <agent-message>3</agent-message>');
    const recorded = store.db.query<Record<string, string>, []>(
      'SELECT prompt_text FROM user_prompts ORDER BY id').all().map(row => row.prompt_text);
    expect(recorded).toEqual(['A', 'please summarize this: <agent-message>3</agent-message>']);
    const history = store.getMainThreadPrompts('protocol', 'claude');
    const note = buildCompactionNote({ ...history!, renderWorkState: () => '', characterLimit: 4000 });
    expect(note).toContain('Latest recorded request (prompt #2)');
    expect(note).toContain('> please summarize this: <agent-message>3</agent-message>');
  });
});
