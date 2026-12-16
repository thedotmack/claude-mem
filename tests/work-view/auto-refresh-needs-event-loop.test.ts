// #7003: the automatic refresh asks refreshNeeds() on every boot and every scheduled check. It opened the
// database synchronously on the worker's HTTP event loop and read most of a large database, so /api/health
// went unanswered for minutes, the hooks reclaimed the worker, and the new worker ran the same read again.
//
// This test holds an EXCLUSIVE lock on a database and runs the real defaultAutoRefresh check in a child
// process. The read waits on the lock for SQLite's 1.5 s busy timeout either way; the parent measures the
// child's event-loop drift. RED on the synchronous read: the loop is frozen for the whole wait. GREEN on the
// off-thread read: the loop keeps ticking while the needs reader waits.
import { describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const REPO_ROOT = join(import.meta.dir, '..', '..');
const TICK_MS = 50;
const BUSY_TIMEOUT_MS = 1500;

describe('automatic refresh reads what is due off the worker event loop (#7003)', () => {
  it.skipIf(process.platform === 'win32')(
    'keeps /api/health responsive while the due-work read waits on a locked large database',
    async () => {
      const dataDir = mkdtempSync(join(tmpdir(), 'auto-refresh-needs-'));
      const ledgerDir = join(dataDir, 'work-view');
      mkdirSync(ledgerDir);
      writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({ CLAUDE_MEM_WORK_VIEW_AUTO_REFRESH: 'true' }));
      const databasePath = join(dataDir, 'claude-mem.db');
      const database = new Database(databasePath);
      // The scheduled check scans prompts and conversations, the work a large database makes slow. The lock below
      // makes that read wait for the full busy timeout even on an empty fixture, without building a multi-GB database.
      database.exec(`CREATE TABLE sdk_sessions (id INTEGER PRIMARY KEY, platform_source TEXT, content_session_id TEXT, memory_session_id TEXT, project TEXT, user_prompt TEXT, started_at_epoch INTEGER);
        CREATE TABLE user_prompts (id INTEGER PRIMARY KEY, session_db_id INTEGER, prompt_number INTEGER, prompt_text TEXT, created_at_epoch INTEGER);
        CREATE TABLE tool_uses (id INTEGER PRIMARY KEY, session_db_id INTEGER, tool_name TEXT, tool_input TEXT, created_at_epoch INTEGER);
        CREATE TABLE observations (id INTEGER PRIMARY KEY, memory_session_id TEXT, type TEXT, title TEXT, subtitle TEXT, created_at_epoch INTEGER);
        CREATE TABLE work_state_entries (id INTEGER PRIMARY KEY, project TEXT, list_name TEXT, fields TEXT, created_at_epoch INTEGER);`);
      // Times the real production auto-refresh check in a fresh process so CLAUDE_MEM_DATA_DIR resolves DB_PATH there.
      const childScript = `
const { defaultAutoRefresh } = await import(${JSON.stringify(join(REPO_ROOT, 'src', 'services', 'worker', 'http', 'routes', 'WorkViewRoutes.ts'))});
const TICK_MS = ${TICK_MS};
let last = Date.now();
let maxTickDriftMs = 0;
const timer = setInterval(() => {
  const now = Date.now();
  maxTickDriftMs = Math.max(maxTickDriftMs, now - last - TICK_MS);
  last = now;
}, TICK_MS);
const refresh = defaultAutoRefresh(
  ${JSON.stringify(ledgerDir)},
  ${JSON.stringify(join(dataDir, 'settings.json'))},
  ${JSON.stringify(join(dataDir, 'setup-state.json'))},
  () => false,
  () => '',
  () => ({ placed: 0, focusAreaIds: [] }),
);
const startedAt = Date.now();
let result = null, error = null;
try { result = await refresh.check(); }
catch (failure) { error = String(failure?.message ?? failure); }
const callMs = Date.now() - startedAt;
await new Promise(resolve => setTimeout(resolve, TICK_MS * 4));
clearInterval(timer);
refresh.close();
console.log('PROBE:' + JSON.stringify({ result, error, callMs, maxTickDriftMs }));
`;

      database.exec('BEGIN EXCLUSIVE');
      let child: ReturnType<typeof Bun.spawn> | undefined;
      try {
        child = Bun.spawn([process.execPath, '-e', childScript], {
          cwd: REPO_ROOT,
          env: {
            ...process.env,
            CLAUDE_MEM_DATA_DIR: dataDir,
            CLAUDE_CONFIG_DIR: dataDir,
            CLAUDE_MEM_TELEMETRY_ENABLED: 'false',
          },
          stdout: 'pipe',
          stderr: 'pipe',
        });
        // Keep the lock until the child's read has hit the busy timeout and the child has reported.
        const exitCode = await Promise.race([child.exited, Bun.sleep(20_000).then(() => -1)]);
        if (exitCode === -1) child.kill();
        const stdout = await new Response(child.stdout).text();
        const stderr = await new Response(child.stderr).text();
        expect(exitCode).toBe(0);
        const probeLine = stdout.split('\n').find(line => line.startsWith('PROBE:'));
        expect(probeLine).toBeDefined();
        const probe = JSON.parse(probeLine!.slice('PROBE:'.length)) as { result: string | null; error: string | null; callMs: number; maxTickDriftMs: number };
        // The lock held: the read waited for SQLite's busy timeout instead of returning quickly.
        expect(probe.error).toMatch(/locked/i);
        expect(probe.callMs).toBeGreaterThanOrEqual(BUSY_TIMEOUT_MS * 0.9);
        // The wait happened off the event loop: its 50 ms timer never stalled for the read.
        expect(probe.maxTickDriftMs).toBeLessThan(500);
      } finally {
        if (database.inTransaction) database.exec('ROLLBACK');
        database.close();
        rmSync(dataDir, { recursive: true, force: true });
      }
    },
    30_000,
  );
});
