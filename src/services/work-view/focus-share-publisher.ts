/**
 * Keeps every shared focus page current from this worker, whether or not My Work is open (R17.3). Each round reads
 * the work view once, maps it the way the viewer does (src/ui/my-work/src/live/to-work-model.ts), turns each shared
 * area into its page (to-shared-focus.ts) and publishes it. FocusShares skips pages that have not changed, so a
 * quiet area sends nothing. An area that is merged away, dismissed or handed back to suggestions has no page and no
 * place in My Work to stop it from, so its link is stopped.
 */
import { toSharedFocusPage, type SharedFocusPage } from '../../ui/my-work/src/live/to-shared-focus.ts';
import { toWorkModel } from '../../ui/my-work/src/live/to-work-model.ts';
import { STALE_AFTER_MS } from '../../ui/my-work/src/live/status-normalization.ts';
import { durationIn } from '../../ui/my-work/src/live/running-time.ts';
import type { WorkViewSnapshot } from './data-source.mjs';
import { FocusShareError, type FocusShareEntry, type FocusShares } from './focus-share.js';
import { logger } from '../../utils/logger.js';

// A full snapshot can be expensive. Keep the first wake immediate, then coalesce
// sustained commits into a trailing round at most once per second. No idle timer.
const ROUND_MIN_GAP_MS = 1_000;
// Give transient reads/HTTP failures time to recover without a tight loop.
// Cap at one minute so recovery is not delayed indefinitely after a long outage.
const RETRY_MIN_MS = 1_000;
const RETRY_MAX_MS = 60_000;
export const NOT_SHAREABLE = 'This area can’t be shared: share a kept or done focus area.';
const LOCAL_WORK_UNAVAILABLE = 'Your local work couldn’t be read, so the page wasn’t updated.';

type ViewerSnapshot = Parameters<typeof toWorkModel>[0];
type ClockProjection = { snapshot: WorkViewSnapshot; areas: ReadonlyMap<string, string> };

/** The shared page for one area of a work view snapshot. Null when the area cannot be shared. */
export function sharedFocusPageFrom(snapshot: WorkViewSnapshot, focusAreaId: string, now: number): SharedFocusPage | null {
  return toSharedFocusPage(toWorkModel(snapshot as unknown as ViewerSnapshot, now), focusAreaId, now);
}

export interface FocusSharePublisherOptions {
  shares: Pick<FocusShares, 'connected' | 'list' | 'publish' | 'stop'>;
  /** The work view as My Work would read it. */
  snapshot: () => WorkViewSnapshot | Promise<WorkViewSnapshot>;
  background?: boolean;
  now?: () => number;
}

export class FocusSharePublisher {
  private started = false;
  private dirty = false;
  private scheduled: ReturnType<typeof setTimeout> | null = null;
  private lastBackgroundStart = -Infinity;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private retryDelay = RETRY_MIN_MS;
  private round: Promise<void> | null = null;
  // Clock-driven display transitions use the last successful snapshot, not another storage read.
  private clock: ReturnType<typeof setTimeout> | null = null;
  private clockSnapshot: ClockProjection | null = null;
  /** Why the last publish of an area failed, by area id. */
  private readonly errors = new Map<string, string>();
  private readonly now: () => number;
  private readonly ownerRequestsDone = new Map<string, Promise<unknown>>();
  /** Areas whose owner action must take precedence over this round's snapshot. */
  private ownerActionsDuringRound: Set<string> | null = null;

  constructor(private readonly options: FocusSharePublisherOptions) {
    this.now = options.now ?? Date.now;
  }

  start(): void {
    if (this.started || this.options.background === false) return;
    this.started = true;
    this.wake(); // Catch up on changes committed while the worker was stopped.
  }

  /** A committed change, not a clock tick. A change during a read needs a fresh round. */
  wake(): void {
    if (!this.started) return;
    this.cancelClock();
    this.dirty = true;
    this.schedule();
  }

  private cancelClock(): void {
    if (this.clock) clearTimeout(this.clock);
    this.clock = null;
    this.clockSnapshot = null;
  }

  private scheduleClock(projection: ClockProjection, deadline: number): void {
    const delay = deadline - this.now();
    if (!this.started || this.dirty || !Number.isFinite(delay) || delay > 2_147_483_647) return;
    this.clock = setTimeout(() => {
      this.clock = null;
      if (!this.started || this.dirty) return;
      this.clockSnapshot = projection;
      this.dirty = true;
      this.schedule();
    }, Math.max(1, delay));
    this.clock.unref?.();
  }

  private schedule(): void {
    if (!this.started || !this.dirty || this.round || this.scheduled || this.retry) return;
    const delay = Math.max(0, ROUND_MIN_GAP_MS - (performance.now() - this.lastBackgroundStart));
    this.scheduled = setTimeout(() => {
      this.scheduled = null;
      if (!this.started || !this.dirty || this.round) return;
      this.dirty = false;
      this.lastBackgroundStart = performance.now();
      const cached = this.clockSnapshot;
      this.clockSnapshot = null;
      void this.runPublication(cached).catch(error => logger.error('WORKER', 'Shared focus pages could not be published', {}, error));
    }, delay);
    this.scheduled.unref?.();
  }

  /** Retry only an actual failed delivery/read; never probe a quiet successful share. */
  private retryFailedRound(): void {
    if (!this.started || this.retry) return;
    this.cancelClock();
    this.dirty = true;
    this.retry = setTimeout(() => { this.retry = null; this.schedule(); }, this.retryDelay);
    this.retry.unref?.();
    this.retryDelay = Math.min(this.retryDelay * 2, RETRY_MAX_MS);
  }

  close(): void {
    this.started = false;
    this.cancelClock();
    this.dirty = false;
    if (this.scheduled) clearTimeout(this.scheduled);
    this.lastBackgroundStart = -Infinity;
    if (this.retry) clearTimeout(this.retry);
    this.scheduled = null;
    this.retry = null;
  }

  errorFor(focusAreaId: string): string | null {
    return this.errors.get(focusAreaId) ?? null;
  }

  /** Shares an area (first call) or publishes its page now, built from the current work view. */
  publishArea(focusAreaId: string): Promise<{ entry: FocusShareEntry; sent: boolean }> {
    return this.inOwnerOrder(focusAreaId, async () => {
      const page = sharedFocusPageFrom(await this.readSnapshot(), focusAreaId, this.now());
      if (!page) throw new FocusShareError(NOT_SHAREABLE, 409);
      try {
        const published = await this.options.shares.publish(focusAreaId, page);
        this.errors.delete(focusAreaId);
        return published;
      } catch (error) {
        this.remember(focusAreaId, error);
        throw error;
      }
    });
  }

  /** Stops a share after any share the owner asked for before it. */
  stopArea(focusAreaId: string): Promise<void> {
    return this.inOwnerOrder(focusAreaId, () => this.options.shares.stop(focusAreaId));
  }

  /**
   * A share reads the work view before it publishes, and a stop sent during that read must not finish first: the
   * share would then create a new public link after the owner was told sharing had stopped. Per area, so stopping one
   * link never waits on another area's share.
   */
  private inOwnerOrder<T>(focusAreaId: string, request: () => Promise<T>): Promise<T> {
    this.ownerActionsDuringRound?.add(focusAreaId);
    const result = (this.ownerRequestsDone.get(focusAreaId) ?? Promise.resolve()).then(request);
    const settled = result.catch(() => undefined).finally(() => {
      if (this.ownerRequestsDone.get(focusAreaId) === settled) {
        this.ownerRequestsDone.delete(focusAreaId);
        // A round may have skipped this area while the owner action was in flight.
        this.wake();
      }
    });
    this.ownerRequestsDone.set(focusAreaId, settled);
    return result;
  }

  /** One round over every shared area. A round already running is joined, not doubled. */
  publishAll(): Promise<void> {
    if (this.round) return this.round;
    this.cancelClock();
    return this.runPublication(null);
  }

  private runPublication(cached: ClockProjection | null): Promise<void> {
    if (this.round) return this.round;
    const ownerActions = new Set(this.ownerRequestsDone.keys());
    this.ownerActionsDuringRound = ownerActions;
    this.round = this.runRound(ownerActions, cached).then(failed => {
      if (failed) this.retryFailedRound();
      else this.retryDelay = RETRY_MIN_MS;
    }, error => {
      if (retryable(error)) this.retryFailedRound();
      throw error;
    }).finally(() => {
      this.round = null;
      this.ownerActionsDuringRound = null;
      this.schedule();
    });
    return this.round;
  }

  private async runRound(ownerActions: ReadonlySet<string>, cached: ClockProjection | null): Promise<boolean> {
    const { shares } = this.options;
    const registry = shares.list();
    const ids = Object.keys(registry).filter(id => !cached || cached.areas.get(id) === registry[id].token);
    if (!ids.length || !shares.connected()) return false;
    let failed = false;
    let snapshot: WorkViewSnapshot;
    try {
      snapshot = cached?.snapshot ?? await this.readSnapshot();
    } catch {
      for (const id of ids) this.errors.set(id, LOCAL_WORK_UNAVAILABLE);
      return true;
    }
    const now = this.now();
    let model: ReturnType<typeof toWorkModel>;
    try {
      model = toWorkModel(snapshot as unknown as ViewerSnapshot, now);
    } catch {
      for (const id of ids) this.errors.set(id, LOCAL_WORK_UNAVAILABLE);
      return true;
    }
    const areas = Array.isArray(snapshot.focusAreas) ? snapshot.focusAreas as Array<{ focusAreaId?: unknown }> : [];
    const sharedRequestIds = new Set<string>();
    const publishedAreas = new Map<string, string>();
    for (const id of ids) {
      // A slow read or another area's upload can let the owner publish a newer
      // page first. This round's older snapshot must not replace that page.
      if (cached && this.dirty) break; // A fresh change supersedes the old clock projection.
      if (ownerActions.has(id)) continue;
      const page = toSharedFocusPage(model, id, now);
      if (!page) {
        if (cached) continue; // A clock transition must never stop a share from cached data.
        // Still listed but no longer an area the owner keeps: stop its link. Not listed at all may be a partial read.
        // Earlier areas' updates may have taken a while, so the owner could have undone a merge meanwhile: decide
        // again on a fresh read before ending the link for everyone.
        if (areas.some(area => area.focusAreaId === id)) {
          try {
            if (!(await this.stillUnshareable(id)) || ownerActions.has(id)) continue;
          } catch {
            this.errors.set(id, LOCAL_WORK_UNAVAILABLE);
            failed = true;
            continue;
          }
          try { await shares.stop(id); this.errors.delete(id); } catch (error) { this.remember(id, error); failed ||= retryable(error); }
        } else {
          this.errors.set(id, `${NOT_SHAREABLE} The page shows what it had before.`);
        }
        continue;
      }
      try {
        // Update only: a share stopped while this round ran stays stopped.
        const published = await shares.publish(id, page, { create: false });
        this.errors.delete(id);
        publishedAreas.set(id, published.entry.token);
        for (const request of page.requests) sharedRequestIds.add(request.id);
      } catch (error) {
        this.remember(id, error);
        failed ||= retryable(error);
      }
    }
    if (!failed) this.scheduleClock({ snapshot, areas: publishedAreas }, nextSharedTransition(snapshot, model, sharedRequestIds, now));
    return failed;
  }

  /** True only when a fresh read still lists the area and it still cannot be shared. */
  private async stillUnshareable(focusAreaId: string): Promise<boolean> {
    const snapshot = await this.readSnapshot();
    const listed = Array.isArray(snapshot.focusAreas) && (snapshot.focusAreas as Array<{ focusAreaId?: unknown }>).some(area => area.focusAreaId === focusAreaId);
    return listed && sharedFocusPageFrom(snapshot, focusAreaId, this.now()) === null;
  }

  private async readSnapshot(): Promise<WorkViewSnapshot> {
    const snapshot = await this.options.snapshot();
    if (snapshot.source?.connected !== true) throw new FocusShareError(LOCAL_WORK_UNAVAILABLE, 503);
    return snapshot;
  }

  /** A link stopped elsewhere is forgotten by FocusShares, so its error goes with it. */
  private remember(focusAreaId: string, error: unknown): void {
    if (error instanceof FocusShareError && error.status === 410) this.errors.delete(focusAreaId);
    else this.errors.set(focusAreaId, error instanceof Error ? error.message : String(error));
  }
}

/** A deadline is a known change in a displayed value, not a periodic source probe. */
function nextSharedTransition(snapshot: WorkViewSnapshot, model: ReturnType<typeof toWorkModel>, ids: ReadonlySet<string>, now: number): number {
  let deadline = Infinity;
  const consider = (at: number) => { if (Number.isFinite(at) && at > now) deadline = Math.min(deadline, at); };
  const rawById = new Map((snapshot as unknown as ViewerSnapshot).humanRequests.map(request => [request.id, request]));
  for (const request of model.requests) {
    if (!ids.has(request.id)) continue;
    if (request.runningLive && typeof request.runningForMs === 'number') {
      const elapsed = request.runningForMs;
      const { unit, count } = durationIn(elapsed);
      const step = unit === 'days' ? 86_400_000 : unit === 'hours' ? 3_600_000 : 60_000;
      consider(now - elapsed + (count + 1) * step);
    }
    if (request.state === 'working') {
      const raw = rawById.get(request.id);
      if (!raw) continue;
      const itemUpdatedAt = Math.max(0, ...raw.items.map(item => item.lastUpdateEpoch || 0));
      const updatedAt = raw.updatedAtEpoch ?? itemUpdatedAt;
      // Both the item normalization and the presentation use a six-hour threshold.
      consider(updatedAt + STALE_AFTER_MS + 1);
      if (raw.items.length) consider(itemUpdatedAt + STALE_AFTER_MS + 1);
    }
  }
  return deadline;
}

function retryable(error: unknown): boolean {
  return !(error instanceof FocusShareError) || error.status >= 500 || error.status === 429;
}
