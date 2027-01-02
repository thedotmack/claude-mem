import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'path';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SetupScan, type SetupScanState } from '../../../src/services/prompt-import/setup-scan.js';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';
import { _resetRedactionConfigCache } from '../../../src/utils/redaction.js';

const FIXTURE_HOME = join(import.meta.dir, '..', '..', 'fixtures', 'prompt-import', 'home');
const NOW = Date.parse('2026-10-10T00:00:00.000Z');
const CLAUDE_SESSION = '11111111-aaaa-bbbb-cccc-000000000001';

let store: SessionStore;

function setupScan() {
  return new SetupScan({
    getStore: () => store,
    now: () => NOW,
    scanOptions: { homeDirectory: FIXTURE_HOME, resolveProject: cwd => (cwd ?? 'unknown').split('/').pop()! },
  });
}

function counts(state: SetupScanState) {
  return Object.fromEntries(state.agents.map(agent => [agent.id, { prompts: agent.prompts, fromMemory: agent.fromMemory, fromTranscripts: agent.fromTranscripts }]));
}

function promptRows(contentSessionId: string): Array<{ prompt_text: string; created_at_epoch: number; native_prompt_id: string | null }> {
  return store.db.prepare(`SELECT up.prompt_text, up.created_at_epoch, up.native_prompt_id FROM user_prompts up
    JOIN sdk_sessions s ON s.id = up.session_db_id WHERE s.content_session_id = ? ORDER BY up.created_at_epoch, up.id`).all(contentSessionId) as any;
}

/** What claude-mem's hooks record: an unkeyed prompt row, stamped a moment after the transcript line. */
function hookRecorded(platform: string, contentSessionId: string, project: string, text: string, at: string) {
  const sessionDbId = store.createSDKSession(contentSessionId, project, text, undefined, platform);
  const promptNumber = store.getPromptNumberFromUserPrompts(contentSessionId, sessionDbId) + 1;
  store.saveUserPrompt(contentSessionId, promptNumber, text, sessionDbId, undefined, undefined, Date.parse(at));
}

beforeEach(() => { store = new SessionStore(':memory:'); });
afterEach(() => { store.close(); });

describe('setup prompt scan', () => {
  it('imports Claude worktree prompts under the same project key as live capture', async () => {
    const root = mkdtempSync(join(tmpdir(), 'setup-worktree-prompts-'));
    const repo = join(root, 'app');
    const worktree = join(root, 'feature');
    const nested = join(worktree, 'src');
    const profile = join(root, 'claude-profile');
    const previousProfile = process.env.CLAUDE_CONFIG_DIR;
    const previousNameSource = process.env.CLAUDE_MEM_PROJECT_NAME_SOURCE;
    const previousEnvironments = process.env.CLAUDE_MEM_PROJECT_ENVIRONMENTS;
    process.env.CLAUDE_CONFIG_DIR = profile;
    process.env.CLAUDE_MEM_PROJECT_NAME_SOURCE = 'path';
    process.env.CLAUDE_MEM_PROJECT_ENVIRONMENTS = '[]';
    try {
      const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'ignore' });
      mkdirSync(repo);
      git('init', '-q', '-b', 'main');
      git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com',
        '-c', 'commit.gpgsign=false', 'commit', '-qm', 'initial', '--allow-empty');
      git('worktree', 'add', '-qb', 'feature', worktree);
      mkdirSync(nested);

      const projects = join(profile, 'projects', '-fixture');
      mkdirSync(projects, { recursive: true });
      for (const [cwd, sessionId, text] of [
        [repo, CLAUDE_SESSION, 'Keep ordinary checkout history'],
        [nested, '11111111-aaaa-bbbb-cccc-000000000002', 'Keep linked checkout history'],
      ]) {
        writeFileSync(join(projects, `${sessionId}.jsonl`), JSON.stringify({
          type: 'user', message: { role: 'user', content: text }, uuid: sessionId + '-first-prompt',
          timestamp: '2026-10-01T10:01:00.000Z', origin: { kind: 'human' },
          promptSource: 'typed', entrypoint: 'cli', cwd, sessionId,
        }) + '\n');
      }

      const scan = new SetupScan({
        getStore: () => store, now: () => NOW, detectAgents: async () => [],
        scanOptions: { agents: ['claude-code'], excludedProjects: '' },
      });
      scan.start();
      expect(await scan.finished()).toMatchObject({ phase: 'done', added: 2 });

      const search = new SessionSearch(store.db);
      const promptsIn = (project: string) =>
        search.searchUserPrompts(undefined, { project }).map(prompt => prompt.prompt_text);
      expect(promptsIn('app')).toEqual(['Keep ordinary checkout history']);
      expect([promptsIn('app/feature'), promptsIn('feature')]).toEqual([['Keep linked checkout history'], []]);

      scan.start();
      expect(await scan.finished()).toMatchObject({ phase: 'done', added: 0 });
      expect(promptsIn('app/feature')).toEqual(['Keep linked checkout history']);
    } finally {
      if (previousProfile === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = previousProfile;
      if (previousNameSource === undefined) delete process.env.CLAUDE_MEM_PROJECT_NAME_SOURCE;
      else process.env.CLAUDE_MEM_PROJECT_NAME_SOURCE = previousNameSource;
      if (previousEnvironments === undefined) delete process.env.CLAUDE_MEM_PROJECT_ENVIRONMENTS;
      else process.env.CLAUDE_MEM_PROJECT_ENVIRONMENTS = previousEnvironments;
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('marks each found agent that cannot run setup, with the detection\'s reason (Gemini credentials Google refuses)', async () => {
    const reason = "Gemini is installed, but this Google account can't use it: This client is no longer supported for Gemini Code Assist for individuals.";
    const scan = new SetupScan({
      getStore: () => store, now: () => NOW,
      scanOptions: { homeDirectory: FIXTURE_HOME, resolveProject: cwd => (cwd ?? 'unknown').split('/').pop()! },
      detectAgents: async () => [
        { id: 'claude-code', path: '/bin/claude', authenticated: true, reason: 'logged in' },
        { id: 'codex', path: null, authenticated: false, reason: 'not installed: `codex` is not on PATH' },
        { id: 'gemini', path: '/bin/gemini', authenticated: false, reason },
      ],
    });
    scan.start();
    const state = await scan.finished();
    const runners = Object.fromEntries(state.agents.map(agent => [agent.id, [agent.detected, agent.canRunSetup, agent.cannotRunReason]]));
    expect(runners).toEqual({
      'claude-code': [true, true, null],
      codex: [true, false, 'not installed: `codex` is not on PATH'],
      'gemini-cli': [true, false, reason],
      'antigravity-cli': [true, null, null],
      opencode: [true, null, null],
    });
  });

  it('new install: an empty DB is filled from every agent transcript, and a re-scan adds nothing', async () => {
    const scan = setupScan();
    const events: SetupScanState[] = [];
    scan.subscribe(state => events.push(state));
    scan.start();
    const state = await scan.finished();

    expect(state).toMatchObject({ phase: 'done', done: true, percent: 100, added: 13, error: null, skippedSources: 0 });
    expect(counts(state)).toEqual({
      'claude-code': { prompts: 5, fromMemory: 0, fromTranscripts: 5 },
      codex: { prompts: 1, fromMemory: 0, fromTranscripts: 1 },
      'gemini-cli': { prompts: 4, fromMemory: 0, fromTranscripts: 4 },
      'antigravity-cli': { prompts: 2, fromMemory: 0, fromTranscripts: 2 },
      opencode: { prompts: 1, fromMemory: 0, fromTranscripts: 1 },
    });
    expect(events.map(event => event.phase)).toEqual(expect.arrayContaining(['reading', 'checking', 'saving', 'done']));
    expect(events.filter(event => event.done).every(event => event.phase === 'done')).toBe(true);

    // Stored with the transcript's own time, under a finished session, with the transcript's key.
    expect(promptRows(CLAUDE_SESSION).map(row => row.prompt_text)).toEqual(['make the scan screen show each agent', '/claude-mem:do PLAN.md', 'continue', 'continue', 'ship it']);
    expect(promptRows(CLAUDE_SESSION)[0]).toMatchObject({ created_at_epoch: Date.parse('2026-10-01T10:01:00.000Z'), native_prompt_id: 'transcript:u-typed-1' });
    const session = store.db.prepare(`SELECT status, platform_source, project FROM sdk_sessions WHERE content_session_id = ?`).get('codex-interactive-1');
    expect(session).toEqual({ status: 'completed', platform_source: 'codex', project: 'beta' });

    scan.start();
    const again = await scan.finished();
    expect(again.added).toBe(0);
    expect(counts(again)).toEqual(counts(state));
    expect((store.db.prepare('SELECT COUNT(*) AS n FROM user_prompts').get() as { n: number }).n).toBe(13);
  });

  it('upgrade: prompts the hooks already recorded are matched, never stored twice, and counted as from memory', async () => {
    hookRecorded('claude', CLAUDE_SESSION, 'alpha', 'make the scan screen show each agent', '2026-10-01T10:01:02.000Z');
    hookRecorded('claude', CLAUDE_SESSION, 'alpha', 'Reply with ok', '2026-10-01T10:03:00.500Z'); // headless turn: not typed by the owner
    hookRecorded('claude', CLAUDE_SESSION, 'alpha', '/do PLAN.md', '2026-10-01T10:10:00.030Z'); // the hook's short command form
    hookRecorded('claude', CLAUDE_SESSION, 'alpha', 'continue', '2026-10-01T10:20:01.000Z'); // only the first of two "continue"s
    hookRecorded('claude', 'session-older-than-its-transcript', 'alpha', 'plan the funnel', '2026-10-05T09:00:00.000Z');
    hookRecorded('codex', 'codex-interactive-1', 'beta', 'fix the flaky test in beta', '2026-10-02T10:01:00.010Z');

    const scan = setupScan();
    scan.start();
    const state = await scan.finished();

    expect(state.added).toBe(9);
    expect(counts(state)).toEqual({
      'claude-code': { prompts: 6, fromMemory: 4, fromTranscripts: 2 },
      codex: { prompts: 1, fromMemory: 1, fromTranscripts: 0 },
      'gemini-cli': { prompts: 4, fromMemory: 0, fromTranscripts: 4 },
      'antigravity-cli': { prompts: 2, fromMemory: 0, fromTranscripts: 2 },
      opencode: { prompts: 1, fromMemory: 0, fromTranscripts: 1 },
    });
    expect(promptRows(CLAUDE_SESSION).map(row => [row.prompt_text, row.native_prompt_id])).toEqual([
      ['make the scan screen show each agent', null],
      ['Reply with ok', null],
      ['/do PLAN.md', null],
      ['continue', null],
      ['continue', 'transcript:u-continue-2'],
      ['ship it', 'transcript:u-blocks'],
    ]);
    expect(promptRows('codex-interactive-1')).toHaveLength(1);

    scan.start();
    const again = await scan.finished();
    expect(again.added).toBe(0);
    expect(counts(again)).toEqual(counts(state));
    expect(promptRows(CLAUDE_SESSION)).toHaveLength(6);
  });

  it('extraction also reads typed prompts whose transcripts are gone, without repeating matched ones', async () => {
    hookRecorded('claude', CLAUDE_SESSION, 'alpha', 'make the scan screen show each agent', '2026-10-01T10:01:02.000Z');
    hookRecorded('claude', 'session-older-than-its-transcript', 'alpha', 'plan the funnel', '2026-10-05T09:00:00.000Z');
    let extracted: Array<{ text: string; sessionId: string; project: string; agent: string }> = [];
    const scan = setupScan();
    scan.setExtractor(async prompts => { extracted = prompts; });
    scan.start();
    await scan.finished();
    await scan.confirmUpload(true);
    expect(extracted.filter(prompt => prompt.text === 'make the scan screen show each agent')).toHaveLength(1);
    expect(extracted.filter(prompt => prompt.text === 'plan the funnel')).toEqual([
      expect.objectContaining({ sessionId: 'session-older-than-its-transcript', project: 'alpha', agent: 'claude-code' }),
    ]);
  });

  it('never uploads before consent, and declining hands off nothing so the extraction still finishes', async () => {
    hookRecorded('claude', 'session-consent', 'alpha', 'private prompt', '2026-10-05T09:00:00.000Z');
    const batches: unknown[][] = [];
    const scan = setupScan();
    scan.setExtractor(async prompts => { batches.push(prompts); });
    scan.start();
    const waiting = await scan.finished();
    expect(waiting.phase).toBe('awaiting-consent');
    expect(waiting.improveProduct).toBe(false);
    expect(batches).toEqual([]);
    const done = await scan.confirmUpload(false);
    expect(done).toMatchObject({ phase: 'done', done: true });
    expect(batches).toEqual([[]]);
  });

  it('finishes locally with a notice when hosted extraction is unavailable', async () => {
    hookRecorded('claude', 'session-budget', 'alpha', 'a prompt', '2026-10-05T09:00:00.000Z');
    const batches: unknown[][] = [];
    const scan = setupScan();
    scan.setExtractor(async prompts => {
      batches.push(prompts);
      if (prompts.length) throw Object.assign(new Error('Hosted setup failed (HTTP 503): daily budget reached'), { code: 'hosted-unavailable' });
    });
    scan.start();
    await scan.finished();
    const done = await scan.confirmUpload(true);
    expect(done).toMatchObject({ phase: 'done', done: true, error: null });
    expect(done.hostedNotice).toContain('Automatic organization is temporarily unavailable');
    expect(done.hostedNotice).not.toContain('stayed on this machine');
    expect(batches[1]).toEqual([]);
  });

  it('does not mark selected tools as uploaded when preflight refuses them', async () => {
    hookRecorded('claude', 'session-preflight', 'alpha', 'a prompt', '2026-10-05T09:00:00.000Z');
    const scan = setupScan();
    scan.setExtractor(async prompts => {
      if (prompts.length) throw Object.assign(new Error('at capacity'), { code: 'hosted-unavailable', sent: false });
    });
    scan.start();
    await scan.finished();
    const done = await scan.confirmUpload(true);
    expect(done).toMatchObject({ phase: 'done', done: true, uploadedAgents: [], error: null });
    expect(done.hostedNotice).toContain('You can continue');
  });

  it('reports each tool\'s share of the upload, never more than the upload itself', async () => {
    hookRecorded('claude', 'session-size', 'alpha', 'a prompt', '2026-10-05T09:00:00.000Z');
    let uploaded = 0;
    const scan = setupScan();
    scan.setExtractor(async prompts => { uploaded = Buffer.byteLength(JSON.stringify({ ownerPrompts: prompts, improveProduct: true, timezoneOffsetMinutes: 0 })); });
    scan.start();
    const state = await scan.finished();
    const total = state.agents.reduce((sum, agent) => sum + agent.uploadBytes, 0);
    expect(state.agents.every(agent => (agent.uploadBytes > 0) === (agent.prompts > 0))).toBe(true);
    await scan.confirmUpload(true);
    expect(total).toBeGreaterThan(0);
    expect(total).toBeLessThanOrEqual(uploaded);
  });

  it('finishes locally with a notice when the hosted history exceeds the upload cap', async () => {
    hookRecorded('claude', 'session-too-large', 'alpha', 'a prompt', '2026-10-05T09:00:00.000Z');
    const batches: unknown[][] = [];
    const scan = setupScan();
    scan.setExtractor(async prompts => {
      batches.push(prompts);
      if (prompts.length) throw Object.assign(new Error('Hosted setup exceeds the 2 MiB upload cap. No prompts were truncated or uploaded.'), { code: 'hosted-too-large', sent: false });
    });
    scan.start();
    await scan.finished();
    const done = await scan.confirmUpload(true);
    expect(done).toMatchObject({ phase: 'done', done: true, uploadedAgents: [], error: null });
    expect(done.hostedNotice).toContain('larger than the hosted setup limit');
    expect(done.hostedNotice).toContain('You can continue');
    expect(batches[1]).toEqual([]);
  });

  it('fails with no tools marked uploaded when the run stopped before sending anything', async () => {
    hookRecorded('claude', 'session-unsent', 'alpha', 'a prompt', '2026-10-05T09:00:00.000Z');
    const scan = setupScan();
    scan.setExtractor(async prompts => {
      if (prompts.length) throw Object.assign(new Error('Hosted setup failed (HTTP 500): oops'), { sent: false });
    });
    scan.start();
    await scan.finished();
    const done = await scan.confirmUpload(true);
    expect(done).toMatchObject({ phase: 'failed', uploadedAgents: [], error: 'Hosted setup failed (HTTP 500): oops' });
  });

  it('keeps the selected tools marked uploaded when the failure came after sending', async () => {
    hookRecorded('claude', 'session-sent', 'alpha', 'a prompt', '2026-10-05T09:00:00.000Z');
    const scan = setupScan();
    scan.setExtractor(async prompts => {
      if (prompts.length) throw Object.assign(new Error('Hosted setup failed (HTTP 500): oops'), { sent: true });
    });
    scan.start();
    await scan.finished();
    const done = await scan.confirmUpload(true, ['claude-code']);
    expect(done).toMatchObject({ phase: 'failed', uploadedAgents: ['claude-code'] });
  });

  it('uses the sharing choice sent with the consent, not a stale stored one', async () => {
    hookRecorded('claude', 'session-share', 'alpha', 'a prompt', '2026-10-05T09:00:00.000Z');
    const flags: boolean[] = [];
    const scan = setupScan();
    scan.setExtractor(async (_prompts, improveProduct) => { flags.push(improveProduct); });
    scan.start(true);
    await scan.finished();
    await scan.confirmUpload(true, undefined, false);
    expect(flags).toEqual([false]);
  });

  it('uploads only the tools the person left ticked', async () => {
    hookRecorded('claude', 'session-tools', 'alpha', 'claude typed this', '2026-10-05T09:00:00.000Z');
    let batches: Array<Array<{ agent: string }>> = [];
    const scan = setupScan();
    scan.setExtractor(async prompts => { batches.push(prompts); });
    scan.start();
    await scan.finished();
    await scan.confirmUpload(true, []);
    expect(batches).toEqual([[]]);
    expect(scan.state()).toMatchObject({ phase: 'done', done: true });
    batches = [];
    scan.start();
    await scan.finished();
    await scan.confirmUpload(true, ['claude-code']);
    expect(batches).toHaveLength(1);
    expect(batches[0].length).toBeGreaterThan(0);
    expect(batches[0].every(prompt => prompt.agent === 'claude-code')).toBe(true);
  });

  it('records what actually left the machine, so later screens never have to guess', async () => {
    hookRecorded('claude', 'session-record', 'alpha', 'a prompt', '2026-10-05T09:00:00.000Z');
    const scan = setupScan();
    scan.setExtractor(async () => {});
    expect(scan.state().uploadedAgents).toBeNull();
    scan.start();
    await scan.finished();
    expect(scan.state().uploadedAgents).toBeNull();
    expect((await scan.confirmUpload(false)).uploadedAgents).toEqual([]);
    scan.start();
    expect(scan.state().uploadedAgents).toBeNull();
    await scan.finished();
    expect((await scan.confirmUpload(true, [])).uploadedAgents).toEqual([]);
    scan.start();
    await scan.finished();
    expect((await scan.confirmUpload(true, ['claude-code'])).uploadedAgents).toEqual(['claude-code']);
  });

  it('a retry after a failed upload asks again instead of reusing the earlier yes', async () => {
    hookRecorded('claude', 'session-retry', 'alpha', 'a prompt', '2026-10-05T09:00:00.000Z');
    let uploads = 0;
    const scan = setupScan();
    scan.setExtractor(async () => { uploads++; throw new Error('HTTP 503'); });
    scan.start();
    await scan.finished();
    expect((await scan.confirmUpload(true)).phase).toBe('failed');
    expect(uploads).toBe(1);
    scan.start();
    expect((await scan.finished()).phase).toBe('awaiting-consent');
    expect(uploads).toBe(1);
  });

  it('confirmUpload is idempotent when already done (no 409 on double-click / stale SSE)', async () => {
    hookRecorded('claude', 'session-idem', 'alpha', 'a prompt', '2026-10-05T09:00:00.000Z');
    const scan = setupScan();
    scan.setExtractor(async () => {});
    scan.start();
    await scan.finished();
    const first = await scan.confirmUpload(false);
    expect(first).toMatchObject({ phase: 'done', done: true, uploadedAgents: [] });
    const duplicate = await scan.confirmUpload(false);
    expect(duplicate).toMatchObject({ phase: 'done', done: true, uploadedAgents: [] });
  });

  it('declining upload never fails setup even if the empty local-only receipt throws', async () => {
    hookRecorded('claude', 'session-decline-resilient', 'alpha', 'a prompt', '2026-10-05T09:00:00.000Z');
    const scan = setupScan();
    scan.setExtractor(async () => { throw new Error('disk hiccup'); });
    scan.start();
    await scan.finished();
    const done = await scan.confirmUpload(false);
    expect(done).toMatchObject({ phase: 'done', done: true, error: null, uploadedAgents: [] });
  });

  it('confirmUpload(false) after an upload failure lets the user continue locally without 409', async () => {
    hookRecorded('claude', 'session-fail-then-skip', 'alpha', 'a prompt', '2026-10-05T09:00:00.000Z');
    const scan = setupScan();
    scan.setExtractor(async prompts => {
      if (prompts.length) throw new Error('network timeout');
    });
    scan.start();
    await scan.finished();
    expect((await scan.confirmUpload(true)).phase).toBe('failed');
    const recovered = await scan.confirmUpload(false);
    expect(recovered).toMatchObject({ phase: 'done', done: true, error: null, uploadedAgents: [] });
  });

  it('memory-only prompts get the current tag stripping and redaction before extraction', async () => {
    // Stored while redaction was off; redaction is turned on before setup reads it.
    hookRecorded('claude', 'session-older-than-its-transcript', 'alpha', 'plan the funnel with sk-ABCDEFGHIJ1234567890abcdef <private>my secret</private>', '2026-10-05T09:00:00.000Z');
    const loadSpy = spyOn(SettingsDefaultsManager, 'loadFromFile').mockImplementation(() => ({ ...SettingsDefaultsManager.getAllDefaults(), CLAUDE_MEM_REDACT_ENABLED: 'true' }));
    _resetRedactionConfigCache();
    try {
      let extracted: Array<{ text: string; sessionId: string }> = [];
      const scan = setupScan();
      scan.setExtractor(async prompts => { extracted = prompts; });
      scan.start();
      await scan.finished();
      const state = await scan.confirmUpload(true);
      const stored = extracted.find(prompt => prompt.sessionId === 'session-older-than-its-transcript')!;
      expect(stored.text).toStartWith('plan the funnel with');
      for (const text of [stored.text, ...state.recentPrompts.map(prompt => prompt.text)]) {
        expect(text).not.toContain('sk-ABCDEFGHIJ1234567890abcdef');
        expect(text).not.toContain('my secret');
      }
    } finally { loadSpy.mockRestore(); _resetRedactionConfigCache(); }
  });

  it('a failing store ends the scan as failed, never as a finished result', async () => {
    const scan = new SetupScan({
      getStore: () => { throw new Error('database is locked'); },
      now: () => NOW,
      scanOptions: { homeDirectory: FIXTURE_HOME },
    });
    scan.start();
    const state = await scan.finished();
    expect(state).toMatchObject({ phase: 'failed', done: true, error: 'database is locked' });
    expect(state.agents.every(agent => agent.prompts === 0)).toBe(true);
  });
});

describe('setup prompt scan: organizing with the owner\'s own AI', () => {
  /** A scan whose local extraction the test finishes by hand, like a refresh still working through a backlog. */
  function organizingScan(organizingWaitMs: number) {
    const scan = new SetupScan({
      getStore: () => store, now: () => NOW, organizingWaitMs,
      scanOptions: { homeDirectory: FIXTURE_HOME, resolveProject: cwd => (cwd ?? 'unknown').split('/').pop()! },
    });
    let calls = 0;
    let settle!: (finished: boolean) => void;
    let fail!: (error: Error) => void;
    scan.setLocalExtractor(() => {
      calls++;
      return new Promise<boolean>((resolve, reject) => { settle = resolve; fail = reject; });
    });
    const phase = (wanted: SetupScanState['phase']) => new Promise<void>(resolve => {
      if (scan.state().phase === wanted) return resolve();
      const stop = scan.subscribe(state => { if (state.phase === wanted) { stop(); resolve(); } });
    });
    return { scan, phase, calls: () => calls, settle: (finished: boolean) => settle(finished), fail: (error: Error) => fail(error) };
  }

  it('finishes in place when the refresh ends within the wait limit', async () => {
    const { scan, phase, settle } = organizingScan(60_000);
    scan.start();
    await phase('organizing');
    expect(scan.state()).toMatchObject({ percent: 98, done: false });
    settle(true);
    expect(await scan.finished()).toMatchObject({ phase: 'done', done: true, percent: 100 });
  });

  it('moves on after the wait limit and leaves the refresh running in the background', async () => {
    const { scan, settle, calls } = organizingScan(15);
    scan.start();
    expect(await scan.finished()).toMatchObject({ phase: 'done', done: true, percent: 100, error: null });
    settle(true);
    await Bun.sleep(0);
    expect(scan.state()).toMatchObject({ phase: 'done', done: true, error: null });
    expect(calls()).toBe(1);
  });

  it('keeps a finished scan finished when the background refresh later fails', async () => {
    const { scan, fail } = organizingScan(15);
    scan.start();
    await scan.finished();
    fail(new Error('the agent stopped'));
    await Bun.sleep(0);
    expect(scan.state()).toMatchObject({ phase: 'done', error: null });
  });

  it('Continue ends the wait at once and the refresh keeps running in the background', async () => {
    const { scan, phase, settle, calls } = organizingScan(60_000);
    scan.start();
    await phase('organizing');
    // The page's Continue must answer the finished scan, not the organizing state it interrupts.
    expect(await scan.continueNow()).toMatchObject({ phase: 'done', done: true, percent: 100, error: null });
    expect(calls()).toBe(1);
    // The refresh was not abandoned with the wait: a new scan joins it instead of starting a second one.
    scan.start();
    await phase('organizing');
    expect(calls()).toBe(1);
    settle(true);
    await Bun.sleep(0);
    expect(scan.state()).toMatchObject({ phase: 'done', error: null });
  });

  it('a second scan joins the refresh still running in the background instead of starting another', async () => {
    const { scan, phase, settle, calls } = organizingScan(15);
    scan.start();
    await scan.finished();
    scan.start();
    await phase('organizing');
    settle(true);
    expect(await scan.finished()).toMatchObject({ phase: 'done' });
    expect(calls()).toBe(1);
  });
});
