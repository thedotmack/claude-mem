import type { Database } from 'bun:sqlite';
import { createWorkViewReadWorker } from './WorkViewReadWorkerClient.js';
import { SharedLedgerAdapter } from './shared-ledger-adapter.mjs';
import { SharedLedgerFileWatch } from './SharedLedgerFileWatch.js';
import { registerSharedFileWriter } from './shared-file-hooks.mjs';
import { emitContextInvalidation, onContextInvalidation, type ContextInvalidation } from '../../shared/context-invalidation.js';
import { MY_RULES_LIST } from './my-rules.mjs';
import { publishSharedReview, getSharedReviews, sharedSuggestionDescriptor, type SharedReviewDescriptor } from './shared-reviews.mjs';
import { decideSuggestion } from './request-judge.mjs';
import { applySharedProjection, localWorkValue } from './shared-projection.mjs';
import { sharedRecordKey } from './shared-records.mjs';
import { groupIdFor } from './request-groups.mjs';

type SharedOptions = { databasePath: string; directory: string; deviceId: string; notify: () => void; intervalMs?: number; enabled?: boolean };

// Coalesce a burst of committed writes; never delay a scheduled wake for a
// subsequent write. This is not a recurring check.
const COMMIT_WAKE_MS = 250;
const RETRY_MIN_MS = 250;
const RETRY_MAX_MS = 5_000;
const WORK_INPUT_KINDS = new Set(['observation', 'summary', 'prompt', 'work_state', 'mutation']);
const LEGACY_COMMIT_REASONS = new Set(['storeObservations', 'storeSummary', 'importObservation', 'importSessionSummary']);

function affectsSharedWork(event: ContextInvalidation): boolean {
  // A pass can publish derived shared records and announce them itself.
  // Waking on that notification would capture its own output again.
  if (event.reason === 'SharedWorkSync.changed') return false;
  return event.kind === 'removal' || event.reason.startsWith('SyncApply.')
    || Boolean(event.changes?.kinds.some(kind => WORK_INPUT_KINDS.has(kind)))
    || LEGACY_COMMIT_REASONS.has(event.reason);
}

/**
 * A pass with no reply by this deadline is a hung shared-work-sync thread (#5374):
 * the thread stays alive inside native SQLite without answering, erroring or exiting.
 * The number matches the context reader's and My Work reader's deadlines (#5387, #5860):
 * this worker performs ledger writes, so the pass waits out a slow-but-healthy import
 * rather than terminating one mid-write, with SQLite's busy wait well inside it.
 */
export const SHARED_WORK_SYNC_PASS_TIMEOUT_MS = 120_000;

/**
 * close() and hung-thread retirement stop waiting for terminate() after this.
 * A healthy worker closes in milliseconds; one stuck in native SQLite code may
 * never settle (#5374).
 */
export const SHARED_WORK_SYNC_TERMINATE_TIMEOUT_MS = 2_000;

interface SharedWorkSyncWorkerHandle {
  postMessage(message: string): void;
  on(event: 'message', listener: (reply: { changed?: boolean; rulesChanged?: boolean; diagnostic?: unknown }) => void): void;
  on(event: 'error', listener: (error: Error) => void): void;
  on(event: 'exit', listener: (code: number) => void): void;
  ref(): void;
  unref(): void;
  terminate(): Promise<number>;
}

function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  const unref = (timer as { unref?: () => void }).unref;
  if (typeof unref === 'function') unref.call(timer);
}

/** Owns local compatibility writers and a separate background import/capture worker. */
export class SharedWorkSync {
  private readonly adapter: SharedLedgerAdapter | null;
  private worker: SharedWorkSyncWorkerHandle | null = null;
  private pending: Promise<void> | null = null;
  private nextPass: Promise<void> | null = null;
  private finish: (() => void) | null = null;
  private abort: ((error: Error) => void) | null = null;
  private passTimer: ReturnType<typeof setTimeout> | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private fileWatch: SharedLedgerFileWatch | null = null;
  private stopWriter: (() => void) | null = null;
  private stopCommitListener: (() => void) | null = null;
  private commitWake: ReturnType<typeof setTimeout> | null = null;
  private retryWake: ReturnType<typeof setTimeout> | null = null;
  private retryDelay = RETRY_MIN_MS;
  private closed = false;
  private diagnostic: unknown = null;
  private readonly passTimeoutMs: number;
  private readonly terminateTimeoutMs: number;
  private readonly openWorker: () => SharedWorkSyncWorkerHandle;

  constructor(
    private readonly db: Database,
    private readonly options: SharedOptions,
    workerOptions: { passTimeoutMs?: number; terminateTimeoutMs?: number; createWorker?: () => SharedWorkSyncWorkerHandle } = {},
  ) {
    this.adapter = options.enabled === true
      ? new SharedLedgerAdapter(db, { directory: options.directory, deviceId: options.deviceId, notify: change => this.changed(change?.rules),
        onPendingMaterialization: () => this.scheduleRetry() }) : null;
    this.passTimeoutMs = workerOptions.passTimeoutMs ?? SHARED_WORK_SYNC_PASS_TIMEOUT_MS;
    this.terminateTimeoutMs = workerOptions.terminateTimeoutMs ?? SHARED_WORK_SYNC_TERMINATE_TIMEOUT_MS;
    this.openWorker = workerOptions.createWorker ?? (() => createWorkViewReadWorker({ kind: 'shared-work-sync', databasePath: this.options.databasePath,
      directory: this.options.directory, deviceId: this.options.deviceId }));
  }

  start(): void {
    if (!this.adapter || this.stopWriter || this.closed) return;
    const adapter = this.adapter;
    this.stopWriter = registerSharedFileWriter(this.options.directory, (name, value, options) => adapter.beforeWrite(name, value, options));
    // SyncApply announces only after its SQLite transaction commits. Native
    // producers announce at their commit boundaries as well. Wake even when
    // nobody has Work View open; use the same single-flight reconciler.
    this.stopCommitListener = onContextInvalidation(event => {
      if (affectsSharedWork(event)) this.scheduleCommitWake();
    });
    this.fileWatch = new SharedLedgerFileWatch(this.options.directory, () => this.scheduleCommitWake());
    this.fileWatch.refresh();
    // Commit/file notifications and failure retries retain their own timers.
    // Bound the cost of unrelated SQLite commits invalidating the ledger cache.
    // Why 30s: the adapter's skip check keys on PRAGMA data_version, which any
    // commit changes, so on a busy database every sweep is a full pass. One pass
    // was measured at over 5s on a ~5 GB / 145k-observation database (#7815),
    // which pegged a core at the old 5s cadence. Every in-process change already
    // wakes the reconciler above, so this only bounds how late an external
    // writer's change can appear: at most 30s.
    const interval = this.options.intervalMs ?? 30_000;
    // Temporary compatibility sweep for external/Python writers with no
    // process-local commit event and for external pending-file recovery. The live path
    // above does not depend on it. Remove only once those producers and
    // failure recovery have durable event delivery.
    // Worker failures have their own one-shot retry, independent of this sweep.
    this.timer = setInterval(() => {
      // Until external DB writers and missed filesystem events are covered,
      // retain the existing catch-up sweep, also repairing failed watches.
      this.fileWatch?.refresh();
      // A sweep has no caller waiting for a fresh snapshot. Never queue a
      // redundant follow-up behind real work or override retry backoff.
      if (this.pending || this.commitWake || this.retryWake) return;
      this.reconcile().catch(() => {});
    }, interval);
    this.timer.unref?.();
    this.reconcile().catch(() => {});
  }

  /** A separate local SQLite writer has committed or left a durable pending file.
   * Its adapter cannot call our process-local cloud/context listeners. */
  wakeExternalWriter(committed: boolean, rulesChanged: boolean): void {
    if (!this.adapter || !this.stopWriter || this.closed) return;
    this.scheduleCommitWake();
    if (committed) this.changed(rulesChanged);
  }

  private scheduleCommitWake(): void {
    if (this.closed || this.commitWake) return;
    this.commitWake = setTimeout(() => {
      this.commitWake = null;
      void this.reconcile().catch(() => {});
    }, COMMIT_WAKE_MS);
    unrefTimer(this.commitWake);
  }

  private scheduleRetry(): void {
    if (this.closed || !this.stopWriter || this.retryWake) return;
    this.retryWake = setTimeout(() => {
      this.retryWake = null;
      void this.reconcile().catch(() => {});
    }, this.retryDelay);
    unrefTimer(this.retryWake);
    this.retryDelay = Math.min(this.retryDelay * 2, RETRY_MAX_MS);
  }

  private cancelRetry(): void {
    if (this.retryWake) clearTimeout(this.retryWake);
    this.retryWake = null;
  }

  saveFile(name: string, value: unknown): void {
    if (!this.adapter) throw new Error('Shared My Work state is not enabled.');
    this.adapter.saveFile(name, value);
  }

  persistCopy(requestId: string, entry: unknown): void {
    if (!this.adapter) throw new Error('Shared My Work state is not enabled.');
    this.adapter.publish([{ kind: 'copy', key: requestId, value: entry }]);
  }

  saveReview(input: { descriptor: SharedReviewDescriptor; checked: boolean; expectedHash: string | null }): { changed: number } {
    if (!this.adapter) throw new Error('Shared My Work state is not enabled.');
    const result = publishSharedReview(this.db, { ...input, deviceId: this.options.deviceId, project: '__my_work__' });
    if (result.changed) this.changed();
    return result;
  }

  /** Settle compatibility files before an owner decision; never read stale file bytes as authority. */
  async prepareOwnerAction(): Promise<void> {
    if (!this.adapter) return;
    await this.reconcile();
    const diagnostic = this.adapter.reconcile({ captureActivity: false });
    if (diagnostic.files?.length) throw new Error('Shared My Work has a conflicting local file; reload after resolving it.');
  }

  answerSuggestion(conversationKey: string, action: 'join' | 'not-this', expectedHash: string | null): unknown {
    if (!this.adapter) throw new Error('Shared My Work state is not enabled.');
    const adapter = this.adapter;
    let staged: ReturnType<SharedLedgerAdapter['stageFile']> = null;
    const outcome = this.db.transaction(() => {
      const shared = getSharedReviews(this.db, this.options.deviceId, { includeHistory: true });
      const descriptor = sharedSuggestionDescriptor(shared, conversationKey);
      if (!descriptor.hash || descriptor.hash !== expectedHash) throw new Error('Shared My Work: changed since read');
      const ledger = applySharedProjection(this.db, shared, { deviceId: this.options.deviceId }).ledger;
      if (descriptor.conflict && descriptor.targetId) {
        const targetKey = sharedRecordKey('group', descriptor.targetId);
        const target = shared.records.get(targetKey);
        if (!target || target.deleted) {
          const live = shared.heads.get(targetKey)?.find(head => !head.deleted && (head.value as any)?.suggestions?.[conversationKey]);
          if (!live) throw new Error('Shared My Work: conflicting target is unavailable');
          const restored = { ...shared, records: new Map(shared.records).set(targetKey, live) };
          Object.assign(ledger, applySharedProjection(this.db, restored, { deviceId: this.options.deviceId }).ledger);
        }
        // A joined winner may have tombstoned the candidate's own request.
        // Recover its last complete metadata and members still in that target;
        // preserve any member independently moved to another current group.
        const ownId = groupIdFor(conversationKey);
        const ownHistory = shared.history?.get(sharedRecordKey('group', ownId)) ?? [];
        const priorOwn = [...ownHistory].reverse().find(record => !record.deleted && (record.value as any)?.group?.anchor === conversationKey);
        if (priorOwn && ownId !== descriptor.targetId) {
          const value = localWorkValue(this.db, priorOwn.value, this.options.deviceId) as any;
          const restoredMembers = (value.members as string[]).filter(member => member === conversationKey
            || !ledger.groups.conversations[member] || [ownId, descriptor.targetId].includes(ledger.groups.conversations[member]));
          const members = new Set(restoredMembers);
          ledger.groups.groups[ownId] = { ...value.group, links: (value.group.links ?? []).filter((link: any) => link.conversations.every((member: string) => members.has(member))) };
          for (const member of restoredMembers) ledger.groups.conversations[member] = ownId;
          for (const [id, group] of Object.entries(ledger.groups.groups) as Array<[string, any]>) if (id !== ownId && descriptor.groupKeys.includes(id)) {
            group.links = (group.links ?? []).filter((link: any) => !link.conversations.some((member: string) => members.has(member)));
          }
        }
      }
      const resolutionBaseline = descriptor.conflict ? structuredClone(ledger.groups) : undefined;
      return decideSuggestion({ dir: this.options.directory, database: this.db, conversationKey, action,
        ledger, ...(descriptor.conflict ? { resolution: { suggestion: descriptor.suggestion, groupKeys: descriptor.groupKeys } } : {}),
        writeGroups: (value: unknown) => { staged = adapter.stageFile('request-groups.json', value, { resolveKeys: descriptor.conflict ? descriptor.groupKeys : [], resolutionBaseline }); } });
    })();
    // Only the outer transaction establishes durability. A released nested
    // savepoint can still be rolled back by a deferred constraint at COMMIT.
    if (!outcome) return outcome;
    return { ...outcome, ...adapter.materializeFile(staged) };
  }

  status(): Record<string, unknown> {
    return { ...(this.diagnostic && typeof this.diagnostic === 'object' ? this.diagnostic : {}), enabled: this.adapter !== null,
      ...(this.adapter?.pendingMaterialization() ? { pendingLocalMaterialization: true } : {}) };
  }

  reconcile(): Promise<void> {
    if (!this.adapter || this.closed) return Promise.resolve();
    if (this.pending) {
      // The active worker may already have captured its snapshot. Callers
      // arriving now need one shared pass that starts after their writes.
      this.nextPass ??= this.pending.then(() => {
        this.nextPass = null;
        return this.reconcile();
      });
      return this.nextPass;
    }
    this.cancelRetry();
    const pass = new Promise<void>((resolve, reject) => { this.finish = resolve; this.abort = reject; });
    this.pending = pass;
    try {
      const worker = this.worker ?? this.openWorker();
      if (!this.worker) {
        this.worker = worker;
        worker.on('message', (reply: { changed?: boolean; rulesChanged?: boolean; diagnostic?: unknown }) => {
          if (this.worker !== worker) return;
          this.diagnostic = reply.diagnostic ?? null;
          if (reply.changed) this.changed(reply.rulesChanged);
          worker.unref();
          if (reply.diagnostic && typeof reply.diagnostic === 'object' && 'error' in reply.diagnostic) {
            this.rejectPass(new Error('Shared work could not be refreshed; retrying.'));
          } else {
            // A partial pass may have preserved a durable write or lost a
            // projection race. The adapter explicitly identifies recoverable
            // work; keep owner-action diagnostics intact and retry without
            // waiting for the compatibility sweep.
            const retryNeeded = reply.diagnostic && typeof reply.diagnostic === 'object'
              && 'retryNeeded' in reply.diagnostic && reply.diagnostic.retryNeeded === true;
            if (!retryNeeded) this.retryDelay = RETRY_MIN_MS;
            this.settle();
            if (retryNeeded) this.scheduleRetry();
          }
        });
        worker.on('error', () => this.retireWorker(worker, new Error('Shared work sync worker failed; reopening the worker.')));
        worker.on('exit', () => this.retireWorker(worker, new Error('Shared work sync worker exited; reopening the worker.')));
      }
      worker.ref();
      // Arm before posting: a reply delivered during postMessage settles the
      // pass and must find the deadline already there to cancel it.
      this.armPassTimer(worker);
      worker.postMessage('reconcile');
    } catch {
      const error = new Error('Shared work sync could not start; retrying.');
      if (this.worker) this.retireWorker(this.worker, error);
      else this.rejectPass(error);
    }
    return pass;
  }

  close(): void {
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    this.fileWatch?.close();
    this.fileWatch = null;
    if (this.commitWake) clearTimeout(this.commitWake);
    this.commitWake = null;
    this.cancelRetry();
    this.stopCommitListener?.();
    this.stopCommitListener = null;
    this.stopWriter?.();
    const worker = this.worker;
    this.worker = null;
    this.disarmPassTimer();
    this.settle();
    if (worker) void this.boundedTerminate(worker);
  }

  private changed(rules = false): void {
    this.options.notify();
    emitContextInvalidation('all', 'SharedWorkSync.changed', 'additive', { kinds: ['work_state'], workStateLists: ['__my_work_v1:records', ...(rules ? [MY_RULES_LIST] : [])] });
  }

  private settle(): void {
    this.disarmPassTimer();
    const finish = this.finish;
    this.finish = null; this.pending = null; this.abort = null;
    finish?.();
  }

  /**
   * The pass deadline (#5374): a thread alive but silent inside native SQLite
   * never settles the pass by itself. Firing retires the worker and rejects the
   * pass, so owner actions awaited through prepareOwnerAction() fail instead of
   * hanging; a failure-triggered retry opens a replacement worker.
   */
  private armPassTimer(worker: SharedWorkSyncWorkerHandle): void {
    this.disarmPassTimer();
    this.passTimer = setTimeout(() => {
      if (this.worker !== worker) return;
      this.retireWorker(worker, new Error(`Shared work sync timed out after ${this.passTimeoutMs}ms; reopening the worker.`));
    }, this.passTimeoutMs);
    unrefTimer(this.passTimer);
  }

  private disarmPassTimer(): void {
    if (this.passTimer) {
      clearTimeout(this.passTimer);
      this.passTimer = null;
    }
  }

  private retireWorker(worker: SharedWorkSyncWorkerHandle, error: Error): void {
    if (this.worker !== worker) return;
    this.worker = null;
    this.rejectPass(error);
    worker.unref();
    void this.boundedTerminate(worker);
  }

  private rejectPass(error: Error): void {
    this.disarmPassTimer();
    this.diagnostic = { error: 'Shared work could not be refreshed; retrying.' };
    // Callers queued behind a failed pass must learn of the failure, and the
    // chain must restart fresh.
    this.nextPass = null;
    const abort = this.abort;
    this.finish = null; this.pending = null; this.abort = null;
    abort?.(error);
    this.scheduleRetry();
  }

  /** Mirrors the context reader: a thread stuck in native SQLite may never settle terminate(). */
  private boundedTerminate(worker: SharedWorkSyncWorkerHandle): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>(resolve => {
      timer = setTimeout(resolve, this.terminateTimeoutMs);
      unrefTimer(timer);
    });
    let terminated: Promise<void>;
    try {
      terminated = Promise.resolve(worker.terminate()).then(() => undefined, () => undefined);
    } catch {
      terminated = Promise.resolve();
    }
    return Promise.race([terminated, timeout]).finally(() => {
      if (timer !== undefined) clearTimeout(timer);
    });
  }
}
