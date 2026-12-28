import { mkdirSync, watch as fsWatch } from 'fs';
import { HOOK_SPOOL_SESSION_END_UNKNOWN_GRACE_MS, HookSpool, type HookSpoolConsumedMarkers, type HookSpoolDrainResult, type HookSpoolEntry } from '../../shared/hook-spool.js';
import type { SessionStore } from '../sqlite/SessionStore.js';
import { admitRemoteDeliverables } from '../work-view/remote-deliverable-reviews.js';
import { logger } from '../../utils/logger.js';
import { ingestAdvisorCalls, ingestDeliverables, ingestObservation, ingestSessionEnd, ingestSessionInit, ingestSubagentStop, ingestSummarize, requireIngestContext } from './http/shared.js';
import { recordWorkStateInstruction, recordWorkStateMcp } from '../telemetry/work-state.js';
import { isLiveObserverEvent, isExpiredObserverEvent } from '../../shared/observer-work-policy.js';
import { readProjectModeId } from '../../utils/project-mode-file.js';

const SAFETY_SWEEP_INTERVAL_MS = 30_000;
// Rate bound for log noise: version-skewed hooks spool every tool call and the
// safety sweep drains every 30 s (SAFETY_SWEEP_INTERVAL_MS), so an unthrottled
// WARN would log on every drain. One line per 10 minutes keeps the skew visible
// without flooding the log. The count is carried into the next WARN, never dropped.
const LEGACY_DISCARD_WARN_INTERVAL_MS = 10 * 60_000;

// Legacy observer entries are dropped on purpose, but a steady stream of them
// means hooks older than this worker are still writing to the spool. Warn at
// most once per interval, with the count since the last warning.
let legacyDiscardsSinceWarn = 0;
let lastLegacyDiscardWarnAt: number | null = null;

function noteLegacyDiscards(count: number): void {
  legacyDiscardsSinceWarn += count;
  const now = Date.now();
  if (lastLegacyDiscardWarnAt !== null && now - lastLegacyDiscardWarnAt < LEGACY_DISCARD_WARN_INTERVAL_MS) return;
  logger.warn('HOOK', 'Discarded observer spool entries from older hooks without inference; if this keeps happening, the hooks and the worker are likely on different claude-mem versions (update the plugin, then restart your sessions)', {
    discarded: legacyDiscardsSinceWarn,
  });
  legacyDiscardsSinceWarn = 0;
  lastLegacyDiscardWarnAt = now;
}

export function resetLegacyDiscardWarningForTest(): void {
  legacyDiscardsSinceWarn = 0;
  lastLegacyDiscardWarnAt = null;
}

/**
 * Hand one spool entry to the SAME ingest function its HTTP route uses.
 * true = done (accepted or deliberately skipped) → unlink; false = keep;
 * 'expired' = can never succeed → the drain moves it to expired/ (see
 * HookSpool.drain).
 * `markHandedOff` goes to ingest, which calls it synchronously at the exact
 * point the entry is irrevocably accepted (see HookSpool.drain).
 */
export async function ingestHookSpoolEntry(entry: HookSpoolEntry, markHandedOff: () => void): Promise<boolean | 'expired'> {
  if (isLiveObserverEvent(entry.kind) && isExpiredObserverEvent(entry.enqueuedAtEpochMs)) {
    logger.debug('HOOK', 'Skipped expired live observer handoff', { kind: entry.kind });
    return true;
  }
  switch (entry.kind) {
    case 'session_init': {
      // Every outcome is final: initialized, a duplicate of a prompt already
      // saved, or skipped (private, internal, excluded). A conflict (the
      // native prompt id was used for other text) can never succeed either.
      // Dated when it was spooled, like the observations after it (see ingestObservation).
      // No hook read `.claude-mem.json` for it, so read the checkout's, as
      // the HTTP route does for a hook that sends no projectMode.
      const outcome = await ingestSessionInit({
        ...entry.payload,
        enqueuedAtEpochMs: entry.enqueuedAtEpochMs,
        projectMode: readProjectModeId(entry.payload.cwd),
      }, undefined, { markHandedOff });
      if (outcome.status === 'conflict') {
        logger.warn('HOOK', 'Spooled session init conflicts with a saved prompt; dropping it', {
          contentSessionId: entry.payload.contentSessionId,
          nativePromptId: entry.payload.nativePromptId,
          error: outcome.error,
        });
      }
      return true;
    }
    case 'work_state_telemetry': {
      const { payload } = entry;
      const db = requireIngestContext().dbManager.getSessionStore().db;
      if (payload.kind === 'instruction') recordWorkStateInstruction(db, { ...payload, enqueuedAtEpochMs: entry.enqueuedAtEpochMs }, payload.state!, payload.eventId);
      else recordWorkStateMcp(db, payload.tool!, payload.outcome!, payload.eventId, entry.enqueuedAtEpochMs);
      markHandedOff();
      return true;
    }
    case 'observation':
    case 'file_edit': {
      // Attribute it to the prompt that was current when the hook saw it, not
      // the one current now (the drain may run prompts later).
      const result = await ingestObservation({ ...entry.payload, enqueuedAtEpochMs: entry.enqueuedAtEpochMs }, { markHandedOff });
      if (!result.ok) {
        logger.warn('HOOK', 'Spooled observation was not ingested; keeping it for the next drain', {
          kind: entry.kind,
          contentSessionId: entry.payload.contentSessionId,
          toolName: entry.payload.toolName,
          reason: result.reason,
        });
        return false;
      }
      return true;
    }
    case 'summarize': {
      // unknown_session: init may not have landed yet (it raced the same
      // outage), so keep it through the grace window. Past it the session
      // never registered — the drain already holds a summarize behind any
      // retained observation of its session — and it would only be retried
      // until the retry window expires it, like session_end (#4629).
      const outcome = (await ingestSummarize({ ...entry.payload, enqueuedAtEpochMs: entry.enqueuedAtEpochMs }, undefined, { markHandedOff })).status;
      if (outcome !== 'unknown_session') return true;
      return Date.now() - entry.enqueuedAtEpochMs > HOOK_SPOOL_SESSION_END_UNKNOWN_GRACE_MS ? 'expired' : false;
    }
    case 'session_end': {
      // unknown_session here means the worker is up and its DB has no such
      // session: a session registers within moments of starting or never, so
      // past the grace window the end can never succeed and the entry only
      // clogs the spool until the retry window expires it (issue #4629). The
      // window itself just covers the init race. A DB outage throws instead
      // of returning unknown_session, so this cannot retire an entry that an
      // outage made undeliverable.
      const outcome = (await ingestSessionEnd(entry.payload, undefined, { markHandedOff })).status;
      if (outcome !== 'unknown_session') return true;
      return Date.now() - entry.enqueuedAtEpochMs > HOOK_SPOOL_SESSION_END_UNKNOWN_GRACE_MS ? 'expired' : false;
    }
    case 'subagent_stop':
      // Stamped with the hook's time, not the drain's, so a late drain never
      // makes the stop look newer than work the agent did after it resumed.
      ingestSubagentStop({ ...entry.payload, stoppedAtEpoch: entry.enqueuedAtEpochMs }, { markHandedOff });
      return true;
    case 'advisor_calls':
      ingestAdvisorCalls(entry.payload, undefined, { markHandedOff });
      return true;
    case 'remote_deliverables': {
      const context = requireIngestContext();
      const { changed, awaitingSession } = admitRemoteDeliverables(context.dbManager.getSessionStore(), entry.payload);
      if (changed) context.notifyReviewStackChanged?.();
      if (!awaitingSession) { markHandedOff(); return true; }
      return Date.now() - entry.enqueuedAtEpochMs > HOOK_SPOOL_SESSION_END_UNKNOWN_GRACE_MS ? 'expired' : false;
    }
    case 'deliverables':
      // The copies are already in the bucket; stamped with the hook's time so
      // the record says when the turn made them, not when the drain ran.
      ingestDeliverables({ ...entry.payload, enqueuedAtEpochMs: entry.enqueuedAtEpochMs }, undefined, { markHandedOff });
      return true;
  }
}

/** The worker DB's hook_spool_consumed table: makes the hand-off exactly-once across restarts. */
export function hookSpoolConsumedMarkers(store: SessionStore): HookSpoolConsumedMarkers {
  return {
    isConsumed: entryKey => store.isHookSpoolEntryConsumed(entryKey),
    markConsumed: (entryKey, consumedAtEpochMs) => store.markHookSpoolEntryConsumed(entryKey, consumedAtEpochMs),
    clearConsumed: entryKey => store.clearHookSpoolEntryConsumed(entryKey),
    pruneConsumedBefore: epochMs => store.pruneHookSpoolConsumedMarkersBefore(epochMs),
  };
}

export async function drainHookSpool(spool: HookSpool = new HookSpool(), workerStartedAtEpochMs: number = Math.floor(performance.timeOrigin)): Promise<HookSpoolDrainResult> {
  let discardedLegacy = 0;
  const result = await spool.drain((entry, markHandedOff) => {
    if (isLiveObserverEvent(entry.kind)) {
      // Compatibility cleanup. Before #5347 hooks persisted these inputs;
      // replaying them now would restart a paid observer backlog.
      if (!entry.liveObserverHandoff) {
        logger.debug('HOOK', 'Discarded legacy observer spool entry without inference', { kind: entry.kind });
        discardedLegacy++;
        return true;
      }
      // The wire gateway's live handoff: one attempt while fresh (an expired
      // one is skipped inside ingestHookSpoolEntry), never kept for a retry.
      // One written before this worker started waited out an outage: a restart
      // never authorizes that work.
      if (entry.enqueuedAtEpochMs < workerStartedAtEpochMs) {
        logger.warn('HOOK', 'Skipped a live observer handoff from before this worker started', { kind: entry.kind });
        return true;
      }
      return ingestHookSpoolEntry(entry, markHandedOff).then(
        outcome => {
          if (outcome !== true) logger.debug('HOOK', 'Live observer handoff not ingested; skipped, not retried', { kind: entry.kind });
          return true;
        },
        (error: unknown) => {
          logger.warn('HOOK', 'Live observer handoff failed; skipped, not retried', { kind: entry.kind }, error instanceof Error ? error : new Error(String(error)));
          return true;
        },
      );
    }
    return ingestHookSpoolEntry(entry, markHandedOff);
  }, hookSpoolConsumedMarkers(requireIngestContext().dbManager.getSessionStore()));
  if (result.drained > 0 || result.quarantined > 0 || result.expired > 0) {
    // `drained` includes the discarded entries; report them separately so the
    // line doesn't read as a normal hand-off.
    logger.info('HOOK', 'Drained hook spool', discardedLegacy > 0 ? { ...result, discardedLegacy } : { ...result });
  }
  if (discardedLegacy > 0) noteLegacyDiscards(discardedLegacy);
  return result;
}

/**
 * Drives drainHookSpool: single-flight (a request during a drain schedules
 * exactly one more pass, never a concurrent one — FileTailer's requestRead
 * pattern), triggered by an fs.watch of the spool directory, the hook's nudge
 * route, and a slow safety sweep for anything a watch event missed.
 */
export class HookSpoolDrainer {
  private drainTask: Promise<void> | null = null;
  private drainPending = false;
  private watcher: ReturnType<typeof fsWatch> | null = null;
  private sweepTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly spool: HookSpool = new HookSpool(),
    private readonly drain: (spool: HookSpool) => Promise<unknown> = drainHookSpool,
  ) {}

  /** Resolves when the drain that covers this request has finished. */
  requestDrain(): Promise<void> {
    if (this.drainTask) {
      this.drainPending = true;
      return this.drainTask;
    }

    this.drainTask = this.drainUntilSettled().finally(() => {
      this.drainTask = null;
      // A request that landed after the loop's last check but before this
      // callback ran would otherwise wait for the next trigger.
      if (this.drainPending) void this.requestDrain();
    });
    return this.drainTask;
  }

  start(): void {
    this.requestDrain();

    if (!this.watcher) {
      try {
        mkdirSync(this.spool.directory, { recursive: true });
        this.watcher = fsWatch(this.spool.directory, { persistent: false }, () => {
          this.requestDrain();
        });
        this.watcher.on('error', (error: Error) => {
          logger.warn('HOOK', 'Hook spool watch failed; relying on nudges and the safety sweep', {
            directory: this.spool.directory,
          }, error);
          this.watcher?.close();
          this.watcher = null;
        });
      } catch (error: unknown) {
        logger.warn('HOOK', 'Could not watch the hook spool; relying on nudges and the safety sweep', {
          directory: this.spool.directory,
        }, error instanceof Error ? error : new Error(String(error)));
        this.watcher = null;
      }
    }

    if (!this.sweepTimer) {
      this.sweepTimer = setInterval(() => this.requestDrain(), SAFETY_SWEEP_INTERVAL_MS);
      this.sweepTimer.unref?.();
    }
  }

  stop(): void {
    this.watcher?.close();
    this.watcher = null;
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
  }

  private async drainUntilSettled(): Promise<void> {
    do {
      this.drainPending = false;
      try {
        await this.drain(this.spool);
      } catch (error: unknown) {
        logger.warn('HOOK', 'Hook spool drain pass failed; the next trigger retries', {
          directory: this.spool.directory,
        }, error instanceof Error ? error : new Error(String(error)));
      }
    } while (this.drainPending);
  }
}
