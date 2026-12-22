import { mkdirSync, statSync, unlinkSync, writeFileSync } from 'fs';
import { dirname } from 'path';
import { logger } from '../utils/logger.js';
import { sleepSync } from './atomic-json.js';

/** A holder that has not released within this window is presumed dead. */
const LEDGER_LOCK_STALE_MS = 5_000;
/** Give up waiting and update unlocked rather than lose the record entirely. */
const LEDGER_LOCK_MAX_WAIT_MS = 2_000;
const LEDGER_LOCK_RETRY_MS = 10;

/**
 * Serialize a JSON ledger's read-modify-write across processes. Every worker
 * and hook process shares one file, and lost increments would hide the very
 * state the ledger exists to record.
 *
 * `wx` (O_CREAT|O_EXCL) makes the create itself the atomicity, matching
 * worker-spawn-gate.ts. The lock fails OPEN (unlocked update) when the
 * filesystem refuses it or the wait times out: a racy count beats no count.
 */
export function withFileLedgerLock<T>(filePath: string, mutate: () => T): T {
  const lockPath = `${filePath}.lock`;
  const attempt = acquireLedgerLock(lockPath, LEDGER_LOCK_MAX_WAIT_MS);
  if (attempt.outcome === 'refused') {
    logger.warn('SESSION', 'Ledger lock unavailable; updating unlocked', { lockPath, code: attempt.code },
      attempt.error);
  } else if (attempt.outcome === 'timed_out') {
    logger.warn('SESSION', 'Timed out waiting for the ledger lock; updating unlocked', { lockPath });
  }
  return runAndRelease(lockPath, attempt.outcome === 'held', mutate);
}

/**
 * Like withFileLedgerLock, but for a caller whose time belongs to someone else
 * (a hook running inside its host's deadline): wait at most `maxWaitMs`, make
 * at least one attempt, and never update unlocked. Returns `undefined` without
 * running `mutate` when the lock was not taken, so the caller can report it.
 */
export function withFileLedgerLockWithin<T>(filePath: string, maxWaitMs: number, mutate: () => T): T | undefined {
  const lockPath = `${filePath}.lock`;
  const attempt = acquireLedgerLock(lockPath, maxWaitMs);
  if (attempt.outcome !== 'held') return undefined;
  return runAndRelease(lockPath, true, mutate);
}

type LockAttempt =
  | { outcome: 'held' }
  | { outcome: 'timed_out' }
  | { outcome: 'refused'; code: string | undefined; error: Error };

function acquireLedgerLock(lockPath: string, maxWaitMs: number): LockAttempt {
  const deadline = Date.now() + Math.max(0, maxWaitMs);
  // The first create is always tried, so a zero budget still takes a free lock.
  for (let attemptNumber = 0; attemptNumber === 0 || Date.now() < deadline; attemptNumber++) {
    try {
      mkdirSync(dirname(lockPath), { recursive: true, mode: 0o700 });
      writeFileSync(lockPath, String(process.pid), { flag: 'wx', mode: 0o600 });
      return { outcome: 'held' };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST') {
        return { outcome: 'refused', code, error: error instanceof Error ? error : new Error(String(error)) };
      }
      let mtimeMs: number;
      try {
        mtimeMs = statSync(lockPath).mtimeMs;
      } catch {
        // Holder released between our failed create and the stat — retry.
        continue;
      }
      if (Date.now() - mtimeMs > LEDGER_LOCK_STALE_MS) {
        try {
          unlinkSync(lockPath);
        } catch {
          // A competing breaker won, or the fs refused the delete; the retry
          // loop re-evaluates either way.
        }
        continue;
      }
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) break;
      sleepSync(Math.min(LEDGER_LOCK_RETRY_MS, remainingMs));
    }
  }
  return { outcome: 'timed_out' };
}

function runAndRelease<T>(lockPath: string, held: boolean, mutate: () => T): T {
  try {
    return mutate();
  } finally {
    if (held) {
      try {
        unlinkSync(lockPath);
      } catch {
        // Already broken as stale by a waiter — nothing to release.
      }
    }
  }
}
