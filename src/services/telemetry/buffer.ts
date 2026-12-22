/**
 * TelemetryBuffer — aggregate high-volume telemetry events before forwarding to
 * PostHog.
 *
 * TWO ROLLUP STRATEGIES, deliberately asymmetric:
 *
 *   1. session_compressed → observer_turn_rollup — PER-SESSION accumulator,
 *      keyed by sessionDbId, flushed ONCE at session end (Phase 2). Every
 *      observer turn within a session folds into a single rollup emitted when
 *      the session is torn down (session_end), the worker shuts down
 *      (worker_shutdown), or a periodic safety sweep trips a cap (safety_flush).
 *      This collapses the per-turn stream to ~one event per session.
 *
 *   2. context_injected → context_injected_rollup — TIME-WINDOW accumulator,
 *      a single module-level bucket flushed every 5 minutes. context_injected
 *      is a HOOK-level event (no sessionDbId in scope — see SearchRoutes.ts),
 *      so it CANNOT be keyed by session. It stays a wall-clock rollup. Do NOT
 *      "unify" these two paths — the asymmetry is intentional and load-bearing.
 *
 * Usage:
 *   telemetryBuffer.start();                          // worker startup
 *   telemetryBuffer.record('session_compressed', id, props);  // per-session
 *   telemetryBuffer.record('context_injected', null, props);  // time-window
 *   telemetryBuffer.flushSession(id, 'session_end');  // at session teardown
 *   telemetryBuffer.drainAllSessions('worker_shutdown'); // before client.shutdown()
 *   telemetryBuffer.flush();                          // time-window buckets only
 *   telemetryBuffer.stop();                           // clears interval, no flush
 */

import { captureEvent } from './telemetry.js';

// ---------------------------------------------------------------------------
// Internal bucket types
// ---------------------------------------------------------------------------

interface SessionCompressedRecord {
  tokens_input?: number;
  tokens_output?: number;
  cost_usd?: number;
  duration_ms?: number;
  compression_ms?: number;
  outcome?: string;
  model?: string;
  // Source + observed-session identity, carried per turn and surfaced on the
  // rollup with last-seen semantics (see computeSessionCompressedRollup).
  ide?: string;
  provider?: string;
  observed_model?: string;
  observed_billing?: string;
  // Per-turn observation accounting (ResponseProcessor compressionProps):
  // `count` is the number of observations created in this compression turn,
  // and obs_type_* is that turn's type breakdown. Summing these across the
  // session lets the rollup carry generation-side observation volume (so
  // cost-per-observation = total_cost_usd / observations_created stays
  // derivable from the rollup alone, not just the legacy session_compressed
  // stream). NOTE: distinct from the rollup's own `count`, which is the number
  // of turns.
  count?: number;
  obs_type_bugfix?: number;
  obs_type_discovery?: number;
  obs_type_decision?: number;
  obs_type_refactor?: number;
  obs_type_other?: number;
  // Closed enum from SessionRoutes.normalizeAbortReason, on aborted turns.
  // Counted into outcomes_aborted_deadline_exceeded and top_abort_reason.
  abort_reason?: string;
  [key: string]: unknown;
}

interface ContextInjectedRecord {
  tokens_injected?: number;
  outcome?: string;
  // Per-injection depth/economics (ContextInjectStats): observation_count is
  // how many observations were injected, tokens_saved_vs_naive the read-vs-
  // discovery savings. Summed into the rollup so context-cache value
  // (observations injected × cost/obs) survives once the legacy per-occurrence
  // context_injected stream decays away.
  observation_count?: number;
  tokens_saved_vs_naive?: number;
  [key: string]: unknown;
}

interface SessionCompressedBucket {
  count: number;
  totals: ReturnType<typeof createSessionTotals>;
  windowStartTs: number;
  /**
   * Monotonic partial-flush counter. A session that never trips a safety_flush
   * emits exactly one rollup with window_seq:0. A long-lived session that trips
   * the safety sweep emits window_seq:0,1,2,… so partial rollups are
   * distinguishable and order-recoverable in PostHog.
   */
  windowSeq: number;
}

interface ContextInjectedBucket {
  count: number;
  totalTokens: number;
  tokenCount: number;
  outcomesOk: number;
  outcomesError: number;
  totalObservationsInjected: number;
  totalTokensSaved: number;
  windowStartTs: number;
}

/** Reason a session_compressed bucket was flushed (closed enum). */
export type RollupReason = 'session_end' | 'worker_shutdown' | 'safety_flush';

// ---------------------------------------------------------------------------
// Bucket state — module-level singletons reset on each flush
// ---------------------------------------------------------------------------

// Per-session accumulators for session_compressed (Phase 2). Keyed by
// sessionDbId; one bucket per active session, flushed at session end. The
// sessionDbId is ONLY a map key — it is never copied into emitted props (not
// whitelisted, install-correlatable). See computeSessionCompressedRollup.
const sessionCompressedBuckets: Map<number, SessionCompressedBucket> = new Map();
// Time-window bucket for context_injected (hook-level, no sessionDbId). See
// the file header for why this path stays a wall-clock rollup.
let contextInjectedBucket: ContextInjectedBucket | null = null;
// Closed dimensions only; at most platform × role × instruction-state buckets.
const workStateBuckets = new Map<string, Record<string, unknown>>();
let intervalHandle: ReturnType<typeof setInterval> | null = null;
let safetyHandle: ReturnType<typeof setInterval> | null = null;

// ---------------------------------------------------------------------------
// safety_flush thresholds. A session bucket older than MAX_AGE_MS or holding
// more than MAX_RECORDS gets a partial rollup so a forgotten/never-torn-down
// session still reports. Records are accumulated on arrival; memory holds
// counters, model/reason frequencies and last-seen source fields. Chosen to be
// generous: most sessions flush at session_end well before either trips, so the
// common case is still exactly ONE rollup per session.
// ---------------------------------------------------------------------------
const SAFETY_SWEEP_INTERVAL_MS = 5 * 60 * 1000; // 5 min
const SAFETY_MAX_AGE_MS = 60 * 60 * 1000;       // 1 hour
const SAFETY_MAX_RECORDS = 1000;                // partial-rollup threshold per session

// ---------------------------------------------------------------------------
// Rollup computation helpers
// ---------------------------------------------------------------------------

/** Keep sufficient statistics, not one property bag per captured event. */
function createSessionTotals() {
  return {
    totalTokensInput: 0, totalTokensOutput: 0, totalCostUsd: 0,
    durationSum: 0, durationCount: 0, compressionSum: 0, compressionCount: 0,
    outcomesOk: 0, outcomesError: 0, outcomesSetupRequired: 0, outcomesAborted: 0,
    outcomesAbortedDeadlineExceeded: 0, outcomesInvalidOutput: 0,
    observationsCreated: 0, obsTypeBugfix: 0, obsTypeDiscovery: 0,
    obsTypeDecision: 0, obsTypeRefactor: 0, obsTypeOther: 0,
    modelFrequency: new Map<string, number>(),
    abortReasonFrequency: new Map<string, number>(),
    lastIde: undefined as string | undefined,
    lastProvider: undefined as string | undefined,
    lastObservedModel: undefined as string | undefined,
    lastObservedBilling: undefined as string | undefined,
  };
}

function addSessionCompressedRecord(bucket: SessionCompressedBucket, r: SessionCompressedRecord): void {
  bucket.count++;
  const totals = bucket.totals;
  if (typeof r.tokens_input === 'number' && Number.isFinite(r.tokens_input)) {
    totals.totalTokensInput += r.tokens_input;
  }
  if (typeof r.tokens_output === 'number' && Number.isFinite(r.tokens_output)) {
    totals.totalTokensOutput += r.tokens_output;
  }
  if (typeof r.cost_usd === 'number' && Number.isFinite(r.cost_usd)) {
    totals.totalCostUsd += r.cost_usd;
  }
  if (typeof r.duration_ms === 'number' && Number.isFinite(r.duration_ms)) {
    totals.durationSum += r.duration_ms;
    totals.durationCount++;
  }
  if (typeof r.compression_ms === 'number' && Number.isFinite(r.compression_ms)) {
    totals.compressionSum += r.compression_ms;
    totals.compressionCount++;
  }
  if (r.outcome === 'ok') totals.outcomesOk++;
  else if (r.outcome === 'error') {
    totals.outcomesError++;
    if (r.error_category === 'setup_required') totals.outcomesSetupRequired++;
  } else if (r.outcome === 'aborted') {
    totals.outcomesAborted++;
    if (r.abort_reason === 'deadline_exceeded') totals.outcomesAbortedDeadlineExceeded++;
  } else if (r.outcome === 'invalid_output') totals.outcomesInvalidOutput++;

  // abort_reason is a closed enum SessionRoutes already normalized; only
  // aborted turns carry it. Count it here for top_abort_reason below.
  if (typeof r.abort_reason === 'string' && r.abort_reason) {
    totals.abortReasonFrequency.set(r.abort_reason, (totals.abortReasonFrequency.get(r.abort_reason) ?? 0) + 1);
  }

  if (typeof r.model === 'string' && r.model) {
    totals.modelFrequency.set(r.model, (totals.modelFrequency.get(r.model) ?? 0) + 1);
  }
  // Provider/model/billing can change during a session. Preserve the last
  // nonempty value, including when later turns omit these fields.
  if (typeof r.ide === 'string' && r.ide) totals.lastIde = r.ide;
  if (typeof r.provider === 'string' && r.provider) totals.lastProvider = r.provider;
  if (typeof r.observed_model === 'string' && r.observed_model) totals.lastObservedModel = r.observed_model;
  if (typeof r.observed_billing === 'string' && r.observed_billing) totals.lastObservedBilling = r.observed_billing;
  // Generation-side observation volume. r.count is observations created in
  // this turn (NOT the rollup's turn count); sum it so the rollup carries
  // observations_created alongside total_cost_usd.
  if (typeof r.count === 'number' && Number.isFinite(r.count)) {
    totals.observationsCreated += r.count;
  }
  if (typeof r.obs_type_bugfix === 'number' && Number.isFinite(r.obs_type_bugfix)) {
    totals.obsTypeBugfix += r.obs_type_bugfix;
  }
  if (typeof r.obs_type_discovery === 'number' && Number.isFinite(r.obs_type_discovery)) {
    totals.obsTypeDiscovery += r.obs_type_discovery;
  }
  if (typeof r.obs_type_decision === 'number' && Number.isFinite(r.obs_type_decision)) {
    totals.obsTypeDecision += r.obs_type_decision;
  }
  if (typeof r.obs_type_refactor === 'number' && Number.isFinite(r.obs_type_refactor)) {
    totals.obsTypeRefactor += r.obs_type_refactor;
  }
  if (typeof r.obs_type_other === 'number' && Number.isFinite(r.obs_type_other)) {
    totals.obsTypeOther += r.obs_type_other;
  }
}

function computeSessionCompressedRollup(
  bucket: SessionCompressedBucket,
  rollupReason: RollupReason
): Record<string, unknown> {
  const { count, windowStartTs, windowSeq } = bucket;
  const {
    totalTokensInput, totalTokensOutput, totalCostUsd, durationSum, durationCount,
    compressionSum, compressionCount, outcomesOk, outcomesError, outcomesAborted,
    outcomesAbortedDeadlineExceeded, outcomesInvalidOutput, observationsCreated,
    obsTypeBugfix, obsTypeDiscovery, obsTypeDecision, obsTypeRefactor, obsTypeOther,
    modelFrequency, abortReasonFrequency, lastIde, lastProvider, lastObservedModel, lastObservedBilling,
  } = bucket.totals;

  const rollup: Record<string, unknown> = {
    count,
    total_tokens_input: totalTokensInput,
    total_tokens_output: totalTokensOutput,
    total_cost_usd: totalCostUsd,
    avg_duration_ms: durationCount > 0 ? durationSum / durationCount : 0,
    avg_compression_ms: compressionCount > 0 ? compressionSum / compressionCount : 0,
    outcomes_ok: outcomesOk,
    outcomes_error: outcomesError,
    ...(bucket.totals.outcomesSetupRequired > 0 && { outcomes_setup_required: bucket.totals.outcomesSetupRequired }),
    outcomes_aborted: outcomesAborted,
    // Subset of outcomes_aborted: requests abandoned at the LLM deadline
    // (CLAUDE_MEM_LLM_TIMEOUT_MS). Per-turn abort_reason does not survive the
    // rollup, and these are the aborts a backend may still have billed.
    outcomes_aborted_deadline_exceeded: outcomesAbortedDeadlineExceeded,
    outcomes_invalid_output: outcomesInvalidOutput,
    // Generation-side observation volume + type mix for the session. Lets
    // PostHog derive cost-per-observation (total_cost_usd / observations_created)
    // and observation-type-by-(top_)model directly from the rollup, instead of
    // the decaying legacy session_compressed stream.
    observations_created: observationsCreated,
    obs_type_bugfix: obsTypeBugfix,
    obs_type_discovery: obsTypeDiscovery,
    obs_type_decision: obsTypeDecision,
    obs_type_refactor: obsTypeRefactor,
    obs_type_other: obsTypeOther,
    window_start_ts: windowStartTs,
    // Phase 2: why this rollup was emitted (session_end | worker_shutdown |
    // safety_flush) and the partial-flush sequence number for long-lived
    // sessions that tripped a safety sweep.
    rollup_reason: rollupReason,
    window_seq: windowSeq,
  };

  // top_model: only present if at least one model string was recorded
  if (modelFrequency.size > 0) {
    let topModel = '';
    let topCount = 0;
    for (const [model, freq] of modelFrequency) {
      if (freq > topCount) {
        topCount = freq;
        topModel = model;
      }
    }
    rollup.top_model = topModel;
  }

  // top_abort_reason: only present when at least one turn aborted, so a clean
  // session carries no abort field at all (matches top_model's shape).
  if (abortReasonFrequency.size > 0) {
    let topAbortReason = '';
    let topAbortCount = 0;
    for (const [reason, freq] of abortReasonFrequency) {
      if (freq > topAbortCount) {
        topAbortCount = freq;
        topAbortReason = reason;
      }
    }
    rollup.top_abort_reason = topAbortReason;
  }

  // Source fields: only present if at least one record carried them (matches
  // top_model). Observed-session fields: always present so PostHog can filter
  // on 'unknown' explicitly rather than on a missing property.
  if (lastIde) rollup.ide = lastIde;
  if (lastProvider) rollup.provider = lastProvider;
  rollup.observed_model = lastObservedModel ?? 'unknown';
  rollup.observed_billing = lastObservedBilling ?? 'unknown';

  return rollup;
}

function createContextInjectedBucket(windowStartTs: number): ContextInjectedBucket {
  return {
    count: 0, totalTokens: 0, tokenCount: 0, outcomesOk: 0, outcomesError: 0,
    totalObservationsInjected: 0, totalTokensSaved: 0, windowStartTs,
  };
}

function addContextInjectedRecord(bucket: ContextInjectedBucket, r: ContextInjectedRecord): void {
  bucket.count++;
  // Callers spread ContextInjectStats which uses tokens_injected
  const t = r.tokens_injected;
  if (typeof t === 'number' && Number.isFinite(t)) {
    bucket.totalTokens += t;
    bucket.tokenCount++;
  }
  // Injection depth/economics. observation_count is how many observations
  // this injection served from the cache; tokens_saved_vs_naive its read-vs-
  // discovery savings. Summed so context-cache value (observations injected ×
  // cost/obs) is derivable from the rollup, not just legacy context_injected.
  if (typeof r.observation_count === 'number' && Number.isFinite(r.observation_count)) {
    bucket.totalObservationsInjected += r.observation_count;
  }
  if (typeof r.tokens_saved_vs_naive === 'number' && Number.isFinite(r.tokens_saved_vs_naive)) {
    bucket.totalTokensSaved += r.tokens_saved_vs_naive;
  }
  // Injection callers only ever emit 'ok' or 'error'. Tracking the split
  // keeps a window of 100% failed injections (zero tokens, all errors)
  // distinguishable from a window of zero-token successes.
  if (r.outcome === 'ok') bucket.outcomesOk++;
  else if (r.outcome === 'error') bucket.outcomesError++;
}

function computeContextInjectedRollup(bucket: ContextInjectedBucket): Record<string, unknown> {
  const { count, windowStartTs, totalTokens, tokenCount, outcomesOk, outcomesError,
    totalObservationsInjected, totalTokensSaved } = bucket;
  return {
    count,
    total_tokens: totalTokens,
    avg_tokens: tokenCount > 0 ? totalTokens / tokenCount : 0,
    total_observations_injected: totalObservationsInjected,
    total_tokens_saved_vs_naive: totalTokensSaved,
    outcomes_ok: outcomesOk,
    outcomes_error: outcomesError,
    window_start_ts: windowStartTs,
  };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export const telemetryBuffer = {
  /**
   * Record a single high-volume event into the in-memory bucket.
   * Thread-safe in the Node/Bun single-threaded sense.
   *
   * @param event  'session_compressed' (per-session) | 'context_injected' (time-window)
   * @param sessionDbId  REQUIRED for 'session_compressed' — the per-session
   *   accumulator key. MUST be null for 'context_injected' (no session in
   *   scope). A session_compressed record with a null/non-numeric id is dropped
   *   rather than misrouted — telemetry never throws, so we swallow silently.
   * @param props  the (already-scrubbed) property bag for this occurrence.
   */
  record(
    event: 'session_compressed' | 'context_injected' | 'work_state_usage',
    sessionDbId: number | null,
    props: Record<string, unknown>
  ): void {
    const now = Date.now();
    if (event === 'work_state_usage') {
      const dimensions = {
        platform: props.platform,
        agent_role: props.agent_role,
        instruction_state: props.instruction_state,
      };
      const key = JSON.stringify(dimensions);
      const bucket = workStateBuckets.get(key) ?? { ...dimensions, window_start_ts: now };
      for (const [name, value] of Object.entries(props)) {
        if (name.endsWith('_count') && typeof value === 'number' && Number.isFinite(value) && value >= 0) {
          bucket[name] = Number(bucket[name] ?? 0) + value;
        }
      }
      workStateBuckets.set(key, bucket);
    } else if (event === 'session_compressed') {
      if (typeof sessionDbId !== 'number') {
        // No session key ⇒ we can't accumulate per-session. Drop rather than
        // crash or misroute. Telemetry is fire-and-forget.
        return;
      }
      let bucket = sessionCompressedBuckets.get(sessionDbId);
      if (!bucket) {
        bucket = { count: 0, totals: createSessionTotals(), windowStartTs: now, windowSeq: 0 };
        sessionCompressedBuckets.set(sessionDbId, bucket);
      }
      addSessionCompressedRecord(bucket, props as SessionCompressedRecord);
    } else {
      if (!contextInjectedBucket) {
        contextInjectedBucket = createContextInjectedBucket(now);
      }
      addContextInjectedRecord(contextInjectedBucket, props as ContextInjectedRecord);
    }
  },

  /**
   * Flush ONE session's accumulated session_compressed records into a single
   * observer_turn_rollup, then remove the bucket. Called at session teardown
   * (session_end) and by the safety sweep (safety_flush).
   *
   * Removing the bucket is what makes a double-flush a safe no-op: a session
   * that is torn down twice (deleteSession after removeSessionImmediate, or
   * vice versa) finds no bucket on the second call and emits nothing.
   *
   * @returns true if a rollup was emitted (bucket had records), else false.
   */
  flushSession(sessionDbId: number, reason: RollupReason): boolean {
    const bucket = sessionCompressedBuckets.get(sessionDbId);
    if (!bucket || bucket.count === 0) {
      // Always drop an empty bucket so it can't linger.
      sessionCompressedBuckets.delete(sessionDbId);
      return false;
    }
    const rollup = computeSessionCompressedRollup(bucket, reason);
    sessionCompressedBuckets.delete(sessionDbId);
    captureEvent('observer_turn_rollup', rollup);
    return true;
  },

  /**
   * Drain EVERY active session bucket as a single rollup each, with the given
   * reason. Called from shutdownTelemetry() BEFORE the PostHog client is shut
   * down — this is the single safe drain point for worker_shutdown (the
   * SessionManager teardown path runs too late; see telemetry.ts shutdown
   * ordering). Snapshot the keys first because flushSession mutates the map.
   */
  drainAllSessions(reason: RollupReason): void {
    for (const sessionDbId of Array.from(sessionCompressedBuckets.keys())) {
      telemetryBuffer.flushSession(sessionDbId, reason);
    }
  },

  /**
   * Periodic safety sweep: emit a partial rollup for any session whose bucket
   * exceeds the max age OR max record count, then re-arm that bucket (reset its
   * totals + window, bump windowSeq) so a long-lived session keeps reporting.
   * Exported helper so the interval and
   * tests can both invoke it deterministically.
   */
  safetyFlush(): void {
    const now = Date.now();
    for (const [sessionDbId, bucket] of Array.from(sessionCompressedBuckets.entries())) {
      const overAge = now - bucket.windowStartTs >= SAFETY_MAX_AGE_MS;
      const overCount = bucket.count >= SAFETY_MAX_RECORDS;
      if (!overAge && !overCount) continue;
      if (bucket.count === 0) continue;
      const rollup = computeSessionCompressedRollup(bucket, 'safety_flush');
      captureEvent('observer_turn_rollup', rollup);
      // Re-arm in place: same session keeps accumulating into the next window
      // with an incremented sequence number.
      bucket.count = 0;
      bucket.totals = createSessionTotals();
      bucket.windowStartTs = now;
      bucket.windowSeq += 1;
    }
  },

  /**
   * Drain the context_injected TIME-WINDOW bucket → emit one
   * context_injected_rollup, then reset it. Called by the 5-minute interval and
   * at shutdown. Does NOT touch per-session session_compressed buckets — those
   * flush at session end (see flushSession / drainAllSessions).
   */
  flush(): void {
    for (const bucket of workStateBuckets.values()) captureEvent('work_state_usage_rollup', bucket);
    workStateBuckets.clear();
    if (contextInjectedBucket && contextInjectedBucket.count > 0) {
      const rollup = computeContextInjectedRollup(contextInjectedBucket);
      contextInjectedBucket = null;
      captureEvent('context_injected_rollup', rollup);
    }
  },

  /**
   * Start the periodic intervals. Idempotent — calling twice is harmless.
   *   - the time-window flush (context_injected) every intervalMs
   *   - the per-session safety sweep every SAFETY_SWEEP_INTERVAL_MS
   *
   * @param intervalMs  Time-window flush interval. Defaults to 5 minutes.
   */
  start(intervalMs: number = 5 * 60 * 1000): void {
    if (intervalHandle === null) {
      intervalHandle = setInterval(() => {
        telemetryBuffer.flush();
      }, intervalMs);
      if (intervalHandle && typeof (intervalHandle as NodeJS.Timeout).unref === 'function') {
        (intervalHandle as NodeJS.Timeout).unref();
      }
    }
    if (safetyHandle === null) {
      safetyHandle = setInterval(() => {
        telemetryBuffer.safetyFlush();
      }, SAFETY_SWEEP_INTERVAL_MS);
      if (safetyHandle && typeof (safetyHandle as NodeJS.Timeout).unref === 'function') {
        (safetyHandle as NodeJS.Timeout).unref();
      }
    }
  },

  /**
   * Stop the periodic intervals. Does NOT flush — the caller is responsible for
   * draining explicitly before/after stop() (shutdownTelemetry drains session
   * buckets + flushes the time-window bucket in the right order).
   */
  stop(): void {
    if (intervalHandle !== null) {
      clearInterval(intervalHandle);
      intervalHandle = null;
    }
    if (safetyHandle !== null) {
      clearInterval(safetyHandle);
      safetyHandle = null;
    }
  },

  /**
   * Test-only. Reset all module-level state so tests are isolated.
   * Never called by production code.
   */
  __resetForTests(): void {
    if (intervalHandle !== null) {
      clearInterval(intervalHandle);
      intervalHandle = null;
    }
    if (safetyHandle !== null) {
      clearInterval(safetyHandle);
      safetyHandle = null;
    }
    sessionCompressedBuckets.clear();
    contextInjectedBucket = null;
    workStateBuckets.clear();
  },

  /** Test-only. Number of active per-session buckets (memory-bound assertion). */
  __activeSessionBucketCount(): number {
    return sessionCompressedBuckets.size;
  },
};
