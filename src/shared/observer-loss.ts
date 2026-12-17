import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { logger } from '../utils/logger.js';
import { resolveDataDir } from './paths.js';
import { writeJsonFileAtomic } from './atomic-json.js';
import {
  OBSERVER_INPUT_LOSS_KINDS,
  type ObserverInputLossKind,
} from './observer-work-policy.js';
import { withFileLedgerLock, withFileLedgerLockWithin } from './ledger-lock.js';

/**
 * A live handoff the hook could not deliver was skipped, not buffered: it
 * never reaches the worker's RAM buffer, so it is counted here by the hook
 * process itself instead of by `ObserverInputLossKind`.
 */
export const SKIPPED_HANDOFF_LOSS_KIND = 'handoff_skipped' as const;

/** Every kind the ledger can name as the most recent loss. */
export type ObserverLossKind = ObserverInputLossKind | typeof SKIPPED_HANDOFF_LOSS_KIND;

const KNOWN_LOSS_KINDS: readonly string[] = [...OBSERVER_INPUT_LOSS_KINDS, SKIPPED_HANDOFF_LOSS_KIND];

/**
 * Cumulative live-input loss totals. Reporting only: no input content, no
 * session identifier, no credential ever reaches this file, and nothing here
 * is replayed or resent. The totals survive worker restarts; deleting the data
 * directory or this file is the only reset.
 */
export interface ObserverLossState {
  expiredObserverInputsTotal: number;
  evictedParkedObserverInputsTotal: number;
  skippedFullBufferObserverInputsTotal: number;
  discardedObserverInputsTotal: number;
  /** Handoffs the hook skipped because the worker could not be reached in time. */
  skippedHandoffObserverInputsTotal: number;
  lastInputLossAt: number | null;
  lastInputLossKind: ObserverLossKind | null;
}

export const EMPTY_OBSERVER_LOSS: ObserverLossState = {
  expiredObserverInputsTotal: 0,
  evictedParkedObserverInputsTotal: 0,
  skippedFullBufferObserverInputsTotal: 0,
  discardedObserverInputsTotal: 0,
  skippedHandoffObserverInputsTotal: 0,
  lastInputLossAt: null,
  lastInputLossKind: null,
};

export const OBSERVER_LOSS_FILENAME = 'observer-loss.json';

type LossTotalField =
  | 'expiredObserverInputsTotal'
  | 'evictedParkedObserverInputsTotal'
  | 'skippedFullBufferObserverInputsTotal'
  | 'discardedObserverInputsTotal';

const LOSS_FIELD: Record<ObserverInputLossKind, LossTotalField> = {
  expired: 'expiredObserverInputsTotal',
  evicted_parked: 'evictedParkedObserverInputsTotal',
  full_buffer: 'skippedFullBufferObserverInputsTotal',
  discarded: 'discardedObserverInputsTotal',
};

export function defaultLossFilePath(): string {
  // Resolved at call time like the hook spool: hook processes and tests can
  // point CLAUDE_MEM_DATA_DIR at a directory after this module loads.
  return join(resolveDataDir(), OBSERVER_LOSS_FILENAME);
}

function normalizeTotal(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : 0;
}

function normalizeKind(value: unknown): ObserverLossKind | null {
  return typeof value === 'string' && KNOWN_LOSS_KINDS.includes(value)
    ? value as ObserverLossKind
    : null;
}

/**
 * Read and validate the loss ledger. A missing file reads as null; an
 * unreadable, corrupt, or non-object document also reads as null and logs a
 * WARN, so a damaged ledger never fails a worker.
 */
export function readObserverLoss(filePath: string = defaultLossFilePath()): ObserverLossState | null {
  try {
    if (!existsSync(filePath)) return null;
    const parsed: unknown = JSON.parse(readFileSync(filePath, 'utf-8'));
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      logger.warn('SESSION', 'Failed to read observer-loss file', { filePath },
        new Error('document is not an object'));
      return null;
    }
    const doc = parsed as Record<string, unknown>;
    return {
      expiredObserverInputsTotal: normalizeTotal(doc.expiredObserverInputsTotal),
      evictedParkedObserverInputsTotal: normalizeTotal(doc.evictedParkedObserverInputsTotal),
      skippedFullBufferObserverInputsTotal: normalizeTotal(doc.skippedFullBufferObserverInputsTotal),
      discardedObserverInputsTotal: normalizeTotal(doc.discardedObserverInputsTotal),
      skippedHandoffObserverInputsTotal: normalizeTotal(doc.skippedHandoffObserverInputsTotal),
      lastInputLossAt: typeof doc.lastInputLossAt === 'number' && Number.isFinite(doc.lastInputLossAt)
        ? doc.lastInputLossAt
        : null,
      lastInputLossKind: normalizeKind(doc.lastInputLossKind),
    };
  } catch (error) {
    logger.warn('SESSION', 'Failed to read observer-loss file', { filePath },
      error instanceof Error ? error : new Error(String(error)));
    return null;
  }
}

/** A copy safe to spread into an HTTP response. */
export function toObserverLossStatus(state: ObserverLossState | null): ObserverLossState {
  return { ...(state ?? EMPTY_OBSERVER_LOSS) };
}

function writeLossState(filePath: string, next: ObserverLossState): boolean {
  try {
    writeJsonFileAtomic(filePath, next, { mode: 0o600 });
    return true;
  } catch (error) {
    logger.warn('SESSION', 'Failed to write observer-loss file', { filePath },
      error instanceof Error ? error : new Error(String(error)));
    return false;
  }
}

/**
 * Add positive deltas to the ledger under the shared lock and, when something
 * changed, stamp the last loss point supplied by the buffer. A write failure
 * returns false; the caller keeps the deltas for retry.
 */
export function recordObserverInputLosses(
  deltas: Partial<Record<ObserverInputLossKind, number>>,
  lastLoss: { kind: ObserverInputLossKind; at: number } | null = null,
  filePath: string = defaultLossFilePath(),
): boolean {
  return withFileLedgerLock(filePath, (): boolean => {
    const prior = readObserverLoss(filePath) ?? EMPTY_OBSERVER_LOSS;
    const next: ObserverLossState = { ...prior };
    let changed = false;
    for (const kind of OBSERVER_INPUT_LOSS_KINDS) {
      const count = Math.floor(deltas[kind] ?? 0);
      if (!Number.isFinite(count) || count <= 0) continue;
      next[LOSS_FIELD[kind]] += count;
      changed = true;
    }
    if (!changed) return true;
    if (lastLoss && Number.isFinite(lastLoss.at) && normalizeKind(lastLoss.kind) !== null) {
      advanceLastLoss(next, lastLoss.kind, lastLoss.at);
    }
    return writeLossState(filePath, next);
  });
}

/** Record a single loss at the instant it happened. */
export function recordObserverInputLoss(
  kind: ObserverInputLossKind,
  count: number,
  filePath: string = defaultLossFilePath(),
): boolean {
  const deltas: Partial<Record<ObserverInputLossKind, number>> = { [kind]: count };
  return recordObserverInputLosses(deltas, { kind, at: Date.now() }, filePath);
}

/**
 * Move the last loss point only forward. The worker saves its losses up to a
 * second after they happen and keeps their original times, so a hook's newer
 * skip can already be on disk when an older worker loss arrives.
 */
function advanceLastLoss(next: ObserverLossState, kind: ObserverLossKind, at: number): void {
  if (next.lastInputLossAt !== null && at < next.lastInputLossAt) return;
  next.lastInputLossAt = at;
  next.lastInputLossKind = kind;
}

/**
 * Count a live handoff the hook skipped because the worker was unreachable or
 * the handoff deadline passed. The event is never retried, so this total is
 * the only trace that a live input was lost before the worker could see it.
 *
 * The hook runs inside its host's deadline, so it waits for the shared lock no
 * longer than `lockWaitMs` (what is left of the handoff budget) and never
 * updates unlocked, which could overwrite a worker's concurrent counts. When
 * the lock stays busy the skip is not counted and that is logged at WARN.
 */
export function recordSkippedHandoffLoss(
  at: number = Date.now(),
  filePath: string = defaultLossFilePath(),
  lockWaitMs: number = 0,
): boolean {
  const written = withFileLedgerLockWithin(filePath, lockWaitMs, (): boolean => {
    const prior = readObserverLoss(filePath) ?? EMPTY_OBSERVER_LOSS;
    const next: ObserverLossState = {
      ...prior,
      skippedHandoffObserverInputsTotal: prior.skippedHandoffObserverInputsTotal + 1,
    };
    advanceLastLoss(next, SKIPPED_HANDOFF_LOSS_KIND, Number.isFinite(at) ? at : Date.now());
    return writeLossState(filePath, next);
  });
  if (written === undefined) {
    logger.warn('HOOK', 'Observer-loss ledger busy past the hook budget; skipped handoff not counted', { filePath });
    return false;
  }
  return written;
}
