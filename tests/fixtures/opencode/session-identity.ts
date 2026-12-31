import { strict as assert } from 'node:assert';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spyOn } from 'bun:test';

const version = process.argv[3];
const sessionID = 'ses_owned_resume';
const cwd = process.env.CLAUDE_MEM_DATA_DIR!;
const withAttachment = process.argv.includes('--attachment');
const withComment = process.argv.includes('--comment');
const repeated = process.argv.includes('--repeat');
const semanticInject = withAttachment || withComment;
const commentPath = 'src/config.ts';
const comment = 'Keep this default consistent with the worker.';
const commentText = `The user made the following comment regarding line 7 of ${commentPath}: ${comment}`;

function hasComment(turn: number): boolean {
  return withComment && turn === (withAttachment ? 1 : 2);
}

function bodyForTurn(turn: number): string {
  if (repeated) return 'continue';
  if (withAttachment && turn === 1) return 'Review @notes.txt before updating the config.';
  if (hasComment(turn)) return '';
  return `Owned continuation turn ${turn}`;
}

// OpenCode resolves the file before chat.message (v1.19.0 session/prompt.ts).
function expandedFileParts(filename: string, line?: number) {
  const filePath = join(cwd, filename);
  const url = pathToFileURL(filePath);
  if (line !== undefined) url.search = `start=${line}&end=${line}`;
  const readArgs = line === undefined ? { filePath } : { filePath, offset: line, limit: 1 };
  return [
    { type: 'text', synthetic: true, text: `Called the Read tool with the following input: ${JSON.stringify(readArgs)}` },
    { type: 'text', synthetic: true, text: `Contents of ${filename}` },
    { type: 'file', mime: 'text/plain', url: url.href, filename },
  ];
}

if (process.argv[2] === 'emit') {
  // Each invocation is a new host process, with no prior plugin module state.
  const { default: plugin } = await import(process.env.CLAUDE_MEM_OPENCODE_MODULE || '../../../src/integrations/opencode-plugin/index.ts');
  const turn = Number(process.argv[4]);
  const prompt = bodyForTurn(turn);
  if (version === 'v1') {
    const hooks = await plugin.server({ directory: cwd, client: { session: { messages: async () => ({ data: [
      { info: { role: 'assistant', time: { completed: Date.now() } }, parts: [{ type: 'text', text: `Finished turn ${turn}` }] },
    ] }) } } });
    // v1.19.6 build-request-parts.ts adds a synthetic comment note and its
    // referenced file after the typed text and any @file mentions.
    const parts = [
      ...(prompt ? [{ type: 'text', text: prompt }] : []),
      ...(repeated ? [{ type: 'text', text: 'ignored context', ignored: true }] : []),
      ...(withAttachment && turn === 1 ? expandedFileParts('notes.txt') : []),
      ...(hasComment(turn) ? [{
        type: 'text', synthetic: true, text: commentText,
        metadata: { opencodeComment: {
          path: commentPath, selection: { startLine: 7, startChar: 0, endLine: 7, endChar: 12 }, comment, origin: 'file',
        } },
      }, ...expandedFileParts(commentPath, 7)] : []),
    ];
    await hooks['chat.message']({}, { message: { role: 'user', sessionID, id: repeated ? `msg_${turn}` : undefined }, parts });
    if (semanticInject) await hooks['experimental.chat.system.transform']({ sessionID }, { system: [] });
    await hooks['tool.execute.after']({ tool: 'ownedTool', sessionID, callID: `owned-call-${turn}`, args: { turn } }, { output: `Owned result ${turn}`, title: 'Owned tool', metadata: {} });
    await hooks.event({ event: { type: 'session.idle', properties: { sessionID } } });
  } else {
    const hooks = new Map<string, (event: any) => Promise<void>>();
    const register = (domain: string) => async (name: string, callback: (event: any) => Promise<void>) => {
      hooks.set(`${domain}.${name}`, callback);
      return { dispose: async () => {} };
    };
    const cleanup = await plugin.setup({ location: { directory: cwd }, tool: { hook: register('tool') }, session: { hook: register('session') } });
    try {
      await hooks.get('session.prompt')!({ sessionID, messageID: `msg_${turn}`, prompt: { text: prompt }, delivery: 'immediate' });
      await hooks.get('tool.execute.after')!({ tool: 'ownedTool', sessionID, id: `owned-call-${turn}`, input: { turn }, status: 'completed', result: { content: [{ type: 'text', text: `Owned result ${turn}` }] } });
    } finally { await cleanup(); }
  }
} else {
  const [{ default: express }, { SessionStore }, { SessionManager }, { SessionRoutes }, { setIngestContext }, { SettingsDefaultsManager }] = await Promise.all([
    import('express'), import('../../../src/services/sqlite/SessionStore.js'), import('../../../src/services/worker/SessionManager.js'),
    import('../../../src/services/worker/http/routes/SessionRoutes.js'), import('../../../src/services/worker/http/shared.js'), import('../../../src/shared/SettingsDefaultsManager.js'),
  ]);
  const store = new SessionStore(':memory:');
  const unrelated = store.createSDKSession(sessionID, 'other-platform', 'Unrelated Claude session', undefined, 'claude');
  const db: any = { getSessionStore: () => store, getSessionById: (id: number) => store.getSessionById(id), getCloudSync: () => null };
  const manager = new SessionManager(db);
  const events: any = { broadcastNewPrompt() {}, broadcastSessionStarted() {}, broadcastObservationQueued() {} };
  const routes = new SessionRoutes(manager, db, {} as any, {} as any, {} as any, events, {} as any, {} as any);
  // These are real capture routes and stores; no observer model is needed to
  // check session identity or the prompt number handed to the RAM buffer.
  const generator = spyOn(routes, 'ensureGeneratorRunning').mockResolvedValue(undefined);
  const summaries = spyOn(manager, 'queueSummarize');
  setIngestContext({ dbManager: db, sessionManager: manager, eventBroadcaster: events, ensureGeneratorRunning: async () => {} });
  const semanticQueries: string[] = [];
  const app = express(); app.use(express.json()); routes.setupRoutes(app);
  app.get('/api/context/inject', (_req, res) => res.send(''));
  app.post('/api/context/semantic', (req, res) => {
    semanticQueries.push(req.body.q);
    res.json({ context: '' });
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  writeFileSync(join(cwd, 'settings.json'), JSON.stringify({ ...SettingsDefaultsManager.getAllDefaults(),
    CLAUDE_MEM_WORKER_HOST: '127.0.0.1', CLAUDE_MEM_WORKER_PORT: String(address.port), CLAUDE_MEM_OBSERVE_BARE_PROMPTS: 'false', CLAUDE_MEM_MEDIA_CAPTURE_ENABLED: 'false',
    CLAUDE_MEM_SEMANTIC_INJECT: String(semanticInject),
  }));
  try {
    for (const turn of [1, 2]) {
      const child = Bun.spawn([
        process.execPath, import.meta.path, 'emit', version, String(turn), ...process.argv.slice(4),
      ], {
        env: { ...process.env, CLAUDE_MEM_WORKER_HOST: '127.0.0.1', CLAUDE_MEM_WORKER_PORT: String(address.port) }, stdout: 'pipe', stderr: 'pipe',
      });
      const exit = await child.exited;
      const output = await new Response(child.stdout).text() + await new Response(child.stderr).text();
      assert.equal(exit, 0, output);
    }
    const sessions = store.db.query("SELECT id, content_session_id, platform_source FROM sdk_sessions WHERE platform_source = 'opencode'").all() as any[];
    const prompts = store.db.query('SELECT content_session_id, prompt_number FROM user_prompts ORDER BY id').all();
    console.log(JSON.stringify({ version, sessions, prompts }));
    assert.equal(sessions.length, 1, 'resuming one native session must not create another memory session');
    assert.equal(sessions[0].content_session_id, sessionID);
    assert.equal(sessions[0].platform_source, 'opencode');
    assert.equal(store.getSessionById(unrelated)?.user_prompt, 'Unrelated Claude session');
    assert.notEqual(sessions[0].id, unrelated);
    assert.deepEqual(prompts, [1, 2].map(prompt_number => ({ content_session_id: sessionID, prompt_number })));
    const expectedPrompts = [1, 2].map(turn => [bodyForTurn(turn), hasComment(turn) ? commentText : ''].filter(Boolean).join('\n'));
    assert.deepEqual([1, 2].map(turn => store.getUserPrompt(sessionID, turn, sessions[0].id)), expectedPrompts);
    assert.equal(store.getSessionById(sessions[0].id)?.user_prompt, expectedPrompts[0]);
    if (semanticInject) assert.deepEqual(semanticQueries, expectedPrompts);
    assert.equal(manager.getSession(sessions[0].id)?.lastPromptNumber, 2);
    assert.equal(manager.getMessageBuffer().peekTypes(sessions[0].id).filter(message => message.message_type === 'observation').length, 2);
    const tools = store.db.query('SELECT content_session_id, session_db_id, prompt_number FROM tool_uses ORDER BY id').all();
    assert.deepEqual(tools, [1, 2].map(prompt_number => ({ content_session_id: sessionID, session_db_id: sessions[0].id, prompt_number })));
    if (repeated) {
      const buffer = manager.getMessageBuffer();
      for (const turn of [1, 2]) {
        const observation = buffer.claimNextMatching(sessions[0].id, msg => msg.type === 'observation', () => true);
        assert.equal(observation?.prompt_number, turn);
      }
      const rows = store.db.query('SELECT id, native_prompt_id FROM user_prompts ORDER BY prompt_number')
        .all() as Array<{ id: number; native_prompt_id: string }>;
      assert.deepEqual(rows.map(row => row.native_prompt_id), ['msg_1', 'msg_2']);
      const claimedHookRowIds = new Set<number>();
      for (const row of rows) {
        const imported = store.importTranscriptUserPrompt({
          platformSource: 'opencode', contentSessionId: sessionID, project: 'fixture',
          nativePromptId: row.native_prompt_id, promptText: 'continue', createdAtEpoch: Date.now() - 60_000,
          hookMatchWindowMs: 1000, claimedHookRowIds,
        });
        assert.deepEqual(imported, { reason: 'recorded-by-hook', hookRowId: row.id });
      }
    }
    if (version === 'v1') {
      assert.deepEqual(summaries.mock.calls.map(call => [call[0], call[1], call[2]]), [1, 2].map(turn => [sessions[0].id, `Finished turn ${turn}`, turn]));
    }
  } finally {
    for (const { id } of store.db.query('SELECT id FROM sdk_sessions').all() as { id: number }[]) manager.removeSessionImmediate(id);
    generator.mockRestore(); summaries.mockRestore();
    await new Promise<void>(resolve => server.close(() => resolve())); store.close();
  }
}
