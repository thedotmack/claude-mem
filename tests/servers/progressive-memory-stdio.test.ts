import { describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import express from 'express';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../src/services/sqlite/SessionSearch.js';
import { SearchManager } from '../../src/services/worker/SearchManager.js';
import { FormattingService } from '../../src/services/worker/FormattingService.js';
import { TimelineService } from '../../src/services/worker/TimelineService.js';
import { ModeManager } from '../../src/services/domain/ModeManager.js';
import { SearchRoutes } from '../../src/services/worker/http/routes/SearchRoutes.js';
import { DataRoutes } from '../../src/services/worker/http/routes/DataRoutes.js';
import { MemoryRoutes } from '../../src/services/worker/http/routes/MemoryRoutes.js';
import { WorkStateRoutes } from '../../src/services/worker/http/routes/WorkStateRoutes.js';
import type { DatabaseManager } from '../../src/services/worker/DatabaseManager.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { join } from 'node:path';
import { mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';

function modelText(result: CallToolResult): string {
  expect(result.structuredContent).toBeUndefined();
  const text = result.content.filter(block => block.type === 'text').map(block => block.text).join('\n');
  expect(() => JSON.parse(text)).toThrow();
  return text;
}

describe('built local MCP Dumb search stdio integration', () => {
  it('advertises Dumb search, restores the layered tools and delivers curated text through the real stdio transport', async () => {
    ModeManager.getInstance().loadMode('code');
    const db = new Database(':memory:');
    const store = new SessionStore(db);
    const project = 'stdio-progressive-fixture';
    const contentSessionId = 'stdio-tool-session';
    const sessionDbId = store.createSDKSession(contentSessionId, project, 'Check token expiry');
    const memory = 'stdio-tool-memory';
    store.ensureMemorySessionIdRegistered(sessionDbId, memory);
    const saved = store.storeObservation(memory, project, {
      type: 'decision', title: 'Authentication token expiry', subtitle: null, narrative: 'PRIVATE_STDIO_BODY',
      facts: [], concepts: [], files_read: [], files_modified: [],
    }, 1, 0, Date.now());
    const summary = store.storeSummary(memory, project, {
      request: 'Authentication session summary', investigated: '', learned: '', completed: 'Fixed expiry', next_steps: 'Test renewal', notes: null,
    }, 1, 0, Date.now());
    const promptSession = store.createSDKSession('stdio-prompt-content', project, 'Authentication prompt');
    const promptId = store.saveUserPrompt('stdio-prompt-content', 1, 'Authentication prompt', promptSession);
    expect(summary.id).toBe(saved.id);
    expect(promptId).toBe(saved.id);
    // Observation IDs and tool-use IDs are independent. Reusing the former would read the wrong command.
    const source = { contentSessionId, sessionDbId, project };
    const unrelated = store.upsertToolUse({ ...source, toolUseId: 'lint', toolName: 'Bash', toolResponse: 'Lint passed' });
    const linked = store.upsertToolUse({ ...source, toolUseId: 'private-read-id', toolName: 'Read',
      toolInput: '{"file_path":"src/auth.ts"}', toolResponse: '{"content":"Selected raw evidence"}' });
    expect(unrelated).toBe(saved.id);
    const second = store.storeObservation(memory, project, {
      type: 'discovery', title: 'Refresh token rotation', subtitle: null, narrative: 'Rotation is enabled.',
      facts: [], concepts: [], files_read: [], files_modified: [],
    }, 1, 0, Date.now());
    expect(store.linkToolUsesToObservation({ contentSessionId, memorySessionId: memory,
      observationId: saved.id, batchObservationIds: [saved.id, second.id], toolUseIds: ['private-read-id'] })).toBe(1);
    const literals = [
      { project: 'stdio-json-object', title: 'Configuration timeout example', body: '{"timeoutSeconds":30}' },
      { project: 'stdio-json-array', title: 'Staging environment example', body: '["use staging"]' },
    ].map(fixture => ({ ...fixture, id: store.storeObservation(store.getOrCreateManualSession(fixture.project), fixture.project, {
      type: 'decision', title: fixture.title, subtitle: null, narrative: fixture.body,
      facts: [], concepts: [], files_read: [], files_modified: [],
    }, 1, 0, Date.now()).id }));
    const manager = new SearchManager(new SessionSearch(db), store, null, new FormattingService(), new TimelineService());
    const app = express();
    app.use(express.json());
    app.get('/api/health', (_req, res) => res.json({ status: 'ok', version: '13.34.2' }));
    new SearchRoutes(manager).setupRoutes(app);
    const databaseManager = { getSessionStore: () => store, getCloudSync: () => null } as unknown as DatabaseManager;
    new MemoryRoutes(databaseManager, project).setupRoutes(app);
    new WorkStateRoutes(databaseManager).setupRoutes(app);
    new DataRoutes({} as never, databaseManager, {} as never, {} as never, {} as never, Date.now()).setupRoutes(app);
    const corpus = { name: 'fixture', stats: { observation_count: 1, token_estimate: 42 }, session_id: null, system_prompt: 'PRIVATE_CORPUS_PROMPT', observations: [saved] };
    app.get('/api/corpus', (_req, res) => res.json({ content: [{ type: 'text', text: JSON.stringify([corpus]) }] }));
    app.post('/api/corpus', (_req, res) => res.json(corpus));
    app.post('/api/corpus/:name/prime', (_req, res) => res.json({ name: 'fixture', session_id: 'PRIVATE_CORPUS_SESSION' }));
    app.post('/api/corpus/:name/reprime', (_req, res) => res.json({ name: 'fixture', session_id: 'PRIVATE_CORPUS_SESSION' }));
    app.post('/api/corpus/:name/rebuild', (_req, res) => res.json(corpus));
    app.post('/api/corpus/:name/query', (_req, res) => res.json({ answer: 'A selected corpus answer.', session_id: 'PRIVATE_CORPUS_SESSION' }));
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    const address = server.address() as { port: number };
    const dataDir = mkdtempSync(join(tmpdir(), 'progressive-memory-stdio-'));
    const transport = new StdioClientTransport({
      command: 'node', args: [join(process.cwd(), 'plugin/scripts/mcp-server.cjs')], cwd: process.cwd(), stderr: 'pipe',
      env: { ...process.env, CLAUDE_MEM_DATA_DIR: dataDir, CLAUDE_MEM_WORKER_PORT: String(address.port), CLAUDE_MEM_WORKER_HOST: '127.0.0.1', CLAUDE_MEM_WORKER_AUTOSTART: 'false', CLAUDE_MEM_RUNTIME: 'worker', CLAUDE_MEM_PLATFORM_SOURCE: 'cursor' } as Record<string, string>,
    });
    const client = new Client({ name: 'progressive-stdio-fixture', version: '1' });
    transport.stderr?.on('data', () => {});
    try {
      await client.connect(transport);
      const listing = await client.listTools();
      expect(listing.tools.find(tool => tool.name === 'dumb_search')?.annotations?.readOnlyHint).toBe(true);
      expect(listing.tools.some(tool => tool.name === 'mem_search' || tool.name === 'flash_search')).toBe(false);
      expect(listing.tools.find(tool => tool.name === 'dumb_search')?.description).toContain('Doesn’t reason about the results. Fast, but shallow. Use Smart for reliable recall.');
      expect(listing.tools.find(tool => tool.name === 'search')?.description).toStartWith('Smart search (default), step 1:');
      expect(listing.tools.find(tool => tool.name === 'save_memory')?.inputSchema.properties).toMatchObject({
        source: { type: 'string' }, model: { type: 'string' }, producer: { type: 'string' }, transport: { type: 'string' },
      });
      for (const format of [undefined, 'json']) {
        const index = modelText(await client.callTool({ name: 'search', arguments: {
          query: 'authentication', project, ...(format ? { format } : {}),
        } }) as CallToolResult);
        expect(index).toContain(`#${saved.id}`);
        expect(index).toContain(`#S${summary.id}`);
        expect(index).not.toContain('Test renewal');
        expect(index).toContain(`#P${promptId}`);
        expect(index).not.toContain('PRIVATE_STDIO_BODY');
        expect(index).not.toContain(`#T${linked}`);
        if (format === 'json') expect(index).toContain('never pass S/P IDs');
      }
      const selected = modelText(await client.callTool({ name: 'timeline', arguments: { anchor: `S${summary.id}`, project } }) as CallToolResult);
      expect(selected).toContain('Completed: Fixed expiry');
      expect(selected).toContain('Next steps: Test renewal');
      expect(selected).not.toContain('PRIVATE_STDIO_BODY');
      const nearby = modelText(await client.callTool({ name: 'timeline', arguments: { anchor: saved.id, project } }) as CallToolResult);
      expect(nearby).toContain(`#S${summary.id}`);
      expect(nearby).not.toContain('Test renewal');
      expect(nearby).not.toContain(`#T${linked}`);
      const flash = modelText(await client.callTool({ name: 'dumb_search', arguments: { query: 'authentication', project } }) as CallToolResult);
      expect(flash).toStartWith('dumb-search — selected details');
      expect(flash).toContain('PRIVATE_STDIO_BODY');
      for (const fixture of literals) {
        const automatic = modelText(await client.callTool({ name: 'dumb_search', arguments: { query: fixture.title, project: fixture.project } }) as CallToolResult);
        expect(automatic).toContain(fixture.body);
        expect(automatic).not.toContain('No readable memory details');
      }
      const bad = await client.callTool({ name: 'dumb_search', arguments: { query: 'authentication', limit: 1000 } }) as CallToolResult;
      expect(bad.isError).toBe(true);
      expect(modelText(bad)).toContain('limit must be an integer');
      const note = modelText(await client.callTool({ name: 'save_memory', arguments: { text: 'A durable SQLite fixture note.', title: 'Saved fixture note', project } }) as CallToolResult);
      expect(note).toStartWith('Saved memory #');
      expect(note).not.toContain('A durable SQLite fixture note.');
      expect(store.getObservationById(Number(/#(\d+):/.exec(note)?.[1]))).toMatchObject({
        narrative: 'A durable SQLite fixture note.', provenance: { platformSource: 'cursor' },
      });
      const attributed = modelText(await client.callTool({ name: 'save_memory', arguments: {
        title: 'Shortcut fixture', text: 'Saved by a different client.', project, source: 'Skydive',
        model: 'fixture-model', producer: 'Skydive', transport: 'Shortcuts', metadata: { custom: 'PRIVATE_SHORTCUT_FIELD' },
      } }) as CallToolResult);
      const attributedId = Number(/#(\d+):/.exec(attributed)?.[1]);
      expect(store.getObservationById(attributedId)?.provenance).toEqual({
        platformSource: 'skydive', model: 'fixture-model', producer: 'Skydive', transport: 'Shortcuts',
      });
      const shortcut = modelText(await client.callTool({
        name: 'get_observations', arguments: { ids: [attributedId], project },
      }) as CallToolResult);
      expect(shortcut).toContain('Shortcut fixture');
      expect(shortcut).toContain('[via skydive]');
      expect(shortcut).toContain('Model fixture-model');
      expect(shortcut).toContain('Producer Skydive');
      expect(shortcut).toContain('Transport Shortcuts');
      expect(shortcut).not.toContain('PRIVATE_SHORTCUT_FIELD');
      expect(shortcut).not.toContain('cmem_provenance_v1');
      const details = modelText(await client.callTool({ name: 'get_observations', arguments: { ids: [saved.id], project } }) as CallToolResult);
      expect(details).toContain('PRIVATE_STDIO_BODY');
      expect(details).not.toContain('sdk_session_id');
      expect(details).not.toContain('src/auth.ts');
      expect(details).not.toContain('Selected raw evidence');
      expect(details).not.toContain('private-read-id');
      expect(details).not.toContain(`#T${unrelated}`);
      expect(details).toContain(`#T${linked} Read`);
      const rotation = modelText(await client.callTool({ name: 'get_observations', arguments: { ids: [second.id], project } }) as CallToolResult);
      expect(rotation).toContain('Rotation is enabled.');
      expect(rotation).not.toContain('PRIVATE_STDIO_BODY');
      expect(rotation).not.toContain('Selected raw evidence');
      expect(rotation).not.toContain('src/auth.ts');
      const toolId = Number(/#T(\d+) Read/.exec(rotation)?.[1]);
      expect(toolId).toBe(linked);
      const raw = modelText(await client.callTool({ name: 'get_tool_uses', arguments: { ids: [toolId], project } }) as CallToolResult);
      expect(raw).toContain('file_path: src/auth.ts');
      expect(raw).toContain('Selected raw evidence');
      expect(raw).not.toContain('Lint passed');
      expect(raw).not.toContain('private-read-id');
      for (const name of ['list_corpora', 'build_corpus', 'prime_corpus', 'reprime_corpus', 'rebuild_corpus', 'query_corpus']) {
        const args = name === 'list_corpora' ? {} : name === 'query_corpus' ? { name: 'fixture', question: 'What happened?' } : { name: 'fixture' };
        const output = modelText(await client.callTool({ name, arguments: args }) as CallToolResult);
        expect(output).not.toContain('PRIVATE_CORPUS_');
        expect(output).not.toContain('system_prompt');
      }
      const work = modelText(await client.callTool({ name: 'work_state_write', arguments: { list: 'stdio-fixture', fields: { task: 'Verify readable output', status: 'doing' } } }) as CallToolResult);
      expect(work).toContain('Verify readable output');
      const read = modelText(await client.callTool({ name: 'work_state_read', arguments: { list: 'stdio-fixture' } }) as CallToolResult);
      expect(read).toContain('Verify readable output');
    } finally {
      await client.close();
      await transport.close();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      db.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  }, 15_000);

  it('tracks the project and its inherited memory on an open MCP connection', async () => {
    ModeManager.getInstance().loadMode('code');
    const dataDir = realpathSync(mkdtempSync(join(tmpdir(), 'mcp-project-scope-')));
    const db = new Database(':memory:');
    const store = new SessionStore(db, { syncOpsEnabled: false });
    const manager = new SearchManager(new SessionSearch(db), store, null, new FormattingService(), new TimelineService());
    const app = express();
    app.use(express.json());
    app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));
    new SearchRoutes(manager).setupRoutes(app);
    const databaseManager = { getSessionStore: () => store, getCloudSync: () => null } as unknown as DatabaseManager;
    new MemoryRoutes(databaseManager, 'default').setupRoutes(app);
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    const { port } = server.address() as { port: number };
    const env = { ...process.env };
    delete env.CLAUDE_MEM_PROJECT_ENVIRONMENTS;
    const transport = new StdioClientTransport({
      command: 'node', args: [join(process.cwd(), 'plugin/scripts/mcp-server.cjs')], cwd: dataDir, stderr: 'pipe',
      env: { ...env, DO_NOT_TRACK: '1', CLAUDE_MEM_DATA_DIR: dataDir, CLAUDE_MEM_WORKER_PORT: String(port), CLAUDE_MEM_WORKER_HOST: '127.0.0.1',
        CLAUDE_MEM_WORKER_AUTOSTART: 'false', CLAUDE_MEM_RUNTIME: 'worker' } as Record<string, string>,
    });
    const client = new Client({ name: 'project-scope-fixture', version: '1' });
    let stamp = Math.floor(Date.now() / 1000);
    function configure(name: string, inherit: string[]) {
      const file = join(dataDir, 'settings.json');
      writeFileSync(file, JSON.stringify({ CLAUDE_MEM_PROJECT_ENVIRONMENTS: [{ name, patterns: [dataDir], inherit }] }));
      stamp += 2;
      utimesSync(file, stamp, stamp);
    }
    async function call(name: string, args: Record<string, unknown>) {
      const result = await client.callTool({ name, arguments: args }) as CallToolResult;
      expect(result.isError).not.toBe(true);
      return modelText(result);
    }
    try {
      configure('app', ['shared']);
      await client.connect(transport);
      await call('save_memory', { title: 'Local lantern', text: 'Local release note' });
      await call('save_memory', { title: 'Shared lantern', text: 'Shared release note', project: 'shared' });
      const search = { query: 'lantern', project: 'app' };
      expect(await call('search', search)).toContain('Shared lantern');

      configure('app', []);
      const local = await call('search', search);
      expect(local).toContain('Local lantern');
      expect(local).not.toContain('Shared lantern');
      expect(await call('search', { ...search, project: 'shared' })).toContain('Shared lantern');

      configure('app', ['']);
      const invalid = await client.callTool({ name: 'search', arguments: search }) as CallToolResult;
      expect(invalid.isError).toBe(true);
      expect(modelText(invalid)).toContain('inherit');

      configure('renamed', []);
      await call('save_memory', { title: 'New lantern', text: 'After the rename' });
      expect(db.query("SELECT project FROM observations WHERE title = 'New lantern'").get()).toEqual({ project: 'renamed' });
    } finally {
      await client.close();
      await transport.close();
      await new Promise<void>(resolve => server.close(() => resolve()));
      db.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  }, 15_000);

  it('formats every server-runtime observation handler as readable selected information', async () => {
    const app = express(); app.use(express.json());
    let localWrites = 0;
    let localReads = 0;
    const serverReads: Array<{ path: string; body: Record<string, unknown> }> = [];
    app.all('/api/search', (_req, res) => { localReads++; res.json({ observations: [] }); });
    app.all('/api/timeline', (_req, res) => { localReads++; res.json({ observations: [] }); });
    app.post('/api/observations/batch', (_req, res) => { localReads++; res.json([]); });
    app.post('/api/memory/save', (_req, res) => { localWrites++; res.json({ success: true, id: 99, title: 'WRONG_DATABASE_WRITE' }); });
    const observation = { id: 'memory-fixture', projectId: 'project-fixture', content: 'PRIVATE_SERVER_NARRATIVE ' + 'x'.repeat(1_000), metadata: { title: 'A server decision', secret: 'PRIVATE_SERVER_METADATA' }, teamId: 'PRIVATE_TEAM', tokenUsage: 12345 };
    app.post('/v1/memories', (_req, res) => res.json({ memory: observation }));
    app.post('/v1/events', (_req, res) => res.json({ event: { id: 'event-fixture', payload: 'PRIVATE_EVENT_PAYLOAD' }, generationJob: { id: 'job-fixture', status: 'queued' } }));
    app.post('/v1/search', (_req, res) => res.json({ observations: [observation,
      { id: 'plain-fixture', projectId: 'project-fixture', content: 'Use staging for deployment rehearsals.', metadata: { secret: 'PRIVATE_NOTE_METADATA' } },
      { id: 'summary-fixture', projectId: 'project-fixture', content: 'PRIVATE_SUMMARY_BODY', metadata: { request: 'How did we fix login redirects?', secret: 'PRIVATE_SUMMARY_METADATA' } },
    ] }));
    app.post('/v1/timeline', (req, res) => { serverReads.push({ path: req.path, body: req.body }); res.json({ observations: [observation] }); });
    app.post('/v1/observations/batch', (req, res) => { serverReads.push({ path: req.path, body: req.body }); res.json({ observations: [observation] }); });
    app.post('/v1/context', (_req, res) => res.json({ observations: [observation], context: 'Selected server context.' }));
    app.get('/v1/jobs/:id', (req, res) => req.params.id === 'bad-fixture'
      ? res.status(502).json({ error: 'PRIVATE_BACKEND_ERROR_BODY' })
      : res.json({ generationJob: { id: 'job-fixture', status: 'completed', payload: 'PRIVATE_JOB_PAYLOAD' } }));
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    const address = server.address() as { port: number };
    const dataDir = mkdtempSync(join(tmpdir(), 'progressive-memory-stdio-'));
    const transport = new StdioClientTransport({
      command: 'node', args: [join(process.cwd(), 'plugin/scripts/mcp-server.cjs')], cwd: process.cwd(), stderr: 'pipe',
      env: { ...process.env, CLAUDE_MEM_DATA_DIR: dataDir, CLAUDE_MEM_RUNTIME: 'server', CLAUDE_MEM_SERVER_URL: `http://127.0.0.1:${address.port}`, CLAUDE_MEM_SERVER_API_KEY: 'owned-fixture-key', CLAUDE_MEM_SERVER_PROJECT_ID: 'project-fixture', CLAUDE_MEM_WORKER_PORT: String(address.port), CLAUDE_MEM_WORKER_HOST: '127.0.0.1', CLAUDE_MEM_WORKER_AUTOSTART: 'false' } as Record<string, string>,
    });
    const client = new Client({ name: 'server-model-text-fixture', version: '1' });
    transport.stderr?.on('data', () => {});
    try {
      await client.connect(transport);
      const cases: Array<{ name: string; arguments: Record<string, unknown>; expected: string }> = [
        { name: 'observation_add', arguments: { content: 'A durable server note.' }, expected: 'Saved observation #memory-fixture.' },
        { name: 'observation_record_event', arguments: { eventType: 'UserPromptSubmit' }, expected: 'Recorded event #event-fixture.' },
        { name: 'observation_search', arguments: { query: 'decision' }, expected: '#memory-fixture — A server decision' },
        { name: 'observation_context', arguments: {}, expected: 'Selected server context.' },
        { name: 'observation_generation_status', arguments: { jobId: 'job-fixture' }, expected: 'Generation job job-fixture: completed.' },
        { name: 'search', arguments: { query: 'decision' }, expected: '#memory-fixture — A server decision' },
      ];
      for (const entry of cases) {
        const result = await client.callTool({ name: entry.name, arguments: entry.arguments }) as CallToolResult;
        expect(result.isError).not.toBe(true);
        const text = modelText(result);
        expect(text).toContain(entry.expected);
        expect(text).not.toContain('PRIVATE_');
        expect(text).not.toContain('12345');
        if (entry.name === 'search' || entry.name === 'observation_search') {
          expect(text).toContain('#plain-fixture — Excerpt: Use staging for deployment rehearsals.');
          expect(text).toContain('#summary-fixture — How did we fix login redirects?');
          expect(text).toContain('Next: timeline(anchor=ID) for server context');
          expect(text).toContain('get_observations(ids=');
          const supported = await client.callTool({ name: 'observation_context', arguments: { query: 'staging', limit: 1 } }) as CallToolResult;
          expect(supported.isError).not.toBe(true);
          expect(modelText(supported)).toContain('Selected server context.');
        }
      }
      const workflow = modelText(await client.callTool({ name: 'important_workflow', arguments: {} }) as CallToolResult);
      expect(workflow).toContain('1. search({query})');
      expect(workflow).toContain('2. timeline({anchor: ID})');
      expect(workflow).toContain('3. get_observations({ids})');
      const timeline = modelText(await client.callTool({ name: 'timeline', arguments: { anchor: 'memory-fixture', depth_before: 2, depth_after: 1 } }) as CallToolResult);
      expect(timeline).toContain('#memory-fixture — A server decision');
      expect(timeline).toContain('PRIVATE_SERVER_NARRATIVE');
      expect(timeline).not.toContain('x'.repeat(200));
      const selected = modelText(await client.callTool({ name: 'get_observations', arguments: { ids: ['memory-fixture'] } }) as CallToolResult);
      expect(selected).toContain('PRIVATE_SERVER_NARRATIVE');
      expect(serverReads).toEqual([
        { path: '/v1/timeline', body: { projectId: 'project-fixture', anchorId: 'memory-fixture', depthBefore: 2, depthAfter: 1 } },
        { path: '/v1/observations/batch', body: { projectId: 'project-fixture', ids: ['memory-fixture'] } },
      ]);
      for (const unsupported of [
        { name: 'search', arguments: { query: 'decision', project: 'local-project' } },
        { name: 'timeline', arguments: { query: 'decision' } },
        { name: 'get_observations', arguments: { ids: ['memory-fixture'], project: 'local-project' } },
        { name: 'get_tool_uses', arguments: { ids: ['memory-fixture'] } },
      ]) {
        const denied = await client.callTool(unsupported) as CallToolResult;
        expect(denied.isError).toBe(true);
      }
      expect(localReads).toBe(0);
      // The server runtime no longer advertises dumb_search (covered by
      // tests/servers/mcp-runtime-tool-visibility.test.ts against the source).
      // This suite drives the committed plugin/scripts/mcp-server.cjs, which is
      // rebuilt at release, so the listing is not asserted here. A direct call
      // still explains why the tool is unavailable.
      const unavailable = await client.callTool({ name: 'dumb_search', arguments: { query: 'decision' } }) as CallToolResult;
      expect(unavailable.isError).toBe(true);
      expect(modelText(unavailable)).toContain('hosted claude-mem MCP');
      const note = await client.callTool({ name: 'save_memory', arguments: { text: 'A server-scoped note.' } }) as CallToolResult;
      expect(note.isError).toBe(true);
      expect(modelText(note)).toContain('observation_add');
      expect(localWrites).toBe(0);
      const failure = await client.callTool({ name: 'observation_generation_status', arguments: { jobId: 'bad-fixture' } }) as CallToolResult;
      expect(failure.isError).toBe(true);
      expect(modelText(failure)).toContain('HTTP 502');
      expect(modelText(failure)).not.toContain('PRIVATE_BACKEND_ERROR_BODY');
    } finally {
      await client.close(); await transport.close();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      rmSync(dataDir, { recursive: true, force: true });
    }
  }, 15_000);
});
