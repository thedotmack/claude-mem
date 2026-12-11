import { describe, it, expect, beforeEach, afterAll, mock } from 'bun:test';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import fs, { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Capture real exports before mock.module mutates the live namespace, then
// re-register the snapshots in afterAll so these mocks do not leak into later
// test files (bun's mock.module is process-global; mock.restore() does NOT undo it).
import * as realSettingsDefaultsManager from '../../../src/shared/SettingsDefaultsManager.js';
import * as realPaths from '../../../src/shared/paths.js';
import * as realLogger from '../../../src/utils/logger.js';
import * as realSupervisor from '../../../src/supervisor/index.ts';
import * as realEnvSanitizer from '../../../src/supervisor/env-sanitizer.js';
import * as realKillProcessTree from '../../../src/shared/kill-process-tree.js';
import * as realPortReclaim from '../../../src/shared/port-reclaim.js';
import * as realSdkClientStdio from '@modelcontextprotocol/sdk/client/stdio.js';
import * as realSdkClientIndex from '@modelcontextprotocol/sdk/client/index.js';
const realSettingsSnapshot = { ...realSettingsDefaultsManager };
const realPathsSnapshot = { ...realPaths };
const realLoggerSnapshot = { ...realLogger };
const realSupervisorSnapshot = { ...realSupervisor };
const realEnvSanitizerSnapshot = { ...realEnvSanitizer };
const realKillProcessTreeSnapshot = { ...realKillProcessTree };
const realPortReclaimSnapshot = { ...realPortReclaim };
const realSdkClientStdioSnapshot = { ...realSdkClientStdio };
const realSdkClientIndexSnapshot = { ...realSdkClientIndex };
const realChildProcess = require('node:child_process');
const realProcessPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
const originalPrewarmTimeout = process.env.CLAUDE_MEM_CHROMA_PREWARM_TIMEOUT_MS;
const originalUvCacheDir = process.env.UV_CACHE_DIR;
const tempRoots: string[] = [];
let mockedChromaDir = '';
let mockedCombinedCertPath = '';
let mockedSettings: Record<string, string> = {};

function resetMockedChromaPaths(): void {
  const root = mkdtempSync(path.join(os.tmpdir(), 'claude-mem-chroma-manager-'));
  tempRoots.push(root);
  mockedChromaDir = path.join(root, 'chroma');
  mockedCombinedCertPath = path.join(root, 'combined-certs.pem');
}

resetMockedChromaPaths();

// Singleton enforcement regression coverage for issue #2313.
//
// Hypothesis under test: prior to the fix, ChromaMcpManager could leak its
// chroma-mcp subprocess tree on every reconnect / transport error, accumulating
// 20+ instances per session on Linux because the MCP SDK's transport.close()
// only signals the direct child (uvx). The fix routes every "abandon current
// transport" path through disposeCurrentSubprocess(), which tree-kills via
// killProcessTree() before nulling the handles.

let transportCount = 0;
const transportInstances: Array<FakeTransport> = [];

let nextFakePid = 100_000;
let prewarmKillEmitsClose = true;
let transportCloseEmitsOnclose = false;
let transportKillEmitsOnclose = false;
let rejectPendingConnectOnTransportClose = false;
let pendingConnectReject: ((error: Error) => void) | null = null;

class FakeChildProcess extends EventEmitter {
  pid: number;
  stdout = new PassThrough();
  stderr = new PassThrough();
  killed = false;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;

  constructor() {
    super();
    this.pid = nextFakePid++;
  }

  finish(code: number | null, signal: NodeJS.Signals | null = null): void {
    this.exitCode = code;
    this.signalCode = signal;
    this.stdout.end();
    this.stderr.end();
    this.emit('exit', code, signal);
    this.emit('close', code, signal);
  }

  kill(signal?: NodeJS.Signals | number): boolean {
    this.killed = true;
    if (prewarmKillEmitsClose) {
      this.finish(null, typeof signal === 'string' ? signal : null);
    }
    return true;
  }
}

class FakeTransport {
  onclose: (() => void) | null = null;
  closed = false;
  // Mimic StdioClientTransport's internal `_process` field that the manager
  // pokes into via `(this.transport as unknown as { _process })._process`.
  _process: FakeChildProcess;

  constructor(readonly opts: { command: string; args: string[] }) {
    transportCount += 1;
    this._process = new FakeChildProcess();
    transportInstances.push(this);
  }

  get stderr(): PassThrough {
    return this._process.stderr;
  }

  async close(): Promise<void> {
    this.closed = true;
    if (transportCloseEmitsOnclose) {
      this.onclose?.();
    }
    if (rejectPendingConnectOnTransportClose && pendingConnectReject) {
      const reject = pendingConnectReject;
      pendingConnectReject = null;
      queueMicrotask(() => reject(new Error('Connection closed')));
    }
  }
}

mock.module('@modelcontextprotocol/sdk/client/stdio.js', () => ({
  StdioClientTransport: FakeTransport,
}));

let connectImpl: (transport: FakeTransport) => Promise<void> = async () => {};
let callToolImpl: (
  request?: { name: string; arguments?: Record<string, unknown> },
  options?: { timeout?: number }
) => Promise<unknown> = async () => ({
  content: [{ type: 'text', text: '{}' }],
});

class FakeClient {
  closed = false;
  private pendingCallRejects = new Set<(error: Error) => void>();
  async connect(transport: FakeTransport): Promise<void> {
    // Like the SDK's Protocol.connect(): chain the existing close handler and
    // reject every in-flight request when the transport closes.
    const previousOnclose = transport.onclose;
    transport.onclose = () => {
      previousOnclose?.();
      const error = new McpError(ErrorCode.ConnectionClosed, 'Connection closed');
      for (const reject of this.pendingCallRejects) reject(error);
      this.pendingCallRejects.clear();
    };
    await connectImpl(transport);
  }
  async callTool(
    request?: { name: string; arguments?: Record<string, unknown> },
    _resultSchema?: unknown,
    options?: { timeout?: number }
  ): Promise<unknown> {
    return await new Promise((resolve, reject) => {
      this.pendingCallRejects.add(reject);
      callToolImpl(request, options)
        .then(resolve, reject)
        .finally(() => this.pendingCallRejects.delete(reject));
    });
  }
  async close(): Promise<void> {
    this.closed = true;
  }
}

mock.module('@modelcontextprotocol/sdk/client/index.js', () => ({
  Client: FakeClient,
}));

mock.module('../../../src/shared/SettingsDefaultsManager.js', () => ({
  SettingsDefaultsManager: {
    get: () => '',
    getInt: () => 0,
    loadFromFile: () => ({
      CLAUDE_MEM_CHROMA_MAX_PENDING_MUTATIONS: '5000',
      CLAUDE_MEM_CHROMA_MUTATION_TIMEOUT_MS: '600000',
      ...mockedSettings,
    }),
  },
}));

mock.module('../../../src/shared/paths.js', () => ({
  USER_SETTINGS_PATH: '/tmp/fake-settings.json',
  paths: {
    chroma: () => mockedChromaDir,
    combinedCerts: () => mockedCombinedCertPath,
  },
}));

const logEntries: Array<{
  level: 'info' | 'debug' | 'warn' | 'error' | 'failure';
  area: string;
  message: string;
  meta?: Record<string, unknown>;
  error?: unknown;
}> = [];

mock.module('../../../src/utils/logger.js', () => ({
  logger: {
    info: (area: string, message: string, meta?: Record<string, unknown>, error?: unknown) => {
      logEntries.push({ level: 'info', area, message, meta, error });
    },
    debug: (area: string, message: string, meta?: Record<string, unknown>, error?: unknown) => {
      logEntries.push({ level: 'debug', area, message, meta, error });
    },
    warn: (area: string, message: string, meta?: Record<string, unknown>, error?: unknown) => {
      logEntries.push({ level: 'warn', area, message, meta, error });
    },
    error: (area: string, message: string, meta?: Record<string, unknown>, error?: unknown) => {
      logEntries.push({ level: 'error', area, message, meta, error });
    },
    failure: (area: string, message: string, meta?: Record<string, unknown>, error?: unknown) => {
      logEntries.push({ level: 'failure', area, message, meta, error });
    },
  },
}));

// Track tree-kill invocations and the transport whose subprocess was killed.
const killTreeCalls: number[] = [];
const deadPids = new Set<number>();
let execSyncCalls = 0;
const prewarmSpawnCalls: Array<{
  command: string;
  args: string[];
  child: FakeChildProcess;
  env?: Record<string, string>;
}> = [];
let prewarmSpawnBehavior: 'success' | 'timeout' | 'failure' | 'pending' = 'success';
let prewarmStdout = '';
let prewarmStderr = '';
let releasePendingPrewarm: (() => void) | null = null;

mock.module('../../../src/supervisor/index.ts', () => ({
  getSupervisor: () => ({
    assertCanSpawn: () => {},
    registerProcess: () => {},
    unregisterProcess: () => {},
  }),
}));

mock.module('../../../src/supervisor/env-sanitizer.js', () => ({
  sanitizeEnv: (env: NodeJS.ProcessEnv) => env,
}));

// killProcessTree now lives in a shared module so every teardown path uses one
// implementation. Route it through a swappable override: by default the real
// implementation runs (observed through the child_process mock below), and an
// individual test can substitute a stub it can hold open.
let killProcessTreeOverride: ((pid: number) => Promise<void>) | null = null;
/** Every killProcessTree call, so wiring of the identity token is assertable. */
const killProcessTreeCalls: Array<{ pid: number; options?: { expectedStartToken?: string | null } }> = [];

// #4608: the orphan sweep shells out to the real process table (ps / /proc /
// CIM). Stub it exactly like kill-process-tree above — record the resolved
// data dir so the wiring test can assert the sweep ran under the writer lock.
const orphanSweepCalls: Array<{ dataDir: string | null }> = [];
type OrphanSweepTestDeps = { dataDir?: () => string | null; stillOwnsStore?: () => boolean };
/** A test can hold a sweep open (a slow process-table read) and release it by hand. */
let orphanSweepOverride: ((deps: OrphanSweepTestDeps) => Promise<{ killedPids: number[] }>) | null = null;
mock.module('../../../src/shared/port-reclaim.js', () => ({
  ...realPortReclaimSnapshot,
  reclaimOrphanChromaDataDirWriters: async (deps?: OrphanSweepTestDeps) => {
    orphanSweepCalls.push({ dataDir: deps?.dataDir?.() ?? null });
    if (orphanSweepOverride) return orphanSweepOverride(deps ?? {});
    return { killedPids: [] };
  },
}));
mock.module('../../../src/shared/kill-process-tree.js', () => ({
  ...realKillProcessTreeSnapshot,
  killProcessTree: (pid: number, options?: { expectedStartToken?: string | null }) =>
    ((): Promise<void> => {
      killProcessTreeCalls.push({ pid, options });
      return (killProcessTreeOverride ?? killProcessTreeUnderChildProcessMock.killProcessTree)(pid, options);
    })(),
  collectDescendantIdentities: (rootPid: number) =>
    killProcessTreeUnderChildProcessMock.collectDescendantIdentities(rootPid),
  collectDescendantPids: (rootPid: number) =>
    killProcessTreeUnderChildProcessMock.collectDescendantPids(rootPid),
}));

// Replace child_process.execFile so the static killProcessTree implementation
// can be observed without actually shelling out. We feed pgrep an empty stdout
// (no descendants) so the only signal target is the root pid.
mock.module('child_process', () => {
  const original = require('node:child_process');
  return {
    ...original,
    spawn: (command: string, args: string[], opts?: { env?: Record<string, string> }) => {
      const child = new FakeChildProcess();
      prewarmSpawnCalls.push({ command, args, child, env: opts?.env });
      queueMicrotask(() => {
        if (prewarmStdout) child.stdout.write(prewarmStdout);
        if (prewarmStderr) child.stderr.write(prewarmStderr);
        if (prewarmSpawnBehavior === 'success') {
          child.finish(0);
        } else if (prewarmSpawnBehavior === 'failure') {
          child.finish(1);
        } else if (prewarmSpawnBehavior === 'pending') {
          releasePendingPrewarm = () => child.finish(0);
        }
      });
      return child;
    },
    execFile: (
      cmd: string,
      args: string[],
      _opts: unknown,
      cb: (err: Error | null, stdout: { stdout: string; stderr: string }) => void
    ) => {
      // Bun's promisify path will call this as if it were a Node-style callback.
      if (cmd === 'pgrep') {
        cb(null, { stdout: '', stderr: '' } as any);
      } else {
        cb(null, { stdout: '', stderr: '' } as any);
      }
    },
    execSync: () => {
      execSyncCalls += 1;
      return '';
    },
  };
});

// realKillProcessTreeSnapshot was imported before the child_process mock
// existed, and kill-process-tree promisifies execFile at module load, so that
// copy still shells out to the real ps for every descendant walk. Load a second
// instance now, bound to the mocked execFile above, as the real implementation
// the kill-process-tree mock delegates to.
const killProcessTreeUnderChildProcessMock: typeof realKillProcessTree = await import(
  // @ts-ignore -- the query string only forces a fresh module instance
  '../../../src/shared/kill-process-tree.ts?bound-to-child-process-mock'
);

// Stub process.kill so the tree-kill path can record targets without crashing
// the test runner if the synthetic PID happens to collide with a real one.
const realProcessKill = process.kill.bind(process);
const stubbedProcessKill = ((pid: number, signal?: string | number) => {
  if (signal === 0 && deadPids.has(pid)) {
    const error = new Error('ESRCH') as NodeJS.ErrnoException;
    error.code = 'ESRCH';
    throw error;
  }
  if (signal === 0) {
    return true;
  }
  killTreeCalls.push(pid);
  // A delivered SIGTERM/SIGKILL takes the fake out of the process table, so a
  // later liveness probe (signal 0) reports ESRCH like a real reaped child —
  // which lets killProcessTree's graceful settle end as soon as the tree is gone.
  deadPids.add(pid);
  if (transportKillEmitsOnclose) {
    const transport = transportInstances.find(instance => instance._process.pid === pid);
    if (transport && transport._process.exitCode === null && transport._process.signalCode === null) {
      transport._process.finish(null, typeof signal === 'string' ? signal : null);
      transport.onclose?.();
    }
  }
  return true;
}) as typeof process.kill;
process.kill = stubbedProcessKill;

import { ChromaMcpManager } from '../../../src/services/sync/ChromaMcpManager.js';
import { ChromaDeleteOutcomeUnknownError, ChromaUnavailableError } from '../../../src/services/worker/search/errors.js';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import {
  getDependencyStatus,
  resetDependencyStatusesForTesting,
} from '../../../src/shared/dependency-health.js';

afterAll(() => {
  ChromaMcpManager.setUvxAvailabilityProbeForTesting(null);
  ChromaMcpManager.setTasksetAvailabilityProbeForTesting(null);
  ChromaMcpManager.setAllowedCpusProbeForTesting(null);
  ChromaMcpManager.setChildExitWaitTimeoutsForTesting(null);
  process.kill = realProcessKill;
  if (originalPrewarmTimeout === undefined) {
    delete process.env.CLAUDE_MEM_CHROMA_PREWARM_TIMEOUT_MS;
  } else {
    process.env.CLAUDE_MEM_CHROMA_PREWARM_TIMEOUT_MS = originalPrewarmTimeout;
  }
  if (originalUvCacheDir === undefined) {
    delete process.env.UV_CACHE_DIR;
  } else {
    process.env.UV_CACHE_DIR = originalUvCacheDir;
  }
  if (realProcessPlatform) {
    Object.defineProperty(process, 'platform', realProcessPlatform);
  }
  mock.module('../../../src/shared/SettingsDefaultsManager.js', () => realSettingsSnapshot);
  mock.module('../../../src/shared/paths.js', () => realPathsSnapshot);
  mock.module('../../../src/utils/logger.js', () => realLoggerSnapshot);
  mock.module('../../../src/supervisor/index.ts', () => realSupervisorSnapshot);
  mock.module('../../../src/supervisor/env-sanitizer.js', () => realEnvSanitizerSnapshot);
  mock.module('../../../src/shared/kill-process-tree.js', () => realKillProcessTreeSnapshot);
  mock.module('../../../src/shared/port-reclaim.js', () => realPortReclaimSnapshot);
  mock.module('child_process', () => realChildProcess);
  // The MCP SDK mocks must be re-registered too: leaking FakeClient (no
  // listTools, canned callTool) breaks tests/server/mcp/recall-mcp-server.test.ts
  // whenever the readdir-dependent file order runs it after this file.
  mock.module('@modelcontextprotocol/sdk/client/stdio.js', () => realSdkClientStdioSnapshot);
  mock.module('@modelcontextprotocol/sdk/client/index.js', () => realSdkClientIndexSnapshot);
  for (const root of tempRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function resetState(): void {
  transportCount = 0;
  transportInstances.length = 0;
  prewarmSpawnCalls.length = 0;
  killProcessTreeCalls.length = 0;
  orphanSweepCalls.length = 0;
  orphanSweepOverride = null;
  killTreeCalls.length = 0;
  deadPids.clear();
  logEntries.length = 0;
  execSyncCalls = 0;
  nextFakePid = 100_000;
  prewarmSpawnBehavior = 'success';
  prewarmStdout = '';
  prewarmStderr = '';
  releasePendingPrewarm = null;
  prewarmKillEmitsClose = true;
  transportCloseEmitsOnclose = false;
  transportKillEmitsOnclose = false;
  rejectPendingConnectOnTransportClose = false;
  pendingConnectReject = null;
  connectImpl = async () => {};
  callToolImpl = async () => ({ content: [{ type: 'text', text: '{}' }] });
  mockedSettings = {};
  resetMockedChromaPaths();
  // Point uv's build-scratch sweep at a private, empty cache dir so a failed
  // prewarm never sweeps the real machine's ~/.cache/uv during tests (#4108).
  process.env.UV_CACHE_DIR = path.join(path.dirname(mockedChromaDir), 'uv-cache');
  ChromaMcpManager.setUvxAvailabilityProbeForTesting(() => true);
  // The fake chroma-mcp children never exit on close() (nor a prewarm killed
  // with prewarmKillEmitsClose=false), so teardown always runs out the wait
  // and takes the escalation path; a short bound keeps that path without the 1s.
  ChromaMcpManager.setChildExitWaitTimeoutsForTesting(10);
  resetDependencyStatusesForTesting();
  if (originalPrewarmTimeout === undefined) {
    delete process.env.CLAUDE_MEM_CHROMA_PREWARM_TIMEOUT_MS;
  } else {
    process.env.CLAUDE_MEM_CHROMA_PREWARM_TIMEOUT_MS = originalPrewarmTimeout;
  }
  if (realProcessPlatform) {
    Object.defineProperty(process, 'platform', realProcessPlatform);
  }
}

async function waitForCondition(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (predicate()) {
      return;
    }
    await Promise.resolve();
  }
  throw new Error('Timed out waiting for test condition');
}

function chromaWriterLockPath(): string {
  return path.join(mockedChromaDir, '.claude-mem-chroma-writer.lock');
}

function writeChromaWriterLock(pid: number, ownerId: string): void {
  mkdirSync(mockedChromaDir, { recursive: true });
  writeFileSync(chromaWriterLockPath(), JSON.stringify({
    pid,
    ownerId,
    dataDir: mockedChromaDir,
    acquiredAt: new Date().toISOString(),
    startToken: null,
  }, null, 2));
}

function chromaStoreRecordPath(): string {
  return path.join(mockedChromaDir, '.claude-mem-chroma-store.json');
}

function writeChromaStoreRecord(partial: Record<string, unknown>): void {
  mkdirSync(mockedChromaDir, { recursive: true });
  writeFileSync(chromaStoreRecordPath(), JSON.stringify({
    writerEpoch: 1,
    chromaMcpVersion: '0.2.6',
    depOverrides: ['onnxruntime>=1.20', 'protobuf<7'],
    clientType: 'persistent',
    claudeMemVersion: '0.0.0-dev',
    updatedAt: new Date().toISOString(),
    ...partial,
  }, null, 2));
}

describe('ChromaMcpManager singleton enforcement (#2313)', () => {
  beforeEach(async () => {
    await ChromaMcpManager.reset();
    resetState();
  });

  it('decodes the pinned chroma-mcp collection-list reply across all plain-text blocks', async () => {
    const mgr = ChromaMcpManager.getInstance();
    callToolImpl = async () => ({
      content: [{ type: 'text', text: 'cm__first' }, { type: 'text', text: 'cm__second' }],
    });
    expect(await mgr.callTool('chroma_list_collections', {})).toEqual(['cm__first', 'cm__second']);
    callToolImpl = async () => ({ content: [{ type: 'text', text: '["cm__first","cm__second"]' }] });
    expect(await mgr.callTool('chroma_list_collections', {})).toEqual(['cm__first', 'cm__second']);
  });

  it('decodes the empty-database sentinel to no collections', async () => {
    const mgr = ChromaMcpManager.getInstance();
    callToolImpl = async request => (request?.name === 'chroma_list_collections'
      ? { content: [{ type: 'text', text: '__NO_COLLECTIONS_FOUND__' }] }
      : { content: [{ type: 'text', text: '{}' }] });
    expect(await mgr.callTool('chroma_list_collections', {})).toEqual([]);
    expect(await mgr.probeSemanticSearch()).toMatchObject({ ok: true, collections: 0 });
  });

  it('serializes concurrent ensureConnected() calls into one spawn', async () => {
    const mgr = ChromaMcpManager.getInstance();

    // Five parallel callers race ensureConnected via callTool — only one
    // chroma-mcp subprocess (one transport) should be spawned.
    await Promise.all(
      Array.from({ length: 5 }, () =>
        mgr.callTool('chroma_list_collections', { limit: 1 })
      )
    );

    expect(transportCount).toBe(1);
    expect(prewarmSpawnCalls.length).toBe(1);
  });

  it('starts the MCP transport from the home directory (#1297)', async () => {
    const mgr = ChromaMcpManager.getInstance();
    await mgr.callTool('chroma_list_collections', { limit: 1 });

    expect((transportInstances[0].opts as any).cwd).toBe(os.homedir());
  });

  it('onclose cleanup carries the spawn-time identity token, not self-capture', async () => {
    // onclose fires BECAUSE the child died, so killProcessTree's self-capture
    // would read whatever now owns that PID and validate the replacement
    // against itself. The token must therefore be captured while the child was
    // alive and passed down. Asserting the wiring, because a real PID-reuse
    // race cannot be driven here.
    const mgr = ChromaMcpManager.getInstance();
    await mgr.callTool('chroma_list_collections', { limit: 1 });

    const closedPid = transportInstances[0]!._process.pid;
    killProcessTreeCalls.length = 0;

    transportInstances[0]!.onclose?.();
    // Poll the observable side effect rather than awaiting an internal promise
    // — that kept a test-only method off ChromaMcpManager's public surface.
    // If the cleanup never runs, this times out and the test fails, which is
    // the same assertion.
    await waitForCondition(() => killProcessTreeCalls.some(call => call.pid === closedPid));

    const cleanupCall = killProcessTreeCalls.find(call => call.pid === closedPid);
    expect(cleanupCall).toBeDefined();
    // The key must be PRESENT — omitting it is what silently re-enables
    // self-capture on a path where self-capture is guaranteed to be too late.
    expect(cleanupCall!.options).toBeDefined();
    expect(Object.prototype.hasOwnProperty.call(cleanupCall!.options!, 'expectedStartToken')).toBe(true);
  });

  it('never passes a foreign Python interpreter to the uvx child (#3552)', async () => {
    // Pollute the ambient env exactly as an activated venv / conda shell would.
    const polluted = {
      VIRTUAL_ENV: '/home/u/.venvs/proj',
      PYTHONHOME: '/usr/lib/python3.9',
      PYTHONPATH: '/home/u/.venvs/proj/lib/python3.9/site-packages',
      CONDA_PREFIX: '/opt/conda/envs/ml',
      CONDA_DEFAULT_ENV: 'ml',
    };
    const saved = new Map<string, string | undefined>();
    for (const [key, value] of Object.entries(polluted)) {
      saved.set(key, process.env[key]);
      process.env[key] = value;
    }

    try {
      const mgr = ChromaMcpManager.getInstance();
      await mgr.callTool('chroma_list_collections', { limit: 1 });

      // This is the env handed to the real uvx spawn, not a reconstruction.
      const spawnEnv = prewarmSpawnCalls[0]?.env;
      expect(spawnEnv).toBeDefined();

      for (const key of Object.keys(polluted)) {
        expect(spawnEnv?.[key]).toBeUndefined();
      }
      // The strip must not have taken the rest of the env with it.
      expect(spawnEnv?.ANONYMIZED_TELEMETRY).toBe('false');
      expect(spawnEnv?.PATH ?? spawnEnv?.Path).toBeTruthy();
    } finally {
      for (const [key, value] of saved) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it('serializes Chroma mutations while leaving read-only queries responsive', async () => {
    const mgr = ChromaMcpManager.getInstance();
    const mutationReleases: Array<() => void> = [];
    let activeMutations = 0;
    let maxActiveMutations = 0;

    callToolImpl = async request => {
      if (request?.name === 'chroma_add_documents') {
        activeMutations += 1;
        maxActiveMutations = Math.max(maxActiveMutations, activeMutations);
        await new Promise<void>(resolve => mutationReleases.push(resolve));
        activeMutations -= 1;
      }
      return { content: [{ type: 'text', text: '{}' }] };
    };

    const firstMutation = mgr.callTool('chroma_add_documents', { ids: ['one'] });
    await waitForCondition(() => mutationReleases.length === 1);
    const secondMutation = mgr.callTool('chroma_add_documents', { ids: ['two'] });
    await Promise.resolve();

    expect(mutationReleases.length).toBe(1);
    await expect(mgr.callTool('chroma_query_documents', { query_texts: ['still responsive'] })).resolves.toEqual({});

    mutationReleases[0]();
    await waitForCondition(() => mutationReleases.length === 2);
    mutationReleases[1]();
    await Promise.all([firstMutation, secondMutation]);

    expect(maxActiveMutations).toBe(1);
  });

  it('extends only mutation request timeouts and honors the configured bound', async () => {
    mockedSettings = {
      CLAUDE_MEM_CHROMA_MUTATION_TIMEOUT_MS: '900000',
    };
    const mgr = ChromaMcpManager.getInstance();
    const calls: Array<{ name?: string; timeout?: number }> = [];
    callToolImpl = async (request, options) => {
      calls.push({ name: request?.name, timeout: options?.timeout });
      return { content: [{ type: 'text', text: '{}' }] };
    };

    await mgr.callTool('chroma_add_documents', { ids: ['one'] });
    await mgr.callTool('chroma_query_documents', { query_texts: ['fast read'] });

    // Reads keep the SDK's request deadline: past it chroma-mcp is restarted as
    // hung, so a search's shorter budget (#6323) must never become this timeout.
    expect(calls).toEqual([
      { name: 'chroma_add_documents', timeout: 900000 },
      { name: 'chroma_query_documents', timeout: undefined },
    ]);
  });

  it('leaves chroma-mcp running when a slow mutation times out instead of tree-killing it mid-commit', async () => {
    const mgr = ChromaMcpManager.getInstance();
    await mgr.callTool('chroma_list_collections', { limit: 1 });
    expect(transportInstances.length).toBe(1);
    killProcessTreeCalls.length = 0;

    let attempts = 0;
    callToolImpl = async () => {
      attempts += 1;
      throw new McpError(ErrorCode.RequestTimeout, 'Request timed out', { timeout: 600000 });
    };

    await expect(mgr.callTool('chroma_add_documents', { ids: ['slow'] })).rejects.toBeInstanceOf(ChromaUnavailableError);

    // No dispose, no tree-kill, no reconnect, no retry of the same slow write.
    expect(attempts).toBe(1);
    expect(killProcessTreeCalls).toEqual([]);
    expect(transportInstances.length).toBe(1);
    expect(transportInstances[0].closed).toBe(false);

    // The connection stays usable for the next call.
    callToolImpl = async () => ({ content: [{ type: 'text', text: '{}' }] });
    await mgr.callTool('chroma_list_collections', { limit: 1 });
    expect(transportInstances.length).toBe(1);
  });

  it('restarts a hung chroma-mcp when a read outlives its deadline and no write is in flight', async () => {
    const mgr = ChromaMcpManager.getInstance();
    await mgr.callTool('chroma_list_collections', { limit: 1 });
    expect(transportInstances.length).toBe(1);

    callToolImpl = async request => {
      if (request?.name === 'chroma_query_documents') {
        throw new McpError(ErrorCode.RequestTimeout, 'Request timed out', { timeout: 60000 });
      }
      return { content: [{ type: 'text', text: '{}' }] };
    };

    await expect(mgr.callTool('chroma_query_documents', { query_texts: ['hung'] })).rejects.toBeInstanceOf(ChromaUnavailableError);

    // Reads are short, so the subprocess is hung: it is taken down...
    expect(transportInstances[0].closed).toBe(true);
    // ...and the next read reconnects to a fresh one instead of waiting out the same deadline.
    await mgr.callTool('chroma_list_collections', { limit: 1 });
    expect(transportInstances.length).toBe(2);
    // A restart we chose is not a crash.
    expect(mgr.getCrashState().count).toBe(0);
  });

  it('does not restart chroma-mcp when a read times out after another call answered since it was sent', async () => {
    const mgr = ChromaMcpManager.getInstance();
    await mgr.callTool('chroma_list_collections', { limit: 1 });
    killProcessTreeCalls.length = 0;

    let timeOutQueuedRead: (() => void) | null = null;
    callToolImpl = async request => {
      if (request?.name === 'chroma_query_documents') {
        return new Promise((_, reject) => {
          timeOutQueuedRead = () => reject(new McpError(ErrorCode.RequestTimeout, 'Request timed out', { timeout: 60000 }));
        });
      }
      return { content: [{ type: 'text', text: '{}' }] };
    };

    const queued = mgr.callTool('chroma_query_documents', { query_texts: ['queued'] });
    await waitForCondition(() => timeOutQueuedRead !== null);
    await mgr.callTool('chroma_list_collections', { limit: 1 });
    timeOutQueuedRead!();
    await expect(queued).rejects.toBeInstanceOf(ChromaUnavailableError);

    expect(transportInstances[0].closed).toBe(false);
    expect(killProcessTreeCalls).toEqual([]);
    expect(logEntries.some(entry => entry.level === 'warn' && String(entry.message).includes('answered another call since this read was sent'))).toBe(true);
    await mgr.callTool('chroma_list_collections', { limit: 1 });
    expect(transportInstances.length).toBe(1);
    expect(transportInstances[0].closed).toBe(false);
  });

  it('does not let an answer from an old transport suppress a restart on the new one', async () => {
    const mgr = ChromaMcpManager.getInstance();
    await mgr.callTool('chroma_list_collections', { limit: 1 });
    const first = transportInstances[0];

    let releaseOldCall: (() => void) | null = null;
    let timeOutRead: (() => void) | null = null;
    let holdList = true;
    callToolImpl = async request => {
      if (request?.name === 'chroma_list_collections' && holdList) {
        holdList = false;
        await new Promise<void>(resolve => { releaseOldCall = resolve; });
        return { content: [{ type: 'text', text: '[]' }] };
      }
      if (request?.name === 'chroma_query_documents') {
        return new Promise((_, reject) => {
          timeOutRead = () => reject(new McpError(ErrorCode.RequestTimeout, 'Request timed out', { timeout: 60000 }));
        });
      }
      return { content: [{ type: 'text', text: '{}' }] };
    };

    const oldCall = mgr.callTool('chroma_list_collections', { limit: 1 });
    await waitForCondition(() => releaseOldCall !== null);
    await (mgr as unknown as { disposeCurrentSubprocess(): Promise<void> }).disposeCurrentSubprocess();
    await mgr.callTool('chroma_get_documents', { ids: ['reconnect'] });
    expect(transportInstances.length).toBe(2);
    expect(first.closed).toBe(true);

    const hung = mgr.callTool('chroma_query_documents', { query_texts: ['hung'] });
    await waitForCondition(() => timeOutRead !== null);
    releaseOldCall!();
    await oldCall;
    timeOutRead!();
    await expect(hung).rejects.toBeInstanceOf(ChromaUnavailableError);

    expect(transportInstances[1].closed).toBe(true);
  });

  it('credits a successful retry after a transport error to the new transport', async () => {
    const mgr = ChromaMcpManager.getInstance();
    await mgr.callTool('chroma_list_collections', { limit: 1 });
    killProcessTreeCalls.length = 0;

    let failFirst = true;
    let releaseRetry: (() => void) | null = null;
    let timeOutRead: (() => void) | null = null;
    callToolImpl = async request => {
      if (request?.name === 'chroma_get_documents') {
        if (failFirst) {
          failFirst = false;
          throw new Error('transport broke');
        }
        await new Promise<void>(resolve => { releaseRetry = resolve; });
        return { content: [{ type: 'text', text: '{}' }] };
      }
      if (request?.name === 'chroma_query_documents') {
        return new Promise((_, reject) => {
          timeOutRead = () => reject(new McpError(ErrorCode.RequestTimeout, 'Request timed out', { timeout: 60000 }));
        });
      }
      return { content: [{ type: 'text', text: '{}' }] };
    };

    const retried = mgr.callTool('chroma_get_documents', { ids: ['a'] });
    for (let attempt = 0; attempt < 200 && releaseRetry === null; attempt += 1) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    expect(releaseRetry).not.toBeNull();
    expect(transportInstances.length).toBe(2);

    const queued = mgr.callTool('chroma_query_documents', { query_texts: ['queued'] });
    await waitForCondition(() => timeOutRead !== null);
    releaseRetry!();
    await retried;
    timeOutRead!();
    await expect(queued).rejects.toBeInstanceOf(ChromaUnavailableError);

    expect(transportInstances[1].closed).toBe(false);
  });

  it('never restarts chroma-mcp on a read timeout while a local write is in flight', async () => {
    const mgr = ChromaMcpManager.getInstance();
    await mgr.callTool('chroma_list_collections', { limit: 1 });
    killProcessTreeCalls.length = 0;

    const writeReleases: Array<() => void> = [];
    callToolImpl = async request => {
      if (request?.name === 'chroma_add_documents') {
        await new Promise<void>(resolve => writeReleases.push(resolve));
        return { content: [{ type: 'text', text: '{}' }] };
      }
      throw new McpError(ErrorCode.RequestTimeout, 'Request timed out', { timeout: 60000 });
    };

    const write = mgr.callTool('chroma_add_documents', { ids: ['committing'] });
    await waitForCondition(() => writeReleases.length === 1);
    await expect(mgr.callTool('chroma_query_documents', { query_texts: ['slow'] })).rejects.toBeInstanceOf(ChromaUnavailableError);

    // Killing chroma-mcp mid-commit is what leaves a persistent index malformed.
    expect(transportInstances[0].closed).toBe(false);
    expect(killProcessTreeCalls).toEqual([]);
    writeReleases[0]();
    await expect(write).resolves.toEqual({});
    // The commit has finished and stdin was cancelled, so the subprocess is
    // restarted. The replacement is not spawned until the next call.
    expect(transportInstances[0].closed).toBe(true);
    expect(transportInstances.length).toBe(1);
  });

  // A read that hits the SDK deadline while a write is in flight must not
  // tree-kill mid-commit. The SDK has already sent notifications/cancelled, so
  // the next call waits for that write and restarts instead of writing stdin
  // the Python server can no longer read (BrokenResourceError, #6323). The
  // 20s search budget is a separate wait; this is the SDK deadline.
  async function holdWriteDuringReadTimeout(mgr: ChromaMcpManager): Promise<{
    write: Promise<unknown>;
    releaseWrite: () => void;
    sends: Array<{ name?: string; transports: number; firstClosed: boolean }>;
    firstPid: number;
  }> {
    await mgr.callTool('chroma_list_collections', { limit: 1 });
    killProcessTreeCalls.length = 0;
    const firstPid = transportInstances[0]._process.pid;
    const writeReleases: Array<() => void> = [];
    const sends: Array<{ name?: string; transports: number; firstClosed: boolean }> = [];
    callToolImpl = async request => {
      sends.push({
        name: request?.name,
        transports: transportInstances.length,
        firstClosed: transportInstances[0]?.closed ?? true,
      });
      const ids = request?.arguments?.ids;
      if (request?.name === 'chroma_add_documents' && Array.isArray(ids) && ids[0] === 'committing') {
        await new Promise<void>(resolve => writeReleases.push(resolve));
        return { content: [{ type: 'text', text: '{}' }] };
      }
      if (request?.name === 'chroma_query_documents') {
        throw new McpError(ErrorCode.RequestTimeout, 'Request timed out', { timeout: 60000 });
      }
      return { content: [{ type: 'text', text: '{"ok":true}' }] };
    };

    const write = mgr.callTool('chroma_add_documents', { ids: ['committing'] });
    await waitForCondition(() => writeReleases.length === 1);
    await expect(mgr.callTool('chroma_query_documents', { query_texts: ['slow'] })).rejects.toBeInstanceOf(ChromaUnavailableError);
    expect(transportInstances[0].closed).toBe(false);
    expect(killProcessTreeCalls).toEqual([]);
    expect(logEntries.some(entry =>
      entry.message === 'chroma-mcp "chroma_query_documents" timed out; the subprocess was left running'
      && entry.meta?.restartAfterWritesSettle === true
    )).toBe(true);
    return {
      write,
      releaseWrite: () => writeReleases[0](),
      sends,
      firstPid,
    };
  }

  it('waits for an in-flight write after a read timeout, then restarts without writing cancelled stdin', async () => {
    const mgr = ChromaMcpManager.getInstance();
    const held = await holdWriteDuringReadTimeout(mgr);
    const sendsAtTimeout = held.sends.length;

    // chroma_list_collections decodes to a list of names, so the later read is
    // a document read that answers with the fixture's JSON object.
    const laterRead = mgr.callTool('chroma_get_documents', { ids: ['later'] });
    const laterWrite = mgr.callTool('chroma_add_documents', { ids: ['next'] });
    const early = await Promise.race([
      Promise.all([laterRead, laterWrite]).then(() => 'sent', () => 'sent'),
      new Promise(resolve => setTimeout(() => resolve('waiting'), 50)),
    ]);
    expect(early).toBe('waiting');
    expect(held.sends.length).toBe(sendsAtTimeout);
    expect(transportInstances[0].closed).toBe(false);
    expect(killProcessTreeCalls).toEqual([]);

    held.releaseWrite();
    await expect(held.write).resolves.toEqual({});
    await expect(laterRead).resolves.toEqual({ ok: true });
    await expect(laterWrite).resolves.toEqual({ ok: true });

    expect(transportInstances[0].closed).toBe(true);
    expect(killProcessTreeCalls.some(call => call.pid === held.firstPid)).toBe(true);
    expect(transportInstances.length).toBe(2);
    expect(transportInstances[1].closed).toBe(false);
    // The timed-out read was sent before the cancel. Nothing after it was.
    expect(held.sends.filter(send => !send.firstClosed).map(send => send.name)).toEqual([
      'chroma_add_documents',
      'chroma_query_documents',
    ]);
    expect(held.sends.filter(send => send.firstClosed).every(send => send.transports === 2)).toBe(true);
    expect(mgr.getCrashState().count).toBe(0);
  });

  it('restarts cancelled stdin once the write has already settled, before the next call sends', async () => {
    const mgr = ChromaMcpManager.getInstance();
    const held = await holdWriteDuringReadTimeout(mgr);

    held.releaseWrite();
    await expect(held.write).resolves.toEqual({});
    expect(transportInstances[0].closed).toBe(true);
    expect(killProcessTreeCalls.some(call => call.pid === held.firstPid)).toBe(true);

    await expect(mgr.callTool('chroma_get_documents', { ids: ['after'] })).resolves.toEqual({ ok: true });
    expect(transportInstances.length).toBe(2);
    expect(held.sends.filter(send => !send.firstClosed).map(send => send.name)).toEqual([
      'chroma_add_documents',
      'chroma_query_documents',
    ]);
    expect(held.sends.at(-1)).toMatchObject({ name: 'chroma_get_documents', transports: 2, firstClosed: true });
  });

  it('waits for a remote-mode write after a read timeout before restarting cancelled stdin', async () => {
    mockedSettings = { CLAUDE_MEM_CHROMA_MODE: 'remote' };
    const mgr = ChromaMcpManager.getInstance();
    const held = await holdWriteDuringReadTimeout(mgr);
    const sendsAtTimeout = held.sends.length;

    const later = mgr.callTool('chroma_get_documents', { ids: ['remote-next'] });
    const early = await Promise.race([
      later.then(() => 'sent', () => 'sent'),
      new Promise(resolve => setTimeout(() => resolve('waiting'), 50)),
    ]);
    expect(early).toBe('waiting');
    expect(held.sends.length).toBe(sendsAtTimeout);
    expect(transportInstances[0].closed).toBe(false);
    expect(killProcessTreeCalls).toEqual([]);

    held.releaseWrite();
    await expect(held.write).resolves.toEqual({});
    await expect(later).resolves.toEqual({ ok: true });
    expect(transportInstances[0].closed).toBe(true);
    expect(transportInstances.length).toBe(2);
    expect(held.sends.filter(send => !send.firstClosed).map(send => send.name)).toEqual([
      'chroma_add_documents',
      'chroma_query_documents',
    ]);
  });

  it('never restarts chroma-mcp while a write that timed out may still be committing', async () => {
    const mgr = ChromaMcpManager.getInstance();
    await mgr.callTool('chroma_list_collections', { limit: 1 });

    let answering = false;
    callToolImpl = async request => {
      if (request?.name === 'chroma_list_collections' && answering) {
        return { content: [{ type: 'text', text: '[]' }] };
      }
      throw new McpError(ErrorCode.RequestTimeout, 'Request timed out', { timeout: 60000 });
    };

    // chroma-mcp serves one request at a time: a write past its deadline may
    // still be committing, and a read queued behind it times out as well.
    await expect(mgr.callTool('chroma_add_documents', { ids: ['slow'] })).rejects.toBeInstanceOf(ChromaUnavailableError);
    await expect(mgr.callTool('chroma_query_documents', { query_texts: ['queued'] })).rejects.toBeInstanceOf(ChromaUnavailableError);
    expect(transportInstances[0].closed).toBe(false);

    // The answering call is the one probe on the cancelled stdin. Its answer
    // restarts the subprocess; the hung read below is on the replacement.
    answering = true;
    await mgr.callTool('chroma_list_collections', { limit: 1 });
    expect(transportInstances[0].closed).toBe(true);
    await expect(mgr.callTool('chroma_query_documents', { query_texts: ['hung'] })).rejects.toBeInstanceOf(ChromaUnavailableError);
    expect(transportInstances[0].closed).toBe(true);
  });

  it('restarts after the probe that follows a read timeout behind a timed-out write', async () => {
    const mgr = ChromaMcpManager.getInstance();
    await mgr.callTool('chroma_list_collections', { limit: 1 });
    killProcessTreeCalls.length = 0;
    const first = transportInstances[0];

    let phase: 'timeout' | 'probe' | 'next' = 'timeout';
    const sends: Array<{ name?: string; transports: number; firstClosed: boolean }> = [];
    callToolImpl = async request => {
      sends.push({
        name: request?.name,
        transports: transportInstances.length,
        firstClosed: first.closed,
      });
      if (phase === 'probe' && request?.name === 'chroma_list_collections') {
        return { content: [{ type: 'text', text: '[]' }] };
      }
      if (phase === 'next' && request?.name === 'chroma_add_documents') {
        return { content: [{ type: 'text', text: '{}' }] };
      }
      throw new McpError(ErrorCode.RequestTimeout, 'Request timed out', { timeout: 60000 });
    };

    await expect(mgr.callTool('chroma_add_documents', { ids: ['slow'] })).rejects.toBeInstanceOf(ChromaUnavailableError);
    await expect(mgr.callTool('chroma_query_documents', { query_texts: ['queued'] })).rejects.toBeInstanceOf(ChromaUnavailableError);
    // The read was cancelled behind a write that may still be committing.
    // Do not tree-kill, and do not restart before chroma answers.
    expect(first.closed).toBe(false);
    expect(killProcessTreeCalls).toEqual([]);
    expect(logEntries.some(entry =>
      entry.message === 'chroma-mcp "chroma_query_documents" timed out; the subprocess was left running'
      && entry.meta?.restartAfterWritesSettle === true
    )).toBe(true);

    phase = 'probe';
    await mgr.callTool('chroma_list_collections', { limit: 1 });
    // The probe itself is the one write to cancelled stdin. The restart
    // follows that answer, before any later mutation.
    expect(first.closed).toBe(true);
    expect(sends.filter(send => send.name === 'chroma_list_collections')).toEqual([
      { name: 'chroma_list_collections', transports: 1, firstClosed: false },
    ]);

    phase = 'next';
    await expect(mgr.callTool('chroma_add_documents', { ids: ['next'] })).resolves.toEqual({});
    expect(transportInstances.length).toBe(2);
    expect(transportInstances[1].closed).toBe(false);
    expect(sends.filter(send => send.name === 'chroma_add_documents' && send.transports === 2)).toEqual([
      { name: 'chroma_add_documents', transports: 2, firstClosed: true },
    ]);
  });

  it('does not send a second probe while the first is still on cancelled stdin', async () => {
    const mgr = ChromaMcpManager.getInstance();
    await mgr.callTool('chroma_list_collections', { limit: 1 });
    const first = transportInstances[0];

    let releaseProbe: (() => void) | null = null;
    let phase: 'timeout' | 'probe' = 'timeout';
    let sends = 0;
    callToolImpl = async request => {
      sends += 1;
      if (phase === 'probe' && request?.name === 'chroma_list_collections') {
        await new Promise<void>(resolve => { releaseProbe = resolve; });
        return { content: [{ type: 'text', text: '[]' }] };
      }
      throw new McpError(ErrorCode.RequestTimeout, 'Request timed out', { timeout: 60000 });
    };

    await expect(mgr.callTool('chroma_add_documents', { ids: ['slow'] })).rejects.toBeInstanceOf(ChromaUnavailableError);
    await expect(mgr.callTool('chroma_query_documents', { query_texts: ['queued'] })).rejects.toBeInstanceOf(ChromaUnavailableError);
    expect(first.closed).toBe(false);

    phase = 'probe';
    const probe = mgr.callTool('chroma_list_collections', { limit: 1 });
    await waitForCondition(() => releaseProbe !== null);
    const sendsAtProbe = sends;
    await expect(mgr.callTool('chroma_get_documents', { ids: ['second'] })).rejects.toThrow('probe is already in flight');
    expect(sends).toBe(sendsAtProbe);
    expect(first.closed).toBe(false);

    releaseProbe!();
    await expect(probe).resolves.toEqual([]);
    expect(first.closed).toBe(true);
  });

  // Greptile P1 on #6337: an older read that times out must not hand the
  // probe permit to another caller while the probe is still outstanding.
  it('keeps the probe permit with its caller when an older read times out meanwhile', async () => {
    const mgr = ChromaMcpManager.getInstance();
    await mgr.callTool('chroma_list_collections', { limit: 1 });
    const first = transportInstances[0];

    const heldCalls = new Map<string, { resolve: () => void; timeOut: () => void }>();
    const sends: string[] = [];
    callToolImpl = async request => {
      const label = String(
        (request?.arguments?.query_texts as string[] | undefined)?.[0]
        ?? (request?.arguments?.ids as string[] | undefined)?.[0]
        ?? request?.name,
      );
      sends.push(label);
      if (request?.name === 'chroma_add_documents') {
        throw new McpError(ErrorCode.RequestTimeout, 'Request timed out', { timeout: 60000 });
      }
      await new Promise<void>((resolve, reject) => {
        heldCalls.set(label, {
          resolve,
          timeOut: () => reject(new McpError(ErrorCode.RequestTimeout, 'Request timed out', { timeout: 60000 })),
        });
      });
      return { content: [{ type: 'text', text: '{"ok":true}' }] };
    };

    // A write outlives its deadline and may still be committing.
    await expect(mgr.callTool('chroma_add_documents', { ids: ['slow-write'] })).rejects.toBeInstanceOf(ChromaUnavailableError);
    // Two reads are already on that stdin.
    const r1 = mgr.callTool('chroma_query_documents', { query_texts: ['r1'] });
    const r2 = mgr.callTool('chroma_query_documents', { query_texts: ['r2'] });
    await waitForCondition(() => heldCalls.has('r1') && heldCalls.has('r2'));

    // R1 times out and arms the settled restart.
    heldCalls.get('r1')!.timeOut();
    await expect(r1).rejects.toBeInstanceOf(ChromaUnavailableError);

    // C takes the one probe permit.
    const probe = mgr.callTool('chroma_get_documents', { ids: ['probe-c'] });
    await waitForCondition(() => heldCalls.has('probe-c'));

    // R2 times out while C is still outstanding.
    heldCalls.get('r2')!.timeOut();
    await expect(r2).rejects.toBeInstanceOf(ChromaUnavailableError);

    const sendsBeforeD = sends.length;
    const secondProbe = mgr.callTool('chroma_get_documents', { ids: ['second-d'] });
    const secondProbeOutcome = await Promise.race([
      secondProbe.then(() => 'answered', (error: unknown) => error),
      new Promise(resolve => setTimeout(() => resolve('sent and waiting'), 50)),
    ]);
    // Release anything D wrote, so a failure here cannot hang the suite.
    heldCalls.get('second-d')?.resolve();
    expect(secondProbeOutcome).toBeInstanceOf(Error);
    expect((secondProbeOutcome as Error).message).toContain('probe is already in flight');
    expect(sends.length).toBe(sendsBeforeD);
    expect(first.closed).toBe(false);

    heldCalls.get('probe-c')!.resolve();
    await expect(probe).resolves.toEqual({ ok: true });
    expect(first.closed).toBe(true);
  });

  // Greptile P1 on #6337: a call parked behind a write while stop() runs must
  // be cancelled, not adopt the new generation and spawn chroma-mcp again.
  for (const waiter of ['read', 'remote-mode write'] as const) {
    it(`cancels a ${waiter} waiting on cancelled stdin when stop() runs`, async () => {
      if (waiter === 'remote-mode write') {
        mockedSettings = { CLAUDE_MEM_CHROMA_MODE: 'remote' };
      }
      const mgr = ChromaMcpManager.getInstance();
      const held = await holdWriteDuringReadTimeout(mgr);
      const sendsAtTimeout = held.sends.length;

      const waiting = waiter === 'read'
        ? mgr.callTool('chroma_get_documents', { ids: ['after-stop'] })
        : mgr.callTool('chroma_add_documents', { ids: ['after-stop'] });
      const settled = waiting.then(() => 'resolved', (error: unknown) => error);
      const early = await Promise.race([
        settled.then(() => 'settled'),
        new Promise(resolve => setTimeout(() => resolve('waiting'), 50)),
      ]);
      expect(early).toBe('waiting');

      await mgr.stop();
      held.releaseWrite();
      await held.write.catch(() => undefined);

      const outcome = await settled;
      expect(outcome).toBeInstanceOf(Error);
      expect((outcome as Error).message).toContain('cancelled during shutdown');
      // Nothing was sent after the cancel, and no replacement was spawned.
      expect(held.sends.length).toBe(sendsAtTimeout);
      expect(transportInstances.length).toBe(1);
    });
  }

  it('never restarts chroma-mcp on a read timeout while a remote-mode write is in flight', async () => {
    mockedSettings = {
      CLAUDE_MEM_CHROMA_MODE: 'remote',
    };
    const mgr = ChromaMcpManager.getInstance();
    await mgr.callTool('chroma_list_collections', { limit: 1 });

    const writeReleases: Array<() => void> = [];
    callToolImpl = async request => {
      if (request?.name === 'chroma_add_documents') {
        await new Promise<void>(resolve => writeReleases.push(resolve));
        return { content: [{ type: 'text', text: '{}' }] };
      }
      throw new McpError(ErrorCode.RequestTimeout, 'Request timed out', { timeout: 60000 });
    };

    // Remote writes skip the local mutation queue, so the guard cannot rely on it.
    const write = mgr.callTool('chroma_add_documents', { ids: ['remote-write'] });
    await waitForCondition(() => writeReleases.length === 1);
    await expect(mgr.callTool('chroma_query_documents', { query_texts: ['slow'] })).rejects.toBeInstanceOf(ChromaUnavailableError);

    expect(transportInstances[0].closed).toBe(false);
    writeReleases[0]();
    await expect(write).resolves.toEqual({});
    // Remote writes skip the local queue. Settling still restarts the
    // cancelled stdin, and does not spawn until the next call.
    expect(transportInstances[0].closed).toBe(true);
    expect(transportInstances.length).toBe(1);
  });

  it('lets a read the restart cut off wait for it and retry once on the fresh subprocess', async () => {
    const mgr = ChromaMcpManager.getInstance();
    await mgr.callTool('chroma_list_collections', { limit: 1 });
    const hung = transportInstances[0];

    // The real SDK rejects every pending request when its transport closes.
    let rejectPendingRead: ((error: Error) => void) | null = null;
    let hungCloses = 0;
    const closeHung = hung.close.bind(hung);
    hung.close = async () => {
      hungCloses += 1;
      rejectPendingRead?.(new Error('Connection closed'));
      rejectPendingRead = null;
      await closeHung();
    };

    let pendingReadAttempts = 0;
    callToolImpl = async request => {
      if (request?.name === 'chroma_get_documents') {
        pendingReadAttempts += 1;
        if (pendingReadAttempts === 1) {
          return new Promise((_, reject) => { rejectPendingRead = reject; });
        }
        return { content: [{ type: 'text', text: '{"ids":["retried"]}' }] };
      }
      if (request?.name === 'chroma_query_documents') {
        throw new McpError(ErrorCode.RequestTimeout, 'Request timed out', { timeout: 60000 });
      }
      return { content: [{ type: 'text', text: '{}' }] };
    };

    const cutOffRead = mgr.callTool('chroma_get_documents', { ids: ['a'] });
    await waitForCondition(() => rejectPendingRead !== null);
    await expect(mgr.callTool('chroma_query_documents', { query_texts: ['hung'] })).rejects.toBeInstanceOf(ChromaUnavailableError);

    // Bounded: without the restart nothing ever settles the cut-off read.
    const outcome = await Promise.race([
      cutOffRead.then(value => ({ value }), (error: Error) => ({ error: error.message })),
      new Promise(resolve => setTimeout(() => resolve({ timedOut: true }), 3_000)),
    ]);
    expect(outcome).toEqual({ value: { ids: ['retried'] } });
    // One restart, one reconnect: the cut-off read joined the restart instead of
    // disposing again, which could have taken down its replacement.
    expect(hungCloses).toBe(1);
    expect(transportInstances.length).toBe(2);
    expect(transportInstances[1].closed).toBe(false);
  });

  it('bounds the pending mutation queue and leaves rejected writes for backfill', async () => {
    mockedSettings = {
      CLAUDE_MEM_CHROMA_MAX_PENDING_MUTATIONS: '2',
    };
    const mgr = ChromaMcpManager.getInstance();
    const mutationReleases: Array<() => void> = [];

    callToolImpl = async request => {
      if (request?.name === 'chroma_add_documents') {
        await new Promise<void>(resolve => mutationReleases.push(resolve));
      }
      return { content: [{ type: 'text', text: '{}' }] };
    };

    const firstMutation = mgr.callTool('chroma_add_documents', { ids: ['one'] });
    await waitForCondition(() => mutationReleases.length === 1);
    const secondMutation = mgr.callTool('chroma_add_documents', { ids: ['two'] });

    await expect(mgr.callTool('chroma_add_documents', { ids: ['three'] })).rejects.toThrow('mutation queue is full (2/2)');

    mutationReleases[0]();
    await waitForCondition(() => mutationReleases.length === 2);
    mutationReleases[1]();
    await Promise.all([firstMutation, secondMutation]);
  });

  it('never retries a collection delete after losing the acknowledgment', async () => {
    const mgr = ChromaMcpManager.getInstance();
    let deletes = 0;
    callToolImpl = async request => {
      if (request?.name === 'chroma_delete_collection') {
        deletes += 1;
        throw new Error('Connection closed after delete');
      }
      return { content: [{ type: 'text', text: '[]' }] };
    };
    await expect(mgr.callTool('chroma_delete_collection', { collection_name: 'test' }))
      .rejects.toBeInstanceOf(ChromaDeleteOutcomeUnknownError);
    expect(deletes).toBe(1);
    await mgr.callTool('chroma_list_collections', {});
    expect(deletes).toBe(1);
  });

  it('marks a timed-out collection delete as ambiguous without replaying it', async () => {
    const mgr = ChromaMcpManager.getInstance();
    let deletes = 0;
    callToolImpl = async request => {
      if (request?.name === 'chroma_delete_collection') {
        deletes += 1;
        throw new McpError(ErrorCode.RequestTimeout, 'Request timed out', { timeout: 600000 });
      }
      return { content: [{ type: 'text', text: '[]' }] };
    };
    await expect(mgr.callTool('chroma_delete_collection', { collection_name: 'test' }))
      .rejects.toBeInstanceOf(ChromaDeleteOutcomeUnknownError);
    expect(deletes).toBe(1);
  });

  // #6338 on top of #6337: after a delete and then a read time out, the
  // verification listing is the single probe on the cancelled stdin. Its
  // answer decides the delete, and the restart follows it.
  async function timeOutDeleteThenRead(mgr: ChromaMcpManager): Promise<{
    sends: Array<{ name?: string; firstClosed: boolean }>;
    held: Map<string, () => void>;
  }> {
    await mgr.callTool('chroma_get_documents', { ids: ['warm'] });
    const first = transportInstances[0];
    const sends: Array<{ name?: string; firstClosed: boolean }> = [];
    const held = new Map<string, () => void>();
    callToolImpl = async request => {
      sends.push({ name: request?.name, firstClosed: first.closed });
      if (request?.name === 'chroma_delete_collection' || request?.name === 'chroma_query_documents') {
        throw new McpError(ErrorCode.RequestTimeout, 'Request timed out', { timeout: 60000 });
      }
      if (request?.name === 'chroma_list_collections') {
        return { content: [{ type: 'text', text: '__NO_COLLECTIONS_FOUND__' }] };
      }
      await new Promise<void>(resolve => held.set(String(request?.name), resolve));
      return { content: [{ type: 'text', text: '{}' }] };
    };
    await expect(mgr.callTool('chroma_delete_collection', { collection_name: 'cm__claude-mem' }))
      .rejects.toBeInstanceOf(ChromaDeleteOutcomeUnknownError);
    await expect(mgr.callTool('chroma_query_documents', { query_texts: ['behind-delete'] }))
      .rejects.toBeInstanceOf(ChromaUnavailableError);
    expect(first.closed).toBe(false);
    return { sends, held };
  }

  it('sends the post-delete listing as the single probe, then restarts once it answers', async () => {
    const mgr = ChromaMcpManager.getInstance();
    const { sends } = await timeOutDeleteThenRead(mgr);

    // Absent from the listing: ChromaSync counts the delete as confirmed.
    await expect(mgr.callTool('chroma_list_collections', {})).resolves.toEqual([]);
    expect(sends.filter(send => send.name === 'chroma_list_collections')).toEqual([
      { name: 'chroma_list_collections', firstClosed: false },
    ]);
    // The restart followed the probe's answer, before anything else was sent.
    expect(transportInstances[0].closed).toBe(true);
    expect(sends.map(send => send.name)).toEqual([
      'chroma_delete_collection',
      'chroma_query_documents',
      'chroma_list_collections',
    ]);
  });

  it('fails the post-delete listing fast when another call already holds the probe', async () => {
    const mgr = ChromaMcpManager.getInstance();
    const { sends, held } = await timeOutDeleteThenRead(mgr);

    const probe = mgr.callTool('chroma_get_documents', { ids: ['probe'] });
    await waitForCondition(() => held.has('chroma_get_documents'));
    const sendsBeforeList = sends.length;
    // ChromaSync reads this as "could not verify" and counts a failed attempt.
    await expect(mgr.callTool('chroma_list_collections', {})).rejects.toThrow('probe is already in flight');
    expect(sends.length).toBe(sendsBeforeList);

    held.get('chroma_get_documents')!();
    await expect(probe).resolves.toEqual({});
    expect(transportInstances[0].closed).toBe(true);
  });

  it('kills the prior subprocess tree before a reconnect spawn', async () => {
    const mgr = ChromaMcpManager.getInstance();

    // First call: opens transport #1.
    await mgr.callTool('chroma_list_collections', { limit: 1 });
    expect(transportInstances.length).toBe(1);
    const firstPid = transportInstances[0]._process.pid;

    // Second call: rig callTool to throw a transport error on the FIRST attempt
    // so the manager runs its reconnect-and-retry path. The retry should
    // dispose the prior subprocess tree (firstPid) before spawning a new one.
    let invocations = 0;
    callToolImpl = async () => {
      invocations += 1;
      if (invocations === 1) {
        throw new Error('Connection closed');
      }
      return { content: [{ type: 'text', text: '{}' }] };
    };

    await mgr.callTool('chroma_list_collections', { limit: 1 });

    expect(transportInstances.length).toBe(2);
    // The first transport's pid must have been signaled by killProcessTree
    // before the second transport spawned.
    expect(killTreeCalls).toContain(firstPid);
  });

  it('sweeps orphaned chroma-mcp data-dir holders under the writer lock on every connect (#4608)', async () => {
    const mgr = ChromaMcpManager.getInstance();

    await mgr.callTool('chroma_list_collections', { limit: 1 });
    expect(transportInstances.length).toBe(1);

    // The sweep runs AFTER the writer lock is acquired and BEFORE this
    // worker's own sidecar spawns: the lock proves no live worker owns the
    // store, so anything still holding the data dir is a dead generation's
    // orphan. It must resolve the data dir actually in use, not a default.
    expect(orphanSweepCalls).toEqual([{ dataDir: mockedChromaDir }]);
  });

  it('a sweep overtaken by stop() and a reconnect leaves the new connection, its lock, and its sidecar alone', async () => {
    // Each sweep is held open like a slow process-table read; the test
    // releases them by hand to force the stop-then-reconnect interleaving.
    const sweepReleases: Array<() => void> = [];
    const sweepOwnsStore: Array<() => boolean> = [];
    orphanSweepOverride = async deps => {
      sweepOwnsStore.push(deps.stillOwnsStore ?? (() => true));
      await new Promise<void>(resolve => sweepReleases.push(resolve));
      return { killedPids: [] };
    };
    const waitForSweeps = async (count: number): Promise<void> => {
      for (let attempt = 0; attempt < 200 && sweepReleases.length < count; attempt += 1) {
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      expect(sweepReleases.length).toBe(count);
    };
    const mgr = ChromaMcpManager.getInstance();

    const firstCall = mgr.callTool('chroma_list_collections', { limit: 1 });
    await waitForSweeps(1);
    await mgr.stop();

    const secondCall = mgr.callTool('chroma_list_collections', { limit: 1 });
    await waitForSweeps(2);
    const secondConnectionLock = readFileSync(chromaWriterLockPath(), 'utf-8');

    // The old sweep returns after the new connection took the store.
    sweepReleases[0]();
    await expect(firstCall).rejects.toThrow('connection cancelled during shutdown');

    // (a) The cancelled attempt's cleanup must not delete the lock the new
    // attempt acquired, or another worker could start a second writer.
    expect(existsSync(chromaWriterLockPath())).toBe(true);
    expect(readFileSync(chromaWriterLockPath(), 'utf-8')).toBe(secondConnectionLock);
    // (b) The old sweep no longer owns the store, so it can kill nothing; the
    // new one does.
    expect(sweepOwnsStore[0]()).toBe(false);
    expect(sweepOwnsStore[1]()).toBe(true);

    // The cancelled attempt must not clear the in-flight connection either:
    // a read now joins the second attempt instead of starting a third.
    const thirdCall = mgr.callTool('chroma_list_collections', { limit: 1 });
    sweepReleases[1]();
    await secondCall;
    await thirdCall;
    expect(orphanSweepCalls.length).toBe(2);
    expect(transportInstances.length).toBe(1);
    expect(readFileSync(chromaWriterLockPath(), 'utf-8')).toBe(secondConnectionLock);

    await mgr.stop();
    expect(existsSync(chromaWriterLockPath())).toBe(false);
  });

  it('ignores kill-triggered onclose while retrying after a transport error', async () => {
    transportKillEmitsOnclose = true;
    const mgr = ChromaMcpManager.getInstance();

    await mgr.callTool('chroma_list_collections', { limit: 1 });
    expect(transportInstances.length).toBe(1);

    let invocations = 0;
    callToolImpl = async () => {
      invocations += 1;
      if (invocations === 1) {
        throw new Error('Connection closed');
      }
      return { content: [{ type: 'text', text: '{}' }] };
    };

    await mgr.callTool('chroma_list_collections', { limit: 1 });

    expect(transportInstances.length).toBe(2);
    expect(mgr.getCrashState()).toMatchObject({ count: 0, lastExit: null });
  });

  it('stop() disposes state including any pending connecting promise', async () => {
    const mgr = ChromaMcpManager.getInstance();

    await mgr.callTool('chroma_list_collections', { limit: 1 });
    expect(transportInstances.length).toBe(1);
    const subprocessPid = transportInstances[0]._process.pid;

    await mgr.stop();

    // After stop(), every internal handle should be cleared and the prior
    // subprocess tree must have been signaled.
    expect(killTreeCalls).toContain(subprocessPid);

    // A subsequent ensureConnected must spawn a fresh transport (not reuse
    // a stale one).
    await mgr.callTool('chroma_list_collections', { limit: 1 });
    expect(transportInstances.length).toBe(2);
  });

  it('does not reconnect an active mutation after shutdown starts', async () => {
    const mgr = ChromaMcpManager.getInstance();
    let rejectMutation: ((error: Error) => void) | null = null;
    callToolImpl = async request => {
      if (request?.name === 'chroma_add_documents') {
        return new Promise((_resolve, reject) => {
          rejectMutation = reject;
        });
      }
      return { content: [{ type: 'text', text: '{}' }] };
    };

    const pendingMutation = mgr.callTool('chroma_add_documents', { ids: ['one'] });
    await waitForCondition(() => rejectMutation !== null && transportInstances.length === 1);

    await mgr.stop();
    rejectMutation?.(new Error('Connection closed'));

    await expect(pendingMutation).rejects.toThrow('call cancelled during shutdown');
    expect(transportInstances.length).toBe(1);
  });

  it('rejects local mutations that arrive after shutdown without reconnecting', async () => {
    const mgr = ChromaMcpManager.getInstance();

    await mgr.stop();
    await expect(mgr.callTool('chroma_add_documents', { ids: ['late'] }))
      .rejects.toThrow('unavailable after shutdown begins');

    expect(transportInstances.length).toBe(0);
    expect(prewarmSpawnCalls.length).toBe(0);
  });

  it('stop() ignores close-triggered onclose after shutdown generation changes', async () => {
    transportCloseEmitsOnclose = true;
    const mgr = ChromaMcpManager.getInstance();

    await mgr.callTool('chroma_list_collections', { limit: 1 });
    expect(transportInstances.length).toBe(1);

    await mgr.stop();

    expect(transportInstances[0].closed).toBe(true);
    expect(mgr.getCrashState().count).toBe(0);

    await mgr.callTool('chroma_list_collections', { limit: 1 });
    expect(mgr.getCrashState().count).toBe(0);
    expect(transportInstances.length).toBe(2);
  });

  it('fails a pending mutation at once when chroma-mcp dies mid-write (#4916)', async () => {
    const mgr = ChromaMcpManager.getInstance();
    await mgr.callTool('chroma_list_collections', { limit: 1 });
    const transport = transportInstances[0]!;

    let writeStarted = false;
    callToolImpl = () => {
      writeStarted = true;
      return new Promise(() => {});
    };
    const pendingWrite = mgr.callTool('chroma_add_documents', { ids: ['crash'] });
    await waitForCondition(() => writeStarted);

    transport._process.stderr.write('Fatal Python error: Segmentation fault\n');
    await new Promise(resolve => setImmediate(resolve));
    transport._process.finish(null, 'SIGSEGV');
    transport.onclose?.();

    // The SDK close handler rejects the write, so it does not wait out the
    // 600 s mutation timeout. The reconnect backoff then fails the retry.
    await expect(pendingWrite).rejects.toThrow(/connection in backoff/);
    expect(logEntries.find(entry => entry.message === 'chroma-mcp subprocess closed unexpectedly, applying reconnect backoff')?.meta)
      .toMatchObject({ signalCode: 'SIGSEGV', stderrTail: 'Fatal Python error: Segmentation fault' });
  });

  it('records exact active-child exit details and retains them across reconnect', async () => {
    const mgr = ChromaMcpManager.getInstance();
    await mgr.callTool('chroma_list_collections', { limit: 1 });
    const firstTransport = transportInstances[0];
    firstTransport._process.finish(null, 'SIGSEGV');
    firstTransport.onclose?.();

    const firstState = mgr.getCrashState();
    expect(firstState.count).toBe(1);
    expect(firstState.lastExit).toMatchObject({ code: null, signal: 'SIGSEGV' });
    expect(firstState.chromaMcpVersion).toBe('0.2.6');
    expect(firstState.dependencyOverrides).toEqual([
      'onnxruntime>=1.20',
      'protobuf<7',
      'chromadb==1.5.9',
      'pydantic<2.14',
    ]);
    expect(logEntries.find(entry => entry.message === 'chroma-mcp subprocess closed unexpectedly, applying reconnect backoff')?.meta)
      .toMatchObject({ count: 1, exitCode: null, signalCode: 'SIGSEGV' });

    const privateManager = mgr as unknown as { lastConnectionFailureTimestamp: number };
    privateManager.lastConnectionFailureTimestamp = 0;
    await mgr.callTool('chroma_list_collections', { limit: 1 });
    expect(mgr.getCrashState()).toEqual(firstState);

    const secondTransport = transportInstances[1];
    secondTransport._process.finish(1);
    secondTransport.onclose?.();
    expect(mgr.getCrashState()).toMatchObject({
      count: 2,
      lastExit: { code: 1, signal: null },
    });
  });

  it('records a clean but unexpected active-child close as code 0', async () => {
    const mgr = ChromaMcpManager.getInstance();
    await mgr.callTool('chroma_list_collections', { limit: 1 });
    const transport = transportInstances[0];
    transport._process.finish(0, null);
    transport.onclose?.();

    expect(mgr.getCrashState()).toMatchObject({
      count: 1,
      lastExit: { code: 0, signal: null },
    });
  });

  it('keeps stale closes out of crash state', async () => {
    const mgr = ChromaMcpManager.getInstance();
    await mgr.callTool('chroma_list_collections', { limit: 1 });
    const firstTransport = transportInstances[0];
    await mgr.stop();

    await mgr.callTool('chroma_list_collections', { limit: 1 });
    firstTransport._process.finish(null, 'SIGSEGV');
    firstTransport.onclose?.();
    expect(mgr.getCrashState().count).toBe(0);
  });

  it('does not count a prewarm child failure as an active-child exit', async () => {
    prewarmSpawnBehavior = 'failure';
    const mgr = ChromaMcpManager.getInstance();

    await expect(mgr.callTool('chroma_list_collections', { limit: 1 })).rejects.toThrow('prewarm failed');
    expect(mgr.getCrashState()).toMatchObject({ count: 0, lastExit: null });
  });

  it('stop() during a hanging prewarm does not record uvx unavailable or apply reconnect backoff', async () => {
    process.env.CLAUDE_MEM_CHROMA_PREWARM_TIMEOUT_MS = '25';
    prewarmSpawnBehavior = 'timeout';
    prewarmKillEmitsClose = false;
    const mgr = ChromaMcpManager.getInstance();

    const pendingCall = mgr.callTool('chroma_list_collections', { limit: 1 });
    await waitForCondition(() => prewarmSpawnCalls.length === 1);

    const prewarmChild = prewarmSpawnCalls[0].child;
    const stopPromise = mgr.stop();

    await expect(pendingCall).rejects.toThrow('connection cancelled during shutdown');
    await stopPromise;

    expect(killTreeCalls).toContain(prewarmChild.pid);
    expect(prewarmChild.killed).toBe(true);
    expect(transportInstances.length).toBe(0);
    expect(transportCount).toBe(0);
    expect(getDependencyStatus('uvx')).toBeNull();
    expect(mgr.getCrashState().count).toBe(0);
    expect(logEntries.some(entry => entry.message === 'chroma-mcp uvx prewarm failed')).toBe(false);

    prewarmSpawnBehavior = 'success';
    prewarmKillEmitsClose = true;
    await mgr.callTool('chroma_list_collections', { limit: 1 });

    expect(prewarmSpawnCalls.length).toBe(2);
    expect(transportInstances.length).toBe(1);
    expect(getDependencyStatus('uvx')).toBeNull();
  });

  it('stop() during MCP handshake treats SDK Connection closed rejection as cancellation', async () => {
    rejectPendingConnectOnTransportClose = true;
    let connectStarted = false;
    connectImpl = async () => new Promise<void>((_resolve, reject) => {
      connectStarted = true;
      pendingConnectReject = reject;
    });
    const mgr = ChromaMcpManager.getInstance();

    const pendingCall = mgr.callTool('chroma_list_collections', { limit: 1 });
    await waitForCondition(() => connectStarted && pendingConnectReject !== null && transportInstances.length === 1);

    const stopPromise = mgr.stop();

    await expect(pendingCall).rejects.toThrow('connection cancelled during shutdown');
    await stopPromise;

    expect(getDependencyStatus('uvx')).toBeNull();
    expect(logEntries.some(entry => entry.message === 'Connection failed, killing subprocess tree to prevent zombie')).toBe(false);
    expect(logEntries.some(entry => entry.message === 'Connection attempt failed')).toBe(false);

    rejectPendingConnectOnTransportClose = false;
    connectImpl = async () => {};
    await mgr.callTool('chroma_list_collections', { limit: 1 });

    expect(transportInstances.length).toBe(2);
  });

  it('[reproduction] Rechecks newer provenance after prewarm while holding the writer lock', async () => {
    prewarmSpawnBehavior = 'pending';
    const mgr = ChromaMcpManager.getInstance();

    const pendingCall = mgr.callTool('chroma_list_collections', { limit: 1 });
    await waitForCondition(() => prewarmSpawnCalls.length === 1 && releasePendingPrewarm !== null);

    writeChromaStoreRecord({ writerEpoch: 2, claudeMemVersion: '13.99.0' });
    releasePendingPrewarm?.();

    await expect(pendingCall).rejects.toThrow(/epoch 2.*epoch 1/);
    expect(transportInstances.length).toBe(0);
    expect(existsSync(chromaWriterLockPath())).toBe(false);
    expect(getDependencyStatus('chroma')).toMatchObject({
      dependency: 'chroma',
      kind: 'vector_search_unavailable',
      message: expect.stringContaining('epoch 2'),
    });
    expect(JSON.parse(readFileSync(chromaStoreRecordPath(), 'utf-8')).writerEpoch).toBe(2);
  });

  it('Failed MCP handshake preserves the previous store record', async () => {
    writeChromaStoreRecord({ writerEpoch: 0, updatedAt: '2026-01-01T00:00:00.000Z' });
    const before = readFileSync(chromaStoreRecordPath(), 'utf-8');
    connectImpl = async () => {
      throw new Error('handshake failed');
    };
    const mgr = ChromaMcpManager.getInstance();

    await expect(mgr.callTool('chroma_list_collections', { limit: 1 })).rejects.toThrow('handshake failed');
    expect(existsSync(chromaWriterLockPath())).toBe(false);
    expect(readFileSync(chromaStoreRecordPath(), 'utf-8')).toBe(before);
  });

  it('Cancelled MCP handshake preserves the previous store record byte-for-byte', async () => {
    writeChromaStoreRecord({ writerEpoch: 0, updatedAt: '2026-01-01T00:00:00.000Z' });
    const before = readFileSync(chromaStoreRecordPath(), 'utf-8');
    rejectPendingConnectOnTransportClose = true;
    let connectStarted = false;
    connectImpl = async () => new Promise<void>((_resolve, reject) => {
      connectStarted = true;
      pendingConnectReject = reject;
    });
    const mgr = ChromaMcpManager.getInstance();

    const pendingCall = mgr.callTool('chroma_list_collections', { limit: 1 });
    await waitForCondition(() => connectStarted && pendingConnectReject !== null && transportInstances.length === 1);
    const stopPromise = mgr.stop();

    await expect(pendingCall).rejects.toThrow('connection cancelled during shutdown');
    await stopPromise;
    expect(existsSync(chromaWriterLockPath())).toBe(false);
    expect(readFileSync(chromaStoreRecordPath(), 'utf-8')).toBe(before);
  });

  it('classifies missing uvx before spawning chroma-mcp transport', async () => {
    ChromaMcpManager.setUvxAvailabilityProbeForTesting(() => false);
    const mgr = ChromaMcpManager.getInstance();

    await expect(mgr.callTool('chroma_list_collections', { limit: 1 })).rejects.toThrow('uvx executable not found');

    expect(transportInstances.length).toBe(0);
    expect(transportCount).toBe(0);
    expect(prewarmSpawnCalls.length).toBe(0);
    expect(getDependencyStatus('uvx')).toMatchObject({
      kind: 'vector_search_unavailable',
      remediation: expect.stringContaining('uv/uvx'),
    });
  });

  it('checks uvx availability before macOS certificate discovery can invoke uvx', async () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    ChromaMcpManager.setUvxAvailabilityProbeForTesting(() => false);
    const mgr = ChromaMcpManager.getInstance();

    await expect(mgr.callTool('chroma_list_collections', { limit: 1 })).rejects.toThrow('uvx executable not found');

    expect(transportInstances.length).toBe(0);
    expect(prewarmSpawnCalls.length).toBe(0);
    expect(execSyncCalls).toBe(0);
  });

  it('clears stale uvx dependency status after successful availability preflight', async () => {
    ChromaMcpManager.setUvxAvailabilityProbeForTesting(() => false);
    const mgr = ChromaMcpManager.getInstance();

    await expect(mgr.callTool('chroma_list_collections', { limit: 1 })).rejects.toThrow('uvx executable not found');
    expect(getDependencyStatus('uvx')?.kind).toBe('vector_search_unavailable');

    await ChromaMcpManager.reset();
    ChromaMcpManager.setUvxAvailabilityProbeForTesting(() => true);
    const repairedMgr = ChromaMcpManager.getInstance();

    await repairedMgr.callTool('chroma_list_collections', { limit: 1 });

    expect(getDependencyStatus('uvx')).toBeNull();
  });

  it('uses the configured prewarm timeout before constructing transport and kills the prewarm tree', async () => {
    process.env.CLAUDE_MEM_CHROMA_PREWARM_TIMEOUT_MS = '5';
    prewarmSpawnBehavior = 'timeout';
    prewarmStdout = 'prewarm stdout before hang';
    prewarmStderr = 'prewarm stderr before hang';
    const mgr = ChromaMcpManager.getInstance();

    await expect(mgr.callTool('chroma_list_collections', { limit: 1 })).rejects.toThrow('prewarm timed out after 5ms');

    expect(prewarmSpawnCalls.length).toBe(1);
    expect(prewarmSpawnCalls[0].args).toContain('--help');
    expect(transportInstances.length).toBe(0);
    expect(transportCount).toBe(0);
    expect(killTreeCalls).toContain(prewarmSpawnCalls[0].child.pid);

    const warning = logEntries.find(entry => entry.message === 'chroma-mcp uvx prewarm failed');
    expect(warning?.meta).toMatchObject({
      timeoutMs: 5,
      stdoutTail: 'prewarm stdout before hang',
      stderrTail: 'prewarm stderr before hang',
    });
    expect(getDependencyStatus('uvx')).toMatchObject({
      kind: 'vector_search_unavailable',
    });

    await expect(mgr.callTool('chroma_list_collections', { limit: 1 })).rejects.toThrow('connection in backoff');
    expect(prewarmSpawnCalls.length).toBe(1);
  });

  it('reports a recovered connection once, for the post-delete cleanup retry (#5664)', async () => {
    const mgr = ChromaMcpManager.getInstance();
    let recoveries = 0;
    const unsubscribe = mgr.onConnectionRecovered(() => {
      recoveries += 1;
    });
    try {
      prewarmSpawnBehavior = 'failure';
      await expect(mgr.callTool('chroma_list_collections', { limit: 1 }))
        .rejects.toBeInstanceOf(ChromaUnavailableError);
      // A failed connection is not a recovery.
      expect(recoveries).toBe(0);

      // The host recovers; the next call reconnects once the backoff is over.
      prewarmSpawnBehavior = 'success';
      (mgr as unknown as { lastConnectionFailureTimestamp: number }).lastConnectionFailureTimestamp = 0;
      await mgr.callTool('chroma_list_collections', { limit: 1 });
      expect(recoveries).toBe(1);

      // A healthy call is not another recovery: one report per lost connection.
      await mgr.callTool('chroma_list_collections', { limit: 1 });
      expect(recoveries).toBe(1);
    } finally {
      unsubscribe();
    }
  });

  it('keeps the MCP 1.6 Pydantic compatibility bound in prewarm and transport launches', async () => {
    const mgr = ChromaMcpManager.getInstance();
    await mgr.callTool('chroma_list_collections', { limit: 1 });
    const prewarmArgs = prewarmSpawnCalls[0].args;
    const transportArgs = transportInstances[0].opts.args;
    for (const args of [prewarmArgs, transportArgs]) {
      expect(args.filter(arg => arg === 'pydantic<2.14')).toHaveLength(1);
      const compatibilityAt = args.indexOf('pydantic<2.14');
      expect(args[compatibilityAt - 1]).toBe('--with');
      expect(compatibilityAt).toBeLessThan(args.indexOf('--from'));
    }
    expect(prewarmArgs.slice(0, -1)).toEqual(transportArgs.slice(0, transportArgs.indexOf('chroma-mcp') + 1));
    expect(prewarmArgs.at(-1)).toBe('--help');
  });

  it('stops spawning uvx after a burst of consecutive prewarm failures (#4108)', async () => {
    // A broken host fails the prewarm the same way every time; before the
    // circuit breaker the only limiter was the reconnect backoff, so the loop
    // ran roughly once a minute for the worker's whole lifetime. Clear the
    // backoff each iteration so the breaker is the only thing that can stop it.
    prewarmSpawnBehavior = 'failure';
    const mgr = ChromaMcpManager.getInstance();
    const clearBackoff = () => {
      (mgr as unknown as { lastConnectionFailureTimestamp: number }).lastConnectionFailureTimestamp = 0;
    };

    for (let attempt = 0; attempt < 8; attempt += 1) {
      clearBackoff();
      await expect(mgr.callTool('chroma_list_collections', { limit: 1 }))
        .rejects.toBeInstanceOf(ChromaUnavailableError);
    }

    // Five spawns fail, then the breaker opens and no further uvx is spawned.
    expect(prewarmSpawnCalls.length).toBe(5);
    expect(
      logEntries.some(entry => entry.message === 'chroma-mcp prewarm circuit breaker open, skipping spawn')
    ).toBe(true);
    expect(getDependencyStatus('uvx')).toMatchObject({ kind: 'vector_search_unavailable' });
    // doctor reads the breaker from the crash state.
    expect(mgr.getCrashState().prewarm).toEqual({ consecutiveFailures: 5, state: 'paused' });
  });

  it('sweeps scratch leaked by earlier failures once a prewarm succeeds (#4108)', async () => {
    // Once UV_LINK_MODE=copy lets installs finish, prewarm stops failing, so a
    // sweep that ran only after a failure would never reclaim the backlog.
    const leaked = path.join(process.env.UV_CACHE_DIR!, 'builds-v0', '.tmpLEAKED');
    mkdirSync(leaked, { recursive: true });
    const dayAgo = new Date(Date.now() - 25 * 60 * 60_000);
    utimesSync(leaked, dayAgo, dayAgo);
    // A drain started by an earlier test's failed prewarm can still be running
    // against that test's cache dir; while it runs, a new sweep request is
    // dropped. Let it finish so the sweep below is this test's own.
    await ChromaMcpManager.waitForUvBuildsScratchSweepForTesting();

    await ChromaMcpManager.getInstance().callTool('chroma_list_collections', { limit: 1 });
    await ChromaMcpManager.waitForUvBuildsScratchSweepForTesting();

    expect(existsSync(leaked)).toBe(false);
  });

  it('resets the prewarm failure count on a success so transient failures do not trip the breaker (#4108)', async () => {
    const mgr = ChromaMcpManager.getInstance();
    const failureCount = () =>
      (mgr as unknown as { consecutivePrewarmFailures: number }).consecutivePrewarmFailures;
    const clearBackoff = () => {
      (mgr as unknown as { lastConnectionFailureTimestamp: number }).lastConnectionFailureTimestamp = 0;
    };

    prewarmSpawnBehavior = 'failure';
    for (let attempt = 0; attempt < 3; attempt += 1) {
      clearBackoff();
      await expect(mgr.callTool('chroma_list_collections', { limit: 1 }))
        .rejects.toBeInstanceOf(ChromaUnavailableError);
    }
    expect(failureCount()).toBe(3);
    expect(prewarmSpawnCalls.length).toBe(3);

    // A single success clears the count, so the next burst starts from zero.
    prewarmSpawnBehavior = 'success';
    clearBackoff();
    await mgr.callTool('chroma_list_collections', { limit: 1 });

    expect(failureCount()).toBe(0);
    expect(prewarmSpawnCalls.length).toBe(4);
  });

  it('recovers once the breaker cooldown elapses and a probe succeeds (#4108)', async () => {
    prewarmSpawnBehavior = 'failure';
    const mgr = ChromaMcpManager.getInstance();
    const internals = mgr as unknown as {
      lastConnectionFailureTimestamp: number;
      prewarmBreakerOpenedAt: number;
      consecutivePrewarmFailures: number;
    };
    const clearBackoff = () => { internals.lastConnectionFailureTimestamp = 0; };

    // Open the breaker.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      clearBackoff();
      await expect(mgr.callTool('chroma_list_collections', { limit: 1 }))
        .rejects.toBeInstanceOf(ChromaUnavailableError);
    }
    expect(prewarmSpawnCalls.length).toBe(5);

    // While still in cooldown, further calls are rejected without a spawn.
    clearBackoff();
    await expect(mgr.callTool('chroma_list_collections', { limit: 1 }))
      .rejects.toThrow('retrying in');
    expect(prewarmSpawnCalls.length).toBe(5);

    // Simulate the cooldown having elapsed; the next call is a half-open probe.
    internals.prewarmBreakerOpenedAt = Date.now() - 11 * 60_000;
    prewarmSpawnBehavior = 'success';
    clearBackoff();
    await mgr.callTool('chroma_list_collections', { limit: 1 });

    expect(prewarmSpawnCalls.length).toBe(6);
    expect(internals.consecutivePrewarmFailures).toBe(0);
    expect(
      logEntries.some(entry => entry.message === 'chroma-mcp prewarm circuit breaker half-open, allowing one probe')
    ).toBe(true);
  });

  it('latches after a bounded number of consecutive failures instead of retrying forever (#4108)', async () => {
    prewarmSpawnBehavior = 'failure';
    const mgr = ChromaMcpManager.getInstance();
    const internals = mgr as unknown as {
      lastConnectionFailureTimestamp: number;
      prewarmBreakerOpenedAt: number;
    };

    // Force every cooldown to appear elapsed so each call becomes a half-open
    // probe; the only thing that can stop the loop is the give-up cap (20).
    for (let attempt = 0; attempt < 23; attempt += 1) {
      internals.lastConnectionFailureTimestamp = 0;
      internals.prewarmBreakerOpenedAt = 0;
      await expect(mgr.callTool('chroma_list_collections', { limit: 1 }))
        .rejects.toBeInstanceOf(ChromaUnavailableError);
    }

    // Twenty spawns fail, then the breaker latches and no further uvx is spawned.
    expect(prewarmSpawnCalls.length).toBe(20);
    expect(
      logEntries.some(entry => entry.message === 'chroma-mcp prewarm circuit breaker latched, restart required')
    ).toBe(true);
    expect(mgr.getCrashState().prewarm).toEqual({ consecutiveFailures: 20, state: 'stopped' });
  }, 30_000);

  it('classifies a mid-handshake transport death as ChromaUnavailableError without error-tracking noise', async () => {
    const mgr = ChromaMcpManager.getInstance();
    // The MCP SDK throws a bare `Error: Not connected` when the subprocess dies
    // between `initialize` and `notifications/initialized`.
    connectImpl = async () => {
      throw new Error('Not connected');
    };

    const failure = await mgr.callTool('chroma_list_collections', { limit: 1 }).catch(error => error);

    expect(failure).toBeInstanceOf(ChromaUnavailableError);
    expect((failure as Error).message).toContain('Not connected');
    // Logged at warn, not error, so the transient failure never reaches the
    // error sink (captureException).
    expect(logEntries.some(entry => entry.level === 'error' && entry.message === 'Connection attempt failed')).toBe(false);
    expect(logEntries.some(entry => entry.level === 'warn' && entry.message === 'Connection attempt failed; Chroma unavailable')).toBe(true);
    expect(getDependencyStatus('chroma')).toMatchObject({
      dependency: 'chroma',
      kind: 'vector_search_unavailable',
    });
  });

  it('captures a bounded chroma-mcp stderr tail on MCP connect failure', async () => {
    const mgr = ChromaMcpManager.getInstance();
    const stderrPayload = `head-${'x'.repeat(2500)}-stderr-tail-marker`;
    connectImpl = async (transport) => {
      transport.stderr.write(stderrPayload);
      throw new Error('handshake failed');
    };

    await expect(mgr.callTool('chroma_list_collections', { limit: 1 })).rejects.toThrow('handshake failed');

    const warning = logEntries.find(entry => entry.message === 'Connection failed, killing subprocess tree to prevent zombie');
    const stderrTail = warning?.meta?.stderrTail;
    expect(typeof stderrTail).toBe('string');
    expect((stderrTail as string).length).toBeLessThanOrEqual(2048);
    expect(stderrTail).toContain('stderr-tail-marker');
    expect(stderrTail).not.toContain('head-');
  });

  it('holds a writer lock for local persistent Chroma and releases it on stop()', async () => {
    const mgr = ChromaMcpManager.getInstance();

    await mgr.callTool('chroma_list_collections', { limit: 1 });

    expect(existsSync(chromaWriterLockPath())).toBe(true);
    const lock = JSON.parse(readFileSync(chromaWriterLockPath(), 'utf-8'));
    expect(lock).toMatchObject({
      pid: process.pid,
      dataDir: path.resolve(mockedChromaDir),
    });
    expect(typeof lock.ownerId).toBe('string');
    expect(getDependencyStatus('chroma')).toBeNull();

    await mgr.stop();

    expect(existsSync(chromaWriterLockPath())).toBe(false);
  });

  it('keeps the writer lock until unexpected-close tree cleanup finishes', async () => {
    const cleanupStartedForPids: number[] = [];
    let finishCleanup: (() => void) | null = null;

    killProcessTreeOverride = async (pid: number) => {
      cleanupStartedForPids.push(pid);
      await new Promise<void>((resolve) => {
        finishCleanup = resolve;
      });
    };

    try {
      const mgr = ChromaMcpManager.getInstance();

      await mgr.callTool('chroma_list_collections', { limit: 1 });
      expect(existsSync(chromaWriterLockPath())).toBe(true);

      const firstPid = transportInstances[0]._process.pid;
      transportInstances[0].onclose?.();

      await waitForCondition(() => cleanupStartedForPids.includes(firstPid));
      expect(existsSync(chromaWriterLockPath())).toBe(true);

      finishCleanup?.();
      await waitForCondition(() => !existsSync(chromaWriterLockPath()));
    } finally {
      finishCleanup?.();
      killProcessTreeOverride = null;
    }
  });

  it('replaces a null-token Chroma writer lock whose live PID now runs a different program', async () => {
    // The lock was written without a start token (identity capture failed), and
    // its PID now belongs to an unrelated program: PID reuse, common on Windows.
    // Without the process-name check this wedged vector sync until manual cleanup.
    const reused = process.platform === 'win32'
      ? realChildProcess.spawn('cmd.exe', ['/c', 'ping -n 30 127.0.0.1 >NUL'], { stdio: 'ignore', windowsHide: true })
      : realChildProcess.spawn('sleep', ['30'], { stdio: 'ignore' });
    try {
      mkdirSync(mockedChromaDir, { recursive: true });
      writeFileSync(chromaWriterLockPath(), JSON.stringify({
        pid: reused.pid,
        ownerId: 'long-gone-worker-owner',
        dataDir: mockedChromaDir,
        acquiredAt: new Date().toISOString(),
        startToken: null,
      }, null, 2));
      const mgr = ChromaMcpManager.getInstance();

      await mgr.callTool('chroma_list_collections', { limit: 1 });

      const lock = JSON.parse(readFileSync(chromaWriterLockPath(), 'utf-8'));
      expect(lock.pid).toBe(process.pid);
      expect(lock.ownerId).not.toBe('long-gone-worker-owner');
      expect(transportInstances.length).toBe(1);
    } finally {
      reused.kill();
    }
  });

  it('keeps a null-token Chroma writer lock whose live PID runs the writer runtime, regardless of timestamps', async () => {
    // Same runtime as a writer -> cannot prove reuse -> keep the lock. A lock
    // dated in the future (clock rollback) must not change that.
    mkdirSync(mockedChromaDir, { recursive: true });
    writeFileSync(chromaWriterLockPath(), JSON.stringify({
      pid: process.pid,
      ownerId: 'other-worker-owner',
      dataDir: mockedChromaDir,
      acquiredAt: new Date(Date.now() + 3_600_000).toISOString(),
      startToken: null,
    }, null, 2));
    const mgr = ChromaMcpManager.getInstance();

    await expect(mgr.callTool('chroma_list_collections', { limit: 1 })).rejects.toThrow('already owned by PID');
    expect(transportInstances.length).toBe(0);
  });

  it('keeps a legacy null-token lock (no processName) whose live PID runs another JS runtime', async () => {
    // Older locks do not record the writer's runtime. A Node-owned lock checked
    // from Bun (or the reverse) must not be mistaken for PID reuse.
    const other = realChildProcess.spawn('node', ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore', windowsHide: true });
    try {
      mkdirSync(mockedChromaDir, { recursive: true });
      writeFileSync(chromaWriterLockPath(), JSON.stringify({
        pid: other.pid,
        ownerId: 'node-worker-owner',
        dataDir: mockedChromaDir,
        acquiredAt: new Date().toISOString(),
        startToken: null,
      }, null, 2));
      const mgr = ChromaMcpManager.getInstance();

      await expect(mgr.callTool('chroma_list_collections', { limit: 1 })).rejects.toThrow('already owned by PID');
      expect(transportInstances.length).toBe(0);
    } finally {
      other.kill();
    }
  });

  it('allows a new manager instance in this process to re-acquire its writer lock', async () => {
    const firstManager = ChromaMcpManager.getInstance();
    await firstManager.callTool('chroma_list_collections', { limit: 1 });
    const firstOwnerId = (firstManager as unknown as { chromaWriterOwnerId: string }).chromaWriterOwnerId;

    await ChromaMcpManager.reset();
    writeChromaWriterLock(process.pid, firstOwnerId);

    const secondManager = ChromaMcpManager.getInstance();
    await secondManager.callTool('chroma_list_collections', { limit: 1 });

    expect(transportInstances.length).toBe(2);
    expect(existsSync(chromaWriterLockPath())).toBe(true);
  });

  it('replaces an unreadable Chroma writer lock once it is past the write grace period (#3916)', async () => {
    mkdirSync(mockedChromaDir, { recursive: true });
    writeFileSync(chromaWriterLockPath(), '');
    const stale = new Date(Date.now() - 60_000);
    utimesSync(chromaWriterLockPath(), stale, stale);
    const mgr = ChromaMcpManager.getInstance();

    await mgr.callTool('chroma_list_collections', { limit: 1 });

    const lock = JSON.parse(readFileSync(chromaWriterLockPath(), 'utf-8'));
    expect(lock.pid).toBe(process.pid);
    expect(transportInstances.length).toBe(1);
  });

  it('still refuses a freshly written unreadable Chroma writer lock', async () => {
    mkdirSync(mockedChromaDir, { recursive: true });
    writeFileSync(chromaWriterLockPath(), '');
    const mgr = ChromaMcpManager.getInstance();

    await expect(mgr.callTool('chroma_list_collections', { limit: 1 })).rejects.toThrow('is unreadable');

    expect(existsSync(chromaWriterLockPath())).toBe(true);
    expect(transportInstances.length).toBe(0);
  });

  it('does not reap a live Chroma writer lock when statSync fails transiently (#4951)', async () => {
    writeChromaWriterLock(process.pid, 'other-worker-owner');
    const lockPath = chromaWriterLockPath();
    const realStatSync = fs.statSync;
    fs.statSync = ((targetPath: fs.PathLike, options?: fs.StatSyncOptions) => {
      if (String(targetPath) === lockPath) {
        throw Object.assign(new Error(`EMFILE: too many open files, stat '${lockPath}'`), { code: 'EMFILE' });
      }
      return realStatSync(targetPath, options as any);
    }) as typeof fs.statSync;

    try {
      const mgr = ChromaMcpManager.getInstance();
      await expect(mgr.callTool('chroma_list_collections', { limit: 1 }))
        .rejects.toThrow('is unreadable; refusing to start a second writer');
    } finally {
      fs.statSync = realStatSync;
    }

    expect(transportInstances.length).toBe(0);
    expect(existsSync(lockPath)).toBe(true);
    const lock = JSON.parse(readFileSync(lockPath, 'utf-8'));
    expect(lock.ownerId).toBe('other-worker-owner');
  });

  it('preserves remote mutation concurrency', async () => {
    mockedSettings = {
      CLAUDE_MEM_CHROMA_MODE: 'remote',
    };
    const mgr = ChromaMcpManager.getInstance();
    const mutationReleases: Array<() => void> = [];
    callToolImpl = async request => {
      if (request?.name === 'chroma_add_documents') {
        await new Promise<void>(resolve => mutationReleases.push(resolve));
      }
      return { content: [{ type: 'text', text: '{}' }] };
    };

    const firstMutation = mgr.callTool('chroma_add_documents', { ids: ['one'] });
    const secondMutation = mgr.callTool('chroma_add_documents', { ids: ['two'] });
    await waitForCondition(() => mutationReleases.length === 2);

    mutationReleases.forEach(release => release());
    await Promise.all([firstMutation, secondMutation]);

    expect(existsSync(chromaWriterLockPath())).toBe(false);
    const connectLog = logEntries.find(entry => entry.message === 'Connecting to chroma-mcp via MCP stdio');
    expect(connectLog?.meta?.args).toContain('--client-type http');
    expect(connectLog?.meta?.args).not.toContain('--data-dir');
  });
});

describe('ChromaMcpManager store record (refs #3012)', () => {
  beforeEach(async () => {
    await ChromaMcpManager.reset();
    resetState();
  });

  it('[reproduction] Newer-epoch store record refuses the local writer', async () => {
    // Seed a record stamped with epoch 2 (strictly above the shipped CHROMA_WRITER_EPOCH = 1).
    // Record JSON: {"writerEpoch":2,"claudeMemVersion":"13.99.0",...}
    writeChromaStoreRecord({ writerEpoch: 2, claudeMemVersion: '13.99.0', chromadbVersion: '1.6.0' });
    const mgr = ChromaMcpManager.getInstance();

    await expect(mgr.callTool('chroma_list_collections', { limit: 1 }))
      .rejects.toThrow(/epoch 2.*epoch 1/);

    expect(transportInstances.length).toBe(0);
    expect(existsSync(chromaWriterLockPath())).toBe(false);
    const chromaStatus = getDependencyStatus('chroma');
    expect(chromaStatus).not.toBeNull();
    expect(chromaStatus?.dependency).toBe('chroma');
    expect(chromaStatus?.kind).toBe('vector_search_unavailable');
    // Message must name both epochs and the recorded writer identity.
    expect(chromaStatus?.message ?? '').toContain('epoch 2');
    expect(chromaStatus?.message ?? '').toContain('epoch 1');
    expect(chromaStatus?.message ?? '').toContain('13.99.0');
    // The engine that wrote the store is named too, so the refusal explains itself.
    expect(chromaStatus?.message ?? '').toContain('chromadb 1.6.0');
    // Remediation is attached separately; not concatenated into the message.
    expect(chromaStatus?.message ?? '').not.toContain('Stop the other');
  });

  it.each([
    ['Equal-epoch store record connects and refreshes provenance', { writerEpoch: 1 }, true, false],
    ['Missing store record on an existing installation connects and stamps', null, false, false],
    ['Older-epoch store record connects and upgrades the epoch', { writerEpoch: 0 }, false, false],
    ['A record from before the engine version was stamped fails open and gains it', { writerEpoch: 1 }, false, true],
  ] as const)('%s', async (_name, seed, refresh, legacy) => {
    const before = new Date(Date.now() - 1000).toISOString();
    if (seed) {
      writeChromaStoreRecord({ ...seed, ...(refresh ? { updatedAt: before } : {}) });
      if (legacy) {
        expect(JSON.parse(readFileSync(chromaStoreRecordPath(), 'utf-8')).chromadbVersion).toBeUndefined();
      }
    } else {
      expect(existsSync(chromaStoreRecordPath())).toBe(false);
    }
    await ChromaMcpManager.getInstance().callTool('chroma_list_collections', { limit: 1 });

    expect(transportInstances.length).toBe(1);
    expect(existsSync(chromaStoreRecordPath())).toBe(true);
    const record = JSON.parse(readFileSync(chromaStoreRecordPath(), 'utf-8'));
    expect(record.writerEpoch).toBe(1);
    if (refresh) expect(record.updatedAt > before).toBe(true);
    if (legacy) expect(record.chromadbVersion).toBe('1.5.9');
  });

  it.each([
    ['Malformed store record fails open and is rewritten', 'not-json-{{{{', null],
    ['Store record with non-integer writerEpoch fails open and is rewritten', { writerEpoch: 'two' }, null],
    ['Oversized store record fails open without parsing', 'x'.repeat(65 * 1024), 'exceeds'],
    ['Store record at a non-file path fails open (POSIX only)', null, 'not a regular file'],
  ] as const)('%s', async (_name, seed, reason) => {
    // FIFOs don't exist on Windows; statSync().isFile() is the guard being tested.
    if (seed === null && process.platform === 'win32') return;
    mkdirSync(mockedChromaDir, { recursive: true });
    if (seed === null) realChildProcess.execSync(`mkfifo '${chromaStoreRecordPath()}'`);
    else if (typeof seed === 'string') writeFileSync(chromaStoreRecordPath(), seed);
    else writeChromaStoreRecord(seed);
    await ChromaMcpManager.getInstance().callTool('chroma_list_collections', { limit: 1 });

    expect(transportInstances.length).toBe(1);
    const warn = logEntries.find(e => e.message === 'Chroma store record is damaged; connecting anyway');
    expect(warn).toBeDefined();
    if (reason) expect(warn?.meta?.reason).toContain(reason);
    else {
      expect(existsSync(chromaStoreRecordPath())).toBe(true);
      expect(JSON.parse(readFileSync(chromaStoreRecordPath(), 'utf-8')).writerEpoch).toBe(1);
    }
  });

  it('Record write failure logs and continues without aborting the connection', async () => {
    // Block the temp-file path so writeFileSync throws EISDIR.
    mkdirSync(path.join(mockedChromaDir, '.claude-mem-chroma-store.json.tmp'), { recursive: true });
    const mgr = ChromaMcpManager.getInstance();

    await mgr.callTool('chroma_list_collections', { limit: 1 });

    expect(transportInstances.length).toBe(1);
    const warn = logEntries.find(e => e.message === 'Failed to write Chroma store record; connecting anyway');
    expect(warn).toBeDefined();
  });

  it('Remote Chroma mode writes and reads no store record', async () => {
    mockedSettings = { CLAUDE_MEM_CHROMA_MODE: 'remote' };
    const mgr = ChromaMcpManager.getInstance();

    await mgr.callTool('chroma_list_collections', { limit: 1 });

    expect(existsSync(chromaStoreRecordPath())).toBe(false);
    expect(existsSync(chromaWriterLockPath())).toBe(false);
    const connectLog = logEntries.find(entry => entry.message === 'Connecting to chroma-mcp via MCP stdio');
    expect(connectLog?.meta?.args).toContain('--client-type http');
    expect(connectLog?.meta?.args).not.toContain('--data-dir');
  });

  it('Writer lock live-owner refusal unchanged', async () => {
    writeChromaWriterLock(process.pid, 'other-worker-owner');
    writeChromaStoreRecord({ writerEpoch: 1 });
    const mgr = ChromaMcpManager.getInstance();

    await expect(mgr.callTool('chroma_list_collections', { limit: 1 })).rejects.toThrow('already owned by PID');

    expect(transportInstances.length).toBe(0);
    expect(getDependencyStatus('chroma')).toMatchObject({
      dependency: 'chroma',
      kind: 'vector_search_unavailable',
      message: expect.stringContaining('already owned by PID'),
    });
  });

  it('Writer lock stale reap unchanged', async () => {
    const stalePid = 999_998_312;
    deadPids.add(stalePid);
    writeChromaWriterLock(stalePid, 'dead-worker-owner');
    // Seed a record with an old updatedAt so we can confirm the record was
    // refreshed after the reap, not just left at the seeded value.
    const staleUpdatedAt = new Date(Date.now() - 5000).toISOString();
    writeChromaStoreRecord({ writerEpoch: 1, updatedAt: staleUpdatedAt });
    const mgr = ChromaMcpManager.getInstance();

    await mgr.callTool('chroma_list_collections', { limit: 1 });

    const lock = JSON.parse(readFileSync(chromaWriterLockPath(), 'utf-8'));
    expect(lock.pid).toBe(process.pid);
    expect(lock.ownerId).not.toBe('dead-worker-owner');
    expect(transportInstances.length).toBe(1);
    const record = JSON.parse(readFileSync(chromaStoreRecordPath(), 'utf-8'));
    expect(record.writerEpoch).toBe(1);
    // Confirm the record was actually written after the reap, not just left at the seed.
    expect(record.updatedAt > staleUpdatedAt).toBe(true);
  });

  it('stop() releases the lock and preserves the store record', async () => {
    const mgr = ChromaMcpManager.getInstance();

    await mgr.callTool('chroma_list_collections', { limit: 1 });
    expect(existsSync(chromaStoreRecordPath())).toBe(true);

    await mgr.stop();

    expect(existsSync(chromaWriterLockPath())).toBe(false);
    expect(existsSync(chromaStoreRecordPath())).toBe(true);
    const record = JSON.parse(readFileSync(chromaStoreRecordPath(), 'utf-8'));
    expect(record.writerEpoch).toBe(1);
  });

  it('Store record carries launcher provenance', async () => {
    const mgr = ChromaMcpManager.getInstance();

    await mgr.callTool('chroma_list_collections', { limit: 1 });

    expect(existsSync(chromaStoreRecordPath())).toBe(true);
    const record = JSON.parse(readFileSync(chromaStoreRecordPath(), 'utf-8'));
    expect(record.chromaMcpVersion).toBe('0.2.6');
    expect(record.depOverrides).toEqual(['onnxruntime>=1.20', 'protobuf<7', 'chromadb==1.5.9', 'pydantic<2.14']);
    // The engine version is read from the launcher pin, never kept separately.
    expect(record.chromadbVersion).toBe('1.5.9');
    expect(record.depOverrides).toContain(`chromadb==${record.chromadbVersion}`);
    expect(record.clientType).toBe('persistent');
    expect(typeof record.claudeMemVersion).toBe('string');
    expect(record.claudeMemVersion.length).toBeGreaterThan(0);
  });
});

describe('chroma-mcp is started at low priority via nice', () => {
  const NICE_KEY = 'CLAUDE_MEM_CHROMA_PROCESS_NICE';
  let niceProbeCalls: NodeJS.Platform[] = [];

  beforeEach(async () => {
    await ChromaMcpManager.reset();
    resetState();
    niceProbeCalls = [];
    ChromaMcpManager.setNiceAvailabilityProbeForTesting((_env, platform) => {
      niceProbeCalls.push(platform);
      return true;
    });
    // Isolate nice-wrapping assertions from Linux taskset wrapping.
    ChromaMcpManager.setTasksetAvailabilityProbeForTesting(() => false);
  });

  afterAll(() => {
    ChromaMcpManager.setNiceAvailabilityProbeForTesting(null);
    ChromaMcpManager.setTasksetAvailabilityProbeForTesting(null);
  });

  async function connect(): Promise<void> {
    await ChromaMcpManager.getInstance().callTool('chroma_list_collections', { limit: 1 });
  }

  function expectUnwrapped(command: string, args: string[]): void {
    expect(command).not.toBe('nice');
    expect(args[0]).not.toBe('-n');
    expect(path.basename(command).replace(/\.exe$/, '')).toBe('uvx');
  }

  it('7. wraps the transport spawn as `nice -n 10 uvx ...` on linux when nice is available', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux' });
    await connect();
    const { command, args } = transportInstances[0].opts;
    expect(command).toBe('nice');
    expect(args.slice(0, 3)).toEqual(['-n', '10', 'uvx']);
    expect(args).toContain('chroma-mcp');
  });

  it('7. honours a configured niceness', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux' });
    mockedSettings = { [NICE_KEY]: '5' };
    await connect();
    expect(transportInstances[0].opts.command).toBe('nice');
    expect(transportInstances[0].opts.args.slice(0, 3)).toEqual(['-n', '5', 'uvx']);
  });

  it('8. leaves the command unchanged on win32', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    await connect();
    expectUnwrapped(transportInstances[0].opts.command, transportInstances[0].opts.args);
    expectUnwrapped(prewarmSpawnCalls[0].command, prewarmSpawnCalls[0].args);
  });

  it('8. leaves the command unchanged when the setting is 0', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux' });
    mockedSettings = { [NICE_KEY]: '0' };
    await connect();
    expectUnwrapped(transportInstances[0].opts.command, transportInstances[0].opts.args);
    expectUnwrapped(prewarmSpawnCalls[0].command, prewarmSpawnCalls[0].args);
  });

  it('8. leaves the command unchanged when nice cannot be resolved', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux' });
    ChromaMcpManager.setNiceAvailabilityProbeForTesting(() => false);
    await connect();
    expectUnwrapped(transportInstances[0].opts.command, transportInstances[0].opts.args);
    expectUnwrapped(prewarmSpawnCalls[0].command, prewarmSpawnCalls[0].args);
  });

  it('9. wraps the prewarm spawn identically to the transport spawn', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux' });
    await connect();
    expect(prewarmSpawnCalls).toHaveLength(1);
    const prewarm = prewarmSpawnCalls[0];
    const transport = transportInstances[0].opts;
    expect(prewarm.command).toBe('nice');
    expect(prewarm.args.slice(0, 3)).toEqual(['-n', '10', 'uvx']);
    expect(prewarm.command).toBe(transport.command);
    expect(prewarm.args.slice(0, -1)).toEqual(transport.args.slice(0, transport.args.indexOf('chroma-mcp') + 1));
    expect(prewarm.args.at(-1)).toBe('--help');
  });

  for (const bad of ['abc', '-1', '20', '5.5']) {
    it(`10. falls back to niceness 10 with a warning for invalid value ${JSON.stringify(bad)}`, async () => {
      Object.defineProperty(process, 'platform', { value: 'linux' });
      mockedSettings = { [NICE_KEY]: bad };
      await connect();
      expect(transportInstances[0].opts.command).toBe('nice');
      expect(transportInstances[0].opts.args.slice(0, 3)).toEqual(['-n', '10', 'uvx']);
      expect(prewarmSpawnCalls[0].args.slice(0, 3)).toEqual(['-n', '10', 'uvx']);
      const warnings = logEntries.filter(entry => entry.level === 'warn'
        && JSON.stringify([entry.message, entry.meta]).includes(NICE_KEY));
      expect(warnings).toHaveLength(1);
    });
  }

  describe('real PATH probe (no injected probe)', () => {
    const originalPath = process.env.PATH;
    let dirs: string[] = [];

    beforeEach(() => {
      ChromaMcpManager.setNiceAvailabilityProbeForTesting(null);
      Object.defineProperty(process, 'platform', { value: 'linux' });
    });

    afterAll(() => {
      if (originalPath === undefined) delete process.env.PATH;
      else process.env.PATH = originalPath;
      for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
    });

    function pathDir(niceMode?: number): string {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'chroma-nice-path-'));
      dirs.push(dir);
      if (niceMode !== undefined) {
        writeFileSync(path.join(dir, 'nice'), '#!/bin/sh\n', { mode: niceMode });
        fs.chmodSync(path.join(dir, 'nice'), niceMode);
      }
      return dir;
    }

    it('wraps when an executable nice is on the spawn PATH', async () => {
      process.env.PATH = pathDir(0o755);
      await connect();
      expect(transportInstances[0].opts.command).toBe('nice');
    });

    it('does not wrap when PATH has no nice', async () => {
      process.env.PATH = pathDir();
      await connect();
      expectUnwrapped(transportInstances[0].opts.command, transportInstances[0].opts.args);
    });

    it('does not wrap when nice exists but is not executable', async () => {
      process.env.PATH = pathDir(0o644);
      await connect();
      expectUnwrapped(transportInstances[0].opts.command, transportInstances[0].opts.args);
    });

    it('does not wrap when PATH is empty', async () => {
      process.env.PATH = '';
      await connect();
      expectUnwrapped(transportInstances[0].opts.command, transportInstances[0].opts.args);
    });

    it('does not wrap when PATH is absent', async () => {
      delete process.env.PATH;
      await connect();
      expectUnwrapped(transportInstances[0].opts.command, transportInstances[0].opts.args);
    });
  });

  it('accepts a JSON number niceness from settings.json', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux' });
    mockedSettings = { [NICE_KEY]: 5 as unknown as string };
    await connect();
    expect(transportInstances[0].opts.command).toBe('nice');
    expect(transportInstances[0].opts.args.slice(0, 3)).toEqual(['-n', '5', 'uvx']);
    expect(logEntries.some(entry => entry.level === 'warn' && JSON.stringify([entry.message, entry.meta]).includes(NICE_KEY))).toBe(false);
  });

  it('accepts a JSON number prewarm timeout from settings.json', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux' });
    mockedSettings = { CLAUDE_MEM_CHROMA_PREWARM_TIMEOUT_MS: 120000 as unknown as string };
    await connect();
    const prewarmLog = logEntries.find(entry => entry.message === 'Prewarming chroma-mcp uvx environment');
    expect(prewarmLog?.meta).toMatchObject({ timeoutMs: 120000 });
    expect(logEntries.some(entry => entry.level === 'warn' && JSON.stringify([entry.message, entry.meta]).includes('PREWARM_TIMEOUT'))).toBe(false);
  });

  it('10. accepts the bounds 0 and 19 without warning', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux' });
    mockedSettings = { [NICE_KEY]: '19' };
    await connect();
    expect(transportInstances[0].opts.args.slice(0, 3)).toEqual(['-n', '19', 'uvx']);
    expect(logEntries.some(entry => entry.level === 'warn' && JSON.stringify([entry.message, entry.meta]).includes(NICE_KEY))).toBe(false);
  });
});

describe('chroma-mcp resolve is frozen with --exclude-newer (#3610)', () => {
  const KEY = 'CLAUDE_MEM_CHROMA_EXCLUDE_NEWER';
  const RELEASE_CUTOFF = '2026-11-25T00:00:00Z';

  const savedUvExcludeNewer = process.env.UV_EXCLUDE_NEWER;

  beforeEach(async () => {
    await ChromaMcpManager.reset();
    resetState();
    // An exported UV_EXCLUDE_NEWER makes the launcher omit the flag.
    delete process.env.UV_EXCLUDE_NEWER;
  });

  afterAll(() => {
    if (savedUvExcludeNewer === undefined) delete process.env.UV_EXCLUDE_NEWER;
    else process.env.UV_EXCLUDE_NEWER = savedUvExcludeNewer;
  });

  async function launches(): Promise<string[][]> {
    await ChromaMcpManager.getInstance().callTool('chroma_list_collections', { limit: 1 });
    return [prewarmSpawnCalls[0].args, transportInstances[0].opts.args];
  }

  function cutoffOf(args: string[]): string | null {
    const at = args.indexOf('--exclude-newer');
    if (at === -1) return null;
    // A uvx option, so it must come before the tool spec.
    expect(at).toBeLessThan(args.indexOf('--from'));
    return args[at + 1];
  }

  function excludeNewerWarnings() {
    return logEntries.filter(entry => entry.level === 'warn' && JSON.stringify([entry.message, entry.meta]).includes(KEY));
  }

  for (const [label, settings] of [
    ['unset', {}],
    ['the default sentinel', { [KEY]: 'default' }],
  ] as const) {
    it(`passes the release cutoff to prewarm and transport when ${label}`, async () => {
      mockedSettings = { ...settings };
      for (const args of await launches()) {
        expect(args.filter(arg => arg === '--exclude-newer')).toHaveLength(1);
        expect(cutoffOf(args)).toBe(RELEASE_CUTOFF);
      }
      expect(excludeNewerWarnings()).toHaveLength(0);
    });
  }

  it('leaves the cutoff to a UV_EXCLUDE_NEWER the user already exported', async () => {
    process.env.UV_EXCLUDE_NEWER = '2026-10-01T00:00:00Z';
    mockedSettings = { [KEY]: 'default' };
    for (const args of await launches()) {
      expect(args).not.toContain('--exclude-newer');
    }
  });

  it('drops the flag for mirrors without upload times when set to ""', async () => {
    mockedSettings = { [KEY]: '' };
    for (const args of await launches()) {
      expect(args).not.toContain('--exclude-newer');
      expect(args).toContain('--from');
    }
    expect(excludeNewerWarnings()).toHaveLength(0);
  });

  for (const [custom, passed] of [
    ['2026-12-01', '2026-12-01'],
    ['2026-12-01T08:30:00+08:00', '2026-12-01T08:30:00+08:00'],
    ['2026-12-01T08:30:00.5Z', '2026-12-01T08:30:00.5Z'],
    ['2026-12-01t08:30:00z', '2026-12-01T08:30:00Z'],
    ['2026-12-01T08:30:00.123456789Z', '2026-12-01T08:30:00.123456789Z'],
  ]) {
    it(`uses a configured cutoff ${custom}`, async () => {
      mockedSettings = { [KEY]: `  ${custom} ` };
      for (const args of await launches()) {
        expect(cutoffOf(args)).toBe(passed);
      }
      expect(excludeNewerWarnings()).toHaveLength(0);
    });
  }

  for (const bad of ['--index-url=https://example.invalid', 'yesterday', '2026-02-30', '2026-11-25T24:00:00Z', '2026-11-25 00:00:00', '2026-11-25T00:00:00.1234567890Z', '9999-12-31', '0099-01-01', '2026-12-01T08:30:60Z', '   ', 20261125, [], {}, false, null]) {
    it(`falls back to the release cutoff with a warning for ${JSON.stringify(bad)}`, async () => {
      mockedSettings = { [KEY]: bad as unknown as string };
      for (const args of await launches()) {
        expect(cutoffOf(args)).toBe(RELEASE_CUTOFF);
        expect(args).not.toContain(String(bad));
      }
      // One warning per launch-args build; prewarm reuses the transport's args.
      expect(excludeNewerWarnings()).toHaveLength(1);
    });
  }

  async function failedPrewarmMessage(): Promise<string> {
    prewarmSpawnBehavior = 'failure';
    const error = await ChromaMcpManager.getInstance()
      .callTool('chroma_list_collections', { limit: 1 })
      .then(() => null, (thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(ChromaUnavailableError);
    return (error as ChromaUnavailableError).message;
  }

  it('says how to turn the cutoff off when an install with the cutoff exits non-zero', async () => {
    mockedSettings = {};
    const message = await failedPrewarmMessage();

    expect(prewarmSpawnCalls[0].args).toContain('--exclude-newer');
    expect(message).toContain('prewarm exited with code 1');
    expect(message).toContain(`set ${KEY} to ""`);
    // The same text is what `claude-mem doctor` and the health endpoint show.
    expect(getDependencyStatus('uvx')?.message).toBe(message);
    const warning = logEntries.find(entry => entry.message === 'chroma-mcp uvx prewarm failed');
    expect(String(warning?.meta?.hint)).toContain(`set ${KEY} to ""`);
  });

  it('keeps the hint once the circuit breaker message replaces the failure in the uvx status', async () => {
    mockedSettings = {};
    prewarmSpawnBehavior = 'failure';
    const mgr = ChromaMcpManager.getInstance();
    for (let attempt = 0; attempt < 6; attempt += 1) {
      // Skip the reconnect backoff so the breaker is what answers the sixth call.
      (mgr as unknown as { lastConnectionFailureTimestamp: number }).lastConnectionFailureTimestamp = 0;
      await expect(mgr.callTool('chroma_list_collections', { limit: 1 }))
        .rejects.toBeInstanceOf(ChromaUnavailableError);
    }

    expect(prewarmSpawnCalls.length).toBe(5);
    const status = getDependencyStatus('uvx');
    expect(status?.message).toContain('prewarm paused after 5 consecutive failures');
    expect(status?.message).toContain(`set ${KEY} to ""`);
  });

  it('gives no cutoff hint when no cutoff was sent', async () => {
    mockedSettings = { [KEY]: '' };
    const message = await failedPrewarmMessage();

    expect(prewarmSpawnCalls[0].args).not.toContain('--exclude-newer');
    expect(message).toContain('prewarm exited with code 1');
    expect(message).not.toContain(KEY);
    expect(getDependencyStatus('uvx')?.message).not.toContain(KEY);
    const warning = logEntries.find(entry => entry.message === 'chroma-mcp uvx prewarm failed');
    expect(warning?.meta).not.toHaveProperty('hint');
  });

  it('gives no cutoff hint when the install timed out instead of exiting', async () => {
    process.env.CLAUDE_MEM_CHROMA_PREWARM_TIMEOUT_MS = '5';
    mockedSettings = {};
    prewarmSpawnBehavior = 'timeout';
    const error = await ChromaMcpManager.getInstance()
      .callTool('chroma_list_collections', { limit: 1 })
      .then(() => null, (thrown: unknown) => thrown);

    expect(prewarmSpawnCalls[0].args).toContain('--exclude-newer');
    expect((error as Error).message).toContain('prewarm timed out after 5ms');
    expect((error as Error).message).not.toContain(KEY);
  });
});

// Restore the real process.kill once the test module finishes evaluating any
// late-arriving microtasks.
process.on('exit', () => {
  process.kill = realProcessKill;
});
