// SPDX-License-Identifier: Apache-2.0
//
// The wire gateway's lifecycle as the worker and the CLI see it from outside
// the daemon: its PID/port/runtime state files and starting, stopping and
// probing the daemon process. The worker imports this module for its boot-time
// autostart, so it stays free of the gateway's request handling (the relay,
// the capture pipeline and the MCP endpoint): importing WireGatewayService.ts
// from the worker bundled all of that, the MCP SDK's server side included,
// into worker-service.cjs a second time.

import { existsSync } from 'fs';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { DATA_DIR, USER_SETTINGS_PATH, WIRE_GATEWAY_FILE_MODE, ensureWireGatewayDirs, paths } from '../../shared/paths.js';
import { pollUntil, readServiceStateFile, removeServiceState, waitForPidExit, type ServiceStateFiles } from '../../shared/pid-state.js';
import { killProcessTree } from '../../shared/kill-process-tree.js';
import { formatHostForUrl } from '../../shared/worker-url.js';
import { verifyPidFileOwnership, type PidInfo } from '../../supervisor/process-registry.js';
import { logger } from '../../utils/logger.js';
import { spawnDaemon } from '../infrastructure/ProcessManager.js';
import { assertWireGatewayBun, loadWireGatewayConfig, type WireGatewayConfig } from './config.js';
import { requestJsonDirectly } from './direct-http.js';
import { WIRE_GATEWAY_STOP_EXIT_MARGIN_MS, refreshWireGatewayOsService } from './os-service.js';
import { WIRE_GATEWAY_IDENTITY_NAME, WIRE_GATEWAY_VERSION } from './router.js';
import { readWireGatewayRoutesFile } from './routes.js';

export const START_READY_TIMEOUT_MS = 10_000;

/**
 * How long a GET /wire/status to the running gateway may take: it answers from
 * cached probe answers and a few small files and never waits on a probe, so
 * anything slower means the gateway is stuck. Shared by `wire status` and the
 * viewer's proxy route.
 */
export const WIRE_STATUS_REQUEST_TIMEOUT_MS = 2_000;

export interface WireGatewayRuntimeState {
  name: typeof WIRE_GATEWAY_IDENTITY_NAME;
  version: string;
  instance: string;
  pid: number;
  port: number;
  host: string;
  startedAt: string;
  /** A shared gateway's team listener; absent on a single-user gateway. */
  sharedHost?: string;
  sharedPort?: number;
}

// ---------------------------------------------------------------------------
// State files (ServerService writeServerState/readServerPidFile pattern)

/** Paths read on each use: tests and the CLI point CLAUDE_MEM_DATA_DIR elsewhere. */
export function wireGatewayStateFiles(): ServiceStateFiles {
  return { pidFile: paths.wireGatewayPid(), portFile: paths.wireGatewayPort(), runtimeFile: paths.wireGatewayRuntime(), fileMode: WIRE_GATEWAY_FILE_MODE };
}

export function readWireGatewayPidFile(): PidInfo | null {
  return readServiceStateFile<PidInfo>(paths.wireGatewayPid(), 'WIRE', 'wire gateway PID file');
}

export function readWireGatewayRuntimeState(): WireGatewayRuntimeState | null {
  return readServiceStateFile<WireGatewayRuntimeState>(paths.wireGatewayRuntime(), 'WIRE', 'wire gateway runtime state file');
}

function sameWireGatewayInstance(a: PidInfo, b: PidInfo): boolean {
  return a.pid === b.pid && a.startedAt === b.startedAt && a.startToken === b.startToken;
}

/**
 * Remove the PID/port/runtime files only while the PID file still names
 * `owner` (or is gone). A replacement that started in the meantime (worker
 * autostart, another `wire start`) has rewritten the PID file, and its state
 * stays. Returns whether the files were removed.
 */
export function removeWireGatewayStateIfOwnedBy(owner: PidInfo | null): boolean {
  const current = readWireGatewayPidFile();
  if (current && !(owner && sameWireGatewayInstance(current, owner))) {
    logger.debug('WIRE', 'Wire gateway state files belong to another instance; leaving them', { ownerPid: owner?.pid, currentPid: current.pid });
    return false;
  }
  removeServiceState(wireGatewayStateFiles());
  return true;
}

/** The live gateway's PID info, or null when none of ours is running. */
export function readRunningWireGatewayPid(): PidInfo | null {
  const pidInfo = readWireGatewayPidFile();
  return verifyPidFileOwnership(pidInfo) ? pidInfo : null;
}

// ---------------------------------------------------------------------------
// Lifecycle operations shared by the CLI and the worker's autostart

export type WireGatewayStartStatus = 'ready' | 'starting';

export interface WireGatewayStartResult {
  status: WireGatewayStartStatus;
  pid: number | undefined;
  port: number;
  version: string;
}


/** Never through a proxy (direct-http.ts). null: not up yet (connection refused) or not ours; the caller polls until its deadline. */
export async function probeWireGatewayIdentity(host: string, port: number): Promise<{ version: string } | null> {
  const answer = await requestJsonDirectly<{ name?: unknown; version?: unknown }>({
    url: `http://${formatHostForUrl(host)}:${port}/wire/identity`,
    timeoutMs: 1_000,
  });
  const body = answer?.statusCode === 200 ? answer.body : null;
  return body?.name === WIRE_GATEWAY_IDENTITY_NAME && typeof body.version === 'string' ? { version: body.version } : null;
}

/**
 * Stop the running daemon and wait for its drain. Returns false when none was
 * running. Throws when the process outlives the drain window, leaving its PID
 * file in place so the next `start` cannot race a live daemon.
 */
export async function stopRunningWireGateway(drainTimeoutMs: number): Promise<boolean> {
  const recorded = readWireGatewayPidFile();
  const existing = verifyPidFileOwnership(recorded) ? recorded : null;
  if (!existing) {
    // Stale files from a gateway that died without cleanup.
    removeWireGatewayStateIfOwnedBy(recorded);
    return false;
  }
  if (process.platform === 'win32') {
    // process.kill(pid, 'SIGTERM') is TerminateProcess on Windows: no graceful
    // drain exists there, so tree-kill like ServerService does.
    await killProcessTree(existing.pid);
  } else {
    process.kill(existing.pid, 'SIGTERM');
  }
  await waitForPidExit(existing, drainTimeoutMs + WIRE_GATEWAY_STOP_EXIT_MARGIN_MS);
  if (verifyPidFileOwnership(existing)) {
    throw new Error(`Wire gateway PID ${existing.pid} did not exit; leaving its PID file in place.`);
  }
  removeWireGatewayStateIfOwnedBy(existing);
  return true;
}

/**
 * Start the daemon in the background unless the same version already runs.
 * A running gateway of another version is drained and replaced.
 */
export async function startWireGatewayDaemon(
  config: WireGatewayConfig,
  scriptPath: string,
): Promise<WireGatewayStartResult> {
  assertWireGatewayBun();

  const running = readRunningWireGatewayPid();
  if (running) {
    const state = readWireGatewayRuntimeState();
    if (state?.version === WIRE_GATEWAY_VERSION) {
      return { status: 'ready', pid: running.pid, port: running.port, version: WIRE_GATEWAY_VERSION };
    }
    logger.info('WIRE', 'Replacing a wire gateway of another version', { runningVersion: state?.version ?? 'unknown', version: WIRE_GATEWAY_VERSION });
    await stopRunningWireGateway(config.drainTimeoutMs);
  }

  ensureWireGatewayDirs();
  const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
  // spawnDaemon sanitizes the env and runs `<bun> <script> --daemon`. It also
  // sets CLAUDE_MEM_WORKER_PORT to the port it is given; the gateway needs the
  // real worker port there (later phases call the worker), so pass it back.
  const pid = spawnDaemon(scriptPath, config.port, {
    CLAUDE_MEM_WORKER_PORT: settings.CLAUDE_MEM_WORKER_PORT,
    CLAUDE_MEM_WIRE_GATEWAY_PORT: String(config.port),
    CLAUDE_MEM_DATA_DIR: DATA_DIR,
  });
  if (pid === undefined) {
    throw new Error('Failed to spawn the wire gateway daemon.');
  }
  const ready = await pollUntil(async () => (await probeWireGatewayIdentity(config.host, config.port)) !== null, START_READY_TIMEOUT_MS);
  // spawnDaemon returns 0 on Windows (Start-Process yields no pid).
  return { status: ready ? 'ready' : 'starting', pid: pid > 0 ? pid : undefined, port: config.port, version: WIRE_GATEWAY_VERSION };
}

/** Number of routes in routes.json; 0 when the file is absent; null when it cannot be read. */
export function countWireGatewayRoutes(routesPath: string = paths.wireGatewayRoutes()): number | null {
  try {
    return Object.keys(readWireGatewayRoutesFile(routesPath).routes).length;
  } catch (error) {
    logger.warn('WIRE', 'Failed to read wire gateway routes', { path: routesPath }, error instanceof Error ? error : new Error(String(error)));
    return null;
  }
}

/**
 * Worker boot hook (plan D14): make sure the gateway runs while routes exist.
 * An unreadable routes.json counts as "routes may exist" (unknown is not
 * empty), so wired agents never lose their gateway to a corrupt file.
 */
export async function ensureWireGatewayRunning(scriptPath: string): Promise<void> {
  const config = loadWireGatewayConfig();
  if (!config.autostart) {
    return;
  }
  const routeCount = countWireGatewayRoutes();
  if (routeCount === 0) {
    return;
  }
  if (!existsSync(scriptPath)) {
    logger.warn('WIRE', 'Wire gateway script not found; not starting the gateway', { scriptPath });
    return;
  }
  try {
    const versionChanged = readWireGatewayRuntimeState()?.version !== WIRE_GATEWAY_VERSION;
    if (refreshWireGatewayOsService({ bunPath: process.execPath, scriptPath, drainTimeoutMs: config.drainTimeoutMs, host: config.host, port: config.port }, { versionChanged })) {
      logger.info('WIRE', 'Pointed the wire gateway login service at this version', { scriptPath });
    }
  } catch (error) {
    logger.warn('WIRE', 'Could not update the wire gateway login service', { scriptPath }, error instanceof Error ? error : new Error(String(error)));
  }
  const result = await startWireGatewayDaemon(config, scriptPath);
  logger.info('WIRE', 'Wire gateway ensured at worker boot', { ...result, routeCount: routeCount ?? 'unknown' });
}

/** Where `wire status` asks: the running gateway's own saved address, the configured one only when none runs. */
export function wireStatusGatewayOrigin(config: Pick<WireGatewayConfig, 'host' | 'port'>, runningState: Pick<WireGatewayRuntimeState, 'host' | 'port'> | null): string {
  const { host, port } = runningState ?? config;
  return `http://${formatHostForUrl(host)}:${port}`;
}
