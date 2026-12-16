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
import { scheduleRemoteHookSpoolUpload } from './spool-hook-event.js';

/** The client-side queue of live observer events a remote worker has not accepted yet. */
export function remoteLiveObserverOutbox(): HookSpool {
  return new HookSpool(resolveRemoteLiveObserverOutboxDirectory());
}

/**
 * Whether retrying a live observer event can ever deliver it: only a client
 * that hands events to a remote worker, with the ingest token that worker
 * authenticates. Local workers keep the single-attempt handoff contract.
 */
export function remoteLiveObserverRetryEnabled(): boolean {
  const settings = loadFromFileOnce();
  return Boolean(remoteHookSpoolToken(settings.CLAUDE_MEM_WORKER_INGEST_TOKEN))
    && usesRemoteHookSpool(getWorkerHost(), settings.CLAUDE_MEM_HOOK_SPOOL_TRANSPORT, settings.CLAUDE_MEM_WORKER_URL);
}

/**
 * When a remote retry outbox already holds events, a NEW live event must not
 * overtake them: the worker consumes in arrival order and a Stop summary sent
 * before the observations it summarizes produces a summary of nothing. Queue
 * this event behind the older ones instead of handing it off directly; the
 * single `upload-spool` replay then sends everything in capture order.
 */
export function deferLiveToOutbox(entry: HookSpoolEntry): boolean {
  if (!isLiveObserverEvent(entry.kind) || !remoteLiveObserverRetryEnabled()) return false;
  try {
    const outbox = remoteLiveObserverOutbox();
    if (!outbox.hasEntries()) return false;
    outbox.enqueueEntry(entry);
    void scheduleRemoteHookSpoolUpload();
    return true;
  } catch (error: unknown) {
    logger.warn('HOOK', 'Could not defer a live observer event to the retry outbox', { kind: entry.kind },
      error instanceof Error ? error : new Error(String(error)));
    return false;
  }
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
    // A standalone transcript watcher spools observations and summaries but
    // never calls settleHookSpoolNudges, where the upload nudge used to live.
    // Ask for a replay here so a saved event is delivered once the worker is
    // back even on those paths. The shared scheduler coalesces repeated asks.
    void scheduleRemoteHookSpoolUpload();
    return true;
  } catch (error: unknown) {
    logger.warn('HOOK', 'Could not queue a live observer event for remote retry', { kind: entry.kind },
      error instanceof Error ? error : new Error(String(error)));
    return false;
  }
}
