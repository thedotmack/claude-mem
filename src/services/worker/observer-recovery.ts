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
import type { DatabaseManager } from './DatabaseManager.js';
import type { SessionManager } from './SessionManager.js';
import {
  releaseCmemGatewayProbe,
  selectProviderForGenerator,
  type SelectableProvider,
} from './provider-dispatch.js';
import {
  startGeneratorWithProvider,
  type GeneratorRunnerDependencies,
} from './session/GeneratorRunner.js';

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
  | { ok: false; code: 'stale_preview' | 'session_busy' | 'no_servable_provider' | 'no_candidates' };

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
    return snap ? { ...snap } : null;
  }

  abortAll(): void {
    const nowMs = (this.deps.now ?? Date.now)();
    for (const handle of this.activeRuns.values()) {
      handle.abortController.abort();
      const session = this.deps.sessionManager.getSession(handle.sessionDbId);
      if (session) {
        session.abortController.abort();
        this.deps.sessionManager.discardBufferedWork(handle.sessionDbId);
      }
      if (handle.snapshot.status === 'running') {
        handle.snapshot.status = 'aborted';
        handle.snapshot.finishedAtMs = nowMs;
      }
      this.activeSessionKeys.delete(handle.sessionKey);
    }
    this.activeRuns.clear();
  }

  private findSessionDbId(contentSessionId: string): number | null {
    const store = this.deps.dbManager.getSessionStore();
    const row = store.db
      .prepare('SELECT id FROM sdk_sessions WHERE content_session_id = ? LIMIT 1')
      .get(contentSessionId) as { id?: number } | null;
    return row?.id ?? null;
  }

  private isSessionIdle(sessionDbId: number | null): boolean {
    if (sessionDbId === null) return true;
    const session = this.deps.sessionManager.getSession(sessionDbId);
    if (!session) return true;
    const pending = this.deps.sessionManager.getMessageBuffer().getPendingCount(sessionDbId);
    return (
      pending === 0
      && session.claimedMessageIds.length === 0
      && session.generatorPromise === null
      && session.pendingAgentId === null
      && session.pendingAgentType === null
    );
  }

  private recordRunSnapshot(snap: RecoveryRunSnapshot): void {
    this.runs.set(snap.runId, snap);
    while (this.runs.size > MAX_RECOVERY_RUN_HISTORY) {
      const oldest = this.runs.keys().next().value;
      if (oldest === undefined) break;
      this.runs.delete(oldest);
    }
  }

  async start(input: RecoveryStartInput): Promise<RecoveryStartResult> {
    const nowFn = this.deps.now ?? Date.now;
    const nowMs = nowFn();
    const normalizedSource = normalizePlatformSource(input.platformSource);
    const sessionKey = `${normalizedSource}::${input.contentSessionId}`;

    // (1) Single active run per session + full idle guard
    if (this.activeSessionKeys.has(sessionKey)) {
      return { ok: false, code: 'session_busy' };
    }
    const existingSessionDbId = this.findSessionDbId(input.contentSessionId);
    if (!this.isSessionIdle(existingSessionDbId)) {
      return { ok: false, code: 'session_busy' };
    }

    // (2) Recompute manifest and verify previewToken via timingSafeEqual
    const store = this.deps.dbManager.getSessionStore();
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

    const sessionDbId = existingSessionDbId ?? store.createSDKSession(
      manifest.contentSessionId,
      manifest.project || 'recovered',
      '',
      undefined,
      manifest.platformSource,
    );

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
    const store = this.deps.dbManager.getSessionStore();
    const startGen = this.deps.startGenerator ?? startGeneratorWithProvider;
    const { snapshot, abortController, sessionDbId, sessionKey } = handle;
    let pendingInitial: typeof initialAdmission | null = initialAdmission;

    const releaseInitialIfUnused = () => {
      if (!pendingInitial) return;
      releaseQuotaProbe(pendingInitial.provider as QuotaProvider, pendingInitial.quotaProbeClaimId);
      releaseCmemGatewayProbe(pendingInitial.gatewayProbeClaimId);
      pendingInitial = null;
    };

    try {
      const ctx = loadRecoveryReconstructionContext(store.db, manifest);
      let isFirstDispatchedTurn = true;

      for (const turn of ctx.turns) {
        if (abortController.signal.aborted) {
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

        if (snapshot.paidSends >= snapshot.maxPaidSends) {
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

        try {
          const promptSeed = isFirstDispatchedTurn && ctx.priorContextText
            ? `${ctx.priorContextText}\n\n${turn.promptText}`
            : turn.promptText;
          isFirstDispatchedTurn = false;

          const session = this.deps.sessionManager.getSession(sessionDbId)
            ?? this.deps.sessionManager.initializeSession(sessionDbId, promptSeed, turn.promptNumber);
          session.userPrompt = promptSeed;
          session.lastPromptNumber = turn.promptNumber;

          const enqueuedAt = nowFn();
          for (const tu of uncommitted) {
            this.deps.sessionManager.queueObservation(sessionDbId, {
              tool_name: tu.toolName,
              tool_input: tu.toolInput ?? '',
              tool_response: tu.toolResponse ?? '',
              cwd: tu.cwd ?? '',
              prompt_number: turn.promptNumber,
              toolUseId: tu.toolUseId,
            }, enqueuedAt);
          }

          snapshot.paidSends = Math.min(snapshot.paidSends + 1, snapshot.maxPaidSends);

          await startGen(
            session,
            turnProvider,
            'observer-recovery',
            turnQuotaClaimId,
            turnGatewayClaimId,
            this.deps.generatorDeps,
          );
          if (session.generatorPromise) {
            await session.generatorPromise;
          }

          for (const tu of uncommitted) {
            if (isToolUseCommitted(store.db, manifest.platformSource, manifest.contentSessionId, tu.toolUseId)) {
              snapshot.observed = Math.min(snapshot.observed + 1, snapshot.candidates);
              snapshot.remainingGap = Math.max(0, snapshot.remainingGap - 1);
            } else {
              snapshot.failed = Math.min(snapshot.failed + 1, snapshot.candidates);
            }
          }
        } catch (turnErr) {
          logger.warn('SESSION', 'Observer recovery turn failed', {
            runId: snapshot.runId,
            promptNumber: turn.promptNumber,
          }, turnErr as Error);
          this.deps.sessionManager.discardBufferedWork(sessionDbId);
          snapshot.failed = Math.min(snapshot.failed + uncommitted.length, snapshot.candidates);
          snapshot.status = abortController.signal.aborted ? 'aborted' : 'failed';
          break;
        } finally {
          releaseQuotaProbe(turnProvider as QuotaProvider, turnQuotaClaimId);
          releaseCmemGatewayProbe(turnGatewayClaimId);
        }
      }

      if (snapshot.status === 'running') {
        snapshot.status = abortController.signal.aborted ? 'aborted' : 'completed';
      }
    } finally {
      releaseInitialIfUnused();
      if (snapshot.finishedAtMs === null) {
        snapshot.finishedAtMs = nowFn();
      }
      this.activeRuns.delete(snapshot.runId);
      this.activeSessionKeys.delete(sessionKey);
    }
  }
}
