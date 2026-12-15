import { HOOK_SPOOL_RETRY_WINDOW_MS, HookSpool, remoteHookSpoolReceipt, type HookSpoolKind, type DurableHookSpoolKind, type HookSpoolPayloadByKind } from '../shared/hook-spool.js';
import { createHmac } from 'node:crypto';
import { workerHttpRequest, getWorkerHost, getWorkerBaseUrl } from '../shared/worker-utils.js';
import { resolveWorkerScriptPath } from '../shared/worker-utils.js';
import { spawn } from 'child_process';
import { existsSync } from 'fs';
import { basename, dirname, join } from 'path';
import { resolveDataDir } from '../shared/paths.js';
import { sanitizeEnv } from '../supervisor/env-sanitizer.js';
import { loadFromFileOnce } from '../shared/hook-settings.js';
import { formatHostForUrl, normalizeWorkerBaseUrl, InvalidWorkerUrlError } from '../shared/worker-url.js';
import { InvalidWorkerPortError, parseWorkerPortValue } from '../shared/install-port.js';
import { remoteLibraryOutputs, serverLibraryRegistration, type LibraryOutputsPayload } from '../shared/library-outputs.js';
import { isServerClientError } from '../services/hooks/server-client.js';
import { buildServerContext, selectRuntime, type ServerRuntimeContext } from '../services/hooks/runtime-selector.js';
import { REMOTE_SPOOL_PROTOCOL_VERSION, REMOTE_SPOOL_TIMEOUT_MS, REMOTE_SPOOL_REQUEST_TIMEOUT_MS, REMOTE_SPOOL_MAX_ENTRIES,
  usesRemoteHookSpool, remoteHookSpoolToken } from '../shared/hook-spool-remote.js';
import { logger } from '../utils/logger.js';
import { isLiveObserverEvent } from '../shared/observer-work-policy.js';
import { sendLiveObserverEvent, settleLiveObserverEvents } from './live-observer-event.js';
import { normalizePlatformSource } from '../shared/platform-source.js';

export const SPOOL_NUDGE_TIMEOUT_MS = 250;

const nudgesInFlight = new Set<Promise<void>>();
let pendingNudge: Promise<void> | null = null;
let remoteUploadRequested = false;
let pendingRemoteUpload: Promise<void> | null = null;
let remoteUploadInFlight = false;
let remoteUploadAgain = false;

const serverEntries = (name: string) => name.startsWith('server_library_outputs-');
/** The address and token come from the same producer configuration. The live
 * sender checks this address again at dispatch, after worker readiness. */
export function libraryWorkerTransport(settings = loadFromFileOnce()) {
  const host = settings.CLAUDE_MEM_WORKER_HOST;
  const url = settings.CLAUDE_MEM_WORKER_URL;
  const port = parseWorkerPortValue(settings.CLAUDE_MEM_WORKER_PORT);
  const baseUrl = normalizeWorkerBaseUrl(url) || `http://${formatHostForUrl(host)}:${port}`;
  // A legacy host/port may still deliver ordinary metadata on a trusted LAN.
  // A submit receipt is a credential and requires HTTPS or an actual loopback URL.
  let inspectionAllowed = false;
  try {
    const target = new URL(normalizeWorkerBaseUrl(baseUrl));
    inspectionAllowed = !!url.trim() || (port !== null && target.pathname === '/' &&
      target.hostname.toLowerCase() === formatHostForUrl(host).toLowerCase());
  } catch { /* Ordinary worker capture retains its existing transport policy. */ }
  return {
    inspectionAllowed, baseUrl,
    remote: usesRemoteHookSpool(getWorkerHost(), 'auto', url) || usesRemoteHookSpool(host, 'auto', url) ||
      usesRemoteHookSpool(host, settings.CLAUDE_MEM_HOOK_SPOOL_TRANSPORT, url),
    token: remoteHookSpoolToken(settings.CLAUDE_MEM_WORKER_INGEST_TOKEN),
  };
}

export function workerLibraryScope(): string {
  const settings = loadFromFileOnce();
  const token = remoteHookSpoolToken(settings.CLAUDE_MEM_WORKER_INGEST_TOKEN);
  return createHmac('sha256', token).update(JSON.stringify([
    getWorkerBaseUrl(), settings.CLAUDE_MEM_EXCLUDED_PROJECTS, settings.CLAUDE_MEM_SKIP_TOOLS,
  ])).digest('hex');
}

function workerUploadScope(): string | undefined {
  try {
    return workerLibraryScope();
  } catch (error) {
    if (!(error instanceof InvalidWorkerUrlError || error instanceof InvalidWorkerPortError)) throw error;
    logger.warn('HOOK', 'Remote hook capture remains queued until the worker address is corrected', {
      setting: error instanceof InvalidWorkerUrlError ? 'CLAUDE_MEM_WORKER_URL' : 'CLAUDE_MEM_WORKER_PORT',
    });
    return undefined;
  }
}

export function spoolWorkerLibraryOutputs(payload: LibraryOutputsPayload, remote: boolean): void {
  spoolHookEvent('library_outputs', remote
    ? {...remoteLibraryOutputs.parse(payload), workerScope: workerLibraryScope()} : payload);
}

function workerUploadFilenames(scope: string) {
  return (name: string) => {
    if (name.startsWith('library_outputs-')) return name.startsWith('library_outputs-' + scope + '-');
    return !serverEntries(name) && !name.startsWith('remote_library_outputs-');
  };
}
export function serverScope(runtime: ServerRuntimeContext): string {
  const settings = loadFromFileOnce();
  return runtime.client.libraryRegistrationScope(runtime.projectId, JSON.stringify([
    settings.CLAUDE_MEM_EXCLUDED_PROJECTS, settings.CLAUDE_MEM_SKIP_TOOLS,
  ]));
}
function currentServerEntries(runtime: ServerRuntimeContext) {
  const prefix = 'server_library_outputs-' + serverScope(runtime) + '-';
  return (name: string) => name.startsWith(prefix);
}

export function retainServerLibraryOutputs(runtime: ServerRuntimeContext, payload: LibraryOutputsPayload): void {
  const metadata = serverLibraryRegistration.parse(payload);
  new HookSpool().enqueue('server_library_outputs', {...metadata, serverScope:serverScope(runtime)});
}

/** Reuse the metadata uploader's bounded pass. The destination and authorization
 * are derived anew; a changed account, project, host or exclusion cannot receive old rows. */
export async function uploadServerLibrarySpool(runtime: ServerRuntimeContext): Promise<void> {
  if (loadFromFileOnce().CLAUDE_MEM_DELIVERABLES_ENABLED === 'false') return;
  const scope = serverScope(runtime);
  const deadline = Date.now() + REMOTE_SPOOL_TIMEOUT_MS;
  let failed = false;
  await new HookSpool().drain(async entry => {
    if (entry.kind !== 'server_library_outputs' || entry.payload.serverScope !== scope) return false;
    if (Date.now() - entry.enqueuedAtEpochMs > HOOK_SPOOL_RETRY_WINDOW_MS) return 'expired';
    const { serverScope: _localScope, ...payload } = entry.payload;
    try {
      await runtime.client.registerLibraryOutputs(runtime.projectId,payload,{timeoutMs:Math.max(1,deadline - Date.now())});
      return true;
    } catch (error) {
      if (isServerClientError(error) && !error.isFallbackEligible() && error.kind === 'http_error') return 'rejected';
      failed = true;
      return false;
    }
  }, undefined, {includeFilename:currentServerEntries(runtime), maxEntries:REMOTE_SPOOL_MAX_ENTRIES,
    independentReadDeadline:deadline, verifyUnchanged:true, shouldContinue:() => !failed && Date.now() < deadline});
}

export async function uploadRemoteHookSpool(): Promise<void> {
  if (selectRuntime() === 'server') {
    const runtime = buildServerContext();
    if (runtime) await uploadServerLibrarySpool(runtime);
    return;
  }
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
  const scope = workerUploadScope();
  if (!scope) return;
  const canContinue = () => {
    // Queue discovery runs in the uploader, outside the hook's latency budget.
    deadline ??= Date.now() + REMOTE_SPOOL_TIMEOUT_MS;
    return Date.now() < deadline && attempted < REMOTE_SPOOL_MAX_ENTRIES && !failed;
  };
  await new HookSpool().drain(async entry => {
      // Upgrade cleanup: old inference fragments are not an upload backlog.
      if (isLiveObserverEvent(entry.kind)) return true;
      if (entry.kind === 'server_library_outputs') return false;
      if (entry.kind === 'library_outputs') {
        const {workerScope, ...payload} = entry.payload;
        if (workerScope !== scope || settings.CLAUDE_MEM_DELIVERABLES_ENABLED === 'false') return false;
        if (Date.now() - entry.enqueuedAtEpochMs > HOOK_SPOOL_RETRY_WINDOW_MS) return 'expired';
        entry = {...entry, payload:remoteLibraryOutputs.parse(payload)};
      }
      attempted++;
      try {
        const response = await workerHttpRequest('/api/spool/ingest', {
          method: 'POST',
          ...(entry.kind === 'library_outputs' && {redirect:'error' as const,expectedBaseUrl:libraryWorkerTransport(settings).baseUrl}),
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
  }, undefined, { includeFilename: workerUploadFilenames(scope), shouldContinue: canContinue, verifyUnchanged: true, maxEntries: REMOTE_SPOOL_MAX_ENTRIES });
}

function scheduleRemoteHookSpoolUpload(): Promise<void> {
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
  if (!token && selectRuntime() !== 'server') {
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

/** Resolves once every nudge this process started has been delivered or timed out (≤ 250 ms). */
export async function settleHookSpoolNudges(): Promise<void> {
  await settleLiveObserverEvents();
  if (!pendingNudge && !remoteUploadRequested && selectRuntime() === 'server') {
    const runtime = buildServerContext();
    if (runtime && new HookSpool().hasEntries(currentServerEntries(runtime))) void scheduleRemoteHookSpoolUpload();
  } else if (!pendingNudge && !remoteUploadRequested && selectRuntime() === 'worker') {
    const settings = loadFromFileOnce();
    if (usesRemoteHookSpool(getWorkerHost(), settings.CLAUDE_MEM_HOOK_SPOOL_TRANSPORT, settings.CLAUDE_MEM_WORKER_URL)) {
      const scope = workerUploadScope();
      if (scope && new HookSpool().hasEntries(workerUploadFilenames(scope))) void nudgeWorkerToDrainHookSpool();
    }
  }
  await Promise.all([...nudgesInFlight]);
  remoteUploadRequested = false;
}

/**
 * Compatibility entry point for hook capture. Inference inputs take a single
 * live handoff; only non-inference metadata goes to disk. hookCommand settles
 * the handoff within 250 ms. Neither path starts a worker or waits for readiness.
 */
export function spoolHookEvent<K extends HookSpoolKind>(kind: K, payload: HookSpoolPayloadByKind[K]): string {
  if (isLiveObserverEvent(kind)) {
    return sendLiveObserverEvent({ kind, payload: {
      ...payload, platformSource: normalizePlatformSource(payload.platformSource),
    }, enqueuedAtEpochMs: Date.now() } as import('../shared/hook-spool.js').HookSpoolEntry);
  }
  if (kind === 'deliverables') {
    const settings = loadFromFileOnce();
    if (settings.CLAUDE_MEM_WORK_VIEW_SHARED_STATE === 'true'
        && !usesRemoteHookSpool(getWorkerHost(), settings.CLAUDE_MEM_HOOK_SPOOL_TRANSPORT, settings.CLAUDE_MEM_WORKER_URL)) {
      // A separate, one-shot indication from the hook that just verified these bytes.
      // The metadata spool remains sufficient to register the copies when the worker is down.
      const sent = workerHttpRequest('/api/work-view/feed/live-deliverables', {method:'POST',
        headers:{'Content-Type':'application/json'}, body:JSON.stringify({protocolVersion:REMOTE_SPOOL_PROTOCOL_VERSION,
          entry:{kind,payload,enqueuedAtEpochMs:Date.now()}}), timeoutMs:SPOOL_NUDGE_TIMEOUT_MS,
      }).then(response => response.body?.cancel()).catch(() => {});
      nudgesInFlight.add(sent);
      void sent.finally(() => nudgesInFlight.delete(sent));
    }
  }
  const entryPath = new HookSpool().enqueue(kind as DurableHookSpoolKind, payload as HookSpoolPayloadByKind[DurableHookSpoolKind]);
  logger.debug('HOOK', 'Hook event spooled for the worker', { kind, entryPath });
  void nudgeWorkerToDrainHookSpool();
  return entryPath;
}
