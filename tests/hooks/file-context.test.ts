
import { describe, it, expect, beforeEach, afterEach, afterAll, spyOn, mock } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdirSync, mkdtempSync, writeFileSync, utimesSync, rmSync, statSync, symlinkSync } from 'fs';
import { tmpdir, homedir } from 'os';
import { join } from 'path';
import { resolveDbPath } from '../../src/shared/paths.js';
import type { NormalizedHookInput } from '../../src/cli/types.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { getObservationsByFilePath } from '../../src/services/sqlite/observations/get.js';

// Capture the REAL modules BEFORE mocking so afterAll can restore them.
// bun's `mock.module` is process-global and sticky; `mock.restore()` does NOT
// undo it, so we must explicitly re-register the real implementations to keep
// the suite order-independent (otherwise these mocks leak into later files).
import * as realSettingsDefaultsManager from '../../src/shared/SettingsDefaultsManager.js';
import * as realHookSettings from '../../src/shared/hook-settings.js';
import * as realWorkerUtils from '../../src/shared/worker-utils.js';
import * as realProjectName from '../../src/utils/project-name.js';
import * as realProjectFilter from '../../src/utils/project-filter.js';
import * as realTreeSitterBinPath from '../../src/services/smart-file-read/tree-sitter-bin-path.js';
import * as realWorkspacePath from '../../src/services/smart-file-read/workspace-path.js';

// Snapshot the real exports into plain objects NOW, before mock.module mutates
// the live ESM namespace bindings. These snapshots are re-registered in afterAll.
const realSettingsSnapshot = { ...realSettingsDefaultsManager };
const realHookSettingsSnapshot = { ...realHookSettings };
const realWorkerUtilsSnapshot = { ...realWorkerUtils };
const realProjectNameSnapshot = { ...realProjectName };
const realProjectFilterSnapshot = { ...realProjectFilter };
const realTreeSitterBinPathSnapshot = { ...realTreeSitterBinPath };
const realWorkspacePathSnapshot = { ...realWorkspacePath };

mock.module('../../src/shared/SettingsDefaultsManager.js', () => ({
  SettingsDefaultsManager: {
    get: (key: string) => {
      if (key === 'CLAUDE_MEM_DATA_DIR') return join(homedir(), '.claude-mem');
      return '';
    },
    getInt: () => 0,
    loadFromFile: () => ({ CLAUDE_MEM_EXCLUDED_PROJECTS: [] }),
  },
}));

// The File Read Gate reads CLAUDE_MEM_FILE_READ_GATE_ENABLED through
// loadFromFileOnce. Spread the real module so none of its exports vanish for
// later test files; keep CLAUDE_MEM_EXCLUDED_PROJECTS for shouldTrackProject.
let fileReadGateSetting: string | undefined = 'true';
// #4558 — runtime-selector reads CLAUDE_MEM_RUNTIME and the server keys
// through the same loadFromFileOnce; tests flip this to exercise server mode.
let runtimeSettings: Record<string, string> = {};
mock.module('../../src/shared/hook-settings.js', () => ({
  ...realHookSettingsSnapshot,
  loadFromFileOnce: () => ({
    CLAUDE_MEM_EXCLUDED_PROJECTS: '',
    CLAUDE_MEM_FILE_READ_GATE_ENABLED: fileReadGateSetting,
    ...runtimeSettings,
  }),
}));

// Every worker call the handler makes is recorded, then run by the REAL
// executeWithWorkerFallback, which the fetch spy in each test answers.
const workerFallbackCalls: Array<{ url: string; method: string; body: unknown; options: unknown }> = [];

mock.module('../../src/shared/worker-utils.js', () => ({
  executeWithWorkerFallback: (
    url: string,
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    body?: unknown,
    options?: { timeoutMs?: number },
  ) => {
    workerFallbackCalls.push({ url, method, body, options });
    return realWorkerUtilsSnapshot.executeWithWorkerFallback(url, method, body, options);
  },
  ensureWorkerRunning: () => Promise.resolve(true),
  getWorkerPort: () => 37777,
  workerHttpRequest: (apiPath: string, options?: any) => {
    const url = `http://127.0.0.1:37777${apiPath}`;
    return globalThis.fetch(url, {
      method: options?.method ?? 'GET',
      headers: options?.headers,
      body: options?.body,
    });
  },
}));

mock.module('../../src/utils/project-name.js', () => ({
  ...realProjectNameSnapshot,
  getProjectName: () => 'test-project',
  getProjectContext: () => ({ primary: 'test-project', allProjects: ['test-project'] }),
  getProjectContextWithRoot: () => ({ context: { primary: 'test-project', allProjects: ['test-project'] }, repoRoot: null }),
}));

mock.module('../../src/utils/project-filter.js', () => ({
  isProjectExcluded: () => false,
}));

// The gate denies only where smart_outline can parse (the tree-sitter CLI is
// installed). Stubbed so these tests never depend on the machine's install.
let treeSitterCliAvailable = true;
mock.module('../../src/services/smart-file-read/tree-sitter-bin-path.js', () => ({
  ...realTreeSitterBinPathSnapshot,
  isTreeSitterCliAvailable: () => treeSitterCliAvailable,
  checkTreeSitterCliLoadable: () => ({ present: treeSitterCliAvailable, loadable: treeSitterCliAvailable }),
}));

// The gate asks the smart tools' own containment check (realpath on both
// sides) whether a path is in the workspace. Each call is recorded, then run
// for real, so a test can tell which Reads paid for it.
const workspaceContainmentChecks: Array<{ filePath: string; workspaceCwd: string | undefined }> = [];
mock.module('../../src/services/smart-file-read/workspace-path.js', () => ({
  ...realWorkspacePathSnapshot,
  resolveWithinWorkspace: (filePath: string, workspaceCwd?: string) => {
    workspaceContainmentChecks.push({ filePath, workspaceCwd });
    return realWorkspacePathSnapshot.resolveWithinWorkspace(filePath, workspaceCwd);
  },
}));

import {
  fileContextHandler,
  fileHasMoreLinesThan,
  shouldDenyFullFileRead,
  FILE_CONTEXT_WORKER_BUDGET_MS,
  LINE_COUNT_CHUNK_BYTES,
  FILE_READ_GATE_DENY_MIN_BYTES,
} from '../../src/cli/handlers/file-context.js';
import { memorySearchHandler } from '../../src/cli/handlers/memory-search.js';
import { claimFileContextInjection } from '../../src/cli/handlers/file-context-dedupe.js';
import { logger } from '../../src/utils/logger.js';

const PADDING = 'x'.repeat(2_000); 

// A code file smart_outline can outline, at least FILE_READ_GATE_DENY_MIN_BYTES,
// with a known line count (trailing newline included) for the whole-file vs
// targeted Read cases.
const GATED_FILE_LINE_COUNT = 600;
const GATED_FILE_CONTENT = Array.from(
  { length: GATED_FILE_LINE_COUNT },
  (_, index) => `export const fixtureValue${index} = ${index}; // read-gate fixture line`,
).join('\n') + '\n';
if (GATED_FILE_CONTENT.length < FILE_READ_GATE_DENY_MIN_BYTES) {
  throw new Error(`GATED_FILE_CONTENT is ${GATED_FILE_CONTENT.length} bytes, under the deny threshold`);
}

let tmpDir: string;
let testFile: string;
let gatedFile: string;
let loggerSpies: ReturnType<typeof spyOn>[] = [];
let fetchSpy: ReturnType<typeof spyOn> | null = null;

function makeObservationsResponse(observations: Array<{ id: number; created_at_epoch: number; type?: string; title?: string }>) {
  return new Response(
    JSON.stringify({
      observations: observations.map(o => ({
        id: o.id,
        memory_session_id: `session-${o.id}`,
        title: o.title ?? `Observation ${o.id}`,
        type: o.type ?? 'discovery',
        created_at_epoch: o.created_at_epoch,
        files_read: JSON.stringify([]),
        files_modified: JSON.stringify(['test.md']),
      })),
      count: observations.length,
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }
  );
}

let prevDataDir: string | undefined;

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), 'file-context-test-'));
  testFile = join(tmpDir, 'test.md');
  writeFileSync(testFile, PADDING);
  gatedFile = join(tmpDir, 'gated.ts');
  writeFileSync(gatedFile, GATED_FILE_CONTENT);
  fileReadGateSetting = 'true';
  runtimeSettings = {};
  treeSitterCliAvailable = true;
  workerFallbackCalls.length = 0;
  workspaceContainmentChecks.length = 0;

  // #3480 — the per-(session,file) injection gate persists in the SQLite DB
  // under DATA_DIR. Point it at a fresh per-test dir so each test starts with an
  // empty gate table and the real ~/.claude-mem is never touched.
  prevDataDir = process.env.CLAUDE_MEM_DATA_DIR;
  process.env.CLAUDE_MEM_DATA_DIR = join(tmpDir, 'data');

  loggerSpies = [
    spyOn(logger, 'info').mockImplementation(() => {}),
    spyOn(logger, 'debug').mockImplementation(() => {}),
    spyOn(logger, 'warn').mockImplementation(() => {}),
    spyOn(logger, 'error').mockImplementation(() => {}),
  ];
});

afterEach(() => {
  loggerSpies.forEach(s => s.mockRestore());
  if (fetchSpy) {
    fetchSpy.mockRestore();
    fetchSpy = null;
  }
  if (prevDataDir === undefined) delete process.env.CLAUDE_MEM_DATA_DIR;
  else process.env.CLAUDE_MEM_DATA_DIR = prevDataDir;
  try { rmSync(tmpDir, { recursive: true, force: true }); } catch {}
});

afterAll(() => {
  mock.module('../../src/shared/SettingsDefaultsManager.js', () => realSettingsSnapshot);
  mock.module('../../src/shared/hook-settings.js', () => realHookSettingsSnapshot);
  mock.module('../../src/shared/worker-utils.js', () => realWorkerUtilsSnapshot);
  // It cached settings read through the partial stub above.
  realWorkerUtilsSnapshot.clearPortCache();
  mock.module('../../src/utils/project-name.js', () => realProjectNameSnapshot);
  mock.module('../../src/utils/project-filter.js', () => realProjectFilterSnapshot);
  mock.module('../../src/services/smart-file-read/tree-sitter-bin-path.js', () => realTreeSitterBinPathSnapshot);
  mock.module('../../src/services/smart-file-read/workspace-path.js', () => realWorkspacePathSnapshot);
});

describe('fileContextHandler — #2094 (no Read mutation)', () => {
  it('skips file-context injection for subagent reads when agentId is present', async () => {
    fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(
      makeObservationsResponse([{ id: 1, created_at_epoch: Date.now() + 60_000 }])
    );

    const result = await fileContextHandler.execute({
      sessionId: 'sess',
      agentId: 'subagent-1',
      cwd: tmpDir,
      toolName: 'Read',
      toolInput: { file_path: testFile },
    });

    expect(result).toEqual({ continue: true, suppressOutput: true });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('does not skip when only agentType is present', async () => {
    fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(
      makeObservationsResponse([{ id: 1, created_at_epoch: Date.now() + 60_000 }])
    );

    const result = await fileContextHandler.execute({
      sessionId: 'sess',
      agentType: 'worker',
      cwd: tmpDir,
      toolName: 'Read',
      toolInput: { file_path: testFile },
    });

    expect(result.hookSpecificOutput?.additionalContext).toContain('prior observations');
    expect(fetchSpy).toHaveBeenCalled();
  });

  it('injects timeline context but never sets updatedInput on an unconstrained Read', async () => {
    const future = Date.now() + 60_000;
    fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(
      makeObservationsResponse([{ id: 1, created_at_epoch: future }])
    );

    const result = await fileContextHandler.execute({
      sessionId: 'sess',
      cwd: tmpDir,
      toolName: 'Read',
      toolInput: { file_path: testFile },
    });

    expect(result.hookSpecificOutput).toBeDefined();
    expect(result.hookSpecificOutput!.additionalContext).toContain('prior observations');
    expect((result.hookSpecificOutput as any).updatedInput).toBeUndefined();
    // Context only: on a synchronous hook 'allow' would skip the permission prompt.
    expect(result.hookSpecificOutput!.permissionDecision).toBeUndefined();
  });

  it('keeps an emoji whole where a long title is cut', async () => {
    const kept = 'a'.repeat(159);
    fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(
      makeObservationsResponse([{ id: 1, created_at_epoch: Date.now() + 60_000, title: `${kept}🚀 launch notes` }])
    );

    const result = await fileContextHandler.execute({
      sessionId: 'sess',
      cwd: tmpDir,
      toolName: 'Read',
      toolInput: { file_path: testFile },
    });

    expect(result.hookSpecificOutput!.additionalContext).toEndWith(kept);
  });

  it('skips entirely when file mtime is newer than newest observation (#1719 still honored)', async () => {
    const stale = Date.now() - 3_600_000;
    fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(
      makeObservationsResponse([
        { id: 1, created_at_epoch: stale },
        { id: 2, created_at_epoch: stale - 1000 },
      ])
    );

    const result = await fileContextHandler.execute({
      sessionId: 'sess',
      cwd: tmpDir,
      toolName: 'Read',
      toolInput: { file_path: testFile },
    });

    expect(result.continue).toBe(true);
    expect(result.hookSpecificOutput).toBeUndefined();
  });

  it('accepts a Codex filePaths array and joins per-file context blocks', async () => {
    const otherFile = join(tmpDir, 'other.md');
    writeFileSync(otherFile, PADDING);

    const future = Date.now() + 60_000;
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((url: string | URL | Request) => {
      const text = String(url);
      if (text.includes('other.md')) {
        return Promise.resolve(makeObservationsResponse([{ id: 2, created_at_epoch: future, title: 'Other file context' }]));
      }
      return Promise.resolve(makeObservationsResponse([{ id: 1, created_at_epoch: future, title: 'Main file context' }]));
    });

    const result = await fileContextHandler.execute({
      sessionId: 'sess',
      cwd: tmpDir,
      toolName: 'Bash',
      toolInput: { filePaths: [testFile, otherFile] },
    });

    const ctx = result.hookSpecificOutput!.additionalContext as string;
    expect(ctx).toContain('Main file context');
    expect(ctx).toContain('Other file context');
    expect(ctx).toContain('\n\n---\n\n');
  });

  it('keeps successful timelines when one file lookup fails', async () => {
    const otherFile = join(tmpDir, 'other.md');
    writeFileSync(otherFile, PADDING);

    const future = Date.now() + 60_000;
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((url: string | URL | Request) => {
      const text = String(url);
      if (text.includes('other.md')) {
        return Promise.reject(new Error('worker unavailable'));
      }
      return Promise.resolve(makeObservationsResponse([{ id: 1, created_at_epoch: future, title: 'Main file context' }]));
    });

    const result = await fileContextHandler.execute({
      sessionId: 'sess',
      cwd: tmpDir,
      toolName: 'Bash',
      toolInput: { filePaths: [testFile, otherFile] },
    });

    const ctx = result.hookSpecificOutput!.additionalContext as string;
    expect(ctx).toContain('Main file context');
    expect(ctx).not.toContain('worker unavailable');
  });

  it('queries with BOTH absolute and cwd-relative path candidates (#2691)', async () => {
    const future = Date.now() + 60_000;
    let capturedUrl = '';
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((url: string | URL | Request) => {
      capturedUrl = String(url);
      return Promise.resolve(makeObservationsResponse([{ id: 1, created_at_epoch: future }]));
    });

    await fileContextHandler.execute({
      sessionId: 'sess',
      cwd: tmpDir,
      toolName: 'Read',
      toolInput: { file_path: testFile },
    });

    const parsed = new URL(capturedUrl);
    const pathParams = parsed.searchParams.getAll('path');
    // Both candidate forms are sent so the worker can match however the path was
    // stored at PostToolUse time (absolute vs cwd-relative).
    const absoluteForm = testFile.split(/[\\/]/).join('/');
    expect(pathParams).toContain(absoluteForm);
    expect(pathParams).toContain('test.md'); // cwd-relative form
    expect(pathParams.length).toBeGreaterThanOrEqual(2);
  });

  it.each([
    ['its absolute path', () => testFile],
    ['a ./ path', () => './test.md'],
  ])('keeps the session that changed the file, stored by %s, over 15 newer ones that read it', async (_form, storedPath) => {
    const newest = Date.now() + 60_000;
    const observations = Array.from({ length: 16 }, (_, index) => ({
      id: 16 - index,
      memory_session_id: `session-${index}`,
      title: index === 15 ? 'Changed the file' : 'Read the file',
      type: 'discovery',
      created_at_epoch: newest - index,
      files_read: JSON.stringify(index === 15 ? [] : [testFile]),
      files_modified: JSON.stringify(index === 15 ? [storedPath()] : []),
    }));
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({ observations, count: 16 }), { headers: { 'Content-Type': 'application/json' } }));

    const result = await fileContextHandler.execute({
      sessionId: 'sess', cwd: tmpDir, toolName: 'Read', toolInput: { file_path: testFile },
    });

    expect(result.hookSpecificOutput!.additionalContext).toContain('Changed the file');
  });

  it('gives the security types their own icons, not the unknown-type one', async () => {
    const newest = Date.now() + 60_000;
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async () => makeObservationsResponse([
      { id: 1, created_at_epoch: newest, type: 'security_alert', title: 'Key leaked' },
      { id: 2, created_at_epoch: newest, type: 'security_note', title: 'Key rotated' },
      { id: 3, created_at_epoch: newest, type: 'sensitive', title: 'Private detail' },
    ]));

    const result = await fileContextHandler.execute({
      sessionId: 'sess', cwd: tmpDir, toolName: 'Read', toolInput: { file_path: testFile },
    });

    const timeline = result.hookSpecificOutput!.additionalContext;
    for (const entry of ['🚨 Key leaked', '🔐 Key rotated', '🤫 Private detail']) expect(timeline).toContain(entry);
  });

  it('injects current-directory file evidence through the real indexed lookup', async () => {
    const store = new SessionStore(':memory:');
    try {
      const session = store.getOrCreateManualSession('test-project');
      store.storeObservation(session, 'test-project', {
        type: 'discovery', title: 'Current-directory evidence', subtitle: null,
        narrative: 'Read this file before.', facts: [], concepts: [],
        files_read: ['./test.md'], files_modified: [],
      }, 1, 0, Date.now() + 60_000);
      fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (url: string | URL | Request) => {
        const query = new URL(String(url));
        const observations = getObservationsByFilePath(store.db, query.searchParams.getAll('path'), {
          projects: ['test-project'],
        });
        return Response.json({ observations, count: observations.length });
      });
      const result = await fileContextHandler.execute({
        sessionId: 'dot-evidence', cwd: tmpDir, toolName: 'Read', toolInput: { file_path: testFile },
      });
      expect(result.hookSpecificOutput?.additionalContext).toContain('Current-directory evidence');
    } finally {
      store.close();
    }
  });

  it('injects once per (session, file) — a second unchanged Read is deduped (#3480)', async () => {
    const future = Date.now() + 60_000;
    // mockImplementation (not mockResolvedValue): each call needs a FRESH
    // Response — a Response body can only be consumed once.
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(() =>
      Promise.resolve(makeObservationsResponse([{ id: 1, created_at_epoch: future }]))
    );

    const first = await fileContextHandler.execute({
      sessionId: 'sess-dedupe',
      cwd: tmpDir,
      toolName: 'Read',
      toolInput: { file_path: testFile },
    });
    expect(first.hookSpecificOutput?.additionalContext).toContain('prior observations');

    const second = await fileContextHandler.execute({
      sessionId: 'sess-dedupe',
      cwd: tmpDir,
      toolName: 'Read',
      toolInput: { file_path: testFile },
    });
    expect(second.continue).toBe(true);
    expect(second.hookSpecificOutput).toBeUndefined();
  });

  it('persists the injection gate as a SQLite row, not a JSON side-store (#3608 step 4)', async () => {
    const future = Date.now() + 60_000;
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(() =>
      Promise.resolve(makeObservationsResponse([{ id: 1, created_at_epoch: future }]))
    );

    const injected = await fileContextHandler.execute({
      sessionId: 'sess-sqlite-gate',
      cwd: tmpDir,
      toolName: 'Read',
      toolInput: { file_path: testFile },
    });
    expect(injected.hookSpecificOutput?.additionalContext).toContain('prior observations');

    // The gate is a row in the main database keyed by (session, file) and
    // carrying the observation epoch it was served at — see plan-20 #3608.
    const db = new Database(resolveDbPath(), { readonly: true });
    try {
      const row = db.query(`
        SELECT file_path, observation_epoch
        FROM file_context_injections
        WHERE session_id = ?
      `).get('sess-sqlite-gate') as { file_path: string; observation_epoch: number } | null;

      expect(row).not.toBeNull();
      expect(row!.file_path).toBe(testFile);
      expect(row!.observation_epoch).toBe(future);
    } finally {
      db.close();
    }
  });

  it('grants the injection claim to exactly one caller for the same (session, file, epoch) (#3608 step 4)', () => {
    // Claiming IS recording: a check-then-write gate would hand both callers a
    // green light and inject the same block twice.
    const epoch = Date.now() + 60_000;
    const claims = [
      claimFileContextInjection('sess-claim', testFile, epoch),
      claimFileContextInjection('sess-claim', testFile, epoch),
    ];
    expect(claims.filter(Boolean)).toHaveLength(1);
  });

  it('never rolls the stored epoch back to an older observation (#3608 step 4)', async () => {
    const newer = Date.now() + 120_000;
    const older = Date.now() + 60_000;
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(() =>
      Promise.resolve(makeObservationsResponse([{ id: 2, created_at_epoch: newer }]))
    );
    await fileContextHandler.execute({
      sessionId: 'sess-monotonic',
      cwd: tmpDir,
      toolName: 'Read',
      toolInput: { file_path: testFile },
    });

    // A hook that finishes late carrying an OLDER epoch must neither inject nor
    // downgrade the row — otherwise the next Read re-injects a stale timeline.
    fetchSpy.mockRestore();
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(() =>
      Promise.resolve(makeObservationsResponse([{ id: 1, created_at_epoch: older }]))
    );
    const late = await fileContextHandler.execute({
      sessionId: 'sess-monotonic',
      cwd: tmpDir,
      toolName: 'Read',
      toolInput: { file_path: testFile },
    });
    expect(late.hookSpecificOutput).toBeUndefined();

    const db = new Database(resolveDbPath(), { readonly: true });
    try {
      const row = db.query(`
        SELECT observation_epoch FROM file_context_injections WHERE session_id = ?
      `).get('sess-monotonic') as { observation_epoch: number } | null;
      expect(row!.observation_epoch).toBe(newer);
    } finally {
      db.close();
    }
  });

  it('fails open when the gate database cannot be opened (#3608 step 4)', async () => {
    const future = Date.now() + 60_000;
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(() =>
      Promise.resolve(makeObservationsResponse([{ id: 1, created_at_epoch: future }]))
    );

    // Data dir nested under a regular FILE: every mkdir/open against it fails
    // with ENOTDIR, so the gate is unusable. A broken gate must never break a
    // Read — it degrades to "always inject", never to an error or a swallowed
    // injection.
    const blocker = join(tmpDir, 'not-a-directory');
    writeFileSync(blocker, '');
    process.env.CLAUDE_MEM_DATA_DIR = join(blocker, 'data');

    const first = await fileContextHandler.execute({
      sessionId: 'sess-broken-gate',
      cwd: tmpDir,
      toolName: 'Read',
      toolInput: { file_path: testFile },
    });
    const second = await fileContextHandler.execute({
      sessionId: 'sess-broken-gate',
      cwd: tmpDir,
      toolName: 'Read',
      toolInput: { file_path: testFile },
    });

    expect(first.hookSpecificOutput?.additionalContext).toContain('prior observations');
    expect(second.hookSpecificOutput?.additionalContext).toContain('prior observations');
  });

  it('re-injects when a NEW observation is recorded since the last injection (#3480)', async () => {
    const first_epoch = Date.now() + 60_000;
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(() =>
      Promise.resolve(makeObservationsResponse([{ id: 1, created_at_epoch: first_epoch }]))
    );
    const first = await fileContextHandler.execute({
      sessionId: 'sess-new-obs',
      cwd: tmpDir,
      toolName: 'Read',
      toolInput: { file_path: testFile },
    });
    expect(first.hookSpecificOutput?.additionalContext).toContain('prior observations');

    // A newer observation lands → re-injection is expected, not deduped.
    fetchSpy.mockRestore();
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(() =>
      Promise.resolve(makeObservationsResponse([
        { id: 1, created_at_epoch: first_epoch },
        { id: 2, created_at_epoch: first_epoch + 30_000, title: 'Fresh observation' },
      ]))
    );
    const second = await fileContextHandler.execute({
      sessionId: 'sess-new-obs',
      cwd: tmpDir,
      toolName: 'Read',
      toolInput: { file_path: testFile },
    });
    expect(second.hookSpecificOutput?.additionalContext).toContain('prior observations');
  });

  it('dedupe is scoped per session — a different session still gets its injection (#3480)', async () => {
    const future = Date.now() + 60_000;
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(() =>
      Promise.resolve(makeObservationsResponse([{ id: 1, created_at_epoch: future }]))
    );

    await fileContextHandler.execute({
      sessionId: 'a.b',
      cwd: tmpDir,
      toolName: 'Read',
      toolInput: { file_path: testFile },
    });

    const other = await fileContextHandler.execute({
      sessionId: 'a:b',
      cwd: tmpDir,
      toolName: 'Read',
      toolInput: { file_path: testFile },
    });
    expect(other.hookSpecificOutput?.additionalContext).toContain('prior observations');
  });

  it('skips directories before querying file history', async () => {
    const directoryPath = join(tmpDir, 'large-dir');
    mkdirSync(directoryPath);
    fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(
      makeObservationsResponse([{ id: 1, created_at_epoch: Date.now() + 60_000 }])
    );

    const result = await fileContextHandler.execute({
      sessionId: 'sess',
      cwd: tmpDir,
      toolName: 'Bash',
      toolInput: { filePaths: [directoryPath] },
    });

    expect(result.continue).toBe(true);
    expect(result.hookSpecificOutput).toBeUndefined();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('dedupes dot-segment path aliases of the same file in a session (#3486)', async () => {
    const future = Date.now() + 60_000;
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(() =>
      Promise.resolve(makeObservationsResponse([{ id: 1, created_at_epoch: future }]))
    );

    const subDir = join(tmpDir, 'sub');
    mkdirSync(subDir);
    // Raw string keeps the `..` segment (path.join would collapse it) so the
    // alias and the canonical path name the SAME file via different spellings.
    const aliasPath = `${subDir}/../test.md`;

    const first = await fileContextHandler.execute({
      sessionId: 'sess-alias',
      cwd: tmpDir,
      toolName: 'Read',
      toolInput: { file_path: testFile },
    });
    expect(first.hookSpecificOutput?.additionalContext).toContain('prior observations');

    const second = await fileContextHandler.execute({
      sessionId: 'sess-alias',
      cwd: tmpDir,
      toolName: 'Read',
      toolInput: { file_path: aliasPath },
    });
    expect(second.continue).toBe(true);
    expect(second.hookSpecificOutput).toBeUndefined();
  });
});

describe('PreToolUse memory lookups carry the calling platform source', () => {
  function inputFor(toolName: string): NormalizedHookInput {
    return {
      sessionId: 'sess-platform-source',
      cwd: tmpDir,
      platform: 'codex',
      toolName,
      toolInput: toolName === 'Read' ? { file_path: testFile } : { query: 'notes' },
    };
  }

  beforeEach(() => {
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(() =>
      Promise.resolve(makeObservationsResponse([{ id: 1, created_at_epoch: Date.now() + 60_000 }]))
    );
  });

  it.each([
    'grep 2>errors.log README.md', 'grep 2>&1 README.md', 'grep 12>>errors.log README.md',
    'grep 2>errors.log "$CODEX_HOME/memories/log.md"', 'rg 2>&1 "$CODEX_HOME/memories/log.md"',
    'grep match README.md > "$CODEX_HOME/memories/log.md"',
    'rg -g "$CODEX_HOME/memories/options.md" foo README.md',
    'sed -n 1p README.md > "$CODEX_HOME/memories/log.md"',
    'echo cat "$CODEX_HOME/memories/log.md"',
    'cat missing.md\necho "$CODEX_HOME/memories/log.md"',
    'rg -h foo README.md', 'rg -V foo README.md', 'rg -nh foo test.md', 'grep -V foo test.md',
    'rg --help foo test.md', 'sed -i 1p "$CODEX_HOME/memories/log.md"',
  ])('skips both worker lookups for non-read operands in %s', async command => {
    const { codexAdapter } = await import('../../src/cli/adapters/codex.js');
    const oldHome = process.env.CODEX_HOME;
    process.env.CODEX_HOME = tmpDir;
    try {
      // Help/version flags must suppress history even when the file exists.
      // The redirect fixtures isolate memory lookup from legitimate history.
      if (/^(?:rg -[hV] |grep \d+>)/.test(command)) writeFileSync(join(tmpDir, 'README.md'), PADDING);
      const normalized = codexAdapter.normalizeInput({ session_id: 'reads', cwd: tmpDir,
        hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } });
      await fileContextHandler.execute({ ...normalized, platform: 'codex' });
      expect(workerFallbackCalls).toEqual([]);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      if (oldHome === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = oldHome;
    }
  });

  it.each(['grep 2 >errors.log test.md', 'grep "2">errors.log test.md', 'grep 2>&1 2 test.md'])('retains numeric patterns in %s', async command => {
    const { codexAdapter } = await import('../../src/cli/adapters/codex.js');
    const normalized = codexAdapter.normalizeInput({ session_id: 'numeric', cwd: tmpDir,
      hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } });
    await fileContextHandler.execute({ ...normalized, platform: 'codex' });
    expect(workerFallbackCalls).toHaveLength(1);
    expect(workerFallbackCalls[0].url).toStartWith('/api/observations/by-file?');
  });

  it('sends the checkout head for both file history and native memory lookups unless disabled', async () => {
    mkdirSync(join(tmpDir, '.git', 'refs', 'heads'), { recursive: true });
    writeFileSync(join(tmpDir, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    writeFileSync(join(tmpDir, '.git', 'refs', 'heads', 'main'), 'a'.repeat(40));
    for (const enabled of [true, false]) {
      runtimeSettings = { CLAUDE_MEM_BRANCH_SCOPED_MEMORY: String(enabled) };
      workerFallbackCalls.length = 0;
      await fileContextHandler.execute(inputFor('Read'));
      await memorySearchHandler.execute(inputFor('memory_search'));
      expect(workerFallbackCalls).toHaveLength(2);
      for (const { url } of workerFallbackCalls) {
        const params = new URL(url, 'http://worker').searchParams;
        expect(params.get('headRepo')).toBe(enabled ? tmpDir : null);
        expect(params.get('headBranch')).toBe(enabled ? 'main' : null);
        expect(params.get('headSha')).toBe(enabled ? 'a'.repeat(40) : null);
      }
    }
  });

  it('scopes the memory-search worker request to the calling harness', async () => {
    await memorySearchHandler.execute(inputFor('memory_search'));

    expect(workerFallbackCalls).toHaveLength(1);
    expect(workerFallbackCalls[0].url).toStartWith('/api/search?');
    expect(workerFallbackCalls[0].url).toContain('platformSource=codex');
  });

  it.each([
    ['without a BOM', ''],
    ['with a UTF-8 BOM', '\uFEFF'],
  ])('recognizes autoMemoryDirectory from project settings %s', async (_label, bom) => {
    const memoryDir = join(tmpDir, 'notes');
    mkdirSync(join(tmpDir, '.claude'));
    writeFileSync(join(tmpDir, '.claude', 'settings.json'), bom + JSON.stringify({ autoMemoryDirectory: memoryDir }));

    await memorySearchHandler.execute({ ...inputFor('Read'), toolInput: { file_path: join(memoryDir, 'preferences.md') } });

    expect(workerFallbackCalls).toHaveLength(1);
    expect(workerFallbackCalls[0].url).toStartWith('/api/search?');
  });

  it('scopes the by-file worker request to the calling harness', async () => {
    await fileContextHandler.execute(inputFor('Read'));

    expect(workerFallbackCalls).toHaveLength(1);
    expect(workerFallbackCalls[0].url).toStartWith('/api/observations/by-file?');
    expect(workerFallbackCalls[0].url).toContain('platformSource=codex');
  });

  it('omits the platform source from both requests when the cross-harness hand-off is enabled', async () => {
    runtimeSettings = { CLAUDE_MEM_SESSION_START_INCLUDE_ALL_SOURCES: 'true' };

    await memorySearchHandler.execute(inputFor('memory_search'));
    expect(workerFallbackCalls.length).toBeGreaterThan(0);
    expect(workerFallbackCalls.every(call => !call.url.includes('platformSource'))).toBe(true);

    workerFallbackCalls.length = 0;
    await fileContextHandler.execute(inputFor('Read'));
    expect(workerFallbackCalls.length).toBeGreaterThan(0);
    expect(workerFallbackCalls.every(call => !call.url.includes('platformSource'))).toBe(true);
  });
});

describe('fileContextHandler — #4558 (server runtime)', () => {
  const serverSettings = {
    CLAUDE_MEM_RUNTIME: 'server',
    CLAUDE_MEM_SERVER_URL: 'https://mem.example.test',
    CLAUDE_MEM_SERVER_API_KEY: 'test-key',
    CLAUDE_MEM_SERVER_PROJECT_ID: 'proj-1',
  };

  it('never calls the worker in server runtime, so no local worker is lazy-spawned', async () => {
    runtimeSettings = serverSettings;
    fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(
      makeObservationsResponse([{ id: 1, created_at_epoch: Date.now() + 60_000 }])
    );

    const result = await fileContextHandler.execute({
      sessionId: 'sess',
      cwd: tmpDir,
      toolName: 'Read',
      toolInput: { file_path: testFile },
    });

    expect(result).toEqual({ continue: true, suppressOutput: true });
    expect(workerFallbackCalls).toHaveLength(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('still queries the worker when server runtime is incomplete and falls back to worker', async () => {
    runtimeSettings = { CLAUDE_MEM_RUNTIME: 'server' };
    fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(
      makeObservationsResponse([{ id: 1, created_at_epoch: Date.now() + 60_000 }])
    );

    const result = await fileContextHandler.execute({
      sessionId: 'sess',
      cwd: tmpDir,
      toolName: 'Read',
      toolInput: { file_path: testFile },
    });

    expect(workerFallbackCalls).toHaveLength(1);
    expect(result.hookSpecificOutput?.additionalContext).toContain('prior observations');
  });
});

describe('fileContextHandler — File Read Gate', () => {
  const GATED_OBSERVATION_ID = 4242;

  function answerWithFileHistory(createdAtEpoch = Date.now() + 60_000): void {
    // mockImplementation: every call needs a FRESH Response (a body reads once).
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(() =>
      Promise.resolve(makeObservationsResponse([
        { id: GATED_OBSERVATION_ID, created_at_epoch: createdAtEpoch, title: 'Rate table refactor' },
      ]))
    );
  }

  function claudeCodeRead(
    toolInput: Record<string, unknown>,
    overrides: Partial<NormalizedHookInput> = {},
  ): NormalizedHookInput {
    return {
      sessionId: 'sess-read-gate',
      cwd: tmpDir,
      platform: 'claude-code',
      toolName: 'Read',
      toolInput,
      ...overrides,
    };
  }

  function expectContextNotDeny(result: Awaited<ReturnType<typeof fileContextHandler.execute>>): void {
    expect(result.hookSpecificOutput?.permissionDecision).toBeUndefined();
    expect(result.hookSpecificOutput?.permissionDecisionReason).toBeUndefined();
    expect(result.hookSpecificOutput?.additionalContext).toContain('prior observations');
  }

  it('denies a whole-file Read on Claude Code and routes to the smart tools', async () => {
    answerWithFileHistory();

    const result = await fileContextHandler.execute(claudeCodeRead({ file_path: gatedFile }));

    const output = result.hookSpecificOutput!;
    expect(output.hookEventName).toBe('PreToolUse');
    expect(output.permissionDecision).toBe('deny');
    expect(output.additionalContext).toBe('');
    expect((output as any).updatedInput).toBeUndefined();
    const reason = output.permissionDecisionReason!;
    // The handler escapes backslashes for the quoted tool-call hints
    // (escapePathForHint in src/cli/handlers/file-context.ts), so a Windows path
    // reaches the reason with doubled separators.
    const hintPath = gatedFile.replace(/\\/g, '\\\\');
    expect(reason).toContain(`Full-file Read blocked by claude-mem: ${hintPath} has prior observations (listed below).`);
    expect(reason).toContain(`smart_outline(file_path="${hintPath}")`);
    expect(reason).toContain(`smart_unfold(file_path="${hintPath}", symbol_name="<name>")`);
    expect(reason).toContain(`get_observations(ids=[${GATED_OBSERVATION_ID}])`);
    expect(reason).toContain('history from earlier sessions');
    expect(reason).toMatch(new RegExp(`^${GATED_OBSERVATION_ID} \\S+ \\S+ Rate table refactor$`, 'm'));
  });

  it('does not deny the whole-file Read that the REPL edit() helper runs, so edit() can write a gated file', async () => {
    answerWithFileHistory();

    // Code Mode runs a script's tool calls as virtual tool_use blocks whose ids
    // start with `repl_` (Claude Code's REPLTool does `repl_${randomUUID()}`).
    // The edit() helper reads the whole file to satisfy read-before-edit and
    // keeps the result in the script, so denying it only breaks the write.
    const result = await fileContextHandler.execute(
      claudeCodeRead({ file_path: gatedFile }, { toolUseId: 'repl_1f0c0a11-7045-4e26-9d4b-2b9f4e4b8d0f' }),
    );

    expect(result.hookSpecificOutput?.permissionDecision).toBeUndefined();
    expect(result.hookSpecificOutput?.permissionDecisionReason).toBeUndefined();
    expect(result).toEqual({ continue: true, suppressOutput: true });
    expect(workerFallbackCalls).toHaveLength(0);
  });

  it('still denies a model whole-file Read whose tool_use_id is not a REPL inner call', async () => {
    answerWithFileHistory();

    const result = await fileContextHandler.execute(
      claudeCodeRead({ file_path: gatedFile }, { toolUseId: 'toolu_01ABC123' }),
    );

    expect(result.hookSpecificOutput?.permissionDecision).toBe('deny');
  });

  it('points a denied whole-file Read at the built-in Edit tool and names the gate opt-out', async () => {
    answerWithFileHistory();

    const result = await fileContextHandler.execute(claudeCodeRead({ file_path: gatedFile }));
    const reason = result.hookSpecificOutput!.permissionDecisionReason!;

    expect(result.hookSpecificOutput!.permissionDecision).toBe('deny');
    expect(reason).toContain('built-in Edit tool');
    expect(reason).toContain('CLAUDE_MEM_FILE_READ_GATE_ENABLED=false');
  });

  it('puts the actionable block sentence before the timestamp, so a first-line-only error says what blocked the Read', async () => {
    answerWithFileHistory();

    const result = await fileContextHandler.execute(claudeCodeRead({ file_path: gatedFile }));
    const lines = result.hookSpecificOutput!.permissionDecisionReason!.split('\n');

    expect(lines[0]).toStartWith('Full-file Read blocked by claude-mem:');
    expect(lines.findIndex(line => line.startsWith('Current:'))).toBeGreaterThan(0);
  });

  it('gives a Muse Code whole-file Read of a gated file the timeline as context and never denies; a second Read adds nothing', async () => {
    answerWithFileHistory();

    const first = await fileContextHandler.execute(claudeCodeRead({ file_path: gatedFile }, { platform: 'muse-code', sessionId: 'sess-muse' }));
    const second = await fileContextHandler.execute(claudeCodeRead({ file_path: gatedFile }, { platform: 'muse-code', sessionId: 'sess-muse' }));

    expectContextNotDeny(first);
    expect(first.hookSpecificOutput!.additionalContext).toContain('Rate table refactor');
    expect(second.hookSpecificOutput).toBeUndefined();
    expect(workerFallbackCalls[0].url).toContain('platformSource=muse-code');
  });

  it('does not deny a code file under FILE_READ_GATE_DENY_MIN_BYTES — the timeline is context', async () => {
    answerWithFileHistory();
    const mediumFile = join(tmpDir, 'medium-rate-table.ts');
    writeFileSync(mediumFile, GATED_FILE_CONTENT.slice(0, FILE_READ_GATE_DENY_MIN_BYTES - 1));
    utimesSync(mediumFile, new Date(2026, 0, 1), new Date(2026, 0, 1));

    const result = await fileContextHandler.execute(claudeCodeRead({ file_path: mediumFile }));

    expectContextNotDeny(result);
    expect(result.hookSpecificOutput!.additionalContext).toContain('Rate table refactor');
  });

  it('does not deny when CLAUDE_MEM_FILE_READ_GATE_ENABLED is false — the timeline is context', async () => {
    fileReadGateSetting = 'false';
    answerWithFileHistory();

    const result = await fileContextHandler.execute(claudeCodeRead({ file_path: gatedFile }));

    expectContextNotDeny(result);
    expect(result.hookSpecificOutput!.additionalContext).toContain('Rate table refactor');
  });

  it('does not deny when the tree-sitter CLI is missing (smart_outline cannot parse) — the timeline is context', async () => {
    treeSitterCliAvailable = false;
    answerWithFileHistory();

    const result = await fileContextHandler.execute(claudeCodeRead({ file_path: gatedFile }));

    expectContextNotDeny(result);
    expect(result.hookSpecificOutput!.additionalContext).toContain('Rate table refactor');
  });

  // Windows reports ENOENT for a path through a regular file, so the
  // "anything but ENOENT" premise this test exercises cannot be expressed there.
  it.skipIf(process.platform === 'win32')('does not deny a Read whose file stat fails with anything but ENOENT — the timeline is still context', async () => {
    // A path through a regular file: stat fails with ENOTDIR, so the lookup
    // goes on without its size and mtime checks. A claude-mem failure must
    // never block a Read.
    const unstatablePath = join(gatedFile, 'nested.ts');
    let statErrorCode: string | undefined;
    try {
      statSync(unstatablePath);
    } catch (error) {
      statErrorCode = (error as NodeJS.ErrnoException).code;
    }
    expect(statErrorCode).toBe('ENOTDIR');
    answerWithFileHistory();

    const result = await fileContextHandler.execute(claudeCodeRead({ file_path: unstatablePath }));

    expectContextNotDeny(result);
    expect(result.hookSpecificOutput!.additionalContext).toContain('Rate table refactor');
    expect(fetchSpy).toHaveBeenCalled();
  });

  it('denies a Read whose limit covers every line, and passes one line short of that', async () => {
    answerWithFileHistory();

    const exactLimit = await fileContextHandler.execute(
      claudeCodeRead({ file_path: gatedFile, limit: GATED_FILE_LINE_COUNT }, { sessionId: 'sess-limit-exact' })
    );
    const pastTheEnd = await fileContextHandler.execute(
      claudeCodeRead({ file_path: gatedFile, limit: GATED_FILE_LINE_COUNT + 500 }, { sessionId: 'sess-limit-past' })
    );
    const firstLineWindow = await fileContextHandler.execute(
      claudeCodeRead({ file_path: gatedFile, offset: 1, limit: GATED_FILE_LINE_COUNT }, { sessionId: 'sess-offset-one' })
    );
    const oneLineShort = await fileContextHandler.execute(
      claudeCodeRead({ file_path: gatedFile, limit: GATED_FILE_LINE_COUNT - 1 }, { sessionId: 'sess-limit-short' })
    );

    expect(exactLimit.hookSpecificOutput?.permissionDecision).toBe('deny');
    expect(pastTheEnd.hookSpecificOutput?.permissionDecision).toBe('deny');
    expect(firstLineWindow.hookSpecificOutput?.permissionDecision).toBe('deny');
    expectContextNotDeny(oneLineShort);
  });

  it.each(['config.md', 'config.json', 'config.yaml', 'config.toml'])('never denies ungated language %s', async (name) => {
    answerWithFileHistory();
    const filePath = join(tmpDir, name);
    writeFileSync(filePath, GATED_FILE_CONTENT);

    const result = await fileContextHandler.execute(
      claudeCodeRead({ file_path: filePath }, { sessionId: `sess-${name}` })
    );

    expectContextNotDeny(result);
  });

  it('never denies a file outside the session cwd', async () => {
    const projectDir = join(tmpDir, 'project');
    mkdirSync(projectDir);
    answerWithFileHistory();

    const result = await fileContextHandler.execute(claudeCodeRead({ file_path: gatedFile }, { cwd: projectDir }));

    expectContextNotDeny(result);
  });

  // Creating a file symlink on Windows needs Developer Mode (or an elevated
  // process); without it symlinkSync throws EPERM.
  it.skipIf(process.platform === 'win32')('never denies a symlink in the project to a code file outside it — the smart tools refuse that path', async () => {
    const projectDir = join(tmpDir, 'project');
    const outsideDir = join(tmpDir, 'outside');
    mkdirSync(projectDir);
    mkdirSync(outsideDir);
    const outsideFile = join(outsideDir, 'rate-table.ts');
    writeFileSync(outsideFile, GATED_FILE_CONTENT);
    const linkInProject = join(projectDir, 'rate-table.ts');
    symlinkSync(outsideFile, linkInProject);
    answerWithFileHistory();

    const result = await fileContextHandler.execute(claudeCodeRead({ file_path: linkInProject }, { cwd: projectDir }));

    expectContextNotDeny(result);
    expect(result.hookSpecificOutput!.additionalContext).toContain('Rate table refactor');
    // The route a deny would name is closed: smart_outline / smart_unfold refuse this path.
    await expect(realWorkspacePathSnapshot.resolveWithinWorkspace(linkInProject, projectDir)).rejects.toThrow(/Access denied/);
  });

  it.skipIf(process.platform === 'win32')('still denies a symlink in the project to a file inside it', async () => {
    const projectDir = join(tmpDir, 'project');
    mkdirSync(join(projectDir, 'src'), { recursive: true });
    const realFile = join(projectDir, 'src', 'rate-table.ts');
    writeFileSync(realFile, GATED_FILE_CONTENT);
    const linkInProject = join(projectDir, 'rate-table-link.ts');
    symlinkSync(realFile, linkInProject);
    answerWithFileHistory();

    const result = await fileContextHandler.execute(claudeCodeRead({ file_path: linkInProject }, { cwd: projectDir }));

    expect(result.hookSpecificOutput?.permissionDecision).toBe('deny');
    expect(result.hookSpecificOutput?.permissionDecisionReason).toContain(`smart_outline(file_path="${linkInProject}")`);
  });

  it('still denies when the session cwd is itself a symlink to the project (macOS /var -> /private/var)', async () => {
    const realProjectDir = join(tmpDir, 'real-project');
    mkdirSync(realProjectDir);
    const realFile = join(realProjectDir, 'rate-table.ts');
    writeFileSync(realFile, GATED_FILE_CONTENT);
    const linkedCwd = join(tmpDir, 'linked-project');
    // 'junction' lets Windows link a directory without admin rights; POSIX ignores it.
    symlinkSync(realProjectDir, linkedCwd, 'junction');
    answerWithFileHistory();

    const throughLinkedCwd = await fileContextHandler.execute(
      claudeCodeRead({ file_path: join(linkedCwd, 'rate-table.ts') }, { cwd: linkedCwd, sessionId: 'sess-linked-cwd' })
    );
    // Lexically outside the cwd, but realpath puts both in the same directory.
    const byRealPath = await fileContextHandler.execute(
      claudeCodeRead({ file_path: realFile }, { cwd: linkedCwd, sessionId: 'sess-linked-cwd-real-path' })
    );

    expect(throughLinkedCwd.hookSpecificOutput?.permissionDecision).toBe('deny');
    expect(byRealPath.hookSpecificOutput?.permissionDecision).toBe('deny');
  });

  it('checks the workspace (resolving symlinks) only for a Read every cheaper condition gates', async () => {
    answerWithFileHistory();

    await fileContextHandler.execute(claudeCodeRead({ file_path: gatedFile }, { platform: 'codex', sessionId: 'sess-codex' }));
    await fileContextHandler.execute(claudeCodeRead({ file_path: gatedFile, offset: 40, limit: 20 }, { sessionId: 'sess-targeted' }));
    await fileContextHandler.execute(claudeCodeRead({ file_path: testFile }, { sessionId: 'sess-markdown' }));
    fileReadGateSetting = 'false';
    await fileContextHandler.execute(claudeCodeRead({ file_path: gatedFile }, { sessionId: 'sess-gate-off' }));
    expect(workspaceContainmentChecks).toEqual([]);

    fileReadGateSetting = 'true';
    const denied = await fileContextHandler.execute(claudeCodeRead({ file_path: gatedFile }, { sessionId: 'sess-gated' }));

    expect(denied.hookSpecificOutput?.permissionDecision).toBe('deny');
    expect(workspaceContainmentChecks).toEqual([{ filePath: gatedFile, workspaceCwd: tmpDir }]);
  });

  it('does nothing for a code file under 1,500 bytes', async () => {
    const smallFile = join(tmpDir, 'small.ts');
    writeFileSync(smallFile, 'export const small = 1;\n');
    answerWithFileHistory();

    const result = await fileContextHandler.execute(claudeCodeRead({ file_path: smallFile }));

    expect(result).toEqual({ continue: true, suppressOutput: true });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('does nothing when the worker call falls back', async () => {
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((url: string | URL | Request) =>
      Promise.resolve(String(url).includes('/api/observations/by-file')
        ? new Response('unavailable', { status: 503 })
        : makeObservationsResponse([{ id: GATED_OBSERVATION_ID, created_at_epoch: Date.now() + 60_000 }]))
    );

    const result = await fileContextHandler.execute(claudeCodeRead({ file_path: gatedFile }));

    expect(result).toEqual({ continue: true, suppressOutput: true });
  });

  it('denies every whole-file Read of a gated file — the dedupe claim opens no free retry', async () => {
    answerWithFileHistory();

    const first = await fileContextHandler.execute(claudeCodeRead({ file_path: gatedFile }));
    const second = await fileContextHandler.execute(claudeCodeRead({ file_path: gatedFile }));

    expect(first.hookSpecificOutput?.permissionDecision).toBe('deny');
    expect(second.hookSpecificOutput?.permissionDecision).toBe('deny');
    expect(second.hookSpecificOutput?.permissionDecisionReason).toContain('Full-file Read blocked by claude-mem');
  });

  it('does not re-inject the timeline on a targeted Read after a deny (claim recorded by the deny)', async () => {
    answerWithFileHistory();

    const denied = await fileContextHandler.execute(claudeCodeRead({ file_path: gatedFile }));
    const targeted = await fileContextHandler.execute(claudeCodeRead({ file_path: gatedFile, offset: 40, limit: 20 }));
    const targetedInFreshSession = await fileContextHandler.execute(
      claudeCodeRead({ file_path: gatedFile, offset: 40, limit: 20 }, { sessionId: 'sess-read-gate-fresh' })
    );

    expect(denied.hookSpecificOutput?.permissionDecision).toBe('deny');
    expect(targeted).toEqual({ continue: true, suppressOutput: true });
    expectContextNotDeny(targetedInFreshSession);
  });

  it('bounds the worker lookup with FILE_CONTEXT_WORKER_BUDGET_MS', async () => {
    answerWithFileHistory();

    await fileContextHandler.execute(claudeCodeRead({ file_path: gatedFile }));

    expect(workerFallbackCalls).toHaveLength(1);
    expect(workerFallbackCalls[0].url).toStartWith('/api/observations/by-file?');
    expect(workerFallbackCalls[0].method).toBe('GET');
    expect(workerFallbackCalls[0].body).toBeUndefined();
    expect(workerFallbackCalls[0].options).toEqual({ timeoutMs: FILE_CONTEXT_WORKER_BUDGET_MS });
  });
});

describe('shouldDenyFullFileRead', () => {
  function wholeFileRead(overrides: Partial<NormalizedHookInput> = {}): NormalizedHookInput {
    return {
      sessionId: 'sess-predicate',
      cwd: tmpDir,
      platform: 'claude-code',
      toolName: 'Read',
      toolInput: { file_path: gatedFile },
      ...overrides,
    };
  }

  // The tree-sitter CLI is installed: an explicit stub, never the machine's install.
  const smartReadAvailable = () => true;

  // History whose lookup stat'ed the file: its size and mtime checks ran.
  const statVerifiedHistory = (absolutePath: string) => ({
    absolutePath, fileStatVerified: true, fileSizeBytes: FILE_READ_GATE_DENY_MIN_BYTES,
  });

  // The fixture's answer to fileHasMoreLinesThan, without reading the file.
  const gatedFileHasMoreLinesThan = (_absolutePath: string, lineCount: number) => GATED_FILE_LINE_COUNT > lineCount;

  it('treats an unset setting as on — only an explicit false turns the gate off', () => {
    expect(shouldDenyFullFileRead(wholeFileRead(), statVerifiedHistory(gatedFile), undefined, true, gatedFileHasMoreLinesThan, smartReadAvailable)).toBe(true);
    expect(shouldDenyFullFileRead(wholeFileRead(), statVerifiedHistory(gatedFile), 'false', true, gatedFileHasMoreLinesThan, smartReadAvailable)).toBe(false);
  });

  it('counts lines only after every cheaper condition holds, and checks smart-read availability after that', () => {
    const fileHasMoreLinesThan = mock(gatedFileHasMoreLinesThan);
    const isSmartReadAvailable = mock(() => true);
    const limited = { file_path: gatedFile, limit: GATED_FILE_LINE_COUNT };
    type NotGatedCase = [string, NormalizedHookInput, { absolutePath: string; fileStatVerified: boolean; fileSizeBytes: number } | null, string | undefined, boolean];
    const notGated: NotGatedCase[] = [
      ['codex platform', wholeFileRead({ platform: 'codex', toolInput: limited }), statVerifiedHistory(gatedFile), 'true', true],
      ['muse-code platform', wholeFileRead({ platform: 'muse-code', toolInput: limited }), statVerifiedHistory(gatedFile), 'true', true],
      ['Qwen Code transcript', wholeFileRead({ transcriptPath: '/home/dot/.qwen/tmp/abc123/chats/session.json', toolInput: limited }), statVerifiedHistory(gatedFile), 'true', true],
      ['gate off', wholeFileRead({ toolInput: limited }), statVerifiedHistory(gatedFile), 'false', true],
      ['subagent', wholeFileRead({ agentId: 'subagent-1', toolInput: limited }), statVerifiedHistory(gatedFile), 'true', true],
      ['Codex filePaths', wholeFileRead({ toolInput: { ...limited, filePaths: [gatedFile] } }), statVerifiedHistory(gatedFile), 'true', true],
      ['no history', wholeFileRead({ toolInput: limited }), null, 'true', true],
      ['stat failed', wholeFileRead({ toolInput: limited }), { absolutePath: gatedFile, fileStatVerified: false, fileSizeBytes: 0 }, 'true', true],
      ['under the deny size', wholeFileRead({ toolInput: limited }), { ...statVerifiedHistory(gatedFile), fileSizeBytes: FILE_READ_GATE_DENY_MIN_BYTES - 1 }, 'true', true],
      ['markdown', wholeFileRead({ toolInput: limited }), statVerifiedHistory(testFile), 'true', true],
      ['no session cwd', wholeFileRead({ cwd: '', toolInput: limited }), statVerifiedHistory(gatedFile), 'true', true],
      ['offset 40', wholeFileRead({ toolInput: { ...limited, offset: 40 } }), statVerifiedHistory(gatedFile), 'true', true],
      ['outside the workspace', wholeFileRead({ toolInput: limited }), statVerifiedHistory(gatedFile), 'true', false],
    ];

    for (const [label, input, fileHistory, setting, fileIsInsideWorkspace] of notGated) {
      expect([label, shouldDenyFullFileRead(input, fileHistory, setting, fileIsInsideWorkspace, fileHasMoreLinesThan, isSmartReadAvailable)]).toEqual([label, false]);
    }
    expect(fileHasMoreLinesThan).not.toHaveBeenCalled();
    expect(isSmartReadAvailable).not.toHaveBeenCalled();

    expect(shouldDenyFullFileRead(wholeFileRead({ toolInput: { ...limited, limit: GATED_FILE_LINE_COUNT - 1 } }), statVerifiedHistory(gatedFile), 'true', true, fileHasMoreLinesThan, isSmartReadAvailable)).toBe(false);
    expect(fileHasMoreLinesThan).toHaveBeenCalledTimes(1);
    expect(fileHasMoreLinesThan).toHaveBeenLastCalledWith(gatedFile, GATED_FILE_LINE_COUNT - 1);
    expect(isSmartReadAvailable).not.toHaveBeenCalled();

    expect(shouldDenyFullFileRead(wholeFileRead({ toolInput: limited }), statVerifiedHistory(gatedFile), 'true', true, fileHasMoreLinesThan, isSmartReadAvailable)).toBe(true);
    expect(fileHasMoreLinesThan).toHaveBeenCalledTimes(2);
    expect(isSmartReadAvailable).toHaveBeenCalledTimes(1);
  });

  it('treats non-finite or negative offset/limit as absent', () => {
    const deny = (toolInput: Record<string, unknown>) =>
      shouldDenyFullFileRead(wholeFileRead({ toolInput: { file_path: gatedFile, ...toolInput } }), statVerifiedHistory(gatedFile), 'true', true, gatedFileHasMoreLinesThan, smartReadAvailable);

    for (const unusable of [Number.NaN, Number.POSITIVE_INFINITY, -5, 'not-a-number', null]) {
      expect([unusable, deny({ offset: unusable })]).toEqual([unusable, true]);
      expect([unusable, deny({ limit: unusable })]).toEqual([unusable, true]);
    }
  });

  it('reads numeric-string offset/limit as numbers so a targeted Read still passes', () => {
    const deny = (toolInput: Record<string, unknown>) =>
      shouldDenyFullFileRead(wholeFileRead({ toolInput: { file_path: gatedFile, ...toolInput } }), statVerifiedHistory(gatedFile), 'true', true, gatedFileHasMoreLinesThan, smartReadAvailable);

    expect(deny({ offset: '40', limit: '20' })).toBe(false);
    expect(deny({ limit: String(GATED_FILE_LINE_COUNT) })).toBe(true);
  });

  it('fails open when the file cannot be read to count its lines', () => {
    const input = wholeFileRead({ toolInput: { file_path: gatedFile, limit: GATED_FILE_LINE_COUNT } });

    expect(shouldDenyFullFileRead(input, statVerifiedHistory(gatedFile), 'true', true, () => null, smartReadAvailable)).toBe(false);
  });

  it('never denies on history of a file changed since it, which line anchors list as context only (#4943)', () => {
    const changedSince = { ...statVerifiedHistory(gatedFile), fileChangedSinceObservations: true };

    expect(shouldDenyFullFileRead(wholeFileRead(), statVerifiedHistory(gatedFile), 'true', true, gatedFileHasMoreLinesThan, smartReadAvailable)).toBe(true);
    expect(shouldDenyFullFileRead(wholeFileRead(), changedSince, 'true', true, gatedFileHasMoreLinesThan, smartReadAvailable)).toBe(false);
  });
});

describe('fileHasMoreLinesThan', () => {
  function fileContaining(name: string, content: string): string {
    const filePath = join(tmpDir, name);
    writeFileSync(filePath, content);
    return filePath;
  }

  /** The whole-file count the gate used before it read in chunks: one per `\n`, plus a last line without one. */
  function wholeFileLineCount(content: string): number {
    const newlineCount = content.split('\n').length - 1;
    return content.endsWith('\n') ? newlineCount : newlineCount + 1;
  }

  /** The lineCount at which the answer turns from true to false: the file's line count. */
  function expectLineCount(filePath: string, lineCount: number): void {
    expect([lineCount - 1, fileHasMoreLinesThan(filePath, lineCount - 1)]).toEqual([lineCount - 1, true]);
    expect([lineCount, fileHasMoreLinesThan(filePath, lineCount)]).toEqual([lineCount, false]);
    expect([lineCount + 1, fileHasMoreLinesThan(filePath, lineCount + 1)]).toEqual([lineCount + 1, false]);
  }

  it('counts the lines the Read tool returns, with or without a trailing newline', () => {
    expectLineCount(fileContaining('terminated.ts', 'one\ntwo\nthree\n'), 3);
    expectLineCount(fileContaining('unterminated.ts', 'one\ntwo\nthree'), 3);
    expectLineCount(fileContaining('blank-lines.ts', '\n\n\n'), 3);
  });

  it('counts an empty file as one line, as the whole-file count did', () => {
    expectLineCount(fileContaining('empty.ts', ''), 1);
  });

  it('counts a newline that is the last byte of a chunk once, with or without a line after it', () => {
    const fillsFirstChunk = 'a'.repeat(LINE_COUNT_CHUNK_BYTES - 1);

    // The newline closes the first chunk, and the file ends there.
    expectLineCount(fileContaining('newline-ends-file-at-boundary.ts', `${fillsFirstChunk}\n`), 1);
    // The newline closes the first chunk; the second chunk holds a last line without one.
    expectLineCount(fileContaining('final-line-after-boundary.ts', `${fillsFirstChunk}\ntail`), 2);
    // The newline is the first byte of the second chunk.
    expectLineCount(fileContaining('newline-opens-second-chunk.ts', `${fillsFirstChunk}a\nb`), 2);
  });

  it('agrees with the whole-file count across many chunks', () => {
    const lines = Array.from({ length: 6_000 }, (_, index) => 'x'.repeat((index * 37) % 211));
    const terminated = `${lines.join('\n')}\n`;
    const unterminated = lines.join('\n');
    expect(terminated.length).toBeGreaterThan(5 * LINE_COUNT_CHUNK_BYTES);

    expectLineCount(fileContaining('many-chunks-terminated.ts', terminated), wholeFileLineCount(terminated));
    expectLineCount(fileContaining('many-chunks-unterminated.ts', unterminated), wholeFileLineCount(unterminated));
  });

  it('answers null when the file cannot be opened or read, so the gate never denies', () => {
    expect(fileHasMoreLinesThan(join(tmpDir, 'missing.ts'), 1)).toBeNull();
    // A directory opens on POSIX, then fails to read (EISDIR).
    expect(fileHasMoreLinesThan(tmpDir, 1)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Line anchors (#4943): CLAUDE_MEM_LINE_ANCHORS_ENABLED, off by default
// ---------------------------------------------------------------------------

/** A line of GATED_FILE_CONTENT: index 120 is line 121. */
const fixtureLine = (index: number) => `export const fixtureValue${index} = ${index}; // read-gate fixture line`;
const CONTEXT_LINE_HINT = '- **Need the code past work touched?** Read with offset and limit around its @L number: where that line is now, found again by its text. (code changed since) means the line is gone; no number is guessed.';
const DENY_LINE_HINT = '- Lines of past work: the @L numbers below are where that code is now, found again by its text; call Read with offset and limit around them. (code changed since) means the line is gone.';
const CHANGED_FILE_NOTE = 'The file changed after these observations: @L numbers are where their code is now; (code changed since) marks code that is gone.';

interface AnchoredObservation {
  id: number;
  createdAtEpoch: number;
  title: string;
  /** Stored in metadata the way the worker stores them; `path` defaults to the gated file. */
  anchors?: Array<{ path?: string; line: number; text: string }>;
}

/** Rows as the by-file route returns them (`SELECT o.*`), metadata included unless `withMetadata` is false. */
function anchoredRows(observations: AnchoredObservation[], withMetadata = true) {
  return observations.map(observation => ({
    id: observation.id,
    memory_session_id: `session-${observation.id}`,
    title: observation.title,
    type: 'bugfix',
    created_at_epoch: observation.createdAtEpoch,
    files_read: JSON.stringify([]),
    files_modified: JSON.stringify([gatedFile]),
    metadata: withMetadata && observation.anchors
      ? JSON.stringify({
        cmem_line_anchors_v1: observation.anchors.map(anchor => ({ path: anchor.path ?? gatedFile, line: anchor.line, text: anchor.text })),
      })
      : null,
  }));
}

let servedRows: ReturnType<typeof anchoredRows> = [];

/** Answers every by-file call with `servedRows`, each with a FRESH Response (a body reads once). */
function answerWithRows(rows: ReturnType<typeof anchoredRows>): void {
  servedRows = rows;
  if (!fetchSpy) {
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(() =>
      Promise.resolve(Response.json({ observations: servedRows, count: servedRows.length })));
  }
}

/** Newer than the file just written: current history. */
const currentEpoch = () => Date.now() + 60_000;
/** Older than the file just written: history of a file changed since (#1719). */
const staleEpoch = () => Date.now() - 3_600_000;

let anchorReadCount = 0;
/** A session per Read: the dedupe claim is per (session, file). */
function anchorRead(toolInput: Record<string, unknown> = { file_path: gatedFile, offset: 100, limit: 20 }): NormalizedHookInput {
  anchorReadCount += 1;
  return { sessionId: `sess-line-anchors-${anchorReadCount}`, cwd: tmpDir, platform: 'claude-code', toolName: 'Read', toolInput };
}
const wholeFileAnchorRead = () => anchorRead({ file_path: gatedFile });

async function contextFor(observations: AnchoredObservation[], input = anchorRead()): Promise<string> {
  answerWithRows(anchoredRows(observations));
  return (await fileContextHandler.execute(input)).hookSpecificOutput?.additionalContext ?? '';
}

function timelineRow(text: string, id: number): string | undefined {
  return text.split('\n').find(line => line.startsWith(`${id} `));
}

describe('fileContextHandler — line anchors (#4943)', () => {
  beforeEach(() => {
    runtimeSettings = { CLAUDE_MEM_LINE_ANCHORS_ENABLED: 'true' };
  });

  it.each([
    ['every anchor found', [{ line: 301, text: fixtureLine(300) }, { line: 121, text: fixtureLine(120) }], ' @L121,L301', true],
    ['one of two anchors gone', [{ line: 121, text: fixtureLine(120) }, { line: 301, text: 'export function removedHelper() {' }], ' @L121 (some code changed since)', true],
    ['every anchor gone', [{ line: 301, text: 'export function removedHelper() {' }], ' (code changed since)', false],
  ])('ends the row by state when %s, with the Read hint only where a line was found', async (_label, anchors, suffix, hint) => {
    const context = await contextFor([{ id: 9, createdAtEpoch: currentEpoch(), title: 'Fixture values', anchors }]);

    expect(timelineRow(context, 9)).toEndWith(`Fixture values${suffix}`);
    expect(context.includes(CONTEXT_LINE_HINT)).toBe(hint);
  });

  it.each([
    ['two lines were inserted above it', (content: string) => `// a new header line\n// and another\n${content}`, ' @L123', true],
    ['its code was removed', (content: string) => content.replace(`${fixtureLine(120)}\n`, ''), ' (code changed since)', false],
    ['its line now appears twice', (content: string) => `${content}${fixtureLine(120)}\n`, ' (code changed since)', false],
    ['its line was re-indented', (content: string) => content.replace(fixtureLine(120), `    ${fixtureLine(120).replace(' = ', '  =  ')}`), ' @L121', true],
  ])('never guesses a line: after %s', async (_label, change, suffix, hint) => {
    writeFileSync(gatedFile, change(GATED_FILE_CONTENT));

    const context = await contextFor([{ id: 7, createdAtEpoch: currentEpoch(), title: 'Fixed value 120', anchors: [{ line: 121, text: fixtureLine(120) }] }]);

    expect(timelineRow(context, 7)).toEndWith(`Fixed value 120${suffix}`);
    expect(context.includes(CONTEXT_LINE_HINT)).toBe(hint);
  });

  it('puts the Read hint right after the smart_outline line, and leaves rows without anchors alone', async () => {
    const context = await contextFor([
      { id: 1, createdAtEpoch: currentEpoch(), title: 'Fixed value 120', anchors: [{ line: 121, text: fixtureLine(120) }] },
      { id: 2, createdAtEpoch: currentEpoch() + 1, title: 'Unanchored work' },
    ]);
    const lines = context.split('\n');
    const outlineIndex = lines.findIndex(line => line.startsWith('- **Need a structural map first?** smart_outline('));

    expect(lines[outlineIndex + 1]).toBe(CONTEXT_LINE_HINT);
    expect(timelineRow(context, 1)).toEndWith('Fixed value 120 @L121');
    expect(timelineRow(context, 2)).toEndWith('Unanchored work');
  });

  it('lists only the rows with line anchors when the file changed after its history, each marked, with the note', async () => {
    const context = await contextFor([
      { id: 1, createdAtEpoch: staleEpoch(), title: 'Still there', anchors: [{ line: 200, text: fixtureLine(199) }] },
      { id: 2, createdAtEpoch: staleEpoch() + 1, title: 'No anchors' },
      { id: 3, createdAtEpoch: staleEpoch() + 2, title: 'Code gone', anchors: [{ line: 5, text: 'export const removed = true;' }] },
    ]);
    const lines = context.split('\n');
    const outlineIndex = lines.findIndex(line => line.startsWith('- **Need a structural map first?** smart_outline('));

    expect(lines.slice(outlineIndex + 1, outlineIndex + 3)).toEqual([CONTEXT_LINE_HINT, CHANGED_FILE_NOTE]);
    expect(timelineRow(context, 1)).toEndWith('Still there @L200');
    expect(timelineRow(context, 3)).toEndWith('Code gone (code changed since)');
    expect(context).not.toContain('No anchors');
  });

  it.each([
    ['no row has line anchors', undefined],
    ['the only anchors are on another file', 'other.ts'],
  ])('returns the no-op for a file changed after its history when %s, as before', async (_label, otherFile) => {
    answerWithRows(anchoredRows([{
      id: 1, createdAtEpoch: staleEpoch(), title: 'Old work',
      anchors: otherFile ? [{ path: join(tmpDir, otherFile), line: 200, text: fixtureLine(199) }] : undefined,
    }]));

    expect(await fileContextHandler.execute(anchorRead())).toEqual({ continue: true, suppressOutput: true });
  });

  it('never denies a whole-file Read on history of a file changed since, even with its code found', async () => {
    answerWithRows(anchoredRows([{ id: 1, createdAtEpoch: staleEpoch(), title: 'Still there', anchors: [{ line: 200, text: fixtureLine(199) }] }]));

    const output = (await fileContextHandler.execute(wholeFileAnchorRead())).hookSpecificOutput;

    expect(output?.permissionDecision).toBeUndefined();
    expect(timelineRow(output?.additionalContext ?? '', 1)).toEndWith('Still there @L200');
  });

  it('keeps the deny marker line and adds the line hint and @L rows to the deny reason', async () => {
    answerWithRows(anchoredRows([{ id: 4242, createdAtEpoch: currentEpoch(), title: 'Fixed value 300', anchors: [{ line: 301, text: fixtureLine(300) }] }]));

    const output = (await fileContextHandler.execute(wholeFileAnchorRead())).hookSpecificOutput!;
    const lines = output.permissionDecisionReason!.split('\n');
    const hintPath = gatedFile.replace(/\\/g, '\\\\');
    const exactLinesIndex = lines.findIndex(line => line.startsWith('- Exact lines, e.g. before an Edit:'));
    const lineHintIndex = lines.indexOf(DENY_LINE_HINT);

    expect(output.permissionDecision).toBe('deny');
    expect(lines[0]).toBe(`Full-file Read blocked by claude-mem: ${hintPath} has prior observations (listed below). Get what you need without reading the whole file:`);
    expect(lineHintIndex).toBeGreaterThan(exactLinesIndex);
    expect(lines[lineHintIndex + 1]).toBe("The titles below are history from earlier sessions, not the file's current contents.");
    expect(timelineRow(output.permissionDecisionReason!, 4242)).toEndWith('Fixed value 300 @L301');
  });

  it.each([
    ['absolute', () => gatedFile, ' @L121'],
    ['absolute, forward slashes', () => gatedFile.replace(/\\/g, '/'), ' @L121'],
    ['absolute, backslashes', () => gatedFile.replace(/\//g, '\\'), ' @L121'],
    ['cwd-relative', () => 'gated.ts', ' @L121'],
    ['./-relative', () => './gated.ts', ' @L121'],
    ['.\\-relative', () => '.\\gated.ts', ' @L121'],
    ['another file', () => join(tmpDir, 'other.ts'), ''],
    ['the same name in another directory', () => 'sub/gated.ts', ''],
  ])('matches an anchor path spelled %s to this file only', async (_label, anchorPath, suffix) => {
    const context = await contextFor([
      { id: 5, createdAtEpoch: currentEpoch(), title: 'Fixed value 120', anchors: [{ path: anchorPath(), line: 121, text: fixtureLine(120) }] },
    ]);

    expect(timelineRow(context, 5)).toEndWith(`Fixed value 120${suffix}`);
  });

  it('carries stored metadata through the real indexed lookup (`o.*`)', async () => {
    const store = new SessionStore(':memory:');
    try {
      const session = store.getOrCreateManualSession('test-project');
      const { id } = store.storeObservation(session, 'test-project', {
        type: 'bugfix', title: 'Fixed value 120', subtitle: null,
        narrative: 'Changed one fixture value.', facts: [], concepts: [],
        files_read: [], files_modified: [gatedFile],
        metadata: JSON.stringify({ cmem_line_anchors_v1: [{ path: gatedFile, line: 121, text: fixtureLine(120) }] }),
      }, 1, 0, currentEpoch());
      fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (url: string | URL | Request) => {
        const query = new URL(String(url));
        const observations = getObservationsByFilePath(store.db, query.searchParams.getAll('path'), { projects: ['test-project'] });
        return Response.json({ observations, count: observations.length });
      });

      const context = (await fileContextHandler.execute(anchorRead())).hookSpecificOutput?.additionalContext ?? '';

      expect(timelineRow(context, id)).toEndWith('Fixed value 120 @L121');
    } finally {
      store.close();
    }
  });
});

describe('fileContextHandler — line anchors off: main\'s output (#4943 guard)', () => {
  /** The output with the minute-resolution `Current:` line removed, so two calls compare equal. */
  function withoutClock(result: Awaited<ReturnType<typeof fileContextHandler.execute>>) {
    const output = result.hookSpecificOutput;
    if (!output) return result;
    const strip = (text: string | undefined) => text?.replace(/^Current: .*$/m, '');
    return { ...result, hookSpecificOutput: { ...output, additionalContext: strip(output.additionalContext), permissionDecisionReason: strip(output.permissionDecisionReason) } };
  }

  const READS: Array<[string, () => NormalizedHookInput, () => number]> = [
    ['a targeted Read (context)', () => anchorRead(), currentEpoch],
    ['a whole-file Read (deny)', wholeFileAnchorRead, currentEpoch],
    ['a Read of a file changed since its history (no-op)', () => anchorRead(), staleEpoch],
  ];

  const historyWithAnchors = (createdAtEpoch: number): AnchoredObservation[] => [{
    id: 4242, createdAtEpoch, title: 'Fixed value 120',
    anchors: [{ line: 121, text: fixtureLine(120) }, { line: 5, text: 'export const removed = true;' }],
  }];

  async function execute(rows: ReturnType<typeof anchoredRows>, input: NormalizedHookInput) {
    answerWithRows(rows);
    return fileContextHandler.execute(input);
  }

  it.each([undefined, 'false', 'TRUE', '1', 'yes'])('with the setting %p, stored line anchors change nothing', async (setting) => {
    runtimeSettings = setting === undefined ? {} : { CLAUDE_MEM_LINE_ANCHORS_ENABLED: setting };

    for (const [label, read, epoch] of READS) {
      const history = historyWithAnchors(epoch());
      const plain = await execute(anchoredRows(history, false), read());
      const anchored = await execute(anchoredRows(history), read());

      const shown = JSON.stringify(anchored);
      expect([label, withoutClock(anchored)]).toEqual([label, withoutClock(plain)]);
      expect([label, shown.includes('@L'), shown.includes('code changed since')]).toEqual([label, false, false]);
    }
    const denied = await execute(anchoredRows(historyWithAnchors(currentEpoch())), wholeFileAnchorRead());
    expect(denied.hookSpecificOutput?.permissionDecisionReason).toMatch(/^4242 \S+ \S+ Fixed value 120$/m);
  });

  it('with the setting on and no anchor on this file, the output is the output with the setting off', async () => {
    const history = (createdAtEpoch: number): AnchoredObservation[] => [{
      id: 4242, createdAtEpoch, title: 'Fixed value 120', anchors: [{ path: join(tmpDir, 'other.ts'), line: 121, text: fixtureLine(120) }],
    }];

    for (const [label, read, epoch] of READS) {
      const rows = anchoredRows(history(epoch()));
      runtimeSettings = {};
      const off = await execute(rows, read());
      runtimeSettings = { CLAUDE_MEM_LINE_ANCHORS_ENABLED: 'true' };
      const on = await execute(rows, read());

      expect([label, withoutClock(on)]).toEqual([label, withoutClock(off)]);
    }
  });
});
