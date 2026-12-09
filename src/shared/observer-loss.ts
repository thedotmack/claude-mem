import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { logger } from '../utils/logger.js';
import { paths } from './paths.js';
import { writeJsonFileAtomic } from './atomic-json.js';
import {
  OBSERVER_INPUT_LOSS_KINDS,
  type ObserverInputLossKind,
} from './observer-work-policy.js';
import { withFileLedgerLock } from './ledger-lock.js';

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
  lastInputLossAt: number | null;
  lastInputLossKind: ObserverInputLossKind | null;
}

export const EMPTY_OBSERVER_LOSS: ObserverLossState = {
  expiredObserverInputsTotal: 0,
  evictedParkedObserverInputsTotal: 0,
  skippedFullBufferObserverInputsTotal: 0,
  discardedObserverInputsTotal: 0,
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
  return join(paths.dataDir(), OBSERVER_LOSS_FILENAME);
}

function normalizeTotal(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : 0;
}

function normalizeKind(value: unknown): ObserverInputLossKind | null {
  return typeof value === 'string' && (OBSERVER_INPUT_LOSS_KINDS as readonly string[]).includes(value)
    ? value as ObserverInputLossKind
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
      next.lastInputLossAt = lastLoss.at;
      next.lastInputLossKind = lastLoss.kind;
    }
    try {
      writeJsonFileAtomic(filePath, next, { mode: 0o600 });
      return true;
    } catch (error) {
      logger.warn('SESSION', 'Failed to write observer-loss file', { filePath },
        error instanceof Error ? error : new Error(String(error)));
      return false;
    }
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
