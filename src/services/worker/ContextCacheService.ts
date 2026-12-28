/**
 * Keeps the precomputed SessionStart blocks fresh (liveness plan, Phase 6).
 *
 * A variant (project keys + platform source + colors) is learned the first time
 * the live route renders it, and remembered in an index file so a booting
 * worker re-renders every known variant. After that, any write that changes
 * what a variant shows (shared/context-invalidation.ts) re-renders it once the
 * writes settle for CONTEXT_CACHE_RENDER_DEBOUNCE_MS.
 *
 * A block that carries the observer/sync health banner is not cached: the
 * banner's own durations and expiry are time-dependent, so its file is removed
 * and the hook takes the live path until the banner clears.
 *
 * No cached block carries the prior session's reply ("Include last message"):
 * that reply is chosen by excluding the session that asks, and any session may
 * read a cached block. With the setting on, the live route answers with the
 * reply and only warms the variant (warmVariant); the hook falls back on the
 * cached block, rendered without it, while the worker is down.
 *
 * A 'removal' invalidation (delete, merge, import, pulled tombstone or remap)
 * removes the matched files synchronously, before the writer's emit returns,
 * so the hook never serves deleted memory while the re-render is pending. A
 * render that was already in flight when a removal landed is discarded (and
 * re-queued) instead of writing pre-removal content back.
 *
 * Local-first: the files are servable with or without cloud sync. The local db
 * is the source of truth; sync applies other devices' ops in the background and
 * every applied op invalidates the files. setServable(false) removes every file
 * and none is written (the hook takes the live path); setServable(true)
 * re-renders all.
 */
import { existsSync, readFileSync, unlinkSync } from 'fs';
import { join } from 'path';
import {
  contextCacheDir,
  readContextCache,
  contextCacheVariantId,
  isValidCachedBranchHead,
  listContextCacheFiles,
  refreshContextProjectCatalog,
  removeContextCache,
  writeContextCache,
  type ContextCacheKeys,
} from '../../shared/context-cache.js';
import { writeJsonFileAtomic } from '../../shared/atomic-json.js';
import { onContextInvalidation, type ContextInvalidation } from '../../shared/context-invalidation.js';
import { isSessionStartWorkStateList } from '../context/sections/WorkStateRenderer.js';
import { ContextReadPausedError, ContextReadTimeoutError, runContextRefresh } from '../context/ContextReadWorkerClient.js';
import { logger } from '../../utils/logger.js';

export const CONTEXT_CACHE_RENDER_DEBOUNCE_MS = 2_000;

/** A work-state change to a list the SessionStart section shows; one that names no lists counts. */
function changesSessionStartWorkState(invalidation: ContextInvalidation): boolean {
  const changes = invalidation.changes;
  if (!changes?.kinds.includes('work_state')) return false;
  const lists = changes.workStateLists;
  return !lists || lists.length === 0 || lists.some(list => isSessionStartWorkStateList(list));
}
/** Variants kept fresh at once; the oldest-learned one past this is dropped (and its file removed). */
export const CONTEXT_CACHE_MAX_VARIANTS = 64;
// A save in the parent invalidates every worktree. Bound that fan-out separately (#8154).
// Four is the cap measured there: on ~700 merged aliases it took the reader from ~99% CPU to
// ~1.5% idle, and 40 worktrees' refresh after a save fell from ~20 s to ~2 s (#8211).
const MAX_WORKTREE_VARIANTS_PER_ROOT = 4;
const CONTEXT_CACHE_INDEX_FILENAME = 'variants.json';

export interface ContextVariantRender {
  /** The block with its time placeholders, exactly as the live route fills and sends it. */
  body: string;
  /** False when the block must stay live (health banner, or a reply chosen for the asking session). */
  cacheable: boolean;
  readKeys?: string[];
  invalidationGenerationAtStart?: number;
}

export interface ContextCacheServiceOptions {
  renderVariant: (keys: ContextCacheKeys) => Promise<ContextVariantRender>;
  /** Every stored key a read of `projects` matches (projectReadKeys). */
  expandProjectReadKeys: (projects: string[]) => string[] | Promise<string[]>;
  /** Every project in the local catalog, to keep the hook's stored list current (refreshContextProjectCatalog). */
  listCatalogProjects?: () => string[];
  debounceMs?: number;
  maxVariants?: number;
  /** False keeps the files unservable until setServable(true). Default true. */
  initiallyServable?: boolean;
  now?: () => number;
}

interface KnownVariant {
  keys: ContextCacheKeys;
  learnedAtEpochMs: number;
  /** Lower-cased projectReadKeys of the last accepted body. */
  readKeys: Set<string>;
  /** Writes outside the old body's scope, to check against the scope the renderer returns. */
  writesDuringRender?: Set<string>;
  /**
   * beginRenderSequence() of the last render whose result reached this
   * variant's file. A render that started earlier (lower sequence) finishing
   * later is dropped, so an older body never replaces a newer one.
   */
  lastPersistedRenderSequence: number;
  /** beginRenderSequence() of the latest session request that named this variant; background refreshes do not count. */
  lastRequestSequence: number;
}

interface PersistedVariantIndex {
  variants: Array<{ keys: ContextCacheKeys; learnedAtEpochMs: number }>;
}

/** The variant a request names, whatever commit the branch and the other refs are at. */
function checkoutVariantId(keys: ContextCacheKeys): string {
  const head = keys.branchHead;
  return contextCacheVariantId(head ? { ...keys, branchHead: { repoRoot: head.repoRoot, branch: head.branch, headSha: '' } } : keys);
}

/** Path-mode worktrees request [parent, parent/checkout]. A lone org/repo or a shared alias does not identify a parent. */
function worktreeRoot({ projects }: ContextCacheKeys): string | undefined {
  if (projects.length !== 2) return;
  const [parent, checkout] = projects;
  if (typeof parent !== 'string' || typeof checkout !== 'string') return;
  const root = parent.toLowerCase();
  if (checkout.toLowerCase().startsWith(root + '/')) return root;
}

export class ContextCacheService {
  private readonly variants = new Map<string, KnownVariant>();
  private readonly pendingVariantIds = new Set<string>();
  private readonly activeVariantIds = new Set<string>();
  private renderTimer: ReturnType<typeof setTimeout> | null = null;
  private renderChain: Promise<void> = Promise.resolve();
  private readonly shutdown = new AbortController();
  private unsubscribe: (() => void) | null = null;
  private stopped = false;
  /** Bumped by every 'removal' invalidation; a render that saw it change mid-flight is not persisted. */
  private removalGeneration = 0;
  private invalidationGeneration = 0;
  /**
   * Monotonic render-start ticket. Ordering by start rather than by completion
   * is what makes the two races symmetric: a removal that lands mid-render is
   * caught by removalGeneration, and a render that another render overtook is
   * caught here.
   */
  private renderSequence = 0;
  private servable: boolean;
  private readonly debounceMs: number;
  private readonly maxVariants: number;
  private readonly now: () => number;

  constructor(private readonly options: ContextCacheServiceOptions) {
    this.debounceMs = options.debounceMs ?? CONTEXT_CACHE_RENDER_DEBOUNCE_MS;
    this.maxVariants = options.maxVariants ?? CONTEXT_CACHE_MAX_VARIANTS;
    this.now = options.now ?? Date.now;
    this.servable = options.initiallyServable ?? true;
  }

  /** Load the known variants, drop orphaned files, listen for writes, and re-render everything once. */
  start(): void {
    // Oldest first, so a checkout's newest branch head is the one that stays.
    const { variants } = this.readIndex();
    for (const entry of variants.sort((a, b) => a.learnedAtEpochMs - b.learnedAtEpochMs)) {
      this.dropSupersededHeads(entry.keys);
      this.variants.set(contextCacheVariantId(entry.keys), {
        keys: entry.keys,
        learnedAtEpochMs: entry.learnedAtEpochMs,
        readKeys: new Set(),
        lastPersistedRenderSequence: 0,
        lastRequestSequence: 0,
      });
      this.trimWorktrees(entry.keys);
    }
    if (this.variants.size < variants.length) this.writeIndex();
    this.removeOrphanedFiles();
    // Sync on but Realtime not joined yet: a previous worker's files may predate remote ops.
    if (!this.servable) for (const variant of this.variants.values()) this.removeFile(variant.keys);
    this.unsubscribe = onContextInvalidation(invalidation => this.handleInvalidation(invalidation));
    // The database may have changed while no worker was running.
    for (const variantId of this.variants.keys()) this.pendingVariantIds.add(variantId);
    if (this.pendingVariantIds.size > 0) this.scheduleRender();
    logger.info('CONTEXT_CACHE', 'Context cache started', { knownVariants: this.variants.size });
  }

  stop(): void {
    this.stopped = true;
    this.shutdown.abort();
    this.unsubscribe?.();
    this.unsubscribe = null;
    if (this.renderTimer) clearTimeout(this.renderTimer);
    this.renderTimer = null;
    // A pending variant's file predates a write (possibly a delete) it will now
    // never re-render for; served until the next worker boots, it could show
    // deleted memory. Remove it so the hook takes the live path instead.
    for (const variantId of new Set([...this.pendingVariantIds, ...this.activeVariantIds])) {
      const variant = this.variants.get(variantId);
      if (variant) this.removeFile(variant.keys);
    }
    this.pendingVariantIds.clear();
  }

  /**
   * The live route rendered `keys`: write (or remove) its file and learn the
   * variant so later writes keep it fresh.
   */
  recordLiveRender(
    keys: ContextCacheKeys,
    render: ContextVariantRender,
    renderedAtEpochMs: number,
    /** removalGenerationNow() taken before the render began; omitted = no removal check. */
    removalGenerationAtRenderStart?: number,
    /** beginRenderSequence() taken before the render began; omitted = no ordering check. */
    renderSequenceAtStart?: number,
  ): void | Promise<void> {
    if (this.stopped) return;
    const variantId = contextCacheVariantId(keys);
    const requestSequence = renderSequenceAtStart ?? this.renderSequence;
    const known = this.variants.get(variantId);
    if (known) {
      known.lastRequestSequence = Math.max(known.lastRequestSequence, requestSequence);
    } else {
      // A slow request for an earlier head must not displace the head a later one named.
      if (this.otherHeads(keys).some(([, other]) => other.lastRequestSequence > requestSequence)) return;
      this.dropSupersededHeads(keys);
      this.variants.set(variantId, { keys, learnedAtEpochMs: this.now(), readKeys: new Set(), lastPersistedRenderSequence: 0, lastRequestSequence: requestSequence });
      this.trimWorktrees(keys);
      this.evictOldestVariants();
      this.writeIndex();
      logger.debug('CONTEXT_CACHE', 'Learned a SessionStart context variant', { variantId, keys });
    }
    const variant = this.variants.get(variantId);
    if (!variant) return;
    const complete = (readKeys: string[]) => {
      if (this.stopped || this.variants.get(variantId) !== variant) return;
      if (removalGenerationAtRenderStart !== undefined && removalGenerationAtRenderStart !== this.removalGeneration) {
        this.requeueAfterRemoval(variantId);
        return;
      }
      // A render a newer one overtook needs no heal: that newer render started
      // after this one, and any write since it started queued its own render.
      if (!this.persistRender(variant, keys, { ...render, readKeys }, renderedAtEpochMs, renderSequenceAtStart)) return;
      if (render.invalidationGenerationAtStart !== undefined && render.invalidationGenerationAtStart !== this.invalidationGeneration) {
        this.pendingVariantIds.add(variantId);
        this.scheduleRender();
      }
    };
    // Keep even a fallback lookup local until the body passes both generation
    // and ordering checks. A discarded response must not change the scope of
    // the body that remains on disk.
    const readKeys = render.readKeys ?? this.options.expandProjectReadKeys(keys.projects);
    if (Array.isArray(readKeys)) complete(readKeys);
    else return readKeys.then(complete);
  }

  /**
   * The live route answered `keys` with a block it must not persist (it carries
   * the asking session's prior reply or uses a session-specific notice budget).
   * Learn the variant anyway and, when no
   * fresh file is on disk, render its cached block (which has no reply) through
   * the render queue, so the hook has it to fall back on while the worker is down.
   */
  warmVariant(keys: ContextCacheKeys, readKeys?: string[], renderSequenceAtStart?: number): void | Promise<void> {
    if (this.stopped) return;
    const variantId = contextCacheVariantId(keys);
    const complete = () => {
      if (this.stopped || !this.variants.has(variantId) || readContextCache(keys, this.now())) return;
      this.pendingVariantIds.add(variantId);
      this.scheduleRender();
    };
    const known = this.variants.get(variantId);
    if (known) {
      known.lastRequestSequence = Math.max(known.lastRequestSequence, renderSequenceAtStart ?? this.renderSequence);
      // This response is not the body on disk. A fresh cached body keeps its
      // own scope; a missing one learns the scope of its queued replacement.
      complete();
      return;
    }
    const learned = this.recordLiveRender(keys, { body: '', cacheable: false, readKeys }, this.now(), undefined, renderSequenceAtStart);
    if (learned) return learned.then(complete);
    complete();
  }

  /** Pass to recordLiveRender to discard a render that a removal overtook. */
  removalGenerationNow(): number {
    return this.removalGeneration;
  }

  invalidationGenerationNow(): number {
    return this.invalidationGeneration;
  }

  /**
   * Take the next render-start ticket. The live route calls this before it
   * renders and passes the ticket back to recordLiveRender, so a render that
   * started earlier cannot overwrite the file a later render already wrote.
   */
  beginRenderSequence(): number {
    return ++this.renderSequence;
  }

  /** Render everything pending now (tests, shutdown). */
  async flushPendingRenders(): Promise<void> {
    if (this.renderTimer) {
      clearTimeout(this.renderTimer);
      this.renderTimer = null;
      this.enqueuePendingRender();
    }
    await this.renderChain;
  }

  /**
   * Cloud sync's Realtime channel joined and caught up (true — SyncClient's
   * onRealtimeCaughtUpChange(true)), or dropped or fell behind an announced
   * head (false). Dropping removes every cached file now; catching up
   * re-renders every known variant.
   */
  setServable(servable: boolean): void {
    if (this.servable === servable) return;
    this.servable = servable;
    logger.info('CONTEXT_CACHE', servable
      ? 'Sync live updates joined; serving precomputed SessionStart context again'
      : 'Sync live updates down; SessionStart takes the live path (pulls first) until they rejoin', { knownVariants: this.variants.size });
    if (!servable) {
      for (const variant of this.variants.values()) this.removeFile(variant.keys);
      return;
    }
    for (const variantId of this.variants.keys()) this.pendingVariantIds.add(variantId);
    if (this.pendingVariantIds.size > 0) this.scheduleRender();
  }

  knownVariantCount(): number {
    return this.variants.size;
  }

  private handleInvalidation(invalidation: ContextInvalidation): void {
    this.invalidationGeneration++;
    this.refreshStoredProjectCatalog(invalidation);
    const removal = invalidation.kind === 'removal';
    // A work-state write is additive, but the open lists are what the next
    // session acts on: a block served before its re-render would hand a fresh
    // session (auto-clear's "continue" above all) a finished step as still
    // open. So when it touches a list the section shows, its matched files go
    // now, as a removal's do, and a render already in flight with the old
    // lists is discarded and re-queued.
    const dropsFiles = removal || changesSessionStartWorkState(invalidation);
    if (dropsFiles) this.removalGeneration++;
    let matched = 0;
    for (const [variantId, variant] of this.variants) {
      // Restored or refreshing variants may not know their full read scope
      // yet. Closing a task needs the same immediate eviction as a removal.
      const unresolvedScope = dropsFiles && (variant.readKeys.size === 0 || this.activeVariantIds.has(variantId));
      if (unresolvedScope || invalidation.scope === 'all' ||
          invalidation.scope.projects.some(project => variant.readKeys.has(project.toLowerCase()))) {
        this.pendingVariantIds.add(variantId);
        // Synchronous: the writer's HTTP route responds only after this returns.
        if (dropsFiles) this.removeFile(variant.keys);
        matched++;
      } else if (variant.writesDuringRender) {
        for (const project of invalidation.scope.projects) variant.writesDuringRender.add(project.toLowerCase());
      }
    }
    if (matched === 0) return;
    logger.debug('CONTEXT_CACHE', 'Context invalidated', { reason: invalidation.reason, kind: invalidation.kind, variants: matched });
    this.scheduleRender();
  }

  /**
   * A cache-first SessionStart names its all-project variant from the stored
   * catalog, so a new project must reach that list on the write that adds it.
   * This runs inside the writer's emit: a failure is logged, never thrown.
   */
  private refreshStoredProjectCatalog(invalidation: ContextInvalidation): void {
    const listCatalogProjects = this.options.listCatalogProjects;
    if (!listCatalogProjects) return;
    try {
      refreshContextProjectCatalog(invalidation.scope === 'all' ? 'all' : invalidation.scope.projects, listCatalogProjects);
    } catch (error) {
      logger.warn('CONTEXT_CACHE', 'Could not refresh the stored SessionStart project catalog', { reason: invalidation.reason },
        error instanceof Error ? error : new Error(String(error)));
    }
  }

  private requeueAfterRemoval(variantId: string): void {
    logger.debug('CONTEXT_CACHE', 'Discarded a render a removal overtook; re-rendering', { variantId });
    this.pendingVariantIds.add(variantId);
    this.scheduleRender();
  }

  /**
   * Coalesce: the first invalidation starts the timer and later ones join it,
   * so a steady stream of writes still re-renders every debounce interval.
   */
  private scheduleRender(): void {
    if (this.renderTimer) return;
    this.renderTimer = setTimeout(() => {
      this.renderTimer = null;
      this.enqueuePendingRender();
    }, this.debounceMs);
    this.renderTimer.unref?.();
  }

  private enqueuePendingRender(): void {
    this.renderChain = this.renderChain.then(() => runContextRefresh(this.shutdown.signal, () => this.renderPending()));
  }

  private async renderPending(): Promise<void> {
    const variantIds = [...this.pendingVariantIds];
    this.pendingVariantIds.clear();
    for (const variantId of variantIds) {
      // Each render is mostly synchronous SQLite work; yield to the event loop
      // between variants so a boot (up to maxVariants renders) never starves HTTP.
      await new Promise<void>(resolve => setImmediate(resolve));
      const variant = this.variants.get(variantId);
      if (!variant) continue;
      if (this.stopped) {
        // Shutting down (the database may already be closed): same as stop() for pending variants.
        this.removeFile(variant.keys);
        continue;
      }
      const renderedAtEpochMs = this.now();
      const removalGenerationAtStart = this.removalGeneration;
      const renderSequenceAtStart = this.beginRenderSequence();
      this.activeVariantIds.add(variantId);
      variant.writesDuringRender = new Set();
      try {
        const render = await this.options.renderVariant(variant.keys);
        // A queued render owns this exact registry entry. Teardown or eviction
        // can remove it while the renderer awaits, and a later live request
        // may already have learned a replacement with the same cache key.
        if (this.stopped || this.variants.get(variantId) !== variant) continue;
        // The renderer already resolved the merged projects it read. Only a
        // block without that scope (e.g. the welcome hint) needs a lookup.
        const readKeys = render.readKeys ?? await this.options.expandProjectReadKeys(variant.keys.projects);
        if (this.stopped || this.variants.get(variantId) !== variant) continue;
        if (removalGenerationAtStart !== this.removalGeneration) {
          this.requeueAfterRemoval(variantId);
          continue;
        }
        if (!this.persistRender(variant, variant.keys, { ...render, readKeys }, renderedAtEpochMs, renderSequenceAtStart)) continue;
        if ([...variant.writesDuringRender].some(project => variant.readKeys.has(project))) {
          this.pendingVariantIds.add(variantId);
          this.scheduleRender();
        }
      } catch (error) {
        if (this.stopped) continue;
        // The old file would now be wrong; remove it so the hook takes the live path.
        const failure = error instanceof Error ? error : new Error(String(error));
        if (failure instanceof ContextReadTimeoutError) {
          const { method, queuedMs, runningMs } = failure;
          logger.warn('CONTEXT_CACHE', 'Context re-render failed: a context read ran past the deadline; removing the cached block',
            { variantId, keys: variant.keys, method, queuedMs, runningMs }, failure);
        } else if (failure instanceof ContextReadPausedError) {
          logger.warn('CONTEXT_CACHE', 'Context re-render failed: this context read is paused; removing the cached block', { variantId, keys: variant.keys }, failure);
        } else {
          logger.error('CONTEXT_CACHE', 'Context re-render failed; removing the cached block', { variantId, keys: variant.keys }, failure);
        }
        // A newer render may already have written a good file; the failed one
        // removes it only when nothing that started later reached the file.
        if (this.variants.get(variantId) === variant && this.claimRenderSequence(variant, renderSequenceAtStart)) {
          this.removeFile(variant.keys);
        }
      } finally {
        variant.writesDuringRender = undefined;
        this.activeVariantIds.delete(variantId);
      }
    }
  }

  private persistRender(
    variant: KnownVariant,
    keys: ContextCacheKeys,
    render: ContextVariantRender,
    renderedAtEpochMs: number,
    renderSequenceAtStart?: number,
  ): boolean {
    if (!this.claimRenderSequence(variant, renderSequenceAtStart)) return false;
    // Keep the scope of the accepted body until another render replaces it.
    variant.readKeys = new Set([...keys.projects, ...(render.readKeys ?? [])].map(project => project.toLowerCase()));
    if (!render.cacheable || !this.servable) {
      this.removeFile(keys);
      return true;
    }
    try {
      writeContextCache(keys, render.body, renderedAtEpochMs);
    } catch (error) {
      logger.error('CONTEXT_CACHE', 'Failed to write the cached context block', { keys },
        error instanceof Error ? error : new Error(String(error)));
      this.removeFile(keys);
    }
    return true;
  }

  /**
   * Order render results by render start, not completion: a render that began
   * before the one already on disk carries an older body, so neither its write
   * nor its removal may land. Returns false for such a render; otherwise records
   * its ticket as the variant's latest. An untickted render (undefined) is not
   * ordered. Authoritative removals (an invalidation, eviction, teardown,
   * setServable(false)) call removeFile directly and are not gated.
   */
  private claimRenderSequence(variant: KnownVariant, renderSequenceAtStart: number | undefined): boolean {
    if (renderSequenceAtStart === undefined) return true;
    if (renderSequenceAtStart < variant.lastPersistedRenderSequence) {
      logger.debug('CONTEXT_CACHE', 'Dropped a render a newer render overtook', {
        variantId: contextCacheVariantId(variant.keys),
        renderSequenceAtStart,
        lastPersistedRenderSequence: variant.lastPersistedRenderSequence,
      });
      return false;
    }
    variant.lastPersistedRenderSequence = renderSequenceAtStart;
    return true;
  }

  private removeFile(keys: ContextCacheKeys): void {
    try {
      removeContextCache(keys);
    } catch (error) {
      logger.error('CONTEXT_CACHE', 'Failed to remove a cached context block', { keys },
        error instanceof Error ? error : new Error(String(error)));
    }
  }

  /**
   * Drop the variants of the same checkout and branch at an earlier head. A commit
   * or any moved ref gives the next session a new variant (and a repository with
   * more refs than readRefsDigest reads gives one a minute), so the earlier ones
   * are no longer asked for, but every save in the project re-rendered them all (#8154).
   */
  private dropSupersededHeads(keys: ContextCacheKeys): void {
    for (const [variantId, variant] of this.otherHeads(keys)) this.evictVariant(variantId, variant);
  }

  /** Known variants of the same checkout and branch at another head. */
  private otherHeads(keys: ContextCacheKeys): Array<[string, KnownVariant]> {
    if (!keys.branchHead) return [];
    const variantId = contextCacheVariantId(keys);
    const checkoutId = checkoutVariantId(keys);
    return [...this.variants].filter(([otherId, other]) => otherId !== variantId && checkoutVariantId(other.keys) === checkoutId);
  }

  private evictVariant(variantId: string, variant: KnownVariant): void {
    this.variants.delete(variantId);
    this.pendingVariantIds.delete(variantId);
    // An unrefreshed file would be served stale; remove it with its index entry.
    this.removeFile(variant.keys);
  }

  /** Trim the incoming root first so a fifth worktree cannot evict another project from a full cache. */
  private trimWorktrees(keys: ContextCacheKeys): void {
    const root = worktreeRoot(keys);
    if (!root) return;
    const siblings = [...this.variants].filter(([, variant]) => worktreeRoot(variant.keys) === root);
    if (siblings.length <= MAX_WORKTREE_VARIANTS_PER_ROOT) return;
    // Only session requests count as use. At boot every sequence is zero, so keep the newest learned.
    siblings.sort(([, a], [, b]) => a.lastRequestSequence - b.lastRequestSequence || a.learnedAtEpochMs - b.learnedAtEpochMs);
    this.evictVariant(...siblings[0]);
  }

  private evictOldestVariants(): void {
    while (this.variants.size > this.maxVariants) {
      let oldestId: string | null = null;
      let oldestEpoch = Number.POSITIVE_INFINITY;
      for (const [variantId, variant] of this.variants) {
        if (variant.learnedAtEpochMs < oldestEpoch) {
          oldestEpoch = variant.learnedAtEpochMs;
          oldestId = variantId;
        }
      }
      if (oldestId === null) return;
      this.evictVariant(oldestId, this.variants.get(oldestId)!);
    }
  }

  private removeOrphanedFiles(): void {
    for (const fileName of listContextCacheFiles()) {
      const variantId = fileName.replace(/\.json$/, '');
      if (this.variants.has(variantId)) continue;
      try {
        unlinkSync(join(contextCacheDir(), fileName));
      } catch (error) {
        logger.warn('CONTEXT_CACHE', 'Failed to remove an orphaned cached context block', { fileName },
          error instanceof Error ? error : new Error(String(error)));
      }
    }
  }

  private indexPath(): string {
    return join(contextCacheDir(), CONTEXT_CACHE_INDEX_FILENAME);
  }

  private readIndex(): PersistedVariantIndex {
    const indexPath = this.indexPath();
    if (!existsSync(indexPath)) return { variants: [] };
    try {
      const parsed = JSON.parse(readFileSync(indexPath, 'utf-8')) as Partial<PersistedVariantIndex>;
      const variants = Array.isArray(parsed.variants) ? parsed.variants : [];
      return {
        variants: variants.filter(entry =>
          entry && Array.isArray(entry.keys?.projects) && typeof entry.keys.platformSource === 'string'
          && (entry.keys.checkoutProjects === undefined || (Array.isArray(entry.keys.checkoutProjects)
            && entry.keys.checkoutProjects.every(project => typeof project === 'string')))
          && typeof entry.keys.colors === 'boolean' && typeof entry.learnedAtEpochMs === 'number'
          && (entry.keys.cwd === undefined || typeof entry.keys.cwd === 'string')
          && isValidCachedBranchHead(entry.keys.branchHead)
          && (entry.keys.mode === undefined || typeof entry.keys.mode === 'string')),
      };
    } catch (error) {
      // Variants are re-learned from the next live requests; orphaned files are removed in start().
      logger.warn('CONTEXT_CACHE', 'Context cache index unreadable; starting with no known variants', { indexPath },
        error instanceof Error ? error : new Error(String(error)));
      return { variants: [] };
    }
  }

  private writeIndex(): void {
    const index: PersistedVariantIndex = {
      variants: [...this.variants.values()].map(variant => ({
        keys: variant.keys,
        learnedAtEpochMs: variant.learnedAtEpochMs,
      })),
    };
    try {
      writeJsonFileAtomic(this.indexPath(), index);
    } catch (error) {
      logger.error('CONTEXT_CACHE', 'Failed to write the context cache index', { indexPath: this.indexPath() },
        error instanceof Error ? error : new Error(String(error)));
    }
  }
}
