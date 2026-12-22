import { describe, it, expect, mock, spyOn } from 'bun:test';
import { EventEmitter } from 'events';
import { exitWorkerProcess, runThenExitWorkerProcess } from '../../../src/services/server/exitWorkerProcess.js';
import { flushResponseThen } from '../../../src/services/server/flushResponseThen.js';

function makeDeps(platform: NodeJS.Platform, killThrows = false) {
  const kill = mock((_pid: number, _signal?: string | number) => {
    if (killThrows) throw new Error('EPERM');
    return true;
  });
  const exit = mock((_code?: number) => undefined as never);
  return { deps: { platform, pid: 4242, kill, exit }, kill, exit };
}

describe('exitWorkerProcess', () => {
  it('on win32 SIGKILLs its own pid and does not call exit', () => {
    const { deps, kill, exit } = makeDeps('win32');
    exitWorkerProcess(0, deps);
    expect(kill).toHaveBeenCalledWith(4242, 'SIGKILL');
    expect(exit).not.toHaveBeenCalled();
  });

  it('on win32 falls back to exit(code) when kill throws', () => {
    const { deps, kill, exit } = makeDeps('win32', true);
    exitWorkerProcess(3, deps);
    expect(kill).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(3);
  });

  for (const platform of ['linux', 'darwin'] as const) {
    it(`on ${platform} calls exit(code) and never kill`, () => {
      const { deps, kill, exit } = makeDeps(platform);
      exitWorkerProcess(0, deps);
      expect(exit).toHaveBeenCalledWith(0);
      expect(kill).not.toHaveBeenCalled();
    });
  }
});

describe('runThenExitWorkerProcess', () => {
  it('runs the action, then exits through exitWorkerProcess', async () => {
    const order: string[] = [];
    const { deps, kill } = makeDeps('win32');
    kill.mockImplementation(() => { order.push('kill'); return true; });
    await runThenExitWorkerProcess(async () => { order.push('action'); }, 0, deps);
    expect(order).toEqual(['action', 'kill']);
  });

  it('still exits when the action throws', async () => {
    const { deps, exit } = makeDeps('linux');
    await runThenExitWorkerProcess(() => { throw new Error('boom'); }, 5, deps);
    expect(exit).toHaveBeenCalledWith(5);
  });

  it('on win32 holds a referenced keep-alive timer while the action runs, and clears it before exiting', async () => {
    const setSpy = spyOn(globalThis, 'setInterval');
    const clearSpy = spyOn(globalThis, 'clearInterval');
    try {
      const { deps } = makeDeps('win32');
      await runThenExitWorkerProcess(async () => {
        expect(setSpy).toHaveBeenCalledTimes(1);
        expect(clearSpy).not.toHaveBeenCalled();
      }, 0, deps);
      expect(clearSpy).toHaveBeenCalledTimes(1);
    } finally {
      setSpy.mockRestore();
      clearSpy.mockRestore();
    }
  });

  it('on linux holds no keep-alive timer', async () => {
    const setSpy = spyOn(globalThis, 'setInterval');
    try {
      const { deps } = makeDeps('linux');
      await runThenExitWorkerProcess(async () => {}, 0, deps);
      expect(setSpy).not.toHaveBeenCalled();
    } finally {
      setSpy.mockRestore();
    }
  });

  it('reaches the final exit when the shutdown sequence leaves only unreferenced work (win32)', () => {
    // The test runner keeps the loop alive: run it in a child. Without the keep-alive, Bun drains and exits
    // naturally (which hangs on Windows with a stuck reader thread) before the final exit is reached.
    const helper = new URL('../../../src/services/server/exitWorkerProcess.ts', import.meta.url).href;
    const shutdown = new URL('../../../src/services/worker-shutdown.ts', import.meta.url).href;
    const child = Bun.spawnSync([process.execPath, '-e', `
      import { runThenExitWorkerProcess } from ${JSON.stringify(helper)};
      import { runShutdownSequence } from ${JSON.stringify(shutdown)};
      const noop = () => {};
      void runThenExitWorkerProcess(() => runShutdownSequence({
        reason: 'stop', isShuttingDown: () => false, markShuttingDown: noop,
        beforeGracefulShutdown: noop, gracefulDeadlineMs: 1000,
        performGracefulShutdown: () => new Promise(resolve => {
          setTimeout(() => { console.log('drained'); resolve(); }, 50).unref();
        }),
        forceStopCommandsStillRunning: noop, stopEveryRegisteredChildProcess: noop,
      }), 0, {
        platform: 'win32', pid: process.pid,
        kill: () => { console.log('final-exit'); process.exit(0); },
        exit: () => { console.log('plain-exit'); process.exit(0); },
      });
    `]);
    expect(child.stdout.toString()).toContain('drained\nfinal-exit');
  });
});

describe('flushResponseThen', () => {
  it('runs the action before the process ends, after the response finished', async () => {
    const order: string[] = [];
    // Real exit path with both process ends stubbed: win32 kills itself, elsewhere exit(0).
    const kill = spyOn(process, 'kill').mockImplementation((() => { order.push('end'); return true; }) as never);
    const exit = spyOn(process, 'exit').mockImplementation((() => { order.push('end'); }) as never);
    try {
      const res = Object.assign(new EventEmitter(), {
        json: (_payload: unknown) => { order.push('json'); res.emit('finish'); },
      });
      flushResponseThen(res as never, { ok: true }, async () => { order.push('action'); });
      await new Promise((r) => setTimeout(r, 10));
      expect(order).toEqual(['json', 'action', 'end']);
    } finally {
      kill.mockRestore();
      exit.mockRestore();
    }
  });
});
