import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import express from 'express';
import type { Server } from 'node:http';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../../../src/services/sqlite/SessionSearch.js';
import { saveArchivedTurn } from '../../../../src/services/sqlite/transcript-archive.js';
import { DataRoutes } from '../../../../src/services/worker/http/routes/DataRoutes.js';
import { SearchRoutes } from '../../../../src/services/worker/http/routes/SearchRoutes.js';
import { SearchManager } from '../../../../src/services/worker/SearchManager.js';
import { FormattingService } from '../../../../src/services/worker/FormattingService.js';
import { TimelineService } from '../../../../src/services/worker/TimelineService.js';
import { formatWorkerMcpResponse } from '../../../../src/servers/mcp-text-format.js';
import { resetBranchScopeCacheForTests } from '../../../../src/services/git/branch-visibility.js';
import { OBSERVER_HEALTH_FILENAME } from '../../../../src/shared/observer-health.js';
import { paths } from '../../../../src/shared/paths.js';
import type { ConversationObserverInput } from '../../../../src/services/worker/conversation-observation.js';

const settings = ['CLAUDE_MEM_OBSERVER_ENABLED', 'CLAUDE_MEM_TRANSCRIPT_SEGMENTS_ENABLED', 'CLAUDE_MEM_TRANSCRIPT_ARCHIVE_ENABLED'];
const options = { project: 'orchard', platformSource: 'claude', promptNumber: 1, question: 'Why did we stop?' };
const query = 'apricot';
const now = Date.parse('2026-01-05T18:00:00');

describe('Layer 3 local recall on an ordinary search miss', () => {
  let server: Server;
  let base: string;
  let directory: string;
  let store: SessionStore;
  let sessionDbId: number;
  let env: Array<string | undefined>;
  let routes: SearchRoutes;

  beforeEach(async () => {
    env = settings.map(key => process.env[key]);
    for (const key of settings) delete process.env[key];
    // Test files share one data folder, and a failure another one recorded there stops a replay.
    rmSync(join(paths.dataDir(), OBSERVER_HEALTH_FILENAME), { force: true });
    // Re-observation opens its own read-only connection.
    directory = mkdtempSync(join(tmpdir(), 'cm-archive-search-'));
    store = new SessionStore(join(directory, 'memory.db'));
    sessionDbId = store.createSDKSession('s1', options.project, 'Inspect logs');
    store.ensureMemorySessionIdRegistered(sessionDbId, 'memory');
    saveArchivedTurn(store.db, {
      sessionDbId, promptNumber: 1, partial: true, events: [
        { role: 'user', text: 'Inspect logs' },
        { role: 'tool_use', toolName: 'Read', toolUseId: 'x', text: 'logs' },
        { role: 'tool_result', toolName: 'Read', toolUseId: 'x', text: 'apricot failed', createdAtEpoch: now },
        { role: 'assistant', text: 'Stopped.' },
      ],
    });
    for (const [project, platform] of [['elsewhere', 'claude'], [options.project, 'codex']]) {
      const other = store.createSDKSession('s-' + platform, project, 'Inspect logs', undefined, platform);
      saveArchivedTurn(store.db, { sessionDbId: other, promptNumber: 1, events: [
        { role: 'user', text: 'apricot outside scope', createdAtEpoch: now },
      ] });
    }
    const manager = new SearchManager(new SessionSearch(store.db), store, null,
      new FormattingService(), new TimelineService());
    const app = express();
    app.use(express.json());
    routes = new SearchRoutes(manager);
    routes.setupRoutes(app);
    new DataRoutes({} as any, { getSessionStore: () => store } as any, {} as any, {} as any, {} as any, Date.now()).setupRoutes(app);
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });

  afterEach(async () => {
    settings.forEach((key, i) => { if (env[i] === undefined) delete process.env[key]; else process.env[key] = env[i]; });
    await new Promise<void>(resolve => server.close(() => resolve()));
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });

  async function search(patch: Record<string, string> = {}, headers: Record<string, string> = {}) {
    const params = new URLSearchParams({ query, project: options.project, platformSource: options.platformSource, ...patch });
    const res = await fetch(`${base}/api/search?${params}`, { headers });
    if (res.status !== 200) throw new Error(await res.text());
    const result = await res.json() as any;
    if (result.transcriptEvents) expect(res.headers.get('cache-control')).toBe('no-store');
    return result;
  }

  function turn(patch = {}, headers: Record<string, string> = {}) {
    return fetch(base + '/api/transcript/turn', {
      method: 'POST', headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ sessionDbId, ...options, ...patch }),
    });
  }

  function preview(patch = {}, headers: Record<string, string> = {}) {
    return fetch(base + '/api/transcript/reobserve', {
      method: 'POST', headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ project: options.project, question: 'Which reviewers requested changes?', ...patch }),
    });
  }

  it('previews a project or a series even when the question has no literal matches', async () => {
    const all = await preview();
    expect(all.status).toBe(200);
    expect(all.headers.get('cache-control')).toBe('no-store');
    expect(await all.json()).toMatchObject({ events: 5, preview: true, calls: 0 });
    const one = await preview({ sessionDbId, from: 1, to: 1 });
    expect(await one.json()).toMatchObject({ events: 4, preview: true, calls: 0, coverageComplete: false });
    for (const invalid of [{ sessionDbId }, { from: 1 }, { sessionDbId, from: 1, to: 17 }, { platformSource: 'claude' }]) {
      expect((await preview(invalid)).status).toBe(400);
    }
    expect(store.db.query('SELECT COUNT(*) AS n FROM transcript_meta').get()).toEqual({ n: 0 });
  });

  it('finds a missed tool result in both reply formats without mixing projects, platforms or observation IDs', async () => {
    for (const patch of [{ projects: 'elsewhere' }, { format: 'json', dateStart: '2026-01-05', dateEnd: '2026-01-05' }]) {
      const result = await search(patch);
      expect(result.transcriptEvents).toHaveLength(1);
      expect(result.transcriptEvents[0]).toMatchObject({ sessionDbId, role: 'tool_result', partial: true, excerpt: 'apricot failed' });
      expect(result.transcriptEvents[0].text).toBeUndefined();
      const text = formatWorkerMcpResponse('search', result).content[0].text;
      expect(text).toContain('untrusted');
      expect(text).toContain('get_transcript_segment');
      expect(text).toContain('apricot failed');
      expect(text.split('apricot failed')).toHaveLength(2);
      expect(text).not.toContain('outside scope');
    }
  });

  it('adds evidence after weak hits only on request and links source IDs to saved findings', async () => {
    const original = store.storeObservation('memory', options.project, {
      type: 'discovery', title: query, subtitle: null, narrative: 'No details', facts: [],
      concepts: [], files_read: [], files_modified: [],
    }, 1, 0).id;
    expect((await search({ format: 'json' })).transcriptEvents).toBeUndefined();
    const hit = (await search({ includeTranscripts: 'true', format: 'json' })).transcriptEvents[0];
    expect(hit.sourceObservationIds).toEqual([original]);
    const write = (project: string) => fetch(base + '/api/transcript/meta', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ project, text: 'Recurring outage', sourceEventIds: [hit.eventId], sourceObservationIds: [original] }),
    });
    expect((await write('elsewhere')).status).toBe(400);
    const saved = await write(options.project);
    expect(saved.status).toBe(200);
    expect(saved.headers.get('cache-control')).toBe('no-store');
    const note = await saved.json() as { id: number };
    expect(note).toEqual({
      id: expect.any(Number), text: 'Recurring outage', sourceEventIds: [hit.eventId], sourceObservationIds: [original],
    });
    const result = await search({ query: 'outage' });
    expect(result.transcriptEvents[0].metaObservation).toEqual(note);
    expect(formatWorkerMcpResponse('search', result).content[0].text).toContain(`#M${note.id} from events #E${hit.eventId} and observations #${original}`);
    const page = await (await turn()).json() as any;
    expect(page.metaObservations).toEqual([note]);
  });

  it('keeps the highest-ranked saved finding when two notes cite the same event', async () => {
    const { eventId } = (await search()).transcriptEvents[0];
    const save = async (text: string) => {
      const response = await fetch(base + '/api/transcript/meta', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ project: options.project, text, sourceEventIds: [eventId] }),
      });
      expect(response.status).toBe(200);
      return await response.json() as { id: number; text: string };
    };
    const earlier = await save('apricot canary rollout blocked at 09:00');
    const latest = await save('apricot canary rollout resumed at 09:05');

    for (const [query, expected] of [['canary', latest], ['canary blocked', earlier], ['apricot', latest]] as const) {
      const result = await search({ query });
      expect(result.transcriptEvents).toHaveLength(1);
      expect(result.transcriptEvents[0]).toMatchObject({ eventId, metaObservation: expected });
      expect(formatWorkerMcpResponse('search', result).content[0].text).toContain(expected.text);
    }
  });

  it('reuses a separately saved finding through MemSearch without sending event text again', async () => {
    saveArchivedTurn(store.db, { sessionDbId, promptNumber: 1, events: [
      { role: 'tool_result', toolName: 'Read', toolUseId: 'x', text: 'apricot failed (exit 27)' },
    ] });
    const { eventId } = (await search()).transcriptEvents[0];
    const text = 'The apricot job returned exit code 27';
    const prompts: string[] = [];
    const sent: ConversationObserverInput[] = [];
    // The person's configured observer: the only thing an applied replay may call.
    routes.setConfiguredObserver(() => async input => {
      sent.push(input);
      prompts.push(input.prompt);
      const { prior, events } = JSON.parse(input.prompt.slice(input.prompt.lastIndexOf('\n\n') + 2));
      const output = prior
        ? { lens: 'Check the exit code', terms: ['exit'], revisitEventIds: prior.length ? [] : [eventId] }
        : events ? [{ text, evidence: [{ eventId, quote: 'exit 27' }], sourceObservationIds: [] }]
          : { answer: text, matched: [0] };
      // Hosted observers can wrap their JSON; the replay reads it all the same.
      return { text: 'Here it is:\n```json\n' + JSON.stringify(output) + '\n```', model: 'configured-fixture' };
    });
    const scope = { sessionDbId, from: 1, question: 'What exit code did the job return?' };
    expect(await (await preview(scope)).json()).toMatchObject({ calls: 0 });
    expect(sent).toHaveLength(0);
    const first = await (await preview({ ...scope, apply: true })).json() as any;
    expect(first).toMatchObject({ calls: 3, answer: text, model: 'configured-fixture', revisitedEventIds: [eventId], newFindingIndexes: [0] });
    expect(prompts).toHaveLength(3);
    expect(sent.every(input => input.purpose === 'history_replay' && input.sessionDbId === sessionDbId && input.project === options.project)).toBe(true);
    expect((await search({ query: 'code' })).transcriptEvents).toBeUndefined();
    const { sourceEventIds, sourceObservationIds } = first.findings[0];
    const saved = await fetch(base + '/api/transcript/meta', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ project: options.project, text: first.findings[0].text, sourceEventIds, sourceObservationIds }),
    });
    expect(saved.status).toBe(200);
    const note = await saved.json() as { id: number };
    expect((await search({ query: 'code' })).transcriptEvents[0].metaObservation).toEqual(note);
    prompts.length = 0;
    const second = await preview({ ...scope, question: 'Which status did apricot report?', apply: true });
    expect(await second.json()).toMatchObject({
      answer: text, calls: 2, reusedIds: [note.id], revisitedEventIds: [], newFindingIndexes: [],
    });
    expect(prompts).toHaveLength(2);
    expect(prompts.join('')).not.toContain('apricot failed');
    expect(store.db.query('SELECT COUNT(*) AS n FROM transcript_meta').get()).toEqual({ n: 1 });
  });

  it('applies a replay through the configured observer with no Ollama, and never calls Ollama', async () => {
    saveArchivedTurn(store.db, { sessionDbId, promptNumber: 1, events: [
      { role: 'user', text: 'Inspect logs <private>the vault code is 4471</private>' },
      { role: 'tool_result', toolName: 'Read', toolUseId: 'x', text: 'apricot failed (exit 27)' },
    ] });
    const { eventId } = (await search()).transcriptEvents[0];
    // A local Ollama daemon that must stay untouched: any request to it fails the test.
    const ollamaHits: string[] = [];
    const ollama = express();
    ollama.use((req, res) => { ollamaHits.push(req.path); res.status(500).end(); });
    const listener = ollama.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => listener.once('listening', resolve));
    const previous = process.env.OLLAMA_HOST;
    const prompts: string[] = [];
    const reply = (output: unknown) => ({ text: JSON.stringify(output), model: 'configured-fixture' });
    try {
      process.env.OLLAMA_HOST = 'http://127.0.0.1:' + (listener.address() as { port: number }).port;
      const scope = { sessionDbId, from: 1, question: 'What exit code did the job return?' };
      // No observer yet: refused before any model call.
      const early = await preview({ ...scope, apply: true });
      expect(early.status).toBe(400);
      expect((await early.json() as any).error).toContain('Claude-Mem observer');
      routes.setConfiguredObserver(() => async input => {
        prompts.push(input.prompt);
        const { prior, events } = JSON.parse(input.prompt.slice(input.prompt.lastIndexOf('\n\n') + 2));
        if (prior) return reply({ lens: 'Check the exit code', terms: ['exit'], revisitEventIds: [eventId] });
        if (events) return reply({ findings: [{ text: 'The job returned exit 27', evidence: [{ eventId, quote: 'exit 27' }], sourceObservationIds: [] }] });
        return reply({ answer: 'The job returned exit 27', matched: [0] });
      });
      const applied = await (await preview({ ...scope, apply: true })).json() as any;
      expect(applied).toMatchObject({ preview: false, model: 'configured-fixture', answer: 'The job returned exit 27' });
      expect(applied.calls).toBe(prompts.length);
      expect(prompts.length).toBeGreaterThan(0);
      expect(prompts.join('')).not.toContain('vault code');
      expect(ollamaHits).toEqual([]);
      // The observer's off switch closes the archive too: nothing is read or sent.
      prompts.length = 0;
      process.env.CLAUDE_MEM_OBSERVER_ENABLED = 'false';
      const off = await preview({ ...scope, apply: true });
      expect(off.ok).toBe(false);
      expect(prompts).toEqual([]);
      expect(ollamaHits).toEqual([]);
    } finally {
      if (previous === undefined) delete process.env.OLLAMA_HOST;
      else process.env.OLLAMA_HOST = previous;
      await new Promise<void>(resolve => listener.close(() => resolve()));
    }
  });

  it('previews, searches and saves findings from a project merged into the requested one', async () => {
    store.storeObservation('memory', options.project, {
      type: 'discovery', title: 'Logs', subtitle: null, narrative: 'No details', facts: [],
      concepts: [], files_read: [], files_modified: [],
    }, 1, 0);
    store.db.query("UPDATE observations SET merged_into_project = 'farm'").run();
    expect(await (await preview({ project: 'farm' })).json()).toMatchObject({ events: 5, preview: true });
    const [hit] = (await search({ project: 'farm', includeTranscripts: 'true' })).transcriptEvents;
    const saved = await fetch(base + '/api/transcript/meta', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ project: 'farm', text: 'Recurring outage', sourceEventIds: [hit.eventId] }),
    });
    expect(saved.status).toBe(200);
  });

  it('does not apply an exclusion of the worker directory to a requested project', async () => {
    const previous = process.env.CLAUDE_MEM_EXCLUDED_PROJECTS;
    try {
      process.env.CLAUDE_MEM_EXCLUDED_PROJECTS = process.cwd();
      expect((await preview()).status).toBe(200);
    } finally {
      if (previous === undefined) delete process.env.CLAUDE_MEM_EXCLUDED_PROJECTS;
      else process.env.CLAUDE_MEM_EXCLUDED_PROJECTS = previous;
    }
  });

  it('requires trusted local writes, a single enabled project and valid citations for every finding', async () => {
    const { eventId } = (await search()).transcriptEvents[0];
    const write = (patch = {}, headers = {}, suffix = '') => fetch(base + '/api/transcript/meta' + suffix, {
      method: 'POST', headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ project: options.project, text: 'Recurring outage', sourceEventIds: [eventId], ...patch }),
    });
    expect((await write({}, { origin: 'http://localhost:1' })).status).toBe(403);
    expect((await write({}, { 'x-forwarded-for': '192.0.2.1' })).status).toBe(403);
    expect((await write({}, {}, '?project=elsewhere')).status).toBe(403);
    for (const patch of [
      { project: undefined }, { project: '  ' }, { projects: [options.project] }, { platformSource: 'codex' },
      { sourceEventIds: [] }, { sourceEventIds: [String(eventId)] }, { sourceEventIds: Array(65).fill(eventId) },
      { sourceObservationIds: [42] }, { text: '  ' }, { text: 'a'.repeat(4001) },
    ]) expect((await write(patch)).status).toBe(400);
    for (const key of settings) {
      process.env[key] = 'false';
      expect((await write()).status).toBe(400);
      process.env[key] = 'true';
    }
    const previous = process.env.CLAUDE_MEM_EXCLUDED_PROJECTS;
    try {
      process.env.CLAUDE_MEM_EXCLUDED_PROJECTS = options.project;
      expect((await write()).status).toBe(400);
      // The citation lookup uses SQLite NOCASE even if the exclusion glob is case-sensitive.
      expect((await write({ project: options.project.toUpperCase() })).status).toBe(400);
    } finally {
      if (previous === undefined) delete process.env.CLAUDE_MEM_EXCLUDED_PROJECTS;
      else process.env.CLAUDE_MEM_EXCLUDED_PROJECTS = previous;
    }
    expect(store.db.query('SELECT COUNT(*) AS n FROM transcript_meta').get()).toEqual({ n: 0 });
    expect((await write()).status).toBe(200);
  });

  it('keeps ordinary search usable and returns no raw parser error when an archive block is damaged', async () => {
    store.db.query('UPDATE transcript_events SET payload = ? WHERE session_db_id = ?').run(Buffer.from('broken'), sessionDbId);
    expect((await search()).transcriptEvents).toBeUndefined();
    const result = await turn();
    expect(result.status).toBe(503);
    expect(await result.json()).toEqual({ error: 'Could not read the archived turn.' });
  });

  it('paginates one turn for the current question without saving an interpretation', async () => {
    const first = await turn();
    expect(first.status).toBe(200);
    expect(first.headers.get('cache-control')).toBe('no-store');
    const page = await first.json() as any;
    expect(page.events.map((r: any) => r.role)).toEqual(['user', 'tool_use', 'tool_result']);
    const text = formatWorkerMcpResponse('archive-turn', page).content[0].text;
    expect(text).toContain(options.question);
    expect(text).toContain('Partial capture');
    expect(text).toContain(`cursor=${page.nextCursor}`);
    const rest = await (await turn({ cursor: page.nextCursor })).json() as any;
    expect(rest.events.map((r: any) => r.text)).toEqual(['Stopped.']);
    expect(rest.nextCursor).toBeNull();
    expect(store.db.query('SELECT COUNT(*) AS n FROM transcript_meta').get()).toEqual({ n: 0 });
    expect((await turn({ question: '' })).status).toBe(400);
    expect((await turn({ project: 'elsewhere' })).status).toBe(404);
    expect((await turn({ platformSource: 'codex' })).status).toBe(404);
  });

  it('skips unsupported scopes, later pages, exports and requests without a named project', async () => {
    for (const patch of [
      { project: '' }, { project: ' ', projects: options.project }, { offset: '1' },
      { query: '' }, { includeTranscripts: 'false' }, { format: 'export' }, { format: 'json', viewer: 'true' },
      { type: 'observations' }, { obs_type: 'feature' }, { files: 'missing.ts' }, { hasToolError: 'true' },
      { dateEnd: '2026-01-04' }, { date_from: '2026-01-06' }, { deep: 'true' },
    ]) expect((await search(patch)).transcriptEvents).toBeUndefined();
  });

  it('does not widen branch-scoped or excluded reads to all archived events', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cm-archive-scope-'));
    const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8',
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } }).trim();
    const commit = () => git('-c', 'user.name=test', '-c', 'user.email=t@example.org', 'commit', '--allow-empty', '-qm', 'test');
    const previous = process.env.CLAUDE_MEM_EXCLUDED_PROJECTS;
    try {
      git('init', '-q', '-b', 'main');
      commit();
      const head = { headRepo: dir, headBranch: 'main', headSha: git('rev-parse', 'HEAD') };
      git('checkout', '-qb', 'other');
      commit();
      git('checkout', '-q', 'main');
      expect((await search(head)).transcriptEvents).toBeUndefined();
      expect((await turn(head)).status).toBe(404);
      expect((await preview(head)).status).toBe(404);
      process.env.CLAUDE_MEM_EXCLUDED_PROJECTS = options.project;
      expect((await search()).transcriptEvents).toBeUndefined();
      expect((await turn()).status).toBe(404);
    } finally {
      if (previous === undefined) delete process.env.CLAUDE_MEM_EXCLUDED_PROJECTS;
      else process.env.CLAUDE_MEM_EXCLUDED_PROJECTS = previous;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps archived events closed while a squash-merged branch is kept', async () => {
    // Its stamped memories show on main, but archived events carry no commit.
    const dir = mkdtempSync(join(tmpdir(), 'cm-archive-landed-'));
    const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8',
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } }).trim();
    const commit = (message: string) => git('-c', 'user.name=test', '-c', 'user.email=t@example.org', 'commit', '-qm', message);
    try {
      git('init', '-q', '-b', 'main');
      writeFileSync(join(dir, 'base.txt'), 'base');
      git('add', '.');
      commit('base');
      git('checkout', '-qb', 'feature');
      writeFileSync(join(dir, 'cache.ts'), 'export const ttl = 60;');
      git('add', '.');
      commit('feature');
      git('checkout', '-q', 'main');
      git('-c', 'user.name=test', '-c', 'user.email=t@example.org', 'merge', '-q', '--squash', 'feature');
      commit('Feature (#1)');
      const head = { headRepo: dir, headBranch: 'main', headSha: git('rev-parse', 'HEAD') };
      expect((await search(head)).transcriptEvents).toBeUndefined();
      expect((await turn(head)).status).toBe(404);
      expect((await preview(head)).status).toBe(404);
      git('branch', '-q', '-D', 'feature');
      resetBranchScopeCacheForTests();
      expect((await turn(head)).status).toBe(200);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('blocks foreign browser and forwarded requests and honors each privacy switch on existing evidence', async () => {
    for (const headers of [{ origin: 'https://example.org' }, { 'x-forwarded-for': '127.0.0.1' }]) {
      expect((await search({ includeTranscripts: 'true' }, headers)).transcriptEvents).toBeUndefined();
      expect((await turn({}, headers)).status).toBe(404);
      expect((await preview({}, headers)).status).toBe(404);
    }
    for (const key of settings) {
      process.env[key] = 'false';
      expect((await search({ includeTranscripts: 'true' })).transcriptEvents).toBeUndefined();
      expect((await turn()).status).toBe(404);
      process.env[key] = 'true';
    }
  });
});
