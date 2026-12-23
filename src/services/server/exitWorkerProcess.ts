export interface ExitWorkerProcessDeps {
  platform: NodeJS.Platform;
  pid: number;
  kill: (pid: number, signal: string) => unknown;
  exit: (code?: number) => unknown;
}

const defaultDeps = (): ExitWorkerProcessDeps => ({
  platform: process.platform,
  pid: process.pid,
  kill: process.kill.bind(process),
  exit: process.exit.bind(process),
});

// Final exit of the worker daemon. On Windows with Bun, process.exit() does not end the process while a reader
// thread is still inside a SQLite statement (#7404), so SIGKILL ourselves instead (exit code is 1 there).
// SIGKILL skips exit handlers: log lines and PID-file cleanup must be done before calling this.
export function exitWorkerProcess(code = 0, deps: ExitWorkerProcessDeps = defaultDeps()): void {
  if (deps.platform === 'win32') {
    try {
      deps.kill(deps.pid, 'SIGKILL');
      return;
    } catch {
      // fall through to a normal exit
    }
  }
  deps.exit(code);
}

// Runs the last step(s) of a shutdown, then the final exit. The shutdown sequence leaves only unreferenced work behind,
// so Bun would start a natural exit mid-sequence, which hangs on Windows with a reader thread stuck in SQLite (#7404)
// and never reaches exitWorkerProcess. On Windows a referenced timer keeps the loop alive until the final exit.
export async function runThenExitWorkerProcess(
  action: () => unknown | Promise<unknown>,
  code = 0,
  deps: ExitWorkerProcessDeps = defaultDeps(),
): Promise<void> {
  const keepAlive = deps.platform === 'win32' ? setInterval(() => {}, 60_000) : undefined;
  try {
    await action();
  } catch {
    // the caller's action logs its own failures; the process ends regardless
  }
  if (keepAlive) clearInterval(keepAlive);
  exitWorkerProcess(code, deps);
}
