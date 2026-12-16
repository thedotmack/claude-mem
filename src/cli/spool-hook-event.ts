import { HookSpool, remoteHookSpoolReceipt, type HookSpoolAcceptance, type HookSpoolEntry, type HookSpoolKind, type DurableHookSpoolKind, type HookSpoolPayloadByKind } from '../shared/hook-spool.js';
import { workerHttpRequest, getWorkerHost } from '../shared/worker-utils.js';
import { resolveWorkerScriptPath } from '../shared/worker-utils.js';
import { spawn } from 'child_process';
import { existsSync } from 'fs';
import { basename, dirname, join } from 'path';
import { resolveDataDir } from '../shared/paths.js';
import { sanitizeEnv } from '../supervisor/env-sanitizer.js';
import { loadFromFileOnce } from '../shared/hook-settings.js';
import { selectRuntime } from '../services/hooks/runtime-selector.js';
import { REMOTE_SPOOL_PROTOCOL_VERSION, REMOTE_SPOOL_TIMEOUT_MS, REMOTE_SPOOL_REQUEST_TIMEOUT_MS, REMOTE_SPOOL_MAX_ENTRIES,
  usesRemoteHookSpool, remoteHookSpoolToken } from '../shared/hook-spool-remote.js';
import { logger } from '../utils/logger.js';
import { isExpiredObserverEvent, isLiveObserverEvent } from '../shared/observer-work-policy.js';
import { sendLiveObserverEvent, settleLiveObserverEvents } from './live-observer-event.js';
import { remoteLiveObserverOutbox } from './remote-live-observer-outbox.js';
import { normalizePlatformSource } from '../shared/platform-source.js';

export const SPOOL_NUDGE_TIMEOUT_MS = 250;

const nudgesInFlight = new Set<Promise<void>>();
let pendingNudge: Promise<void> | null = null;
let remoteUploadRequested = false;
let pendingRemoteUpload: Promise<void> | null = null;
let remoteUploadInFlight = false;
let remoteUploadAgain = false;

export async function uploadRemoteHookSpool(): Promise<void> {
  const settings = loadFromFileOnce();
  const token = remoteHookSpoolToken(settings.CLAUDE_MEM_WORKER_INGEST_TOKEN);
  if (!token) {
    logger.warn('HOOK', 'Remote hook capture is queued locally; configure CLAUDE_MEM_WORKER_INGEST_TOKEN on the client and worker');
    return;
  }
  if (!settings.CLAUDE_MEM_WORKER_URL.trim() && usesRemoteHookSpool(getWorkerHost())) {
    logger.warn('HOOK', 'Remote hook capture sends event content and the ingest token over plain HTTP; set an https CLAUDE_MEM_WORKER_URL unless this network is trusted');
  }
  let deadline: number | null = null;
  let attempted = 0;
  let failed = false;
  const canContinue = () => {
    // Queue discovery runs in the uploader, outside the hook's latency budget.
    deadline ??= Date.now() + REMOTE_SPOOL_TIMEOUT_MS;
    return Date.now() < deadline && attempted < REMOTE_SPOOL_MAX_ENTRIES && !failed;
  };
  const uploadEntry = async (entry: HookSpoolEntry): Promise<HookSpoolAcceptance> => {
    attempted++;
    try {
      const response = await workerHttpRequest('/api/spool/ingest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ protocolVersion: REMOTE_SPOOL_PROTOCOL_VERSION, entry }),
        timeoutMs: REMOTE_SPOOL_REQUEST_TIMEOUT_MS,
        idleTimeoutMs: REMOTE_SPOOL_REQUEST_TIMEOUT_MS,
      });
      if (!response.ok) {
        let rejection: unknown;
        try { rejection = await response.json(); } catch {}
        if (response.status === 413 || (response.status === 400 && rejection !== null
          && typeof rejection === 'object' && (rejection as Record<string, unknown>).code === 'INVALID_SPOOL_ENTRY')) {
          // Workers predating pathless deliverable capture reject the new kind with this code.
          // Acknowledge this optional item locally without holding up existing hook events.
          if (entry.kind === 'remote_deliverables' && response.status === 400) {
            logger.warn('HOOK', 'Remote worker declined deliverable metadata; update the remote worker to receive review cards');
            return true;
          }
          logger.error('HOOK', 'Remote worker rejected a capture event; preserving it in corrupt/ and continuing', { status: response.status });
          return 'rejected';
        }
        throw new Error(`Remote spool ingestion returned HTTP ${response.status}`);
      }
      const ack: unknown = await response.json();
      if (ack === null || typeof ack !== 'object'
        || (ack as Record<string, unknown>).protocolVersion !== REMOTE_SPOOL_PROTOCOL_VERSION
        || (ack as Record<string, unknown>).status !== 'accepted'
        || (ack as Record<string, unknown>).receipt !== remoteHookSpoolReceipt(entry)) {
        throw new Error('Remote worker did not acknowledge the exact spool event');
      }
      return true;
    } catch (error: unknown) {
      failed = true;
      logger.warn('HOOK', 'Remote hook capture remains queued locally; the next hook retries delivery', {
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  };
  await new HookSpool().drain(async entry => {
      // Upgrade cleanup: old inference fragments are not an upload backlog.
      if (isLiveObserverEvent(entry.kind)) return true;
      return uploadEntry(entry);
  }, undefined, { shouldContinue: canContinue, verifyUnchanged: true, maxEntries: REMOTE_SPOOL_MAX_ENTRIES });
  // Live observer events a hook could not hand off while the remote worker was
  // down: replay them in capture order. The worker skips a live event past its
  // five-minute capture window anyway, so retire those here instead of
  // uploading them. Expiry is pruned even when a metadata upload failed: a
  // long outage must not leave stale live payloads (full tool inputs/results)
  // accumulating on disk while newer events keep arriving.
  const liveOutbox = remoteLiveObserverOutbox();
  if (liveOutbox.hasEntries()) {
    let liveAttempted = 0;
    const liveDeadline = Date.now() + REMOTE_SPOOL_TIMEOUT_MS;
    const liveContinue = () => Date.now() < liveDeadline && liveAttempted < REMOTE_SPOOL_MAX_ENTRIES;
    await liveOutbox.drain(async entry => {
      if (isLiveObserverEvent(entry.kind) && isExpiredObserverEvent(entry.enqueuedAtEpochMs)) {
        logger.debug('HOOK', 'Retired an expired live observer event from the remote retry outbox', { kind: entry.kind });
        return 'expired';
      }
      if (failed) return false;
      liveAttempted++;
      return uploadEntry(entry);
    }, undefined, { shouldContinue: liveContinue, verifyUnchanged: true, maxEntries: REMOTE_SPOOL_MAX_ENTRIES });
  }
}

export function scheduleRemoteHookSpoolUpload(): Promise<void> {
  if (pendingRemoteUpload) return pendingRemoteUpload;
  if (remoteUploadInFlight) {
    remoteUploadAgain = true;
    return Promise.resolve();
  }
  const upload = new Promise<void>(resolve => {
    setImmediate(() => {
      try {
        startRemoteHookSpoolUpload();
      } catch {
        logger.warn('HOOK', 'Remote hook uploader could not start; retaining the outbox');
      } finally { resolve(); }
    });
  });
  pendingRemoteUpload = upload;
  nudgesInFlight.add(upload);
  void upload.finally(() => {
    nudgesInFlight.delete(upload);
    if (pendingRemoteUpload === upload) pendingRemoteUpload = null;
  });
  return upload;
}

/**
 * The script the detached `upload-spool` child runs. Only the worker bundle
 * handles `upload-spool`, so a hook running from the hook-only bundle uses the
 * worker-service.cjs beside it (the same plugin root) before falling back to
 * the resolved install, which may be a different version.
 */
export function uploadSpoolEntrypoint(currentScript: string | undefined): string | null {
  if (currentScript && /worker-service\.(?:cjs|ts)$/.test(currentScript) && existsSync(currentScript)) {
    return currentScript;
  }
  if (currentScript && basename(currentScript) === 'hook-service.cjs') {
    const siblingWorkerScript = join(dirname(currentScript), 'worker-service.cjs');
    if (existsSync(siblingWorkerScript)) return siblingWorkerScript;
  }
  return resolveWorkerScriptPath();
}

function startRemoteHookSpoolUpload(): void {
  const token = remoteHookSpoolToken(loadFromFileOnce().CLAUDE_MEM_WORKER_INGEST_TOKEN);
  if (!token) {
    logger.warn('HOOK', 'Remote hook capture is queued locally; configure CLAUDE_MEM_WORKER_INGEST_TOKEN on the client and worker');
    return;
  }
  const script = uploadSpoolEntrypoint(process.argv[1]);
  if (!script) {
    logger.warn('HOOK', 'Remote hook upload entrypoint is unavailable; retaining the outbox');
    return;
  }
  remoteUploadInFlight = true;
  let completed = false;
  const finish = () => {
    if (completed) return;
    completed = true;
    remoteUploadInFlight = false;
    if (remoteUploadAgain) {
      remoteUploadAgain = false;
      void scheduleRemoteHookSpoolUpload();
    }
  };
  try {
    const child = spawn(process.execPath, [script, 'upload-spool'], {
      cwd: resolveDataDir(), env: sanitizeEnv(process.env),
      detached: true, windowsHide: true, stdio: 'ignore',
    });
    child.once('error', () => {
      logger.warn('HOOK', 'Remote hook uploader could not start; retaining the outbox');
      finish();
    });
    child.once('exit', code => {
      if (code !== 0) logger.warn('HOOK', 'Remote hook uploader exited unsuccessfully; retaining the outbox', { code });
      finish();
    });
    child.unref();
  } catch {
    logger.warn('HOOK', 'Remote hook uploader could not start; retaining the outbox');
    finish();
  }
}

/**
 * Best-effort poke so a running worker drains now rather than on its fs.watch
 * event or safety sweep. Never spawns a worker, never rejects, and its outcome
 * is irrelevant: the spool file is already durable. Started as soon as the
 * event is spooled; hookCommand awaits it (bounded by the 250 ms request
 * timeout) before process.exit, which would otherwise cut it off mid-flight.
 *
 * A nudge still in flight is shared: a standalone transcript watcher catching
 * up spools many events in a burst, and the worker's drain (or its fs.watch of
 * the spool, or its sweep) takes every entry there is.
 */
export function nudgeWorkerToDrainHookSpool(): Promise<void> {
  const settings = loadFromFileOnce();
  if (usesRemoteHookSpool(getWorkerHost(), settings.CLAUDE_MEM_HOOK_SPOOL_TRANSPORT, settings.CLAUDE_MEM_WORKER_URL)) {
    remoteUploadRequested = true;
    return scheduleRemoteHookSpoolUpload();
  }
  if (pendingNudge) return pendingNudge;
  const nudge = (async () => {
    try {
      const response = await workerHttpRequest('/api/spool/nudge', { method: 'POST', timeoutMs: SPOOL_NUDGE_TIMEOUT_MS });
      await response.body?.cancel();
    } catch (error: unknown) {
      logger.debug('HOOK', 'Hook spool nudge not delivered (worker will pick the entry up on its own)', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  })();
  pendingNudge = nudge;
  nudgesInFlight.add(nudge);
  void nudge.finally(() => {
    nudgesInFlight.delete(nudge);
    if (pendingNudge === nudge) pendingNudge = null;
  });
  return nudge;
}

/** Wait for the live handoffs and any metadata nudges started by this hook. */
export async function settleHookSpoolNudges(): Promise<void> {
  await settleLiveObserverEvents();
  if (!pendingNudge && !remoteUploadRequested && selectRuntime() === 'worker') {
    const settings = loadFromFileOnce();
    if (usesRemoteHookSpool(getWorkerHost(), settings.CLAUDE_MEM_HOOK_SPOOL_TRANSPORT, settings.CLAUDE_MEM_WORKER_URL)
      && (new HookSpool().hasEntries() || remoteLiveObserverOutbox().hasEntries())) {
      void nudgeWorkerToDrainHookSpool();
    }
  }
  await Promise.all([...nudgesInFlight]);
  remoteUploadRequested = false;
}

/**
 * Compatibility entry point for hook capture. Inference inputs take a live
 * handoff (a failed remote attempt waits in the retry outbox for `upload-spool`);
 * only non-inference metadata goes to the durable spool. hookCommand settles
 * the handoff within the hook budget. Neither path starts a worker or waits for readiness.
 */
export function spoolHookEvent<K extends HookSpoolKind>(kind: K, payload: HookSpoolPayloadByKind[K], deadlineAt?: number): string {
  if (isLiveObserverEvent(kind)) {
    return sendLiveObserverEvent({ kind, payload: {
      ...payload, platformSource: normalizePlatformSource(payload.platformSource),
    }, enqueuedAtEpochMs: Date.now() } as import('../shared/hook-spool.js').HookSpoolEntry, deadlineAt);
  }
  const entryPath = new HookSpool().enqueue(kind as DurableHookSpoolKind, payload as HookSpoolPayloadByKind[DurableHookSpoolKind]);
  logger.debug('HOOK', 'Hook event spooled for the worker', { kind, entryPath });
  void nudgeWorkerToDrainHookSpool();
  return entryPath;
}
