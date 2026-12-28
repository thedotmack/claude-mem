import { describe, expect, it } from 'bun:test';
import { CODEX_ISOLATION_UNATTESTED_CODE, CodexAppServerClient } from '../../src/services/worker/CodexAppServerClient.js';

describe('private observer hook isolation', () => {
  for (const method of ['hook/started', 'hook/completed']) {
    it(`rejects ${method} without retaining hook payload or dispatching later output`, () => {
      const client = new CodexAppServerClient() as unknown as FramingDriver;
      const child = {};
      const errors: (Error & {code?: string})[] = [];
      client.child = child;
      client.invalidate = async error => { errors.push(error); client.child = null; };
      const notification = {
        method, params: { threadId: 'private', run: { status: 'completed', command: 'sensitive-fixture' } },
      };
      client.onStdout(child, JSON.stringify(notification) + '\nnot-json\n');
      expect(errors).toHaveLength(1);
      expect(errors[0].code).toBe(CODEX_ISOLATION_UNATTESTED_CODE);
      expect(errors[0].message).not.toContain('sensitive-fixture');
    });
  }

  it('leaves skipped hooks and normal notifications alone', () => {
    const client = new CodexAppServerClient() as unknown as FramingDriver;
    const child = {};
    const errors: Error[] = [];
    client.child = child;
    client.invalidate = async error => { errors.push(error); client.child = null; };
    for (const method of ['hook/completed', 'thread/started']) {
      client.onStdout(child, JSON.stringify({ method, params: { run: { status: 'skipped' } } }) + '\n');
    }
    expect(errors).toEqual([]);
    expect(client.child).toBe(child);
  });
});

const MAX_LINE_BYTES = 8 * 1024 * 1024;

// Inject deterministic stdout chunk boundaries at the client's stream adapter.
// Process startup, RPC lifecycle and turn handling remain covered by the
// companion codex-app-server-client suite's real fake-child process.
interface FramingDriver {
  child: object | null;
  onStdout(child: object, chunk: string): void;
  handleMessage(message: unknown): void;
  invalidate(error: Error): Promise<void>;
}

function createDriver() {
  const client = new CodexAppServerClient() as unknown as FramingDriver;
  const child = {};
  const messages: unknown[] = [];
  const errors: Error[] = [];
  client.child = child;
  client.handleMessage = message => { messages.push(message); };
  client.invalidate = error => {
    errors.push(error);
    client.child = null;
    return Promise.resolve();
  };
  return { client, child, messages, errors, send: (chunk: string) => client.onStdout(child, chunk) };
}

function lineOfBytes(bytes: number): string {
  const prefix = '{"method":"test","params":"';
  const suffix = '"}';
  return prefix + 'x'.repeat(bytes - prefix.length - suffix.length) + suffix;
}

describe('Codex app-server stdout line framing', () => {
  it('accepts multiple individually bounded lines in a larger stdout chunk', () => {
    const driver = createDriver();
    const line = lineOfBytes(MAX_LINE_BYTES / 2 + 128);
    driver.send(`${line}\n${line}\n`);
    expect(driver.errors).toEqual([]);
    expect(driver.messages).toEqual([JSON.parse(line), JSON.parse(line)]);
  });

  it('limits a pending line independently of following complete messages', () => {
    const driver = createDriver();
    const line = lineOfBytes(MAX_LINE_BYTES - 16);
    driver.send(line.slice(0, -10));
    expect(driver.messages).toEqual([]);
    driver.send(`${line.slice(-10)}\n{"id":2,"result":"next message"}\n`);
    expect(driver.errors).toEqual([]);
    expect(driver.messages).toEqual([JSON.parse(line), { id: 2, result: 'next message' }]);
  });

  it('accepts exactly the line limit followed by its newline delimiter', () => {
    const driver = createDriver();
    const line = lineOfBytes(MAX_LINE_BYTES);
    driver.send(line);
    driver.send('\n');
    expect(driver.errors).toEqual([]);
    expect(driver.messages).toEqual([JSON.parse(line)]);
  });

  it('rejects an oversized completed line before dispatching it', () => {
    const driver = createDriver();
    driver.send(`${lineOfBytes(MAX_LINE_BYTES + 1)}\n`);
    expect(driver.messages).toEqual([]);
    expect(driver.errors).toHaveLength(1);
    expect(driver.errors[0].message).toContain('line exceeded safety limit');
  });

  it('rejects a growing unterminated line as soon as its bytes exceed the limit', () => {
    const driver = createDriver();
    driver.send('x'.repeat(MAX_LINE_BYTES));
    expect(driver.errors).toEqual([]);
    driver.send('x');
    expect(driver.messages).toEqual([]);
    expect(driver.errors).toHaveLength(1);
  });

  it('counts UTF-8 bytes rather than JavaScript characters for each line', () => {
    const driver = createDriver();
    const part = '中'.repeat(Math.floor(MAX_LINE_BYTES / 3));
    driver.send(part);
    expect(driver.errors).toEqual([]);
    driver.send('中');
    expect(driver.errors).toHaveLength(1);
    expect(driver.messages).toEqual([]);
  });

  it('preserves UTF-8, whitespace and ordering across fragmented LF/CRLF input', () => {
    const driver = createDriver();
    for (const chunk of ['\n \r\n{"id":1,"result":"', '中文😀', '"}\r', '\n{"id":2', ',"result":null}\n']) {
      driver.send(chunk);
    }
    expect(driver.errors).toEqual([]);
    expect(driver.messages).toEqual([{ id: 1, result: '中文😀' }, { id: 2, result: null }]);
  });

  it('stops dispatch after malformed JSON and ignores further output from that child', () => {
    const driver = createDriver();
    driver.send('{not json}\n{"id":2,"result":true}\n');
    driver.send('{"id":3,"result":true}\n');
    expect(driver.messages).toEqual([]);
    expect(driver.errors).toHaveLength(1);
    expect(driver.errors[0].message).toContain('malformed JSON');
  });

  it('ignores stale-child output without contaminating a live partial line', () => {
    const driver = createDriver();
    driver.send('{"id":1,');
    driver.client.onStdout({}, 'invalid\n');
    driver.send('"result":"current"}\n');
    expect(driver.errors).toEqual([]);
    expect(driver.messages).toEqual([{ id: 1, result: 'current' }]);
  });

  it('stops within a chunk when a dispatched message clears the current child', () => {
    const driver = createDriver();
    driver.client.handleMessage = message => {
      driver.messages.push(message);
      driver.client.child = null;
    };
    driver.send('{"id":1,"result":"stop"}\n{"id":2,"result":"stale"}\n{"id":');
    expect(driver.messages).toEqual([{ id: 1, result: 'stop' }]);
    expect(driver.errors).toEqual([]);

    const replacement = {};
    driver.client.child = replacement;
    driver.client.handleMessage = message => { driver.messages.push(message); };
    driver.client.onStdout(replacement, '{"id":3,"result":"replacement"}\n');
    expect(driver.messages).toEqual([{ id: 1, result: 'stop' }, { id: 3, result: 'replacement' }]);
    expect(driver.errors).toEqual([]);
  });
});

interface StdinFailureDriver {
  child: {
    killed: boolean;
    stdin: { writable: boolean; write: (chunk: string) => boolean };
    kill: (signal?: string) => boolean;
  } | null;
  pending: Map<number, {
    resolve: (value: unknown) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }>;
  activeTurn: {
    threadId: string;
    turnId: string | null;
    finalText: string | null;
    completedItems: number;
    agentMessages: number;
    terminalItems: number;
    tokenUsage: Record<string, unknown> | null;
    terminalTurn: Record<string, unknown> | null;
    protocolError: Error | null;
    completion: Promise<void>;
    complete: () => void;
  } | null;
  onStdout(child: object, chunk: string): void;
  request(method: string, params: unknown, timeoutMs: number, signal?: AbortSignal): Promise<unknown>;
}

describe('Codex app-server synchronous stdin write failures', () => {
  function createMockChild(options: { writable: boolean; writeError?: Error }) {
    let killed = false;
    const child = {
      get killed() { return killed; },
      stdin: {
        writable: options.writable,
        write: () => {
          if (options.writeError) throw options.writeError;
          return true;
        },
      },
      kill: () => {
        killed = true;
        return true;
      },
    };
    return child;
  }

  it('invalidates the child without throwing out of stdout when replying to a server request fails synchronously', async () => {
    const client = new CodexAppServerClient() as unknown as StdinFailureDriver;
    const writeError = Object.assign(new Error('write EPIPE'), { code: 'EPIPE' });
    const child = createMockChild({ writable: true, writeError });
    client.child = child;

    let completeTurn!: () => void;
    const completion = new Promise<void>(resolve => { completeTurn = resolve; });
    client.activeTurn = {
      threadId: 'thread-1',
      turnId: 'turn-1',
      finalText: null,
      completedItems: 0,
      agentMessages: 0,
      terminalItems: 0,
      tokenUsage: null,
      terminalTurn: null,
      protocolError: null,
      completion,
      complete: completeTurn,
    };

    const pendingError = new Promise<Error>(resolve => {
      const timer = setTimeout(() => {}, 60_000);
      timer.unref?.();
      client.pending.set(8, {
        resolve: () => resolve(new Error('unexpected resolve')),
        reject: error => resolve(error),
        timer,
      });
    });

    // Server request triggers writeMessage inside stdout.on('data'); a trailing response in the same chunk must be skipped.
    expect(() => {
      client.onStdout(
        child,
        '{"id":7,"method":"item/permissions/requestApproval"}\n{"id":8,"result":"stale"}\n',
      );
    }).not.toThrow();

    expect(client.child).toBeNull();
    expect(child.killed).toBe(true);
    expect(client.pending.size).toBe(0);
    await completion;
    expect(client.activeTurn.protocolError).toBe(writeError);
    expect(await pendingError).toBe(writeError);
  });

  it('invalidates the child without throwing out of stdout when stdin is unwritable during a server request', () => {
    const client = new CodexAppServerClient() as unknown as StdinFailureDriver;
    const child = createMockChild({ writable: false });
    client.child = child;

    expect(() => {
      client.onStdout(child, '{"id":"srv-1","method":"mcpServer/elicitation/request"}\n');
    }).not.toThrow();

    expect(client.child).toBeNull();
    expect(child.killed).toBe(true);
  });

  it('invalidates the cached child when request() hits a synchronous write throw or an unwritable stdin', async () => {
    const clientA = new CodexAppServerClient() as unknown as StdinFailureDriver;
    const writeError = Object.assign(new Error('write EPIPE'), { code: 'EPIPE' });
    const childA = createMockChild({ writable: true, writeError });
    clientA.child = childA;

    await expect(clientA.request('turn/start', {}, 5000)).rejects.toBe(writeError);
    expect(clientA.pending.size).toBe(0);
    expect(clientA.child).toBeNull();
    expect(childA.killed).toBe(true);

    const clientB = new CodexAppServerClient() as unknown as StdinFailureDriver;
    const childB = createMockChild({ writable: false });
    clientB.child = childB;

    await expect(clientB.request('turn/start', {}, 5000)).rejects.toThrow('Codex app-server is not running');
    expect(clientB.child).toBeNull();
    expect(childB.killed).toBe(true);
  });
});
