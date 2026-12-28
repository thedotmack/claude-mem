import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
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

// The `prompt` UserPromptSubmit gets in VS Code: the open file or the selected
// lines, then what was typed. This selection is longer than the 4,000
// characters claude-mem stores of a prompt.
const OPEN_FILE = '<ide_opened_file>The user opened the file c:\\work\\shop\\src\\login.ts in the IDE. This may or may not be related to the current task.</ide_opened_file>\n';
const SELECTION = `<ide_selection>The user selected the lines 1 to 200 from c:\\work\\shop\\src\\login.ts:\n${'if (!ok) throw new Error("login");\n'.repeat(200)}\n\nThis may or may not be related to the current task.</ide_selection>\n`;

// Through the real adapter, session-init handler, session routes and SQLite.
describe('prompts from VS Code', () => {
  const cleanup: Array<() => unknown> = [];
  let store: SessionStore;
  let cwd: string;
  let post: (route: string, body: unknown) => Promise<unknown>;

  beforeEach(async () => {
    cwd = mkdtempSync(join(tmpdir(), 'claude-mem-editor-context-'));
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
    // No observer runs here: these tests are about what is recorded.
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
    ...claudeCodeAdapter.normalizeInput({ session_id: 'vscode', cwd, hook_event_name: 'UserPromptSubmit', prompt }),
    platform: 'claude-code',
  });
  const read = (toolUseId: string) => post('/api/sessions/observations', {
    contentSessionId: 'vscode', platformSource: 'claude', cwd, tool_use_id: toolUseId,
    tool_name: 'Read', tool_input: { file_path: join(cwd, 'login.ts') }, tool_response: 'export {}',
  });
  const recorded = (column: string, table: string) => store.db.query<Record<string, string>, []>(
    `SELECT ${column} FROM ${table} ORDER BY id`).all().map(row => row[column]);

  it('records what was typed, not the open file or the selected lines', async () => {
    await submit(OPEN_FILE + 'why does the login page reject a valid password');
    await submit(SELECTION + 'explain this check');
    await submit(OPEN_FILE + '/claude-mem:mem-search login');
    expect(recorded('prompt_text', 'user_prompts')).toEqual([
      'why does the login page reject a valid password', 'explain this check', '/claude-mem:mem-search login',
    ]);
  });

  it('keeps the latest user request through internal Claude messages at both entry points', async () => {
    await submit('Keep the draft private.');
    const send = post;
    const calls = mock(send);
    post = calls;
    const notification = '<task-notification><summary>Done</summary></task-notification>';
    const report = '<agent-message from="Explore">Found the draft.</agent-message>';
    const frames = [
      notification,
      notification + '\n<system-reminder>Check the task</system-reminder>',
      report,
      '<cross-session-message>Another session finished.</cross-session-message>',
    ];
    for (const prompt of frames) await submit(prompt);
    expect(calls).not.toHaveBeenCalled();

    // A client can post directly to the worker without running the hook.
    for (const prompt of frames) {
      expect(await send('/api/sessions/init', {
        contentSessionId: 'vscode', platformSource: 'claude', cwd, prompt,
      })).toEqual({ skipped: true, reason: 'internal_protocol' });
    }
    const history = store.getMainThreadPrompts('vscode', 'claude')!;
    expect(history.prompts.map(row => row.text)).toEqual(['Keep the draft private.']);

    const correction = `${report}\nWait for my review.\n${report}`;
    await submit(OPEN_FILE + correction + '\n<system-reminder>Check the task</system-reminder>');
    expect(recorded('prompt_text', 'user_prompts')).toEqual(['Keep the draft private.', correction]);
  });

  it('keeps a private prompt private while a file is open', async () => {
    await submit(OPEN_FILE + 'list the open tickets');
    await read('toolu_public');
    await submit(OPEN_FILE + '<private>draft the layoff letters</private>');
    await read('toolu_private');
    expect(recorded('prompt_text', 'user_prompts')).toEqual(['list the open tickets']);
    expect(recorded('tool_use_id', 'tool_uses')).toEqual(['toolu_public']);
  });

  it('records an image sent without text as a media prompt', async () => {
    await submit(OPEN_FILE.trimEnd());
    expect(recorded('prompt_text', 'user_prompts')).toEqual(['[media prompt]']);
  });
});
