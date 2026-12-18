import { existsSync, readFileSync, rmSync } from 'fs';
import { logger } from '../utils/logger.js';
import {
  getProcessRegistry,
  verifyWorkerPidFileOwnership,
  type ManagedProcessInfo,
  type PidInfo,
  type ProcessRegistry
} from './process-registry.js';
import { runShutdownCascade } from './shutdown.js';
import { startHealthChecker, stopHealthChecker } from './health-checker.js';
import { sweepOrphanedChromaTrees } from './orphan-chroma-sweep.js';
import { paths } from '../shared/paths.js';
import { runThenExitWorkerProcess } from '../services/server/exitWorkerProcess.js';

// Moved beside worker PID verification so npx-cli callers can read the PID file
// without importing the supervisor; re-exported so existing imports keep working.
export { readOwnedWorkerPidInfo } from './process-registry.js';

const PID_FILE = paths.workerPid();

interface ValidateWorkerPidOptions {
  logAlive?: boolean;
  pidFilePath?: string;
  /**
   * I-4 (bwrap --unshare-pid): a caller inside a PID namespace gets ESRCH
   * from process.kill(hostPid, 0) even when the host worker is healthy, so
   * this validator alone cannot distinguish "dead" from "invisible". A
   * caller that has already proven liveness some other way (HTTP health
   * probe) can pass removeStale:false to inspect the file without deleting
   * it out from under a perfectly healthy host worker. Defaults to true so
   * every other caller (including the supervisor boot path) keeps deleting
   * a genuinely stale file exactly as before.
   */
  removeStale?: boolean;
}

export type ValidateWorkerPidStatus = 'missing' | 'alive' | 'stale' | 'invalid';

class Supervisor {
  private readonly registry: ProcessRegistry;
  private started = false;
  private stopPromise: Promise<void> | null = null;
  private signalHandlersRegistered = false;
  private shutdownInitiated = false;
  private shutdownHandler: (() => Promise<void>) | null = null;

  constructor(registry: ProcessRegistry) {
    this.registry = registry;
  }

  async start(): Promise<void> {
    if (this.started) return;

    this.registry.initialize();
    const pidStatus = validateWorkerPidFile({ logAlive: false });
    if (pidStatus === 'alive') {
      throw new Error('Worker already running');
    }

    this.started = true;

    // Reap chroma-mcp trees a crashed worker of an earlier version left behind (#3905). Detached and
    // best-effort: the sweep reads the process table, so it must never gate boot. Nothing here starts
    // Chroma any more; remove the sweep once upgrades from a Chroma version are no longer supported.
    void sweepOrphanedChromaTrees({ registry: this.registry }).catch((error: unknown) => {
      logger.warn('PROCESS', 'Orphaned chroma-mcp sweep failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    });

    startHealthChecker();
  }

  configureSignalHandlers(shutdownHandler: () => Promise<void>): void {
    this.shutdownHandler = shutdownHandler;

    if (this.signalHandlersRegistered) return;
    this.signalHandlersRegistered = true;

    const handleSignal = async (signal: string): Promise<void> => {
      if (this.shutdownInitiated) {
        logger.warn('SYSTEM', `Received ${signal} but shutdown already in progress`);
        return;
      }
      this.shutdownInitiated = true;

      logger.info('SYSTEM', `Received ${signal}, shutting down...`);

      await runThenExitWorkerProcess(async () => {
        try {
          if (this.shutdownHandler) {
            await this.shutdownHandler();
          } else {
            await this.stop();
          }
        } catch (error: unknown) {
          if (error instanceof Error) {
            logger.error('SYSTEM', 'Error during shutdown', {}, error);
          } else {
            logger.error('SYSTEM', 'Error during shutdown (non-Error)', { error: String(error) });
          }
          try {
            await this.stop();
          } catch (stopError: unknown) {
            if (stopError instanceof Error) {
              logger.debug('SYSTEM', 'Supervisor shutdown fallback failed', {}, stopError);
            } else {
              logger.debug('SYSTEM', 'Supervisor shutdown fallback failed', { error: String(stopError) });
            }
          }
        }
      });
    };

    process.on('SIGTERM', () => void handleSignal('SIGTERM'));
    process.on('SIGINT', () => void handleSignal('SIGINT'));

    if (process.platform !== 'win32') {
      if (process.argv.includes('--daemon')) {
        process.on('SIGHUP', () => {
          logger.debug('SYSTEM', 'Ignoring SIGHUP in daemon mode');
        });
      } else {
        process.on('SIGHUP', () => void handleSignal('SIGHUP'));
      }
    }
  }

  async stop(): Promise<void> {
    if (this.stopPromise) {
      await this.stopPromise;
      return;
    }

    stopHealthChecker();
    this.stopPromise = runShutdownCascade({
      registry: this.registry,
      currentPid: process.pid
    }).finally(() => {
      this.started = false;
      this.stopPromise = null;
    });

    await this.stopPromise;
  }

  assertCanSpawn(type: string): void {
    if (this.stopPromise !== null) {
      throw new Error(`Supervisor is shutting down, refusing to spawn ${type}`);
    }
  }

  registerProcess(id: string, processInfo: ManagedProcessInfo, processRef?: Parameters<ProcessRegistry['register']>[2]): void {
    this.registry.register(id, processInfo, processRef);
  }

  unregisterProcess(id: string, expectedPid?: number): void {
    this.registry.unregister(id, expectedPid);
  }

  getRegistry(): ProcessRegistry {
    return this.registry;
  }
}

const supervisorSingleton = new Supervisor(getProcessRegistry());

export async function startSupervisor(): Promise<void> {
  await supervisorSingleton.start();
}

export function getSupervisor(): Supervisor {
  return supervisorSingleton;
}

export function configureSupervisorSignalHandlers(shutdownHandler: () => Promise<void>): void {
  supervisorSingleton.configureSignalHandlers(shutdownHandler);
}

export function validateWorkerPidFile(options: ValidateWorkerPidOptions = {}): ValidateWorkerPidStatus {
  const pidFilePath = options.pidFilePath ?? PID_FILE;

  if (!existsSync(pidFilePath)) {
    return 'missing';
  }

  let pidInfo: PidInfo | null = null;

  try {
    pidInfo = JSON.parse(readFileSync(pidFilePath, 'utf-8')) as PidInfo | null;
  } catch (error: unknown) {
    if (error instanceof Error) {
      logger.warn('SYSTEM', 'Failed to parse worker PID file, removing it', { path: pidFilePath }, error);
    } else {
      logger.warn('SYSTEM', 'Failed to parse worker PID file, removing it', {
        path: pidFilePath,
        error: String(error)
      });
    }
    rmSync(pidFilePath, { force: true });
    return 'invalid';
  }

  const isAlive = verifyWorkerPidFileOwnership(pidInfo);
  if (isAlive && pidInfo) {
    if (options.logAlive ?? true) {
      logger.info('SYSTEM', 'Worker already running (PID alive)', {
        existingPid: pidInfo.pid,
        existingPort: pidInfo.port,
        startedAt: pidInfo.startedAt
      });
    }
    return 'alive';
  }

  if (options.removeStale === false) {
    return 'stale';
  }

  logger.info('SYSTEM', 'Removing stale PID file (worker process is dead or PID has been reused)', {
    pid: pidInfo?.pid,
    port: pidInfo?.port,
    startedAt: pidInfo?.startedAt
  });
  rmSync(pidFilePath, { force: true });
  return 'stale';
}
