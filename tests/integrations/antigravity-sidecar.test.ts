import { afterEach, describe, expect, it } from 'bun:test';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';

const REPO_ROOT = path.resolve(import.meta.dir, '../..');
const SIDECAR_DIR = path.join(REPO_ROOT, 'packages', 'antigravity-plugin', 'sidecars', 'worker');
const SIDECAR_JSON_PATH = path.join(SIDECAR_DIR, 'sidecar.json');
const RUN_WORKER_PATH = path.join(SIDECAR_DIR, 'run-worker.cjs');

const {
  WorkerSidecarSupervisor,
  checkExistingWorker,
  isProcessAlive,
} = require(RUN_WORKER_PATH);

const tempDirs: string[] = [];
const activeSupervisors: Array<{ stop: () => Promise<void> }> = [];
const activeServers: http.Server[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function startHealthServer(): Promise<{ server: http.Server; port: number; close: () => Promise<void> }> {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      if (req.url === '/api/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok', version: '17.18.1' }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') return reject(new Error('No bound port'));
      activeServers.push(server);
      resolve({
        server,
        port: addr.port,
        close: () => new Promise<void>(done => server.close(() => done())),
      });
    });
    server.on('error', reject);
  });
}

function createFakeWorkerScript(dir: string, exitAfterMs?: number): string {
  const scriptPath = path.join(dir, 'fake-worker.cjs');
  const markerPath = path.join(dir, 'spawn-count.txt');
  writeFileSync(scriptPath, `
const fs = require('node:fs');
const http = require('node:http');
const port = Number(process.env.CLAUDE_MEM_WORKER_PORT || 0);
fs.appendFileSync(${JSON.stringify(markerPath)}, process.pid + '\\n');
const server = http.createServer((req, res) => {
  if (req.url === '/api/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"status":"ok"}');
    return;
  }
  res.writeHead(404);
  res.end();
});
server.listen(port, '127.0.0.1');
${exitAfterMs ? `setTimeout(() => process.exit(1), ${exitAfterMs});` : ''}
process.on('SIGTERM', () => { server.close(() => process.exit(0)); });
`);
  return scriptPath;
}

async function waitFor(predicate: () => boolean | Promise<boolean>, timeoutMs = 4500, intervalMs = 40): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise(resolve => setTimeout(resolve, intervalMs));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
}

afterEach(async () => {
  while (activeSupervisors.length > 0) {
    await activeSupervisors.pop()!.stop();
  }
  while (activeServers.length > 0) {
    const srv = activeServers.pop()!;
    await new Promise<void>(resolve => srv.close(() => resolve()));
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('WS-4: Antigravity Plugin Sidecar manifest & singleton supervisor', () => {
  it('sidecar.json is minimal (no agent_permissions, no arguments) and path-portable', () => {
    const sidecar = JSON.parse(readFileSync(SIDECAR_JSON_PATH, 'utf8'));
    expect(sidecar.display_name).toBe('CMEM Memory Worker');
    expect(sidecar.command).toBe('node');
    expect(sidecar.args).toEqual(['./run-worker.cjs']);
    expect(sidecar.restart_policy).toBe('on-failure');
    expect(sidecar.env).toEqual({ CLAUDE_MEM_SUPERVISED_BY: 'antigravity-sidecar' });
    expect(sidecar.agent_permissions).toBeUndefined();
    expect(sidecar.arguments).toBeUndefined();
  });

  it('attaches cleanly to an already-running worker without spawning a duplicate or killing it on stop', async () => {
    const dataDir = makeTempDir('cmem-sidecar-attach-');
    const external = await startHealthServer();
    writeFileSync(path.join(dataDir, 'worker.pid'), JSON.stringify({ pid: process.pid, port: external.port }));
    writeFileSync(path.join(dataDir, 'worker-heartbeat.json'), JSON.stringify({ pid: process.pid, port: external.port, beatAtMs: Date.now() }));

    let spawnCalls = 0;
    const supervisor = new WorkerSidecarSupervisor({
      env: {
        PATH: process.env.PATH || '',
        CLAUDE_MEM_DATA_DIR: dataDir,
        CLAUDE_MEM_WORKER_PORT: String(external.port),
        CMEM_SIDECAR_QUIET: '1',
      },
      pollIntervalMs: 80,
      resolveWorkerLaunchSpec: () => ({ command: 'node', args: ['-e', ''], source: 'test' }),
      spawn: () => {
        spawnCalls += 1;
        throw new Error('Should not spawn when worker is already healthy');
      },
    });
    activeSupervisors.push(supervisor);

    await supervisor.start();
    expect(supervisor.mode).toBe('attached');
    expect(supervisor.attachedPid).toBe(process.pid);
    expect(spawnCalls).toBe(0);

    // Stopping an attached sidecar must leave the external worker alive and healthy.
    await supervisor.stop();
    expect(supervisor.mode).toBe('stopped');
    const afterStop = await checkExistingWorker(supervisor.config);
    expect(afterStop.healthy).toBe(true);
  });

  it('automatically takes over within <5s when an attached external worker exits, and cleans up its owned child on stop', async () => {
    const dataDir = makeTempDir('cmem-sidecar-takeover-');
    const external = await startHealthServer();
    const fakeWorker = createFakeWorkerScript(dataDir);
    const port = external.port;

    const supervisor = new WorkerSidecarSupervisor({
      env: {
        PATH: process.env.PATH || '',
        CLAUDE_MEM_DATA_DIR: dataDir,
        CLAUDE_MEM_WORKER_PORT: String(port),
        CMEM_SIDECAR_QUIET: '1',
      },
      pollIntervalMs: 100,
      takeoverFailures: 2,
      resolveWorkerLaunchSpec: () => ({ command: 'node', args: [fakeWorker], source: 'fake-worker' }),
    });
    activeSupervisors.push(supervisor);

    await supervisor.start();
    expect(supervisor.mode).toBe('attached');

    // Kill the external worker; supervisor must take over and bring /api/health back within <5s.
    const takeoverStart = Date.now();
    await external.close();
    await waitFor(async () => {
      if (supervisor.mode !== 'owned' || !supervisor.ownedChild) return false;
      const health = await checkExistingWorker(supervisor.config);
      return health.healthy;
    }, 4500);
    expect(Date.now() - takeoverStart).toBeLessThan(5000);

    const ownedPid = supervisor.ownedChild.pid as number;
    expect(isProcessAlive(ownedPid)).toBe(true);
    expect(existsSync(path.join(dataDir, 'antigravity-sidecar.lock'))).toBe(true);

    // Graceful shutdown must stop the owned child and remove the lockfile.
    await supervisor.stop();
    expect(existsSync(path.join(dataDir, 'antigravity-sidecar.lock'))).toBe(false);
    await waitFor(() => !isProcessAlive(ownedPid), 2000);
  });

  it('restarts an owned worker automatically after an unexpected crash', async () => {
    const dataDir = makeTempDir('cmem-sidecar-restart-');
    // Pick an ephemeral free port by binding and closing a temp server.
    const tempSrv = await startHealthServer();
    const port = tempSrv.port;
    await tempSrv.close();

    const crashingWorker = createFakeWorkerScript(dataDir, 150);
    const spawnLog = path.join(dataDir, 'spawn-count.txt');

    const supervisor = new WorkerSidecarSupervisor({
      env: {
        PATH: process.env.PATH || '',
        CLAUDE_MEM_DATA_DIR: dataDir,
        CLAUDE_MEM_WORKER_PORT: String(port),
        CMEM_SIDECAR_QUIET: '1',
      },
      pollIntervalMs: 120,
      maxBackoffMs: 250,
      resolveWorkerLaunchSpec: () => ({ command: 'node', args: [crashingWorker], source: 'crashing-worker' }),
    });
    activeSupervisors.push(supervisor);

    await supervisor.start();
    await waitFor(() => {
      if (!existsSync(spawnLog)) return false;
      const lines = readFileSync(spawnLog, 'utf8').trim().split('\n').filter(Boolean);
      return lines.length >= 2;
    }, 4500);

    const pids = readFileSync(spawnLog, 'utf8').trim().split('\n').filter(Boolean);
    expect(pids.length).toBeGreaterThanOrEqual(2);
    expect(pids[0]).not.toBe(pids[1]);
  });

  it('respects singleton lock contention and stays idle in cloud-only mode', async () => {
    const dataDir = makeTempDir('cmem-sidecar-lock-');
    mkdirSync(dataDir, { recursive: true });
    // Pretend another live process (e.g. parent PID) holds the lock.
    writeFileSync(path.join(dataDir, 'antigravity-sidecar.lock'), JSON.stringify({ pid: process.ppid, startedAt: new Date().toISOString() }));

    let spawned = false;
    const locked = new WorkerSidecarSupervisor({
      env: {
        PATH: process.env.PATH || '',
        CLAUDE_MEM_DATA_DIR: dataDir,
        CLAUDE_MEM_WORKER_PORT: '1',
        CMEM_SIDECAR_QUIET: '1',
      },
      pollIntervalMs: 500,
      probeWorkerHealth: async () => ({ healthy: false, status: 0 }),
      resolveWorkerLaunchSpec: () => ({ command: 'node', args: ['-e', ''], source: 'test' }),
      spawn: () => {
        spawned = true;
        throw new Error('Should not spawn when lock is held');
      },
    });
    activeSupervisors.push(locked);
    await locked.start();
    expect(spawned).toBe(false);
    expect(locked.mode).toBe('attached');

    const cloudOnly = new WorkerSidecarSupervisor({
      env: {
        PATH: process.env.PATH || '',
        CLAUDE_MEM_DATA_DIR: makeTempDir('cmem-sidecar-cloud-'),
        CMEM_CLOUD_ONLY: '1',
        CMEM_API_KEY: 'cmem_test_key_1234567890123456',
        CMEM_SIDECAR_QUIET: '1',
      },
      pollIntervalMs: 500,
    });
    activeSupervisors.push(cloudOnly);
    await cloudOnly.start();
    expect(cloudOnly.mode).toBe('idle');
  });

  it('drains offline plugin spool entries into the local worker once healthy and preserves entries on 5xx', async () => {
    const dataDir = makeTempDir('cmem-sidecar-spool-data-');
    const pluginDataDir = makeTempDir('cmem-sidecar-spool-plugin-');
    const spoolDir = path.join(pluginDataDir, 'spool');
    mkdirSync(spoolDir, { recursive: true });

    writeFileSync(
      path.join(spoolDir, '01-session_init.json'),
      JSON.stringify({ kind: 'session_init', enqueuedAtEpochMs: 1000, payload: { contentSessionId: 's-1', project: 'demo', prompt: 'hello' } }),
    );
    writeFileSync(
      path.join(spoolDir, '02-observation.json'),
      JSON.stringify({ kind: 'observation', enqueuedAtEpochMs: 1001, payload: { contentSessionId: 's-1', tool_name: 'read_file' } }),
    );
    writeFileSync(
      path.join(spoolDir, '03-bad-json.json'),
      '{not valid json',
    );

    const delivered: Array<{ url: string; body: any }> = [];
    let failObservations = true;
    const server = await new Promise<{ port: number }>((resolve, reject) => {
      const srv = http.createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', chunk => chunks.push(chunk));
        req.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          if (req.url === '/api/health') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end('{"status":"ok"}');
            return;
          }
          if (req.url === '/api/sessions/observations' && failObservations) {
            res.writeHead(503, { 'Content-Type': 'application/json' });
            res.end('{"error":"busy"}');
            return;
          }
          delivered.push({ url: req.url || '', body: text ? JSON.parse(text) : null });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end('{"ok":true}');
        });
      });
      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address();
        if (!addr || typeof addr === 'string') return reject(new Error('No bound port'));
        activeServers.push(srv);
        resolve({ port: addr.port });
      });
      srv.on('error', reject);
    });

    const supervisor = new WorkerSidecarSupervisor({
      env: {
        PATH: process.env.PATH || '',
        CLAUDE_MEM_DATA_DIR: dataDir,
        CMEM_PLUGIN_DATA: pluginDataDir,
        CLAUDE_MEM_WORKER_PORT: String(server.port),
        CMEM_SIDECAR_QUIET: '1',
      },
      pollIntervalMs: 500,
    });
    activeSupervisors.push(supervisor);

    // Tick 1: session_init drains; observation gets 503 so it stays on disk and stops the batch.
    await supervisor.start();
    expect(supervisor.mode).toBe('attached');
    expect(delivered.map(d => d.url)).toEqual(['/api/sessions/init']);
    expect(existsSync(path.join(spoolDir, '01-session_init.json'))).toBe(false);
    expect(existsSync(path.join(spoolDir, '02-observation.json'))).toBe(true);

    // Tick 2: worker recovers -> observation drains and corrupt entry is dropped.
    failObservations = false;
    await supervisor.evaluateOnce();
    expect(delivered.map(d => d.url)).toEqual(['/api/sessions/init', '/api/sessions/observations']);
    expect(existsSync(path.join(spoolDir, '02-observation.json'))).toBe(false);
    expect(existsSync(path.join(spoolDir, '03-bad-json.json'))).toBe(false);
  });

  it('treats detachedLauncher exit 0 cleanly without entering crash-restart backoff', async () => {
    const dataDir = makeTempDir('cmem-sidecar-detached-');
    let spawnCount = 0;
    const supervisor = new WorkerSidecarSupervisor({
      env: {
        PATH: process.env.PATH || '',
        CLAUDE_MEM_DATA_DIR: dataDir,
        CLAUDE_MEM_WORKER_PORT: '1',
        CMEM_SIDECAR_QUIET: '1',
      },
      pollIntervalMs: 5000,
      probeWorkerHealth: async () => ({ healthy: false, status: 0 }),
      resolveWorkerLaunchSpec: () => {
        spawnCount += 1;
        return { command: 'node', args: ['-e', 'process.exit(0)'], source: 'cli-binary', detachedLauncher: true };
      },
    });
    activeSupervisors.push(supervisor);

    await supervisor.start();
    await waitFor(() => supervisor.ownedChild === null, 2000);
    expect(spawnCount).toBe(1);
    expect(supervisor.restartAttempts).toBe(0);
    expect(supervisor.restartTimer).toBeNull();
  });

  it('serializes concurrent evaluateOnce calls, honors crash backoff on poll ticks, and resolves stop cleanly on ESRCH / synchronous exit', async () => {
    const makeMockChild = (pid: number, onKill?: (sig: string, ee: any) => void) => {
      const ee: any = new EventEmitter();
      ee.pid = pid;
      ee.exitCode = null;
      ee.killed = false;
      ee.kill = (sig: string) => {
        if (onKill) return onKill(sig, ee);
        ee.killed = true;
        ee.exitCode = 0;
        ee.emit('exit', 0, null); // synchronous exit on SIGTERM
      };
      return ee;
    };

    // 1. Concurrent evaluateOnce calls must serialize and spawn only one worker.
    const dataDir1 = makeTempDir('cmem-sidecar-concurrent-');
    let spawns1 = 0;
    const sup1 = new WorkerSidecarSupervisor({
      env: { CLAUDE_MEM_DATA_DIR: dataDir1, CLAUDE_MEM_WORKER_PORT: '1', CMEM_SIDECAR_QUIET: '1' },
      pollIntervalMs: 5000,
      probeWorkerHealth: async () => {
        await new Promise(resolve => setTimeout(resolve, 25));
        return { healthy: false, status: 0 };
      },
      resolveWorkerLaunchSpec: () => ({ command: 'node', args: ['-e', ''], source: 'test' }),
      spawn: () => {
        spawns1 += 1;
        return makeMockChild(91000 + spawns1);
      },
    });
    activeSupervisors.push(sup1);
    await Promise.all([sup1.evaluateOnce(), sup1.evaluateOnce()]);
    expect(spawns1).toBe(1);
    // Synchronous exit inside kill('SIGTERM') must not trigger TDZ ReferenceError or hang stop().
    await sup1.stop();
    expect(sup1.mode).toBe('stopped');

    // 2. Poll tick during active crash backoff must NOT bypass restartTimer, and attaching clears restartTimer.
    const dataDir2 = makeTempDir('cmem-sidecar-backoff-');
    let spawns2 = 0;
    let firstChild: any;
    let externalHealthy = false;
    const sup2 = new WorkerSidecarSupervisor({
      env: { CLAUDE_MEM_DATA_DIR: dataDir2, CLAUDE_MEM_WORKER_PORT: '1', CMEM_SIDECAR_QUIET: '1' },
      pollIntervalMs: 5000,
      maxBackoffMs: 5000,
      probeWorkerHealth: async () => ({ healthy: externalHealthy, status: externalHealthy ? 200 : 0 }),
      resolveWorkerLaunchSpec: () => ({ command: 'node', args: ['-e', ''], source: 'test' }),
      spawn: () => {
        spawns2 += 1;
        const c = makeMockChild(92000 + spawns2);
        if (spawns2 === 1) firstChild = c;
        return c;
      },
    });
    activeSupervisors.push(sup2);
    await sup2.evaluateOnce();
    expect(spawns2).toBe(1);
    firstChild.exitCode = 1;
    firstChild.emit('exit', 1, null);
    expect(sup2.restartTimer).not.toBeNull();
    // Poll tick before backoff expires must not spawn a second child.
    await sup2.evaluateOnce();
    expect(spawns2).toBe(1);
    // If an external worker becomes healthy during backoff, attach and cancel restartTimer.
    externalHealthy = true;
    await sup2.evaluateOnce();
    expect(sup2.mode).toBe('attached');
    expect(sup2.restartTimer).toBeNull();
    await sup2.stop();

    // 3. stop() resolves cleanly when child.kill('SIGTERM') throws ESRCH.
    const dataDir3 = makeTempDir('cmem-sidecar-esrch-');
    const sup3 = new WorkerSidecarSupervisor({
      env: { CLAUDE_MEM_DATA_DIR: dataDir3, CLAUDE_MEM_WORKER_PORT: '1', CMEM_SIDECAR_QUIET: '1' },
      probeWorkerHealth: async () => ({ healthy: false, status: 0 }),
      resolveWorkerLaunchSpec: () => ({ command: 'node', args: ['-e', ''], source: 'test' }),
      spawn: () => makeMockChild(93001, () => {
        throw new Error('ESRCH');
      }),
    });
    activeSupervisors.push(sup3);
    await sup3.evaluateOnce();
    await sup3.stop();
    expect(sup3.mode).toBe('stopped');
  });
});
