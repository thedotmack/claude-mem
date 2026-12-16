import {
  HookSpool,
  resolveRemoteLiveObserverOutboxDirectory,
  type HookSpoolEntry,
} from '../shared/hook-spool.js';
import { loadFromFileOnce } from '../shared/hook-settings.js';
import { remoteHookSpoolToken, usesRemoteHookSpool } from '../shared/hook-spool-remote.js';
import { isLiveObserverEvent } from '../shared/observer-work-policy.js';
import { getWorkerHost } from '../shared/worker-utils.js';
import { logger } from '../utils/logger.js';

/** The client-side queue of live observer events a remote worker has not accepted yet. */
export function remoteLiveObserverOutbox(): HookSpool {
  return new HookSpool(resolveRemoteLiveObserverOutboxDirectory());
}

/**
 * Whether retrying a live observer event can ever deliver it: only a client
 * that hands events to a remote worker, with the ingest token that worker
 * authenticates. Local workers keep the single-attempt handoff contract.
 */
function remoteLiveObserverRetryEnabled(): boolean {
  const settings = loadFromFileOnce();
  return Boolean(remoteHookSpoolToken(settings.CLAUDE_MEM_WORKER_INGEST_TOKEN))
    && usesRemoteHookSpool(getWorkerHost(), settings.CLAUDE_MEM_HOOK_SPOOL_TRANSPORT, settings.CLAUDE_MEM_WORKER_URL);
}

/**
 * Persist a live observer event whose remote handoff failed (unreachable
 * worker, restart, timeout) so the next hook's `upload-spool` delivers it.
 * Returns false when this client cannot retry: the caller keeps its skip log.
 */
export function queueRemoteLiveObserverRetry(entry: HookSpoolEntry): boolean {
  if (!isLiveObserverEvent(entry.kind)) return false;
  try {
    if (!remoteLiveObserverRetryEnabled()) return false;
    remoteLiveObserverOutbox().enqueueEntry(entry);
    return true;
  } catch (error: unknown) {
    logger.warn('HOOK', 'Could not queue a live observer event for remote retry', { kind: entry.kind },
      error instanceof Error ? error : new Error(String(error)));
    return false;
  }
}
