import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import express from 'express';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { parse } from 'node:querystring';
import { getEventHandler } from '../../src/cli/handlers/index.js';
import { PRE_TOOL_GUARD_MATCHER } from '../../src/shared/pre-tool-guard-hook-selection.js';
import { shouldDenyFullFileRead } from '../../src/cli/handlers/file-context.js';
import * as fileContextDedupe from '../../src/cli/handlers/file-context-dedupe.js';
import { isEditGuardTool } from '../../src/cli/handlers/pre-tool-guard.js';
import type { NormalizedHookInput } from '../../src/cli/types.js';
import * as memorySearch from '../../src/cli/handlers/memory-search.js';
import * as branches from '../../src/services/git/branch-visibility.js';
import type { PaginationHelper } from '../../src/services/worker/PaginationHelper.js';
import { DataRoutes } from '../../src/services/worker/http/routes/DataRoutes.js';
import * as settings from '../../src/shared/hook-settings.js';
import { resolveDbPath } from '../../src/shared/paths.js';
import type { SettingsDefaults } from '../../src/shared/SettingsDefaultsManager.js';
import * as workerUtils from '../../src/shared/worker-utils.js';
import { createLoopbackRequestMock } from '../worker/http/routes/loopback-request-mock.js';

const skip = { continue: true, suppressOutput: true };
let cwd: string;
let db: Database;
let config: Partial<SettingsDefaults>;
let previousDir: string | undefined;
let restoreSettings: () => void;
let restoreBranches: () => void;
const spyOnWorker = () => spyOn(workerUtils, 'workerHttpRequest');
let worker: ReturnType<typeof spyOnWorker>;

/** The worker's real by-file route, answering from the test database. */
function serveWorker(): void {
  const manager = { getSessionStore: () => ({ db }) } as unknown as ConstructorParameters<typeof PaginationHelper>[0];
  const router = express.Router();
  new DataRoutes({} as PaginationHelper, manager, {} as any, {} as any, {} as any, Date.now())
    .setupRoutes(router as express.Application);
  worker = spyOnWorker().mockImplementation(url => {
    const req = createLoopbackRequestMock({ method: 'GET' });
    req.url = url;
    req.query = parse(url.split('?')[1] ?? '');
    return new Promise((resolve, reject) => {
      const res = {
        statusCode: 200,
        status(code: number) { this.statusCode = code; return this; },
        json(body: unknown) { resolve(Response.json(body, { status: this.statusCode })); },
      };
      router(req, res as unknown as express.Response, error => reject(error ?? new Error(`No route for ${url}`)));
    });
  });
}

function input(overrides: Partial<NormalizedHookInput> = {}): NormalizedHookInput {
  return { sessionId: 'one', cwd, platform: 'claude-code', toolName: 'Edit', toolInput: { file_path: 'a.ts' }, ...overrides };
}
function run(overrides: Partial<NormalizedHookInput> = {}) {
  return getEventHandler('pre-tool-guard').execute(input(overrides));
}
function add(id: number, type = 'decision', concepts = '[]', file = 'a.ts') {
  db.run('INSERT INTO observations(id, project, memory_session_id, type, title, subtitle, concepts, created_at_epoch) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [id, basename(cwd), 'local', type, 'Rule ' + id, 'Use transactions', concepts, Date.UTC(2026, 0, 1) + id]);
  db.run('INSERT INTO observation_files VALUES (?, ?)', [file, id]);
}

describe('PreToolUse edit guard', () => {
  beforeEach(() => {
    previousDir = process.env.CLAUDE_MEM_DATA_DIR;
    cwd = mkdtempSync(join(tmpdir(), 'guard-'));
    process.env.CLAUDE_MEM_DATA_DIR = cwd;
    config = { CLAUDE_MEM_PRE_TOOL_GUARD: 'true', CLAUDE_MEM_PRE_TOOL_GUARD_TIMEOUT_MS: '300' };
    const hook = spyOn(settings, 'loadFromFileOnce').mockImplementation(() => config as SettingsDefaults);
    restoreSettings = () => hook.mockRestore();
    const branch = spyOn(branches, 'resolveBranchScope').mockResolvedValue({
      repoRoot: cwd, branch: 'main', headSha: 'current', hiddenCommitShas: ['hidden'],
    });
    restoreBranches = () => branch.mockRestore();
    serveWorker();
    db = new Database(resolveDbPath());
    db.exec(`
      CREATE TABLE observations(id INTEGER PRIMARY KEY, project TEXT, merged_into_project TEXT, memory_session_id TEXT,
        type TEXT, title TEXT, subtitle TEXT, concepts TEXT, created_at_epoch INTEGER, superseded_by INTEGER, commit_sha TEXT);
      CREATE TABLE observation_files(path TEXT, observation_id INTEGER, PRIMARY KEY(path, observation_id));
      CREATE TABLE sdk_sessions(memory_session_id TEXT, platform_source TEXT, project TEXT);
      INSERT INTO sdk_sessions VALUES ('local', 'claude', NULL), ('foreign', 'codex', NULL);
      CREATE TABLE session_summaries(project TEXT, merged_into_project TEXT);
    `);
  });
  afterEach(() => {
    restoreSettings();
    restoreBranches();
    worker.mockRestore();
    db.close();
    if (previousDir === undefined) delete process.env.CLAUDE_MEM_DATA_DIR;
    else process.env.CLAUDE_MEM_DATA_DIR = previousDir;
    rmSync(cwd, { recursive: true, force: true });
  });

  it('matches exact edit names only in the opt-in group', () => {
    const hooks = JSON.parse(readFileSync(join(import.meta.dir, '../../plugin/hooks/hooks.json'), 'utf8'));
    const shippedMatches = (name: string) => hooks.hooks.PreToolUse.some(({ matcher }: { matcher: string }) => new RegExp(matcher).test(name));
    const matcher = new RegExp(PRE_TOOL_GUARD_MATCHER);
    for (const name of ['Edit', 'Write', 'MultiEdit']) {
      expect(shippedMatches(name)).toBe(false);
      expect(matcher.test(name)).toBe(true);
      expect(isEditGuardTool(name)).toBe(true);
    }
    for (const name of ['EditFile', 'NotebookEdit', 'write', 'mcp__x__Write']) {
      expect(matcher.test(name)).toBe(false);
      expect(isEditGuardTool(name)).toBe(false);
    }
    expect(shippedMatches('Read')).toBe(true);
    expect(matcher.test('Read')).toBe(false);
  });

  it('handles edits through the dedicated event and legacy file-context path', async () => {
    add(1);
    const dedicated = await run();
    expect(dedicated.hookSpecificOutput?.additionalContext).toContain('#1');
    expect(await getEventHandler('file-context').execute(input({ sessionId: 'legacy' }))).toEqual(dedicated);
    expect(await run({ toolName: 'Read' })).toEqual(skip);
  });

  it('never gates edits, even on a large file with history and the Read gate enabled', async () => {
    const absolutePath = join(cwd, 'a.ts');
    writeFileSync(absolutePath, 'x'.repeat(32768));
    add(1);
    config.CLAUDE_MEM_PRE_TOOL_GUARD = 'false';
    config.CLAUDE_MEM_FILE_READ_GATE_ENABLED = 'true';
    for (const toolName of ['Edit', 'Write', 'MultiEdit']) {
      expect(await run({ toolName })).toEqual(skip);
      expect(await getEventHandler('file-context').execute(input({ toolName }))).toEqual(skip);
      expect(shouldDenyFullFileRead(input({ toolName }), {
        absolutePath, fileStatVerified: true, fileSizeBytes: 32768, fileChangedSinceObservations: false,
      }, 'true', true, () => false, () => true)).toBe(false);
    }
  });

  it('returns only the five newest active constraints, before any file exists', async () => {
    add(1);
    add(2, 'security_alert');
    add(3, 'security_note');
    add(4, 'feature', '["gotcha"]');
    add(5, 'bugfix', 'trade-off');
    add(6);
    add(7);
    db.run('UPDATE observations SET superseded_by = 6 WHERE id = 7');
    for (let i = 8; i < 18; i++) add(i, 'feature', '["not-gotcha"]');
    const result = await run({ toolName: 'Write', toolInput: { path: join(cwd, 'a.ts') } });
    const text = result.hookSpecificOutput?.additionalContext;
    expect(result).toEqual({ hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: text } });
    expect(text).toContain('## Active Memory Guard for a.ts');
    expect(text?.match(/#\d+/g)).toEqual(['#6', '#5', '#4', '#3', '#2']);
    expect(text).toContain('Rule 6 — Use transactions');
  });

  it('strips private manual content and never falls back to raw text', async () => {
    add(1);
    db.run('ALTER TABLE observations ADD COLUMN narrative TEXT');
    db.run('ALTER TABLE observations ADD COLUMN text TEXT');
    db.run(`UPDATE observations SET memory_session_id = 'manual-note',
      subtitle = 'Public rule <private>hidden</private>', narrative = 'Public note',
      text = '<private>raw-secret</private>'`);
    const text = (await run()).hookSpecificOutput?.additionalContext;
    expect(text).toContain('Public rule');
    expect(text).not.toContain('hidden');
    expect(text).not.toContain('raw-secret');

    db.run(`UPDATE observations SET memory_session_id = 'local', subtitle = '', narrative = '', text = 'unsanitized-raw-body'`);
    const text2 = (await run({ sessionId: 'no-text-fallback' })).hookSpecificOutput?.additionalContext;
    expect(text2).toContain('Rule 1');
    expect(text2).not.toContain('unsanitized-raw-body');
  });

  it('never cuts an emoji in half at the title and detail limits', async () => {
    add(1);
    db.run('UPDATE observations SET title = ?, subtitle = ? WHERE id = 1',
      ['a'.repeat(159) + '🚀 launch', 'b'.repeat(179) + '🔒 lock']);
    const text = (await run()).hookSpecificOutput?.additionalContext ?? '';
    expect(text).toContain(`${'a'.repeat(159)} — ${'b'.repeat(179)}`);
    // Half an emoji is not valid Unicode, and the model API refuses the request that carries it.
    expect(text.isWellFormed()).toBe(true);
  });
  it('deduplicates aliases and sessions independently from Read, and injects newer constraints', async () => {
    add(1);
    add(2, 'decision', '[]', 'b.ts');
    const result = await run({ toolName: 'MultiEdit', toolInput: {
      file_path: './a.ts', edits: [{ file_path: 'a.ts' }, null, { file_path: 'b.ts' }],
    } });
    expect(result.hookSpecificOutput?.additionalContext?.match(/#\d+/g)).toEqual(['#1', '#2']);
    expect(db.query('SELECT file_path FROM file_context_injections ORDER BY file_path').values())
      .toEqual(['a.ts', 'b.ts'].map(file => ['guard:' + join(cwd, file)]));
    expect(await run()).toEqual(skip);
    expect((await run({ sessionId: 'two' })).hookSpecificOutput).toBeDefined();
    add(3);
    expect((await run()).hookSpecificOutput?.additionalContext).toContain('#3');
  });

  it('applies project, merge, platform and hidden commit scope before ranking', async () => {
    for (let id = 1; id <= 5; id++) add(id);
    db.run("UPDATE observations SET project = 'elsewhere' WHERE id IN (2, 3)");
    db.run('UPDATE observations SET merged_into_project = ? WHERE id = 3', [basename(cwd)]);
    db.run("UPDATE observations SET memory_session_id = 'foreign' WHERE id = 4");
    db.run("UPDATE observations SET commit_sha = 'hidden' WHERE id = 5");
    const head = spyOn(memorySearch, 'preToolBranchQuery')
      .mockReturnValue(`&headRepo=${encodeURIComponent(cwd)}&headBranch=main&headSha=${'a'.repeat(40)}`);
    try {
      expect((await run()).hookSpecificOutput?.additionalContext?.match(/#\d+/g)).toEqual(['#3', '#1']);
      config.CLAUDE_MEM_SESSION_START_INCLUDE_ALL_SOURCES = 'true';
      expect((await run()).hookSpecificOutput?.additionalContext?.match(/#\d+/g)).toEqual(['#4', '#3', '#1']);
      expect(branches.resolveBranchScope).toHaveBeenCalled();
    } finally {
      head.mockRestore();
    }
  });

  it('skips remote, excluded, internal, review, server and expired calls without claiming', async () => {
    add(1);
    for (const overrides of [{ toolTargetIsRemote: true }, { agentId: 'agent' }, { reviewOnly: true },
      { toolUseId: 'repl_1' }, { cwd: '' }, { hookDeadlineAt: Date.now() - 1 }, { toolInput: {} }]) {
      expect(await run(overrides)).toEqual(skip);
    }
    config.CLAUDE_MEM_EXCLUDED_PROJECTS = basename(cwd);
    expect(await run()).toEqual(skip);
    config.CLAUDE_MEM_EXCLUDED_PROJECTS = '';
    config.CLAUDE_MEM_RUNTIME = 'server';
    expect(await run()).toEqual(skip);
    config.CLAUDE_MEM_RUNTIME = 'worker';
    expect((await run()).hookSpecificOutput).toBeDefined();
  });

  it('keeps working without migrating an old database', async () => {
    db.run('ALTER TABLE observations DROP COLUMN superseded_by');
    add(1);
    expect((await run()).hookSpecificOutput?.additionalContext).toContain('#1');
    const cols = db.query('PRAGMA table_info(observations)').all() as Array<{ name: string }>;
    expect(cols.some(c => c.name === 'superseded_by')).toBe(false);
  });

  it('leaves the branch check to the worker, inside the guard budget', async () => {
    add(1);
    const rows = db.query('SELECT * FROM observations').all();
    worker.mockImplementation(async () => Response.json({ observations: rows, count: 1 }));
    expect((await run()).hookSpecificOutput?.additionalContext).toContain('#1');
    expect(branches.resolveBranchScope).not.toHaveBeenCalled();
    const [url, options] = worker.mock.calls[0]!;
    expect(url).toStartWith('/api/observations/by-file?guard=true&');
    expect(options?.timeoutMs).toBeGreaterThan(0);
    expect(options?.timeoutMs).toBeLessThanOrEqual(300);
  });

  it('lets the edit through when the worker is down, slow or answers with an error', async () => {
    add(1);
    worker.mockImplementation(async () => { throw new Error('connect ECONNREFUSED'); });
    expect(await run()).toEqual(skip);
    worker.mockImplementation(async () => new Response('busy', { status: 503 }));
    expect(await run()).toEqual(skip);
  });

  it('still returns a warning after dedupe claim commits even if the deadline passes right after', async () => {
    add(1);
    const base = Date.now();
    let now = base;
    const nowSpy = spyOn(Date, 'now').mockImplementation(() => now);
    const originalClaim = fileContextDedupe.claimFileContextInjection;
    const claimSpy = spyOn(fileContextDedupe, 'claimFileContextInjection').mockImplementation((...args) => {
      const claimed = originalClaim(...args);
      // Cross the deadline right after the dedupe claim commits.
      now = base + 500;
      return claimed;
    });
    try {
      const result = await run({ hookDeadlineAt: base + 200 });
      expect(result.hookSpecificOutput?.additionalContext).toContain('#1');
    } finally {
      claimSpy.mockRestore();
      nowSpy.mockRestore();
    }
  });

  it('skips a locked dedupe writer within the guard budget', async () => {
    add(1);
    db.run('BEGIN IMMEDIATE');
    config.CLAUDE_MEM_PRE_TOOL_GUARD_TIMEOUT_MS = '50';
    const start = Date.now();
    expect(await run()).toEqual(skip);
    expect(Date.now() - start).toBeLessThan(500);
    db.run('ROLLBACK');
  });
});
