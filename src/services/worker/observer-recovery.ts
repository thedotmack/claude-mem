// SPDX-License-Identifier: Apache-2.0

/**
 * RAM-only explicit, operator-authorized, budget-bounded observer recovery runner.
 *
 * Zero SQLite tables, zero durable recovery job state, zero automatic triggers.
 * Worker restart drops in-memory run history cleanly (`getRun` returns `null`).
 */

import { randomUUID, timingSafeEqual } from 'crypto';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { paths } from '../../shared/paths.js';
import { normalizePlatformSource } from '../../shared/platform-source.js';
import {
  releaseQuotaProbe,
  tryAdmitQuotaProbe,
  type QuotaProvider,
} from '../../shared/quota-cooldown.js';
import { logger } from '../../utils/logger.js';
import {
  buildRecoveryManifest,
  isToolUseCommitted,
  loadRecoveryReconstructionContext,
  type RecoveryManifest,
} from '../sqlite/observer-coverage.js';
import type { ActiveSession, PendingMessageWithId } from '../worker-types.js';
import type { DatabaseManager } from './DatabaseManager.js';
import type { SessionManager } from './SessionManager.js';
import { PaidSendBudget } from './paid-send-budget.js';
import {
  releaseCmemGatewayProbe,
  selectProviderForGenerator,
  type SelectableProvider,
} from './provider-dispatch.js';
import {
  startGeneratorWithProvider,
  type GeneratorRunnerDependencies,
} from './session/GeneratorRunner.js';
import { TransientRecoveryQueue } from './session/TransientRecoveryQueue.js';

/**
 * Caps finished recovery run snapshots retained in RAM to bound heap usage;
 * the oldest finished snapshot is evicted on overflow, while active runs stay
 * addressable by their GET endpoint.
 */
export const MAX_RECOVERY_RUN_HISTORY = 32;

export interface ObserverRecoveryRunnerDeps {
  dbManager: DatabaseManager;
  sessionManager: SessionManager;
  settingsPath?: string;
  generatorDeps: GeneratorRunnerDependencies;
  startGenerator?: typeof startGeneratorWithProvider;
  now?: () => number;
}

/**
 * Visible status of an in-memory observer recovery run (returned by
 * `GET /api/observer/recovery/:id` and rendered by `claude-mem observer recover`).
 *
 * Single writer: `ObserverRecoveryRunner`.
 *
 * Transitions:
 *   running -> completed | budget_exhausted | failed | aborted
 */
export const RECOVERY_RUN_STATUSES = [
  'running',
  'completed',
  'budget_exhausted',
  'failed',
  'aborted',
] as const;

export type RecoveryRunStatus = (typeof RECOVERY_RUN_STATUSES)[number];

export const RECOVERY_RUN_STATUS_LABELS: Record<RecoveryRunStatus, string> = {
  running: 'Running',
  completed: 'Completed',
  budget_exhausted: 'Stopped at paid-send budget',
  failed: 'Failed',
  aborted: 'Aborted',
};

export function isRecoveryRunActive(status: RecoveryRunStatus): boolean {
  return status === 'running';
}

export function isRecoveryRunSuccessful(status: RecoveryRunStatus): boolean {
  switch (status) {
    case 'completed':
    case 'budget_exhausted':
      return true;
    case 'running':
    case 'failed':
    case 'aborted':
      return false;
  }
}

export interface RecoveryRunSnapshot {
  runId: string;
  platformSource: string;
  contentSessionId: string;
  status: RecoveryRunStatus;
  maxPaidSends: number;
  paidSends: number;
  candidates: number;
  observed: number;
  alreadyCommitted: number;
  failed: number;
  remainingGap: number;
  startedAtMs: number;
  finishedAtMs: number | null;
}

export type RecoveryStartResult =
  | { ok: true; run: RecoveryRunSnapshot }
  | { ok: false; code: 'unknown_session' | 'stale_preview' | 'session_busy' | 'no_servable_provider' | 'no_candidates' };

export interface RecoveryStartInput {
  platformSource: string;
  contentSessionId: string;
  fromPrompt?: number;
  toPrompt?: number;
  maxPaidSends?: number;
  previewToken: string;
}

interface ActiveRunHandle {
  snapshot: RecoveryRunSnapshot;
  abortController: AbortController;
  sessionDbId: number;
  sessionKey: string;
  activeTransientSession: ActiveSession | null;
}

function tokensEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export class ObserverRecoveryRunner {
  private readonly runs = new Map<string, RecoveryRunSnapshot>();
  private readonly activeRuns = new Map<string, ActiveRunHandle>();
  private readonly activeSessionKeys = new Set<string>();

  constructor(private readonly deps: ObserverRecoveryRunnerDeps) {}

  getRun(runId: string): RecoveryRunSnapshot | null {
    const snap = this.runs.get(runId);
    if (!snap) return null;
    // A turn can send several requests before it returns and updates the snapshot.
    const budget = this.activeRuns.get(runId)?.activeTransientSession?.fixedPaidSendBudget;
    return { ...snap, paidSends: budget?.spentPaidSends ?? snap.paidSends };
  }

  abortAll(): void {
    const nowMs = (this.deps.now ?? Date.now)();
    for (const handle of this.activeRuns.values()) {
      handle.abortController.abort();
      if (handle.activeTransientSession) {
        handle.activeTransientSession.abortController.abort();
        handle.activeTransientSession.transientMessageSource?.dropRemaining();
      }
      if (handle.snapshot.status === 'running') {
        handle.snapshot.status = 'aborted';
        handle.snapshot.finishedAtMs = nowMs;
      }
      this.activeSessionKeys.delete(handle.sessionKey);
    }
    this.activeRuns.clear();
  }

  private hasLiveSession(sessionDbId: number): boolean {
    return this.deps.sessionManager.getSession(sessionDbId) !== undefined;
  }

  private recordRunSnapshot(snap: RecoveryRunSnapshot): void {
    this.runs.set(snap.runId, snap);
    while (this.runs.size > MAX_RECOVERY_RUN_HISTORY) {
      let evicted = false;
      for (const [runId, candidate] of this.runs) {
        // Active runs stay addressable by GET so an operator never loses a
        // still-spending run to history pressure; only finished ones evict.
        if (candidate.status === 'running') continue;
        this.runs.delete(runId);
        evicted = true;
        break;
      }
      if (!evicted) break;
    }
  }

  async start(input: RecoveryStartInput): Promise<RecoveryStartResult> {
    const nowFn = this.deps.now ?? Date.now;
    const nowMs = nowFn();
    const normalizedSource = normalizePlatformSource(input.platformSource);
    const sessionKey = `${normalizedSource}::${input.contentSessionId}`;

    // (1) Single active run per session + known sdk_sessions row + live-session collision guard
    if (this.activeSessionKeys.has(sessionKey)) {
      return { ok: false, code: 'session_busy' };
    }
    const store = this.deps.dbManager.getSessionStore();
    const existingSessionDbId = store.findSessionDbIdByContentSessionId(
      input.contentSessionId,
      normalizedSource,
    );
    if (existingSessionDbId === null) {
      return { ok: false, code: 'unknown_session' };
    }
    if (this.hasLiveSession(existingSessionDbId)) {
      return { ok: false, code: 'session_busy' };
    }

    // (2) Recompute manifest and verify previewToken via timingSafeEqual
    const settingsPath = this.deps.settingsPath ?? paths.settings();
    const settings = SettingsDefaultsManager.loadFromFile(settingsPath);
    const manifest = buildRecoveryManifest(store.db, settings, {
      platformSource: input.platformSource,
      contentSessionId: input.contentSessionId,
      ...(input.fromPrompt !== undefined ? { fromPrompt: input.fromPrompt } : {}),
      ...(input.toPrompt !== undefined ? { toPrompt: input.toPrompt } : {}),
      ...(input.maxPaidSends !== undefined ? { maxPaidSends: input.maxPaidSends } : {}),
      nowMs,
    });
    if (!tokensEqual(manifest.previewToken, input.previewToken)) {
      return { ok: false, code: 'stale_preview' };
    }

    // (3) Reject empty candidate set
    if (manifest.candidateCount === 0) {
      return { ok: false, code: 'no_candidates' };
    }

    // (4) Live quota/auth admission
    const selection = selectProviderForGenerator(manifest.platformSource);
    if (selection.capBlocked) {
      releaseCmemGatewayProbe(selection.gatewayProbeClaimId);
      return { ok: false, code: 'no_servable_provider' };
    }
    const admission = tryAdmitQuotaProbe(selection.provider, nowMs);
    if (!admission.admitted) {
      releaseCmemGatewayProbe(selection.gatewayProbeClaimId);
      return { ok: false, code: 'no_servable_provider' };
    }

    const sessionDbId = existingSessionDbId;

    const runId = randomUUID();
    const snapshot: RecoveryRunSnapshot = {
      runId,
      platformSource: manifest.platformSource,
      contentSessionId: manifest.contentSessionId,
      status: 'running',
      maxPaidSends: manifest.maxPaidSends,
      paidSends: 0,
      candidates: manifest.candidateCount,
      observed: 0,
      alreadyCommitted: 0,
      failed: 0,
      remainingGap: manifest.candidateCount,
      startedAtMs: nowMs,
      finishedAtMs: null,
    };

    const handle: ActiveRunHandle = {
      snapshot,
      abortController: new AbortController(),
      sessionDbId,
      sessionKey,
      activeTransientSession: null,
    };
    this.recordRunSnapshot(snapshot);
    this.activeRuns.set(runId, handle);
    this.activeSessionKeys.add(sessionKey);

    void this.executeRun(handle, manifest, {
      provider: selection.provider,
      quotaProbeClaimId: admission.claimId,
      gatewayProbeClaimId: selection.gatewayProbeClaimId,
    }).catch((err: unknown) => {
      logger.error('SESSION', 'Observer recovery run failed unexpectedly', { runId }, err as Error);
    });

    return { ok: true, run: { ...snapshot } };
  }

  private async executeRun(
    handle: ActiveRunHandle,
    manifest: RecoveryManifest,
    initialAdmission: {
      provider: SelectableProvider;
      quotaProbeClaimId: number | null;
      gatewayProbeClaimId: number | null;
    },
  ): Promise<void> {
    const nowFn = this.deps.now ?? Date.now;
    const { snapshot, abortController, sessionDbId, sessionKey } = handle;
    let pendingInitial: typeof initialAdmission | null = initialAdmission;
    let runBudget: PaidSendBudget | null = null;
    let activeQueue: TransientRecoveryQueue | null = null;

    const releaseInitialIfUnused = () => {
      if (!pendingInitial) return;
      releaseQuotaProbe(pendingInitial.provider as QuotaProvider, pendingInitial.quotaProbeClaimId);
      releaseCmemGatewayProbe(pendingInitial.gatewayProbeClaimId);
      pendingInitial = null;
    };

    try {
      const store = this.deps.dbManager.getSessionStore();
      const startGen = this.deps.startGenerator ?? startGeneratorWithProvider;
      const ctx = loadRecoveryReconstructionContext(store.db, manifest);
      const dbSession = store.getSessionById(sessionDbId);
      const budget = new PaidSendBudget(0, manifest.maxPaidSends);
      runBudget = budget;
      let isFirstDispatchedTurn = true;

      for (const turn of ctx.turns) {
        if (abortController.signal.aborted || this.hasLiveSession(sessionDbId)) {
          snapshot.status = 'aborted';
          break;
        }

        const uncommitted = turn.toolUses.filter((tu) => {
          if (isToolUseCommitted(store.db, manifest.platformSource, manifest.contentSessionId, tu.toolUseId)) {
            snapshot.alreadyCommitted = Math.min(snapshot.alreadyCommitted + 1, snapshot.candidates);
            snapshot.remainingGap = Math.max(0, snapshot.remainingGap - 1);
            return false;
          }
          return true;
        });

        if (uncommitted.length === 0) continue;

        if (!budget.hasRemainingPaidSend()) {
          snapshot.paidSends = budget.spentPaidSends;
          snapshot.status = 'budget_exhausted';
          break;
        }

        let turnProvider: SelectableProvider;
        let turnQuotaClaimId: number | null;
        let turnGatewayClaimId: number | null;

        if (pendingInitial) {
          turnProvider = pendingInitial.provider;
          turnQuotaClaimId = pendingInitial.quotaProbeClaimId;
          turnGatewayClaimId = pendingInitial.gatewayProbeClaimId;
          pendingInitial = null;
        } else {
          const nextSel = selectProviderForGenerator(manifest.platformSource);
          if (nextSel.capBlocked) {
            releaseCmemGatewayProbe(nextSel.gatewayProbeClaimId);
            snapshot.status = 'failed';
            break;
          }
          const nextAdm = tryAdmitQuotaProbe(nextSel.provider, nowFn());
          if (!nextAdm.admitted) {
            releaseCmemGatewayProbe(nextSel.gatewayProbeClaimId);
            snapshot.status = 'failed';
            break;
          }
          turnProvider = nextSel.provider;
          turnQuotaClaimId = nextAdm.claimId;
          turnGatewayClaimId = nextSel.gatewayProbeClaimId;
        }

        const promptSeed = isFirstDispatchedTurn && ctx.priorContextText
          ? `${ctx.priorContextText}\n\n${turn.promptText}`
          : turn.promptText;
        isFirstDispatchedTurn = false;

        const candidates: PendingMessageWithId[] = uncommitted.map((tu) => ({
          type: 'observation',
          tool_name: tu.toolName,
          tool_input: tu.toolInput ?? '',
          tool_response: tu.toolResponse ?? '',
          cwd: tu.cwd ?? '',
          captureProject: tu.captureProject,
          agentId: tu.agentId,
          agentType: tu.agentType,
          prompt_number: turn.promptNumber,
          toolUseId: tu.toolUseId,
          _persistentId: tu.id,
          _originalTimestamp: tu.createdAtEpoch,
        }));
        const queue = new TransientRecoveryQueue(candidates, {
          canClaimNext: () => !abortController.signal.aborted
            && !this.hasLiveSession(sessionDbId)
            && budget.hasRemainingPaidSend(),
        });
        activeQueue = queue;
        const turnAbortController = new AbortController();
        const transientSession: ActiveSession = {
          sessionDbId,
          contentSessionId: manifest.contentSessionId,
          memorySessionId: dbSession?.memory_session_id ?? null,
          project: dbSession?.project ?? manifest.project,
          platformSource: manifest.platformSource,
          userPrompt: promptSeed,
          abortController: turnAbortController,
          generatorPromise: null,
          lastPromptNumber: turn.promptNumber,
          startTime: nowFn(),
          cumulativeInputTokens: 0,
          cumulativeOutputTokens: 0,
          earliestPendingTimestamp: null,
          claimedMessageIds: [],
          conversationHistory: [],
          currentProvider: null,
          consecutiveRestarts: 0,
          consecutiveInvalidOutputs: 0,
          consecutiveContextOverflows: 0,
          lastGeneratorActivity: nowFn(),
          fixedPaidSendBudget: budget,
          isTransientRecovery: true,
          recoveryFailureReason: null,
          transientMessageSource: queue,
        };
        queue.attachSession(transientSession);
        handle.activeTransientSession = transientSession;

        try {
          await startGen(
            transientSession,
            turnProvider,
            'observer-recovery',
            turnQuotaClaimId,
            turnGatewayClaimId,
            this.deps.generatorDeps,
            { disableResume: true },
          );
          if (transientSession.generatorPromise) {
            await transientSession.generatorPromise;
          }

          snapshot.paidSends = budget.spentPaidSends;

          let notCommittedCount = 0;
          for (const tu of uncommitted) {
            if (isToolUseCommitted(store.db, manifest.platformSource, manifest.contentSessionId, tu.toolUseId)) {
              snapshot.observed = Math.min(snapshot.observed + 1, snapshot.candidates);
              snapshot.remainingGap = Math.max(0, snapshot.remainingGap - 1);
            } else {
              notCommittedCount = Math.min(notCommittedCount + 1, uncommitted.length);
            }
          }

          if (abortController.signal.aborted || this.hasLiveSession(sessionDbId)) {
            queue.dropRemaining();
            snapshot.status = 'aborted';
            break;
          }

          if (transientSession.recoveryFailureReason) {
            queue.dropRemaining();
            snapshot.failed = Math.min(snapshot.failed + notCommittedCount, snapshot.candidates);
            snapshot.status = 'failed';
            break;
          }

          if (!budget.hasRemainingPaidSend() && snapshot.remainingGap > 0) {
            queue.dropRemaining();
            snapshot.status = 'budget_exhausted';
            break;
          }

          if (notCommittedCount > 0) {
            snapshot.failed = Math.min(snapshot.failed + notCommittedCount, snapshot.candidates);
          }
        } catch (turnErr) {
          logger.warn('SESSION', 'Observer recovery turn failed', {
            runId: snapshot.runId,
            promptNumber: turn.promptNumber,
          }, turnErr as Error);
          queue.dropRemaining();
          snapshot.paidSends = budget.spentPaidSends;
          snapshot.failed = Math.min(snapshot.failed + uncommitted.length, snapshot.candidates);
          snapshot.status = (abortController.signal.aborted || this.hasLiveSession(sessionDbId)) ? 'aborted' : 'failed';
          break;
        } finally {
          handle.activeTransientSession = null;
          releaseQuotaProbe(turnProvider as QuotaProvider, turnQuotaClaimId);
          releaseCmemGatewayProbe(turnGatewayClaimId);
        }
      }

      if (snapshot.status === 'running') {
        snapshot.status = (abortController.signal.aborted || this.hasLiveSession(sessionDbId)) ? 'aborted' : 'completed';
      }
    } catch (err) {
      // Setup failures (store, reconstruction context) happen outside the
      // per-turn catch. Never leave a visible run stuck in `running`: a
      // terminal status lets the CLI stop polling and the operator retry.
      activeQueue?.dropRemaining();
      if (runBudget) snapshot.paidSends = runBudget.spentPaidSends;
      if (snapshot.status === 'running') {
        snapshot.status = (abortController.signal.aborted || this.hasLiveSession(sessionDbId)) ? 'aborted' : 'failed';
      }
      snapshot.finishedAtMs ??= nowFn();
      logger.error('SESSION', 'Observer recovery run failed unexpectedly', {
        runId: snapshot.runId,
      }, err as Error);
    } finally {
      releaseInitialIfUnused();
      if (snapshot.finishedAtMs === null) {
        snapshot.finishedAtMs = nowFn();
      }
      // abortAll() clears activeRuns and the session keys; a run started after
      // it may already own this key. Only the current owner may delete it.
      const ownsSessionKey = this.activeRuns.get(snapshot.runId) === handle;
      this.activeRuns.delete(snapshot.runId);
      if (ownsSessionKey) this.activeSessionKeys.delete(sessionKey);
    }
  }
}
