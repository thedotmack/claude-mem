/**
 * Worker boot progress, published on GET /api/ready (liveness over deadlines,
 * Phase 4). Replaces "poll /api/readiness and guess from uptime": a client
 * reads one stream and learns the outcome as soon as the worker knows it.
 *
 *   starting → db_ready → routes_ready → ready
 *                                     ↘ failed{message}   (from any non-ready phase)
 */

export type InitPhase = 'starting' | 'db_ready' | 'routes_ready' | 'ready' | 'failed';

export const TERMINAL_INIT_PHASES: readonly InitPhase[] = ['ready', 'failed'];

export interface InitPhaseState {
  phase: InitPhase;
  /** Set only for `failed`: why background init died. */
  message?: string;
}

export type InitPhaseListener = (state: InitPhaseState) => void;

/** What Server needs to serve /api/ready: the current phase plus transitions. */
export interface InitPhaseSource {
  getInitPhase(): InitPhaseState;
  /** Returns an unsubscribe function. */
  subscribeInitPhase(listener: InitPhaseListener): () => void;
}

export class InitPhaseTracker implements InitPhaseSource {
  private state: InitPhaseState = { phase: 'starting' };
  private readonly listeners = new Set<InitPhaseListener>();

  getInitPhase(): InitPhaseState {
    return this.state;
  }

  subscribeInitPhase(listener: InitPhaseListener): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  listenerCount(): number {
    return this.listeners.size;
  }

  setInitPhase(phase: InitPhase, message?: string): void {
    this.state = message === undefined ? { phase } : { phase, message };
    for (const listener of [...this.listeners]) listener(this.state);
  }
}

/** The `claude-mem status` headline for each phase. */
export const INIT_PHASE_STATUS_HEADLINE: Record<InitPhase, string> = {
  starting: 'Worker is starting',
  db_ready: 'Worker is starting',
  routes_ready: 'Worker is starting',
  ready: 'Worker is running',
  failed: 'Worker failed to initialize',
};

/**
 * The status detail for a phase still in progress, or null. /api/health answers
 * as soon as the server listens, before the database is ready; on a large store
 * that window is minutes long and looks hung if it is not named (#7276).
 */
export const INIT_PHASE_STATUS_DETAIL: Record<InitPhase, string | null> = {
  starting: 'opening the database. Search and memory writes start when it finishes; the first start after an upgrade can take minutes on a large store',
  db_ready: 'database open, loading the rest of the worker',
  routes_ready: 'finishing background initialization',
  ready: null,
  failed: null,
};

/**
 * The init phase a worker reported on /api/health. A worker from before the
 * phase was published reports only `initialized`, read the way /api/ready
 * reads it without a phase source.
 */
export function readInitPhaseFromHealth(health: { initPhase?: unknown; initialized?: unknown }): InitPhaseState {
  const reported = health.initPhase as { phase?: unknown; message?: unknown } | null | undefined;
  if (typeof reported?.phase === 'string' && Object.hasOwn(INIT_PHASE_STATUS_HEADLINE, reported.phase)) {
    const phase = reported.phase as InitPhase;
    return typeof reported.message === 'string' ? { phase, message: reported.message } : { phase };
  }
  return { phase: health.initialized === false ? 'starting' : 'ready' };
}
