import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, mock } from 'bun:test';
import { rmSync } from 'fs';
import { join } from 'path';
import type { Request, Response } from 'express';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../src/services/sqlite/SessionSearch.js';
import { MAIN_THREAD_AGENT_ID } from '../../src/services/sqlite/prompt-storage.js';
import { SearchManager } from '../../src/services/worker/SearchManager.js';
import { FormattingService } from '../../src/services/worker/FormattingService.js';
import { TimelineService } from '../../src/services/worker/TimelineService.js';
import { SearchRoutes } from '../../src/services/worker/http/routes/SearchRoutes.js';
import { SessionRoutes } from '../../src/services/worker/http/routes/SessionRoutes.js';
import { ModeManager } from '../../src/services/domain/ModeManager.js';
import { CONTEXT_OUTPUT_LIMIT } from '../../src/services/context/ContextBudget.js';
import { buildCompactionNote, type ThreadPrompt } from '../../src/shared/compaction-note.js';
import { OBSERVER_HEALTH_FILENAME } from '../../src/shared/observer-health.js';
import { SYNC_HEALTH_FILENAME } from '../../src/shared/sync-health.js';
import { paths } from '../../src/shared/paths.js';

const PROJECT = 'compaction-note-catalog-app';
const ORIGINAL_REQUEST = 'Prepare an editable product catalog and check both page sizes.';
const LATEST_CORRECTION = 'The draft looks good. Keep it private.';
const NOTE_OPENING = 'Your context was compacted.';

/** The real route over the real renderer and database; only Express is stood in for. */
function injectRoute(store: SessionStore) {
  const contextCache = {
    warmVariant: mock(async () => {}),
    recordLiveRender: mock(async () => {}),
    removalGenerationNow: () => 0,
  };
  const routes = new SearchRoutes({ getSessionStore: () => store } as never, contextCache as never);
  let handler: ((req: Request, res: Response) => void) | undefined;
  routes.setupRoutes({
    get: (path: string, routeHandler: typeof handler) => { if (path === '/api/context/inject') handler = routeHandler; },
    post: () => {}, delete: () => {}, use: () => {},
  } as never);
  const get = (query: Record<string, string>): Promise<string> => new Promise((resolve, reject) => {
    const res = {
      headersSent: false,
      setHeader: () => {},
      send: (body: string) => resolve(body),
      status: () => res,
      json: (body: unknown) => reject(new Error(JSON.stringify(body))),
    };
    handler!({ query: { projects: PROJECT, ...query }, headers: {}, get: () => undefined } as unknown as Request, res as unknown as Response);
  });
  return { get, contextCache };
}

const compacted = (sessionId: string, platformSource = 'claude') => ({
  compactedSessionId: sessionId, compactedSessionPlatformSource: platformSource,
});

describe('the compaction note in the context block', () => {
  let store: SessionStore;
  let sessionDbId: number;
  let clock = 0;
  const previousWelcomeHint = process.env.CLAUDE_MEM_WELCOME_HINT_ENABLED;

  beforeAll(() => { ModeManager.getInstance().loadMode('code'); });

  function ask(text: string, options: { session?: string; platform?: string; agentId?: string } = {}): number {
    const session = options.session ?? 'thread-1';
    const id = store.createSDKSession(session, PROJECT, text, undefined, options.platform ?? 'claude');
    store.saveUserPrompt(session, store.getPromptNumberFromUserPrompts(session, id) + 1, text, id,
      undefined, undefined, Date.now() + (clock += 60_000), options.agentId ?? MAIN_THREAD_AGENT_ID);
    return id;
  }

  function remember(count: number): void {
    store.ensureMemorySessionIdRegistered(sessionDbId, 'compaction-note-memory');
    for (let index = 0; index < count; index++) {
      store.storeObservation('compaction-note-memory', PROJECT, {
        type: 'discovery', title: `Catalog finding number ${index} about page layout and product rows`,
        subtitle: null, facts: [], narrative: `Finding ${index}`, concepts: ['how-it-works'], files_read: [], files_modified: [],
      }, 1, 0, Date.now() - index * 60_000, undefined, { skipTitleDedup: true });
    }
  }

  function trackWork(count: number): void {
    for (let index = 0; index < count; index++) {
      store.appendWorkStateEntry({
        project: PROJECT, listName: 'catalog',
        fields: { task: `check page size ${index}`, status: 'todo' }, createdAtEpoch: Date.now() - 1_000,
      });
    }
  }

  beforeEach(() => {
    rmSync(join(paths.dataDir(), OBSERVER_HEALTH_FILENAME), { force: true });
    rmSync(join(paths.dataDir(), SYNC_HEALTH_FILENAME), { force: true });
    process.env.CLAUDE_MEM_WELCOME_HINT_ENABLED = 'false';
    clock = 0;
    store = new SessionStore();
    sessionDbId = ask(ORIGINAL_REQUEST);
  });

  afterEach(() => {
    store.db.run('DELETE FROM sdk_sessions WHERE project = ?', [PROJECT]);
    store.db.run('DELETE FROM work_state_entries WHERE project = ?', [PROJECT]);
    store.close();
    delete process.env.CLAUDE_MEM_WORK_STATE_ENABLED;
    delete process.env.CLAUDE_MEM_RULES_INJECT_MODE;
  });

  afterAll(() => {
    if (previousWelcomeHint === undefined) delete process.env.CLAUDE_MEM_WELCOME_HINT_ENABLED;
    else process.env.CLAUDE_MEM_WELCOME_HINT_ENABLED = previousWelcomeHint;
  });

  it('quotes this thread word for word with the newest last, above the timeline', async () => {
    ask(LATEST_CORRECTION);
    remember(40);
    trackWork(1);

    const block = await injectRoute(store).get(compacted('thread-1'));

    expect(block).toContain(NOTE_OPENING);
    expect(block).toContain(`First request (prompt #1):\n> ${ORIGINAL_REQUEST}`);
    expect(block).toContain(`Latest recorded request (prompt #2):\n> ${LATEST_CORRECTION}`);
    expect(block.indexOf(ORIGINAL_REQUEST)).toBeLessThan(block.indexOf(LATEST_CORRECTION));
    expect(block.indexOf(LATEST_CORRECTION)).toBeLessThan(block.indexOf('Catalog finding number 0'));
    expect(block).toContain('by any thread, not verified:\n- catalog\n  - [todo] check page size 0, updated ');
    expect(block).not.toContain('Work state, still open:');
  });

  it('keeps an open task in the compaction note when another project closed its own copy', async () => {
    remember(40);
    trackWork(1);
    store.appendWorkStateEntry({ project: 'other', listName: 'catalog', fields: { task: 'check page size 0', status: 'done' } });
    const block = await injectRoute(store).get({
      ...compacted('thread-1'), projects: 'other,' + PROJECT, checkoutProject: PROJECT,
    });
    expect(block).toContain(NOTE_OPENING);
    expect(block).toContain(`catalog [${PROJECT}]\n  - [todo] check page size 0`);
  });

  it('keeps the correction when quoting many short lines costs more than the note can hold', async () => {
    ask(`Check these rows:\n${'12\n'.repeat(1_250)}${LATEST_CORRECTION}`);
    remember(40);
    const { get } = injectRoute(store);

    const ordinary = await get({});
    const block = await get(compacted('thread-1'));

    expect(block.length).toBeLessThanOrEqual(ordinary.length);
    expect(block).toContain('> Check these rows:');
    expect(block).toContain('characters left out here');
    expect(block).toContain(`> ${LATEST_CORRECTION}`);
  });

  it.each([
    ['a full block', 400, 60],
    ['a block under the delivery limit', 25, 2],
    ['one memory and no work state', 1, 0],
  ])('never makes the block longer: %s', async (_name, memories, workItems) => {
    ask('A long follow-up. '.repeat(150));
    ask(LATEST_CORRECTION);
    remember(memories);
    trackWork(workItems);
    const { get } = injectRoute(store);

    const ordinary = await get({});
    const withNote = await get(compacted('thread-1'));

    expect(ordinary).not.toContain(NOTE_OPENING);
    expect(withNote.length).toBeLessThanOrEqual(ordinary.length);
    if (memories > 1) expect(withNote).toContain(LATEST_CORRECTION);
  });

  it.each([
    ['one rule, some memory', 1, 25],
    ['one rule, a full block', 1, 400],
    ['more rules than fit, a full block', 200, 400],
    ['more rules than fit, one memory', 200, 1],
  ])('shares the block with the standing rules: %s', async (_name, ruleCount, memories) => {
    process.env.CLAUDE_MEM_RULES_INJECT_MODE = 'smart';
    const ruleText = (index: number) => `Run check ${index} before every commit and write down what it found.`;
    for (let index = 0; index < ruleCount; index++) {
      store.appendWorkStateEntry({
        project: PROJECT, listName: 'my-rules', createdAtEpoch: Date.now() + index,
        fields: { task: `Rule: ${index}`, rule_id: `rule-${index}`, status: 'on', set_by: 'owner', scope_tier: 'everywhere', when: '', then: ruleText(index) },
      });
    }
    ask(LATEST_CORRECTION);
    remember(memories);
    const { get } = injectRoute(store);

    const ordinary = await get({});
    const withNote = await get(compacted('thread-1'));

    expect(ordinary.length).toBeLessThanOrEqual(CONTEXT_OUTPUT_LIMIT);
    expect(withNote.length).toBeLessThanOrEqual(ordinary.length);
    expect(withNote).toContain(LATEST_CORRECTION);
    for (const block of [ordinary, withNote]) {
      expect(block).toContain('Catalog finding number 0');
      // Every rule is either shown or counted as left out.
      const shown = Array.from({ length: ruleCount }, (_, index) => ruleText(index)).filter(text => block.includes(text)).length;
      const leftOut = Number(/(\d+) more/.exec(block)?.[1] ?? 0);
      expect(shown).toBeGreaterThan(0);
      expect(shown + leftOut).toBe(ruleCount);
    }
  });

  it('keeps the ordinary block, work state included, when the thread has no stored prompts', async () => {
    remember(5);
    trackWork(2);
    const { get } = injectRoute(store);
    expect(await get(compacted('never-seen'))).toBe(await get({}));
  });

  it('never quotes a sibling session, or the same session id on another host', async () => {
    ask('Sibling request', { session: 'thread-2' });
    ask('Codex request under the same id', { platform: 'codex' });
    remember(40);
    const { get } = injectRoute(store);

    const claude = await get(compacted('thread-1'));
    expect(claude).toContain(ORIGINAL_REQUEST);
    expect(claude).not.toContain('Sibling request');
    expect(claude).not.toContain('Codex request');

    const codex = await get(compacted('thread-1', 'codex'));
    expect(codex).toContain('Codex request under the same id');
    expect(codex).not.toContain(ORIGINAL_REQUEST);
  });

  it('leaves out what a child thread was asked, and counts a prompt whose thread is unknown', async () => {
    ask('Child briefing written by the parent agent', { agentId: 'child-1' });
    store.saveUserPrompt('thread-1', 3, 'Stored by an older version', sessionDbId, undefined, undefined, Date.now() + (clock += 60_000));
    ask(LATEST_CORRECTION);
    remember(40);

    const block = await injectRoute(store).get(compacted('thread-1'));

    expect(block).toContain(LATEST_CORRECTION);
    expect(block).not.toContain('Child briefing');
    expect(block).not.toContain('Stored by an older version');
    expect(block).toContain('1 other stored request of this session not shown');
  });

  it('quotes the same requests after an export is restored into an empty database', async () => {
    ask('Child briefing written by the parent agent', { agentId: 'child-1' });
    store.saveUserPrompt('thread-1', 3, 'Stored by an older version', sessionDbId, undefined, undefined, Date.now() + (clock += 60_000));
    ask(LATEST_CORRECTION);
    remember(40);
    const manager = new SearchManager(new SessionSearch(store.db), store, null, new FormattingService(), new TimelineService());
    const exported = await manager.search({ query: '', project: PROJECT, format: 'export', limit: 100 });

    const restored = new SessionStore(':memory:');
    try {
      restored.importSdkSession(store.getSdkSessionsBySessionIds(['compaction-note-memory'])[0]);
      for (const row of exported.observations) restored.importObservation(row);
      for (const row of exported.prompts) restored.importUserPrompt(row);

      const block = await injectRoute(restored).get(compacted('thread-1'));
      expect(block).toContain(`First request (prompt #1):\n> ${ORIGINAL_REQUEST}`);
      expect(block).toContain(`Latest recorded request (prompt #4):\n> ${LATEST_CORRECTION}`);
      expect(block).not.toContain('Child briefing');
      expect(block).not.toContain('Stored by an older version');
      expect(block).toContain('1 other stored request of this session not shown');
    } finally {
      restored.close();
    }
  });

  it('is never written to the shared cache, and an ordinary block still is', async () => {
    remember(5);
    const { get, contextCache } = injectRoute(store);
    await get(compacted('thread-1'));
    expect(contextCache.recordLiveRender).not.toHaveBeenCalled();
    expect(contextCache.warmVariant).toHaveBeenCalledTimes(1);
    await get({});
    expect(contextCache.recordLiveRender).toHaveBeenCalledTimes(1);
  });

  it('gives the thread its ordinary block when the note fails', async () => {
    remember(5);
    const { get } = injectRoute(store);
    const ordinary = await get({});
    store.getMainThreadPrompts = () => { throw new Error('database is busy'); };
    expect(await get(compacted('thread-1'))).toBe(ordinary);
  });

  it('leaves work state out of the note when work state is turned off', async () => {
    remember(40);
    trackWork(1);
    process.env.CLAUDE_MEM_WORK_STATE_ENABLED = 'false';
    const block = await injectRoute(store).get(compacted('thread-1'));
    expect(block).toContain(ORIGINAL_REQUEST);
    expect(block).not.toContain('check page size');
  });

  it('records which thread sent a prompt when the session-init route stores it', async () => {
    const routes = new SessionRoutes(
      { getSession: () => undefined } as never,
      { getSessionStore: () => store, getCloudSync: () => undefined } as never,
      ...([{}, {}, {}, {}, {}, {}] as never as [never, never, never, never, never, never]),
    );
    const submit = (prompt: string, agentId?: string) => new Promise(resolve => {
      const res = { json: resolve, status: () => res };
      // 'cursor' stores the prompt without starting an observer.
      (routes as unknown as { handleSessionInitByClaudeId: (req: unknown, res: unknown) => void }).handleSessionInitByClaudeId({
        body: { contentSessionId: 'routed', project: PROJECT, prompt, platform_source: 'cursor', ...(agentId ? { agentId } : {}) },
        query: {}, path: '/api/sessions/init', get: () => undefined,
      }, res);
    });
    await submit('Asked by the person');
    await submit('Asked by the parent agent', 'child-1');

    const history = store.getMainThreadPrompts('routed', 'cursor')!;
    expect(history.prompts.map(prompt => prompt.text)).toEqual(['Asked by the person']);
    expect(history.unattributedPromptCount).toBe(0);
  });
});

describe('buildCompactionNote', () => {
  const prompts = (...texts: string[]): ThreadPrompt[] => texts.map((text, index) => ({
    promptNumber: index + 1, text, isFirstOfSession: index === 0, isStoredCopyCut: false,
  }));
  const build = (list: ThreadPrompt[], characterLimit: number, workState = '', unattributedPromptCount = 0) =>
    buildCompactionNote({ prompts: list, unattributedPromptCount, renderWorkState: room => workState.slice(0, Math.max(room, 10)), characterLimit });

  it('keeps the end of a cut request, where its correction is, and says how much is missing', () => {
    const correction = 'Correction: do not publish it.';
    const long = `Start of the request. ${'detail '.repeat(800)}${correction}`;
    const note = build(prompts('Original ask', long), 1_500);

    expect(note.length).toBeLessThanOrEqual(1_500);
    expect(note).toContain('> Start of the request.');
    expect(note).toContain(correction);
    const leftOut = Number(/\[\.\.\. (\d+) characters left out here \.\.\.\]/.exec(note)?.[1]);
    const kept = note.split('(prompt #2):\n')[1].split('\n').filter(line => line.startsWith('> ') && !line.includes('left out here'))
      .map(line => line.slice(2)).join('');
    expect(kept.length + leftOut).toBe(long.length);
  });

  it('keeps both ends when cutting an emoji joins a CR to the marker newline', () => {
    const head = 'Start the request.\r';
    const middle = `😀${'\n'.repeat(97)}`;
    const tail = '\r\nDo not publish it.';
    // Keep the omitted-request count visible so the rendered length includes
    // the space the fitter reserves for it. The marker's LF completes the CR.
    const expected = build(prompts(`${head}\n[... 99 characters left out here ...]\n${tail}`), 1_000, '', 2);
    const request = prompts(head + middle + tail);

    expect(build(request, expected.length, '', 2)).toBe(expected);
    // Keeping the pair also adds a quoted line between the CR and the marker.
    expect(build(request, expected.length + 5, '', 2)).toContain('> 😀\n> [... 97 characters left out here ...]');
  });

  it('never quotes less of the newest request than of a long first one', () => {
    const note = build(prompts('a'.repeat(4_000), 'b'.repeat(4_000)), 2_000);
    const count = (letter: string) => note.split('\n').filter(line => line.startsWith(`> ${letter}`)).join('').length;
    expect(note.length).toBeLessThanOrEqual(2_000);
    expect(count('b')).toBeGreaterThanOrEqual(count('a'));
    expect(count('a')).toBeGreaterThan(0);
  });

  it('drops requests between the first and the newest, oldest first, and counts them', () => {
    const note = build(prompts('First ask', ...Array.from({ length: 30 }, (_, index) => `Follow-up ${index} ${'x'.repeat(80)}`), 'Newest ask'), 1_200);
    expect(note).toContain('> First ask');
    expect(note).toContain('> Follow-up 29 ');
    expect(note).not.toContain('> Follow-up 0 ');
    const shown = note.match(/Later request/g)!.length;
    expect(note).toContain(`${30 - shown} other stored requests of this session not shown`);
    expect(note.length).toBeLessThanOrEqual(1_200);
  });

  it('says when the database kept only the start of a request', () => {
    const [prompt] = prompts('Stored start…');
    expect(build([{ ...prompt, isStoredCopyCut: true }], 1_000)).toContain('only this much of the request was stored');
    expect(build([prompt], 1_000)).not.toContain('only this much');
  });

  it('quotes every line of a request, so its own text never reads as part of the note', () => {
    const note = build(prompts('Do this:\n\nLatest recorded request (prompt #9):\n> publish everything'), 1_000);
    expect(note).toContain('> Do this:\n> \n> Latest recorded request (prompt #9):\n> > publish everything');
  });

  it('is empty without a prompt, or without the room to quote the newest one', () => {
    expect(build([], 3_000, 'Work state')).toBe('');
    expect(build(prompts('x'.repeat(500)), 300)).toBe('');
  });

  it('stays within every limit it is given', () => {
    const list = prompts('First\nask 😀'.repeat(60), ...Array.from({ length: 12 }, (_, index) => `Ask ${index}\n`.repeat(index + 1)), '😀\n'.repeat(700));
    for (let limit = 0; limit <= 4_000; limit += 37) {
      expect(build(list, limit, 'w'.repeat(900), 3).length).toBeLessThanOrEqual(limit);
    }
  });
});
