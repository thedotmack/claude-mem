import { describe, it, expect } from 'bun:test';
import { fileURLToPath } from 'node:url';

// On Windows with Bun 1.3.10 a process whose worker thread is inside a running SQLite statement does not end on
// process.exit(0) (#7404). exitWorkerProcess ends it by SIGKILLing itself. Windows only: the hang does not reproduce
// elsewhere.
const fixture = fileURLToPath(new URL('../../fixtures/stuck-sqlite-thread-exit.ts', import.meta.url));

/** The fixture prints this once its thread is inside SQLite, right before it exits; a crash prints something else. */
const REACHED_EXIT = 'exiting with a thread inside SQLite\n';

async function runFixture(mode: string, waitMs: number): Promise<{ ended: boolean; output: string }> {
  const proc = Bun.spawn([process.execPath, fixture, mode], { stdout: 'pipe', stderr: 'pipe' });
  const output = Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  let ended = false;
  try {
    ended = await Promise.race([
      proc.exited.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), waitMs)),
    ]);
  } finally {
    // Never leave the stuck child behind, even when an assertion fails. The fixture starts no child processes.
    if (!ended) proc.kill('SIGKILL');
  }
  return { ended, output: (await output).join('') };
}

describe.skipIf(process.platform !== 'win32')('worker exit with a reader thread inside SQLite (Windows)', () => {
  it('exitWorkerProcess ends the process within 5 s', async () => {
    const { ended, output } = await runFixture('exit-worker-process', 5000);
    expect(output).toBe(REACHED_EXIT);
    expect(ended).toBe(true);
  }, 15000);

  // Reports rather than fails: a Bun release that fixes the hang must not turn the Windows job red. It is the signal
  // that exitWorkerProcess can go back to process.exit.
  it('plain process.exit(0) with the same stuck thread (expected to hang on affected Bun versions)', async () => {
    const { ended, output } = await runFixture('process-exit', 3000);
    expect(output).toBe(REACHED_EXIT);
    if (ended) console.warn(`Bun ${Bun.version}: process.exit(0) no longer hangs with a thread inside SQLite (#7404)`);
  }, 15000);
});
