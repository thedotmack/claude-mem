import type { RefreshNeeds } from './request-groups.mjs';

/** A refresh-needs read that gets no reply by this deadline is abandoned and its thread terminated (bounded, below). */
export const REFRESH_NEEDS_READ_TIMEOUT_MS: number;

/** A healthy thread terminates in milliseconds; one stuck in native SQLite code may never finish (#5374). */
export const REFRESH_NEEDS_TERMINATE_TIMEOUT_MS: number;

/** The reader thread could not start (a packaged entry is missing, worker threads unavailable). The caller falls
 *  back to the synchronous read; a read failure (locked or corrupt database) is not this and propagates instead. */
export class RefreshNeedsSpawnError extends Error {
  code: 'REFRESH_NEEDS_SPAWN_FAILED';
  cause: unknown;
  constructor(cause: unknown);
}

/**
 * Computes refreshNeeds() in a dedicated worker thread and resolves with it (#7003): on a multi-GiB database the
 * read takes minutes and must not block the worker's event loop. One read, one thread; the thread is terminated
 * afterwards, so nothing idles between the ten-minute checks.
 */
export function readNeedsOffThread(options: {
  databasePath: string;
  dir: string;
  localDeviceId: string;
  /** Epoch ms for the needs computation; null uses the thread's clock. */
  now?: number | null;
  timeoutMs?: number;
}): Promise<RefreshNeeds>;
