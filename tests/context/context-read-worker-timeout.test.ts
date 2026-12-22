import { describe, expect, it } from 'bun:test';
import type { ContextReadReply, ContextReadRequest } from '../../src/services/context/ContextReadProtocol.ts';
import { ContextReadPausedError, ContextReadTimeoutError, ContextReadWorkerClient } from '../../src/services/context/ContextReadWorkerClient.ts';

/**
 * A context-read thread stand-in. `silent` accepts a message and never
 * answers until the test calls answer(). `terminateSettles` false is a terminate() that never resolves,
 * the shape of a reader stuck inside SQLite (#5374).
 */
class ScriptedWorker {
  readonly messages: ContextReadRequest[] = [];
  terminateCalls = 0;
  private readonly messageListeners: Array<(reply: ContextReadReply) => void> = [];

  constructor(
    private readonly behavior: 'silent' | 'reply',
    private readonly terminateSettles: boolean,
  ) {}

  postMessage(message: ContextReadRequest): void {
    this.messages.push(message);
    if (this.behavior === 'reply') this.answer(message.id);
  }

  answer(id: number): void {
    const reply: ContextReadReply = { id, ok: true, result: ['replaced'] };
    for (const listener of this.messageListeners) listener(reply);
  }

  on(event: 'message', listener: (reply: ContextReadReply) => void): void;
  on(event: 'error', listener: (error: Error) => void): void;
  on(event: 'exit', listener: (code: number) => void): void;
  on(event: 'message' | 'error' | 'exit', listener: (...args: unknown[]) => void): void {
    if (event === 'message') this.messageListeners.push(listener as (reply: ContextReadReply) => void);
  }

  ref(): void {}
  unref(): void {}

  terminate(): Promise<number> {
    this.terminateCalls += 1;
    if (!this.terminateSettles) return new Promise(() => {});
    return Promise.resolve(0);
  }
}

function rejectionOf(promise: Promise<unknown>): Promise<Error> {
  return promise.then(
    () => { throw new Error('expected the read to reject'); },
    (error: Error) => error,
  );
}

describe('context reader deadlines', () => {
  it('rejects every caller when the reader never replies, then reads successfully on a replacement', async () => {
    const workers: ScriptedWorker[] = [];
    const reader = new ContextReadWorkerClient({
      requestTimeoutMs: 40,
      terminateTimeoutMs: 40,
      createWorker: () => {
        // The hung thread's terminate() never settles. The replacement must
        // still answer without waiting for that call.
        const worker = new ScriptedWorker(workers.length === 0 ? 'silent' : 'reply', workers.length > 0);
        workers.push(worker);
        return worker;
      },
    });

    const started = Date.now();
    const first = rejectionOf(reader.readKeys(['a']));
    const second = rejectionOf(reader.readKeys(['b']));
    const [firstError, secondError] = await Promise.all([first, second]);
    expect(firstError.message).toContain('Context reader timed out after 40ms');
    expect(firstError.message).toContain('(method=readKeys, queued=0ms');
    expect(secondError.message).toBe(firstError.message);
    expect(workers).toHaveLength(1);
    expect(workers[0].terminateCalls).toBe(1);
    expect(workers[0].messages.map(message => message.method)).toEqual(['readKeys', 'readKeys']);

    await expect(reader.readKeys(['c'])).resolves.toEqual(['replaced']);
    expect(workers).toHaveLength(2);
    expect(Date.now() - started).toBeLessThan(2_000);

    await reader.close();
    expect(workers[1].terminateCalls).toBe(1);
  });

  it('names the read that ran past the deadline and the time it waited behind an earlier read', async () => {
    const workers: ScriptedWorker[] = [];
    const reader = new ContextReadWorkerClient({
      requestTimeoutMs: 300,
      terminateTimeoutMs: 40,
      createWorker: () => {
        const worker = new ScriptedWorker('silent', true);
        workers.push(worker);
        return worker;
      },
    });

    const reported: ContextReadTimeoutError[] = [];
    reader.setTimeoutListener(error => reported.push(error));
    const earlier = reader.readKeys(['a']);
    const stuck = rejectionOf(reader.workState(['a']));
    await new Promise(resolve => setTimeout(resolve, 150));
    workers[0].answer(workers[0].messages[0].id);
    await expect(earlier).resolves.toEqual(['replaced']);

    const error = await stuck;
    expect(error).toBeInstanceOf(ContextReadTimeoutError);
    const timeout = error as ContextReadTimeoutError;
    expect(timeout.message).toContain('Context reader timed out after 300ms');
    expect(timeout.message).toContain('(method=workState,');
    expect(timeout.method).toBe('workState');
    expect(timeout.queuedMs).toBeGreaterThanOrEqual(100);
    expect(timeout.runningMs).toBeGreaterThanOrEqual(100);
    expect(timeout.queuedMs + timeout.runningMs).toBeGreaterThanOrEqual(290);
    expect(workers[0].terminateCalls).toBe(1);
    expect(reported).toEqual([timeout]);

    await reader.close();
  });

  it('pauses only the method whose timed-out reads still run, and resumes it when one finishes (#7399)', async () => {
    const finishThread: Array<() => void> = [];
    let opened = 0;
    const reader = new ContextReadWorkerClient({
      requestTimeoutMs: 40,
      terminateTimeoutMs: 10,
      createWorker: () => {
        opened += 1;
        const worker = new ScriptedWorker(opened <= 2 ? 'silent' : 'reply', true);
        // terminate() settles only when the thread's SQLite statement ends.
        if (opened <= 2) worker.terminate = () => new Promise(resolve => finishThread.push(() => resolve(0)));
        return worker;
      },
    });
    const search = () => reader.searchObservations('slow', {});

    expect(await rejectionOf(search())).toBeInstanceOf(ContextReadTimeoutError);
    expect(await rejectionOf(search())).toBeInstanceOf(ContextReadTimeoutError);
    // Past terminateTimeoutMs the client stops waiting, but both threads still run.
    await new Promise(resolve => setTimeout(resolve, 40));
    for (let attempt = 0; attempt < 5; attempt++) {
      expect(await rejectionOf(search())).toBeInstanceOf(ContextReadPausedError);
    }
    expect(opened).toBe(2);

    // Session context does not depend on the slow searches.
    await expect(reader.readKeys(['a'])).resolves.toEqual(['replaced']);
    expect(await rejectionOf(search())).toBeInstanceOf(ContextReadPausedError);
    expect(opened).toBe(3);

    finishThread[0]();
    await new Promise(resolve => setTimeout(resolve, 0));
    await expect(search()).resolves.toEqual(['replaced'] as never);
    expect(opened).toBe(3);
    await reader.close();
  });

  it('returns from close() when terminate() never settles', async () => {
    const workers: ScriptedWorker[] = [];
    const reader = new ContextReadWorkerClient({
      requestTimeoutMs: 5_000,
      terminateTimeoutMs: 80,
      createWorker: () => {
        const worker = new ScriptedWorker('silent', false);
        workers.push(worker);
        return worker;
      },
    });

    const rejection = rejectionOf(reader.readKeys(['a']));
    const started = Date.now();
    await reader.close();
    const elapsed = Date.now() - started;

    expect(elapsed).toBeGreaterThanOrEqual(50);
    expect(elapsed).toBeLessThan(2_000);
    expect(workers[0].terminateCalls).toBe(1);
    await expect(rejection).resolves.toMatchObject({ message: 'Context reader closed' });
  });

  it('returns from close() as soon as terminate() settles', async () => {
    const reader = new ContextReadWorkerClient({
      requestTimeoutMs: 5_000,
      terminateTimeoutMs: 5_000,
      createWorker: () => new ScriptedWorker('silent', true),
    });

    const rejection = rejectionOf(reader.readKeys(['a']));
    const started = Date.now();
    await reader.close();
    expect(Date.now() - started).toBeLessThan(1_000);
    await expect(rejection).resolves.toMatchObject({ message: 'Context reader closed' });
  });
});
