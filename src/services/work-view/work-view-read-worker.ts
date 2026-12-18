import { parentPort, workerData } from 'node:worker_threads';
import { WorkStateSource } from './data-source.mjs';
import { groupingInput, refreshNeeds, REFRESH_CLI_READ_COMMANDS, runCli } from './request-groups.mjs';
import { boundedDurationMs, type WorkViewReaderMessage, type WorkViewReadResponse, type WorkViewReadStarted } from './WorkViewReadProtocol.js';
import { readHistoricalSyncScope } from '../sync/read-history-scope.js';
import { Database } from 'bun:sqlite';
import { SharedLedgerAdapter } from './shared-ledger-adapter.mjs';
import { readSyncQueueInventory, type SyncQueueFlags } from '../sync/SyncQueueEvidence.js';
import { RecoveryError, SyncRecovery, type RecoveryScope } from '../sync/SyncRecovery.js';
import { getNativeContentOperation } from '../sync/CloudSync.js';
import { listConflictEvidence, readLocalConflictEvidence, SyncRecoveryError } from '../sync/SyncConflictEvidence.js';
import type { ContentKind } from '../sync/CanonicalContent.js';

if (!parentPort) throw new Error('Work view reader requires a worker thread');

/** Answers one read of the two refresh roles over a connection of its own. Their thread is kept between reads
 * (refresh-needs-reader.mjs), and must not hold claude-mem.db open while it waits for the next one. */
function answerRefreshRead(id: number, read: (db: Database) => unknown): void {
  let db: Database | null = null;
  let reply: { id: number; ok: true; result: unknown } | { id: number; ok: false; error: string };
  try {
    db = new Database(workerData.databasePath, { readonly: true, create: false });
    db.exec('PRAGMA busy_timeout = 1500');
    reply = { id, ok: true, result: read(db) };
  } catch (error) {
    reply = { id, ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  try { db?.close(); } catch { /* A failed close must not swallow the read's answer. */ }
  // SQLite keeps the file open until the read's prepared statements are finalized, and Bun finalizes them only when
  // they are collected: without this, 4-8 descriptors stayed open on claude-mem.db between reads (Bun 1.4.5, macOS).
  db = null;
  Bun.gc(true);
  parentPort!.postMessage(reply);
}

// This role always runs in a separate worker instance. A historical scan can
// neither stall HTTP nor sit ahead of a requested work-view projection.
if (workerData.kind === 'shared-work-sync') {
  const db = new Database(workerData.databasePath, { readwrite: true, create: false });
  db.exec('PRAGMA busy_timeout = 1000');
  let changed = false;
  let rulesChanged = false;
  const adapter = new SharedLedgerAdapter(db, { directory: workerData.directory, deviceId: workerData.deviceId,
    notify: change => { changed = true; rulesChanged ||= change?.rules === true; } });
  parentPort.on('message', () => {
    changed = false;
    rulesChanged = false;
    let diagnostic: unknown;
    try { diagnostic = adapter.reconcile(); }
    catch { diagnostic = { error: 'Shared work could not be refreshed; retrying.' }; }
    parentPort!.postMessage({ changed, rulesChanged, diagnostic });
  });
} else if (workerData.kind === 'sync-recovery') {
  const db = new Database(workerData.databasePath, { readonly: true });
  db.exec('PRAGMA busy_timeout = 1000');
  parentPort.on('message', (request: { id: number; kind: 'inventory' | 'preview' | 'conflict-evidence' | 'conflict-list'; scope: RecoveryScope; flags: SyncQueueFlags; contentKind: ContentKind; originLocalId: string; limit: number }) => {
    try {
      const recovery = new SyncRecovery(db, workerData.deviceId, {
        snapshotNative: (kind, id) => getNativeContentOperation(db, kind, id, workerData.deviceId, undefined, request.flags.workspaceAccount),
        flags: () => request.flags,
      });
      const result = request.kind === 'inventory' ? recovery.inventory()
        : request.kind === 'conflict-list' ? listConflictEvidence(db, request.limit)
        : request.kind === 'conflict-evidence' ? readLocalConflictEvidence(db, workerData.deviceId, request.contentKind, request.originLocalId, { validateBodies: true, workspaceAccount: request.flags.workspaceAccount })
        : recovery.preview(request.scope);
      parentPort!.postMessage({ id: request.id, ok: true, result });
    } catch (error) {
      parentPort!.postMessage({ id: request.id, ok: false,
        code: error instanceof RecoveryError || error instanceof SyncRecoveryError ? error.code : 'recovery_read_failed',
        status: error instanceof RecoveryError || error instanceof SyncRecoveryError ? error.status : 503 });
    }
  });
} else if (workerData.kind === 'sync-queue-evidence') {
  // Separate instance from both HTTP projection and history inventory readers.
  const db = new Database(workerData.databasePath, { readonly: true });
  db.exec('PRAGMA busy_timeout = 1000');
  parentPort.on('message', (flags: SyncQueueFlags) => {
    let inventory = null;
    try { inventory = readSyncQueueInventory(db, flags); } catch { /* Preserve the last cached observation on failure. */ }
    parentPort!.postMessage(inventory);
  });
} else if (workerData.kind === 'sync-history-scope') {
  parentPort.on('message', () => {
    let count: number | null = null;
    try { count = readHistoricalSyncScope(workerData.databasePath); } catch { /* Scope is unknown on read failure. */ }
    parentPort!.postMessage(count);
  });
} else if (workerData.kind === 'refresh-needs') {
  // The My Work auto-refresh's readNeeds (#7003): refreshNeeds walks most of a large database, so it runs in this
  // dedicated instance — never on the HTTP event loop and never in the projection reader's queue, where a
  // multi-minute read would sit ahead of every requested snapshot.
  parentPort.on('message', (request: { id: number; now: number | null; localDeviceId: string }) => answerRefreshRead(request.id, db =>
    refreshNeeds({ dir: workerData.dir, database: db, now: request.now ?? Date.now(), localDeviceId: request.localDeviceId })));
} else if (workerData.kind === 'refresh-cli') {
  // The refresh job's reads between agent questions (#7003): the read-only request-groups commands and the judge's
  // grouping input walk the same tables refreshNeeds does, so they run in this dedicated instance too. Only the
  // read-only commands: the job's writes go through the worker's shared-ledger writer, which this thread has not.
  type RefreshRead = (
    | { kind: 'cli'; argv: string[]; now: number; localDeviceId: string }
    | { kind: 'grouping-input'; ledger: Parameters<typeof groupingInput>[0]; sinceEpoch: number; skip: string[]; localDeviceId: string }
  ) & { id: number };
  parentPort.on('message', (request: RefreshRead) => answerRefreshRead(request.id, db => {
    if (request.kind === 'grouping-input') return groupingInput(request.ledger, db, { sinceEpoch: request.sinceEpoch, limit: Infinity, skip: new Set(request.skip) });
    const command = request.kind === 'cli' ? request.argv[0] : String((request as { kind?: unknown }).kind);
    if (request.kind !== 'cli' || !REFRESH_CLI_READ_COMMANDS.includes(command)) throw new Error(`The refresh reader runs only read-only request-groups commands, not ${JSON.stringify(command)}.`);
    let result: unknown;
    runCli(request.argv, { dir: workerData.dir, database: db, now: request.now, localDeviceId: request.localDeviceId, print: value => { result = value; } });
    return result;
  }));
} else {
  const source = new WorkStateSource(workerData);
  parentPort.on('message', (request: WorkViewReaderMessage) => {
    if (request.kind === 'invalidate-activity') { source.invalidateActivity(request.workState); return; }
    if (request.kind === 'invalidate-raw-source') { source.invalidateRawSource(); return; }
    if (request.kind === 'invalidate-ledger') { source.invalidateLedger(); return; }
    const startedAtNs = process.hrtime.bigint();
    parentPort!.postMessage({ id: request.id, started: true } satisfies WorkViewReadStarted);
    const timing = () => ({ readMs: boundedDurationMs(Number(process.hrtime.bigint() - startedAtNs) / 1e6) });
    let response: WorkViewReadResponse;
    try {
      source.localDeviceId = request.localDeviceId;
      const read = request.kind === 'rules'
        ? { agentView: { ...source.readRules(), humanRequests: [], revision: 0 } }
        : source.read({ maxActivityAgeMs: request.maxActivityAgeMs, reconcileWorkState: request.reconcileWorkState, ownerStateOnly: request.ownerStateOnly });
      response = { id: request.id, ok: true, result: { agentView: read.agentView, agentRevision: source.agentRevision, ...(request.kind === 'rules' ? {} : { productInputPaths: source.productInputPaths() }) }, timing: timing() };
    } catch (error) {
      response = {
        id: request.id,
        ok: false,
        error: { name: error instanceof Error ? error.name : 'Error', message: error instanceof Error ? error.message : String(error) },
        timing: timing(),
      };
    }
    parentPort!.postMessage(response);
  });
}
