import { describe, it, expect } from 'bun:test';
import { fileURLToPath } from 'node:url';

// On Windows with Bun 1.3.10 a process whose worker thread is inside a running SQLite statement does not end on
// process.exit(0) (#7404). exitWorkerProcess ends it by SIGKILLing itself. Windows only: the hang does not reproduce
// elsewhere.
const fixture = fileURLToPath(new URL('../../fixtures/stuck-sqlite-thread-exit.ts', import.meta.url));

async function runFixture(mode: string, waitMs: number): Promise<{ ended: boolean }> {
  const proc = Bun.spawn([process.execPath, fixture, mode], { stdout: 'ignore', stderr: 'ignore' });
  let ended = false;
  try {
    ended = await Promise.race([
      proc.exited.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), waitMs)),
    ]);
    return { ended };
  } finally {
    // Never leave the stuck child behind, even when an assertion fails. The fixture starts no child processes.
    if (!ended) proc.kill();
  }
}

describe.skipIf(process.platform !== 'win32')('worker exit with a reader thread inside SQLite (Windows)', () => {
  it('exitWorkerProcess ends the process within 5 s', async () => {
    expect((await runFixture('exit-worker-process', 5000)).ended).toBe(true);
  }, 15000);

  // Reports rather than fails: a Bun release that fixes the hang must not turn the Windows job red. It is the signal
  // that exitWorkerProcess can go back to process.exit.
  it('plain process.exit(0) with the same stuck thread (expected to hang on affected Bun versions)', async () => {
    const { ended } = await runFixture('process-exit', 3000);
    if (ended) console.warn(`Bun ${Bun.version}: process.exit(0) no longer hangs with a thread inside SQLite (#7404)`);
    expect(typeof ended).toBe('boolean');
  }, 15000);
});
