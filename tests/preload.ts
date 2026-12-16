import { afterAll, beforeEach, mock } from 'bun:test';
import { Database } from 'bun:sqlite';
import { appendFileSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { releaseOnnxRuntimeForExit } from './helpers/onnxruntime-exit-guard.js';

/**
 * Data-dir tripwire (Phase 6, worker-restart plan): no test may ever touch the
 * real ~/.claude-mem. src/shared/paths.ts freezes DATA_DIR at first evaluation
 * (env CLAUDE_MEM_DATA_DIR wins), and module-level consts like ProcessManager's
 * PID_FILE inherit that frozen value — so the env var must point at a safe
 * directory BEFORE any application module loads. The runner preload clears
 * the inherited setting before importing this module. Fixture subprocesses
 * can also preload this module directly with their own data directory.
 * Only the process that creates a temporary directory removes it on exit.
 */
if (!process.env.CLAUDE_MEM_DATA_DIR) {
  const dataDir = mkdtempSync(join(tmpdir(), 'claude-mem-test-run-'));
  process.env.CLAUDE_MEM_DATA_DIR = dataDir;
  process.on('exit', () => {
    try {
      rmSync(dataDir, { recursive: true, force: true });
    } catch (error) {
      console.warn(`Could not remove test data directory ${dataDir}:`, error);
    }
  });
}

// The suite asserts each capture at the call. Production leaves this unset and
// holds the high-volume events for the daily file (src/services/telemetry/daily-volume.ts).
process.env.CLAUDE_MEM_TELEMETRY_IMMEDIATE = '1';
// Unit and worker fixture tests opt into vector search only with injected
// embeddings. A fixture that saves memory must never download model weights.
process.env.CLAUDE_MEM_SEARCH_BY_MEANING ??= 'false';

/**
 * Auto-update tripwire: no test may start a real auto-update — a hop, a
 * supervisor, or `npx claude-mem@<version> update` against the real ~/.claude
 * install (CLAUDE_CONFIG_DIR is not isolated here the way the data dir is).
 * While this is set, every production effect that could start one refuses
 * before it acts (FORBID_REAL_AUTO_UPDATE_ENV in
 * src/services/auto-update/auto-update-launch.ts), and every process a test
 * starts inherits it. Set unconditionally, so a shell that exports it empty
 * cannot turn it off. It is not a setting: tests of the shipped defaults see
 * CLAUDE_MEM_AUTO_UPDATE as shipped.
 */
process.env.CLAUDE_MEM_FORBID_REAL_AUTO_UPDATE = '1';

// The cmem cap probe (src/shared/cmem-cap-probe.ts) is a file in the data dir.
// One test's allowance_exhausted must not withhold gateway sends in the next.
// Subprocesses spawned by tests load this preload outside the test runner,
// where beforeEach throws; only the runner needs the hook.
try {
  beforeEach(() => {
    const dataDir = process.env.CLAUDE_MEM_DATA_DIR;
    if (dataDir) rmSync(join(dataDir, 'cmem-cap-probe.json'), { force: true });
  });
} catch {
  // not under `bun test`
}

// A run that loaded the embedding model ended, on macOS, in "panic: A C++
// exception occurred" (Abort trap: 6, exit 134) after every test had passed,
// so the run failed. See tests/helpers/onnxruntime-exit-guard.ts. A preload's
// afterAll runs once, after the last test file. When
// CLAUDE_MEM_ORT_EXIT_GUARD_REPORT names a file, the result is added to it,
// so tests/infrastructure/onnxruntime-exit-guard.test.ts can check this hook.
try {
  afterAll(() => {
    const result = releaseOnnxRuntimeForExit();
    const report = process.env.CLAUDE_MEM_ORT_EXIT_GUARD_REPORT;
    if (report) appendFileSync(report, `guard ${result}\n`);
  });
} catch {
  // not under `bun test`
}

/**
 * Global telemetry recorder, enabled before any test file or src module
 * loads. The Tinybird transport (src/services/telemetry/tinybird.ts) checks
 * CLAUDE_MEM_TELEMETRY_TEST_RECORDER at capture time: when set, captures are
 * recorded synchronously in telemetryTestRecorder and NO network request is
 * made. This must be global, not per-file:
 *
 *  1. telemetry.ts is imported transitively by many src modules
 *     (ResponseProcessor, SessionRoutes, SearchRoutes, worker-service, ...).
 *     The whole suite runs in one bun process.
 *  2. Telemetry consent is default-on, so without the recorder a full-suite
 *     run could flush fabricated test events into production analytics if a
 *     token were configured in the environment.
 *
 * Tests assert against these recorded calls — see
 * tests/telemetry/telemetry-client.test.ts.
 */
process.env.CLAUDE_MEM_TELEMETRY_TEST_RECORDER = '1';
const { telemetryTestRecorder } = await import('../src/services/telemetry/tinybird.js');
export const telemetryConstructorCalls = telemetryTestRecorder.constructorCalls;
export const telemetryCaptureCalls = telemetryTestRecorder.captureCalls;
export const telemetryExceptionCalls = telemetryTestRecorder.exceptionCalls;
export const telemetryMockBehavior = telemetryTestRecorder.behavior;

/**
 * The provider fallback defaults to the Anthropic plan and is used only when a
 * Claude login or key exists (src/shared/claude-fallback-readiness.ts). That
 * check reads the developer's real ~/.claude.json and Claude credentials, so
 * pin it to "no Claude login" for every test: a suite must not pass or fail
 * depending on whether the machine running it is signed in to Claude. Tests
 * that exercise the Claude fallback opt in with setClaudeFallbackReadinessForTesting
 * (imported from the import-free override module so nothing else loads early).
 */
const { setClaudeFallbackReadinessForTesting } = await import('../src/shared/claude-fallback-readiness-override.js');
setClaudeFallbackReadinessForTesting(() => false);

// SQLite 3.37 rejects .get() on RETURNING statements. Catch prepared-variable
// reads too, which the source scanner cannot associate with their SQL.
for (const method of ['prepare', 'query'] as const) {
  const original = Database.prototype[method];
  Database.prototype[method] = function (this: Database, sql: string, ...args: unknown[]) {
    const statement = Reflect.apply(original, this, [sql, ...args]);
    if (/\bRETURNING\b/i.test(sql)) {
      statement.get = () => { throw new Error('Read SQLite RETURNING statements with .all(), not .get()'); };
    }
    return statement;
  } as typeof original;
}
