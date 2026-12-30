import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claudeTurnProject } from '../../src/cli/claude-turn-project.js';
import { ModeManager } from '../../src/services/domain/ModeManager.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import type { DatabaseManager } from '../../src/services/worker/DatabaseManager.js';
import { isConversationObservationRunning, resetConversationObservationState } from '../../src/services/worker/conversation-observation.js';
import { GeminiProvider } from '../../src/services/worker/GeminiProvider.js';
import { ingestObservation, ingestSessionInit, ingestSummarize, requireIngestContext, setIngestContext, type IngestContext } from '../../src/services/worker/http/shared.js';
import { SessionManager } from '../../src/services/worker/SessionManager.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';

// `claude --resume` in another checkout continues the same session id there.
describe('project of a resumed Claude Code conversation', () => {
  const contentSessionId = 'resumed-elsewhere';
  let cleanup: Array<() => void> = [];
  let store: SessionStore, manager: SessionManager, db: DatabaseManager;
  let shop: string, worktree: string;

  beforeEach(() => {
    const root = mkdtempSync(join(tmpdir(), 'resumed-elsewhere-'));
    cleanup.push(() => rmSync(root, { recursive: true, force: true }));
    shop = join(root, 'shop');
    worktree = join(root, 'invoices');
    mkdirSync(shop);
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: shop, stdio: 'ignore' });
    git('init', '-q');
    git('commit', '-q', '--allow-empty', '-m', 'init');
    git('worktree', 'add', '-q', worktree);

    const settings = spyOn(SettingsDefaultsManager, 'loadFromFile').mockImplementation(() => ({
      ...SettingsDefaultsManager.getAllDefaults(), CLAUDE_MEM_GEMINI_API_KEY: 'fixture-key',
      CLAUDE_MEM_GEMINI_RATE_LIMITING_ENABLED: 'false', CLAUDE_MEM_FOLDER_CLAUDEMD_ENABLED: 'false',
    }));
    cleanup.push(() => settings.mockRestore());
    const mode = ModeManager.getInstance() as unknown as { activeMode: unknown; activeModeId: unknown; loadMode(id: string): unknown };
    const { activeMode, activeModeId } = mode;
    cleanup.push(() => Object.assign(mode, { activeMode, activeModeId }));
    mode.loadMode('code');
    // The model titles each memory by the last file or reply it was sent.
    const realFetch = globalThis.fetch;
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req) {
      const body = await req.json() as { contents: Array<{ parts: Array<{ text: string }> }> };
      const text = body.contents.at(-1)!.parts.map(part => part.text).join('');
      const mark = [...text.matchAll(/mark-\w+/g)].at(-1)?.[0];
      return Response.json({ candidates: [{ content: { parts: [{ text: text.includes('MODE SWITCH: PROGRESS SUMMARY')
        ? `<summary><request>${mark}</request><completed>done</completed></summary>`
        : `<observation><type>discovery</type><title>${mark}</title></observation>` }] } }],
        usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 } });
    } });
    cleanup.push(() => server.stop(true));
    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(((_url: unknown, init?: RequestInit) =>
      realFetch(`http://127.0.0.1:${server.port}/generate`, init)) as typeof fetch);
    cleanup.push(() => fetchSpy.mockRestore());

    resetConversationObservationState();
    store = new SessionStore(':memory:');
    cleanup.push(() => store.close());
    db = { getSessionStore: () => store, getSessionById: (id: number) => store.getSessionById(id), getCloudSync: () => null } as unknown as DatabaseManager;
    let previous: IngestContext | null = null;
    try { previous = requireIngestContext(); } catch { /* none set yet */ }
    cleanup.push(() => setIngestContext(previous as IngestContext));
    restartWorker();
  });
  afterEach(() => { for (const release of cleanup.reverse()) release(); cleanup = []; });

  /** A manager with no live session, as after an idle end or a worker restart. */
  function restartWorker() {
    manager = new SessionManager(db);
    setIngestContext({ sessionManager: manager, dbManager: db, ensureGeneratorRunning: async () => {}, eventBroadcaster: {
      broadcastNewPrompt() {}, broadcastSessionStarted() {}, broadcastObservationQueued() {}, broadcastSummarizeQueued() {},
    } } as unknown as IngestContext);
  }
  let calls = 0;
  const prompt = (cwd: string, project: string, platformSource = 'claude') =>
    ingestSessionInit({ contentSessionId, platformSource, prompt: `in ${project}`, project, projectKeySource: 'path', cwd });
  // What the hook handlers send for an event of a Claude Code session running in `cwd`.
  const tool = (cwd: string, mark: string, platformSource = 'claude') => ingestObservation({ contentSessionId, platformSource, cwd,
    ...claudeTurnProject({ sessionId: contentSessionId, cwd, platform: platformSource }),
    toolName: 'Read', toolUseId: `toolu_${++calls}`, toolInput: { file_path: mark }, toolResponse: 'contents' });
  const stop = (cwd: string, mark: string) => ingestSummarize({ contentSessionId, platformSource: 'claude',
    ...claudeTurnProject({ sessionId: contentSessionId, cwd, platform: 'claude-code' }), lastAssistantMessage: mark });
  async function filed() {
    const session = manager.getSession(1)!;
    session.abortController = new AbortController();
    await new GeminiProvider(db, manager).startSession(session, { broadcastProcessingStatus() {
      if (manager.getTotalQueueDepth() === 0) session.abortController.abort();
    } } as never);
    const rows = store.db.query(`SELECT title AS mark, project FROM observations
      UNION ALL SELECT request, project FROM session_summaries`).all() as Array<{ mark: string; project: string }>;
    return Object.fromEntries(rows.map(row => [row.mark, row.project]));
  }

  it('stays the checkout it was resumed in after the live session is recreated', async () => {
    await prompt(shop, 'shop');
    await prompt(worktree, 'shop/invoices');
    restartWorker();
    await tool(worktree, 'mark-tool');
    await stop(worktree, 'mark-reply');
    expect(await filed()).toEqual({ 'mark-tool': 'shop/invoices', 'mark-reply': 'shop/invoices' });
    expect(store.getSessionById(1)?.project).toBe('shop');
  });

  it('is the one of the prompt an event came from, not of a later prompt', async () => {
    await prompt(shop, 'shop');
    await tool(shop, 'mark-queued');
    await prompt(worktree, 'shop/invoices');
    await tool(shop, 'mark-late');
    await stop(shop, 'mark-reply');
    await tool(worktree, 'mark-next');
    expect(await filed()).toEqual({ 'mark-queued': 'shop', 'mark-late': 'shop', 'mark-reply': 'shop', 'mark-next': 'shop/invoices' });
  });

  it('is the name the hook resolved, whatever the worker would call that checkout', async () => {
    await prompt(shop, 'shop');
    await ingestObservation({ contentSessionId, platformSource: 'claude', cwd: worktree, turnProject: 'billing',
      toolName: 'Read', toolUseId: 'toolu_named', toolInput: { file_path: 'mark-tool' }, toolResponse: 'contents' });
    await ingestSummarize({ contentSessionId, platformSource: 'claude', turnProject: 'billing', lastAssistantMessage: 'mark-reply' });
    expect(await filed()).toEqual({ 'mark-tool': 'billing', 'mark-reply': 'billing' });
  });

  it('is also the one the conversation observer files the turn under', async () => {
    await prompt(shop, 'shop');
    await tool(shop, 'mark-first');
    await filed();
    let asked = '';
    manager.setConversationObserver(async call => {
      asked = call.project;
      return { text: '<observation><type>correction</type><title>mark-correction</title><narrative>use tabs</narrative></observation>', model: 'm' };
    });
    await prompt(worktree, 'shop/invoices');
    await stop(worktree, 'mark-reply');
    while (isConversationObservationRunning(1)) await Bun.sleep(1);
    expect(asked).toBe('shop/invoices');
    expect(await filed()).toMatchObject({ 'mark-correction': 'shop/invoices', 'mark-reply': 'shop/invoices' });
  });

  it('is not taken from the event of a host that sends the directory a tool ran in', async () => {
    await prompt(shop, 'shop', 'cursor');
    await tool(worktree, 'mark-tool', 'cursor');
    expect(await filed()).toEqual({ 'mark-tool': 'shop' });
  });
});
