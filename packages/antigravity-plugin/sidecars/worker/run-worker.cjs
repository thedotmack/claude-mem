#!/usr/bin/env node
'use strict';

/**
 * Singleton-aware background worker supervisor for Antigravity App Plugin Sidecars (WS-4).
 *
 * Lifecycle guarantees:
 *   - Attach mode: checks ~/.claude-mem/worker.pid, worker-heartbeat.json, and
 *     GET /api/health before spawning. If Claude Code, Codex, Cursor, or CLI
 *     already started the shared local worker, attaches in health-monitor mode
 *     with zero port/SQLite lock collisions.
 *   - Takeover mode: if no worker is running (or an attached external worker
 *     fails consecutive health probes), acquires an atomic sidecar lock and
 *     spawns the local worker within <5s.
 *   - Crash recovery: restarts an owned child with bounded backoff, or seamlessly
 *     transitions back to attach mode if another harness started a worker first.
 *   - Graceful shutdown: on SIGTERM/SIGINT, stops only a worker child owned by
 *     this sidecar — NEVER terminates an externally-owned shared worker.
 *
 * Pure Node 18+ stdlib only — zero external dependencies, zero hardcoded paths.
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const {
  readJsonFileSafe,
  readWorkerConfig,
  resolveWorkerLaunchSpec,
  buildSanitizedChildEnv,
  triggerBackgroundBootstrap,
  probeWorkerHealth,
  drainPluginSpool,
} = require('../../scripts/worker-bootstrap.cjs');

const DEFAULT_POLL_INTERVAL_MS = 1500;
const DEFAULT_HEALTH_TIMEOUT_MS = 500;
const DEFAULT_HEARTBEAT_STALE_MS = 30_000;
const DEFAULT_TAKEOVER_FAILURES = 2;
const DEFAULT_MAX_BACKOFF_MS = 5000;
const SHUTDOWN_GRACE_MS = 3000;

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists under another user/privilege context.
    return Boolean(error && error.code === 'EPERM');
  }
}

function readPidFile(dataDir) {
  const pidPath = path.join(dataDir, 'worker.pid');
  const parsed = readJsonFileSafe(pidPath);
  if (parsed && typeof parsed === 'object' && Number.isInteger(parsed.pid) && parsed.pid > 0) {
    return parsed;
  }
  if (Number.isInteger(parsed) && parsed > 0) {
    return { pid: parsed };
  }
  return null;
}

function readHeartbeatFile(dataDir) {
  const hbPath = path.join(dataDir, 'worker-heartbeat.json');
  const parsed = readJsonFileSafe(hbPath);
  if (!parsed || typeof parsed !== 'object') return null;
  return parsed;
}

async function checkExistingWorker(config, options = {}) {
  const nowMs = typeof options.nowMs === 'number' ? options.nowMs : Date.now();
  const healthTimeoutMs = options.healthTimeoutMs || DEFAULT_HEALTH_TIMEOUT_MS;
  const staleMs = options.heartbeatStaleMs || DEFAULT_HEARTBEAT_STALE_MS;
  const probe = options.probeWorkerHealth || probeWorkerHealth;

  const pidInfo = readPidFile(config.dataDir);
  const heartbeat = readHeartbeatFile(config.dataDir);
  const pid = (pidInfo && pidInfo.pid) || (heartbeat && Number.isInteger(heartbeat.pid) ? heartbeat.pid : null);
  const pidAlive = pid ? isProcessAlive(pid) : false;
  const heartbeatFresh = Boolean(
    heartbeat &&
    typeof heartbeat.beatAtMs === 'number' &&
    nowMs - heartbeat.beatAtMs <= staleMs,
  );

  const health = await probe(config, healthTimeoutMs);
  if (health.healthy) {
    return {
      running: true,
      healthy: true,
      pid: pidAlive ? pid : null,
      heartbeatFresh,
      reason: pidAlive ? 'pid-and-health' : 'health-ok',
    };
  }

  return {
    running: false,
    healthy: false,
    pid: pidAlive ? pid : null,
    heartbeatFresh,
    reason: pidAlive ? 'pid-alive-health-failed' : 'not-running',
  };
}

class WorkerSidecarSupervisor {
  constructor(options = {}) {
    this.env = options.env || process.env;
    this.config = options.config || readWorkerConfig(this.env);
    this.pollIntervalMs = options.pollIntervalMs || parsePositiveInt(this.env.CMEM_SIDECAR_POLL_INTERVAL_MS, DEFAULT_POLL_INTERVAL_MS);
    this.healthTimeoutMs = options.healthTimeoutMs || DEFAULT_HEALTH_TIMEOUT_MS;
    this.takeoverFailures = options.takeoverFailures || parsePositiveInt(this.env.CMEM_SIDECAR_TAKEOVER_FAILURES, DEFAULT_TAKEOVER_FAILURES);
    this.maxBackoffMs = options.maxBackoffMs || DEFAULT_MAX_BACKOFF_MS;
    this.lockPath = path.join(this.config.dataDir, 'antigravity-sidecar.lock');
    this.resolveLaunchSpec = options.resolveWorkerLaunchSpec || (() => resolveWorkerLaunchSpec({ env: this.env }));
    this.probeHealth = options.probeWorkerHealth || probeWorkerHealth;
    this.drainSpoolFn = options.drainPluginSpool || ((cfg) => drainPluginSpool(cfg));
    this.spawnFn = options.spawn || spawn;
    this.bootstrapFn = options.triggerBackgroundBootstrap || (() => triggerBackgroundBootstrap({ env: this.env }));
    this.log = options.log || ((level, msg, meta) => {
      if (this.env.CMEM_SIDECAR_QUIET === '1') return;
      const suffix = meta ? ` ${JSON.stringify(meta)}` : '';
      process.stderr.write(`[cmem-sidecar] ${level}: ${msg}${suffix}\n`);
    });

    this.mode = 'starting'; // 'starting' | 'attached' | 'owned' | 'idle' | 'stopped'
    this.ownedChild = null;
    this.attachedPid = null;
    this.consecutiveHealthFailures = 0;
    this.restartAttempts = 0;
    this.pollTimer = null;
    this.restartTimer = null;
    this.evaluatingPromise = null;
    this.stopping = false;
    this.hasLock = false;
  }

  acquireLock() {
    try {
      fs.mkdirSync(this.config.dataDir, { recursive: true });
      try {
        const existing = readJsonFileSafe(this.lockPath);
        if (existing && Number.isInteger(existing.pid) && existing.pid !== process.pid && isProcessAlive(existing.pid)) {
          return false;
        }
        fs.unlinkSync(this.lockPath);
      } catch {
        // No existing lockfile.
      }
      const fd = fs.openSync(this.lockPath, 'wx');
      try {
        fs.writeSync(fd, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }) + '\n');
      } finally {
        fs.closeSync(fd);
      }
      this.hasLock = true;
      return true;
    } catch (error) {
      if (error && error.code === 'EEXIST') return false;
      return false;
    }
  }

  releaseLock() {
    if (!this.hasLock) return;
    this.hasLock = false;
    try {
      const existing = readJsonFileSafe(this.lockPath);
      if (!existing || existing.pid === process.pid) {
        fs.unlinkSync(this.lockPath);
      }
    } catch {
      // Ignore cleanup errors.
    }
  }

  async start() {
    if (this.stopping) return;
    if (this.config.cloudOnly) {
      this.mode = 'idle';
      this.log('INFO', 'Cloud-only mode active; local worker spawn skipped');
      this.schedulePoll();
      return;
    }

    await this.evaluateOnce();
    this.schedulePoll();
  }

  schedulePoll() {
    if (this.stopping) return;
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = setTimeout(async () => {
      if (this.stopping) return;
      try {
        await this.evaluateOnce();
      } catch (error) {
        this.log('WARN', 'Health monitor tick failed', { error: error instanceof Error ? error.message : String(error) });
      }
      this.schedulePoll();
    }, this.pollIntervalMs);
    if (this.pollTimer.unref) this.pollTimer.unref();
  }

  evaluateOnce() {
    if (this.stopping) return Promise.resolve(this.mode);
    if (this.evaluatingPromise) return this.evaluatingPromise;
    this.evaluatingPromise = this._evaluateOnceInternal().finally(() => {
      this.evaluatingPromise = null;
    });
    return this.evaluatingPromise;
  }

  async _evaluateOnceInternal() {
    if (this.stopping) return this.mode;
    if (this.config.cloudOnly) {
      this.mode = 'idle';
      return this.mode;
    }

    // If we already own a live child, drain any pending plugin spool once healthy.
    if (this.ownedChild && this.ownedChild.exitCode === null && !this.ownedChild.killed) {
      this.mode = 'owned';
      const health = await this.probeHealth(this.config, this.healthTimeoutMs);
      if (health.healthy) {
        await this.drainSpoolSafely();
      }
      return this.mode;
    }

    const status = await checkExistingWorker(this.config, {
      healthTimeoutMs: this.healthTimeoutMs,
      probeWorkerHealth: this.probeHealth,
    });

    if (this.stopping) return this.mode;

    if (status.healthy) {
      if (this.restartTimer) {
        clearTimeout(this.restartTimer);
        this.restartTimer = null;
      }
      if (this.mode !== 'attached') {
        this.log('INFO', 'Attached to existing healthy CMEM worker', { port: this.config.port, pid: status.pid });
      }
      this.mode = 'attached';
      this.attachedPid = status.pid;
      this.consecutiveHealthFailures = 0;
      this.restartAttempts = 0;
      await this.drainSpoolSafely();
      return this.mode;
    }

    // Honor pending crash-restart backoff instead of letting poll ticks bypass it.
    if (this.restartTimer) {
      return this.mode;
    }

    if (this.mode === 'attached') {
      this.consecutiveHealthFailures += 1;
      if (this.consecutiveHealthFailures < this.takeoverFailures) {
        this.log('WARN', 'Attached worker health probe failed; waiting before takeover', {
          failures: this.consecutiveHealthFailures,
          threshold: this.takeoverFailures,
        });
        return this.mode;
      }
      this.log('INFO', 'Attached worker exited or became unreachable; taking over supervision');
      this.attachedPid = null;
      this.consecutiveHealthFailures = 0;
    }

    await this.spawnOwnedWorker();
    return this.mode;
  }

  async drainSpoolSafely() {
    try {
      const result = await this.drainSpoolFn(this.config);
      if (result && (result.drained > 0 || result.dropped > 0)) {
        this.log('INFO', 'Drained plugin hook spool into local worker', result);
      }
    } catch (error) {
      this.log('WARN', 'Failed to drain plugin hook spool', { error: error instanceof Error ? error.message : String(error) });
    }
  }

  async spawnOwnedWorker() {
    if (this.stopping) return false;
    if (this.ownedChild && this.ownedChild.exitCode === null && !this.ownedChild.killed) {
      return true;
    }

    if (!this.hasLock && !this.acquireLock()) {
      this.mode = 'attached';
      this.log('INFO', 'Another sidecar supervisor holds the lock; staying in monitor mode');
      return false;
    }

    // Re-check health after acquiring lock to close the TOCTOU window.
    const doubleCheck = await checkExistingWorker(this.config, {
      healthTimeoutMs: this.healthTimeoutMs,
      probeWorkerHealth: this.probeHealth,
    });
    if (this.stopping) {
      this.releaseLock();
      return false;
    }
    if (doubleCheck.healthy) {
      this.releaseLock();
      this.mode = 'attached';
      this.attachedPid = doubleCheck.pid;
      this.log('INFO', 'Worker became healthy before spawn; attaching instead');
      return false;
    }

    const spec = this.resolveLaunchSpec();
    if (!spec) {
      this.releaseLock();
      this.mode = 'idle';
      const boot = this.bootstrapFn();
      this.log('INFO', 'No local worker runtime found; staying idle while bootstrap runs', boot);
      return false;
    }

    const childEnv = buildSanitizedChildEnv(
      {
        CLAUDE_MEM_SUPERVISED_BY: 'antigravity-sidecar',
        CLAUDE_MEM_DATA_DIR: this.config.dataDir,
        CLAUDE_MEM_WORKER_PORT: String(this.config.port),
      },
      this.env,
    );

    const child = this.spawnFn(spec.command, spec.args, {
      stdio: 'ignore',
      detached: false,
      windowsHide: true,
      env: childEnv,
    });

    this.ownedChild = child;
    this.mode = 'owned';
    this.log('INFO', 'Started supervised CMEM local worker', {
      source: spec.source,
      pid: child.pid,
      port: this.config.port,
    });

    child.on('error', (error) => {
      this.log('WARN', 'Supervised worker failed to spawn', { error: error.message });
      if (this.ownedChild === child) this.ownedChild = null;
      this.releaseLock();
      this.scheduleRestart();
    });

    child.on('exit', (code, signal) => {
      if (this.ownedChild === child) this.ownedChild = null;
      this.releaseLock();
      if (this.stopping) return;
      if (spec.detachedLauncher && code === 0) {
        this.restartAttempts = 0;
        this.log('INFO', 'Detached worker launcher completed; transitioning to health monitor', { source: spec.source });
        return;
      }
      this.log('WARN', 'Supervised worker exited unexpectedly', { code, signal });
      this.scheduleRestart();
    });

    return true;
  }

  scheduleRestart() {
    if (this.stopping || this.restartTimer) return;
    const delayMs = Math.min(this.maxBackoffMs, 500 * Math.pow(2, Math.min(this.restartAttempts, 4)));
    this.restartAttempts += 1;
    this.restartTimer = setTimeout(async () => {
      this.restartTimer = null;
      if (this.stopping) return;
      try {
        await this.evaluateOnce();
      } catch (error) {
        this.log('WARN', 'Scheduled restart tick failed', { error: error instanceof Error ? error.message : String(error) });
      }
    }, delayMs);
    if (this.restartTimer.unref) this.restartTimer.unref();
  }

  async stop() {
    if (this.stopping) return;
    this.stopping = true;
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }

    const child = this.ownedChild;
    this.ownedChild = null;
    if (child && child.exitCode === null && !child.killed) {
      await new Promise((resolve) => {
        let finished = false;
        let killTimer = null;
        const done = () => {
          if (finished) return;
          finished = true;
          if (killTimer) clearTimeout(killTimer);
          resolve();
        };
        child.once('exit', done);
        try {
          child.kill('SIGTERM');
        } catch {
          child.removeListener('exit', done);
          done();
          return;
        }
        if (finished) return;
        killTimer = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            // Child already exited.
          }
          child.removeListener('exit', done);
          done();
        }, SHUTDOWN_GRACE_MS);
        if (killTimer.unref) killTimer.unref();
      });
    }

    this.releaseLock();
    this.mode = 'stopped';
  }
}

function parsePositiveInt(raw, fallback) {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

async function main() {
  const supervisor = new WorkerSidecarSupervisor();

  // Keep the event loop alive while sidecar is active.
  const keepalive = setInterval(() => {}, 60_000);

  const shutdown = async () => {
    clearInterval(keepalive);
    await supervisor.stop();
    process.exit(0);
  };

  process.on('SIGTERM', () => { void shutdown(); });
  process.on('SIGINT', () => { void shutdown(); });

  await supervisor.start();
}

if (require.main === module) {
  void main();
}

module.exports = {
  isProcessAlive,
  readPidFile,
  readHeartbeatFile,
  checkExistingWorker,
  WorkerSidecarSupervisor,
};
