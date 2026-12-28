import { expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const command = fileURLToPath(new URL('../../src/npx-cli/commands/backup.ts', import.meta.url));

function runBackup(status: number, body: object, args = ['run']) {
  return spawnSync(process.execPath, ['-e', `
    import { runBackupCommand } from ${JSON.stringify(command)};
    globalThis.fetch = async () => {
      console.log('worker contacted');
      return Response.json(${JSON.stringify(body)}, { status: ${status} });
    };
    await runBackupCommand(${JSON.stringify(args)});
  `], {
    env: { ...process.env, CLAUDE_MEM_WORKER_URL: 'http://127.0.0.1:1' },
    encoding: 'utf8',
    timeout: 5_000,
  });
}

it.each(['--dry-run', 'status'])('rejects a trailing %s before requesting a snapshot', (extra) => {
  const result = runBackup(200, {}, ['run', extra]);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('Usage: npx claude-mem backup');
  expect(result.stdout).not.toContain('worker contacted');
});

it('fails when a backup request is rejected because another snapshot is running', () => {
  const result = runBackup(409, { error: 'A snapshot is already running' });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('A snapshot is already running');
  expect(result.stdout).not.toContain('Snapshot created');
});

it('reports success when the worker creates a snapshot', () => {
  const result = runBackup(200, { success: true, snapshot: { path: '/fixture/snapshot.db', bytes: 1024 } });
  expect(result.status).toBe(0);
  expect(result.stdout).toContain('Snapshot created');
});

// The size on this line is what a user reads to judge a snapshot. The formatter divided by 1024 but
// labelled the result KB / MB, which in SI mean 1,000 bytes, and it chose the unit before rounding, so
// the last tenth of a KiB under a mebibyte printed "1024.0 KB". Every other size in the CLI says KiB.
it('names a binary size in KiB, and steps up when rounding reaches the next unit', () => {
  const result = runBackup(200, { success: true, snapshot: { path: '/fixture/snapshot.db', bytes: 1024 * 1024 - 1 } });
  expect(result.status).toBe(0);
  expect(result.stdout).toContain('1.0 MiB');
  expect(result.stdout).not.toContain('1024.0');
  expect(result.stdout).not.toContain(' KB');
  expect(result.stdout).not.toContain(' MB');
});

it('leaves a plain KiB reading alone', () => {
  const result = runBackup(200, { success: true, snapshot: { path: '/fixture/snapshot.db', bytes: 1536 } });
  expect(result.stdout).toContain('1.5 KiB');
});

it('steps a rounded MiB size up to GiB', () => {
  const result = runBackup(200, { success: true, snapshot: { path: '/fixture/snapshot.db', bytes: 1024 ** 3 - 1 } });
  expect(result.stdout).toContain('1.00 GiB');
  expect(result.stdout).not.toContain('1024.0 MiB');
});
