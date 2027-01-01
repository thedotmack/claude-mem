
import express, { Request, Response } from 'express';
import { z } from 'zod';
import { ingestObservation, ingestSessionInit, ingestSummarize, ingestSessionEnd, type IngestContext } from '../shared.js';
import { validateBody } from '../middleware/validateBody.js';
import { requireLocalhost } from '../middleware.js';
import { isForeignLoopbackBrowserWrite } from './SettingsRoutes.js';
import { logger } from '../../../../utils/logger.js';
import { SessionManager } from '../../SessionManager.js';
import { DatabaseManager } from '../../DatabaseManager.js';
import { ClaudeProvider } from '../../ClaudeProvider.js';
import { GeminiProvider } from '../../GeminiProvider.js';
import { OpenRouterProvider } from '../../OpenRouterProvider.js';
import { OpenAICompatProvider, getLastSessionHostCwd } from '../../OpenAICompatProvider.js';
import type { CodexProvider } from '../../CodexProvider.js';
import { claudeQuotaStandIn } from '../../../../shared/claude-fallback-readiness.js';
import { getSelectedProvider, recordCmemFallbackIfEligible, releaseCmemGatewayProbe, selectProviderForGenerator, type SelectableProvider } from '../../provider-dispatch.js';
import type { WorkerService } from '../../../worker-service.js';
import { BaseRouteHandler } from '../BaseRouteHandler.js';
import { SessionEventBroadcaster } from '../../events/SessionEventBroadcaster.js';
import { parseRulesInjectMode } from '../../../../shared/rules-inject-mode.js';
import { SettingsDefaultsManager } from '../../../../shared/SettingsDefaultsManager.js';
import { isObserverCaptureEnabled } from '../../../../shared/observer-capture.js';
import { USER_SETTINGS_PATH, ensureObserverSessionsDir } from '../../../../shared/paths.js';
import { takeTeamAppAsks } from '../../../../shared/team-apps.js';
import { takeAccessRequests } from '../../../teambrain/access-requests.js';
import { teamBrainConnection } from '../../../../shared/teambrain.js';
import { startGeneratorWithProvider } from '../../session/GeneratorRunner.js';
import { SessionCompletionHandler } from '../../session/SessionCompletionHandler.js';
import { isSimpleTierMessage, namesSameClaudeModel } from '../../session/tier-routing.js';
import { resolveTierAlias } from '../../model-aliases.js';
import { runThenExitWorkerProcess } from '../../../server/exitWorkerProcess.js';
import {
  CLAUDE_CLI_SETUP_RECHECK_COOLDOWN_MS,
  CODEX_CLI_SETUP_RECHECK_COOLDOWN_MS,
  clearDependencyStatus,
  getDependencyStatus,
  isDependencyStatusInCooldown,
  recordClaudeCliSetupRequired,
} from '../../../../shared/dependency-health.js';
import { executableFingerprint } from '../../../../shared/executable-fingerprint.js';
import { findClaudeExecutable, isClaudeExecutableUnspawnable } from '../../../../shared/find-claude-executable.js';
import {
  tryAdmitQuotaProbe,
  releaseQuotaProbe,
  getQuotaCooldown,
  isQuotaCooldownActive,
  cooldownAppliesToCurrentAccount,
  resolveQuotaCooldownMs,
  type ProviderScopeContext,
} from '../../../../shared/quota-cooldown.js';
import { isClassified, type ClassifiedProviderError } from '../../provider-errors.js';
import { classifyClaudeError } from '../../ClaudeProvider.js';
import { isSessionParkedForSlot } from '../../../../supervisor/process-registry.js';
import { sessionObserverProfileKey } from '../../../../shared/observer-account.js';
import {
  canAttemptClaudeCliSelfHeal,
  recordClaudeCliSelfHealAttempt,
  clearClaudeCliSelfHealAttempts,
  claudeCliSelfHealAttemptsInWindow,
  SELF_HEAL_MAX_ATTEMPTS,
} from '../../stale-spawn-recovery.js';
import type { TelegramWrapupFormatterInput } from '../../../integrations/TelegramWrapupNotifier.js';
import { isValidModeId } from '../../../domain/mode-validation.js';
import { readProjectModeId } from '../../../../utils/project-mode-file.js';
import { transcriptTurnSchema } from '../../../../shared/archived-turn.js';
import { isTrustedMediaRead } from './MediaRoutes.js';
import type { ConversationObserverInput, ConversationObserverReply } from '../../conversation-observation.js';

// Defined beside session init (shared.ts), which enforces it; re-exported for existing importers.
export { MAX_USER_PROMPT_BYTES } from '../shared.js';

// The session write endpoints are state-changing, so a browser page served
// from a different local port may not call them. Origin-less callers (hooks,
// the CLI, curl) pass. There is deliberately no requireLocalhost here: remote
// capture (docs/remote-worker-capture.md), Docker bridge clients and the
// OpenCode/Pi/DSH integrations call these routes from non-loopback peers, and
// non-loopback writes are governed by the remote read-only guard instead.
function rejectForeignLoopbackBrowserWrite(req: Request, res: Response, next: () => void): void {
  if (isForeignLoopbackBrowserWrite(req)) {
    res.status(403).json({ error: 'Session writes from a different localhost origin are not allowed' });
    return;
  }
  next();
}

export class SessionRoutes extends BaseRouteHandler {
  // #2756 round 3: ensureGeneratorRunning is called from independent HTTP
  // request handlers (observation ingest, /summarize, /init — see
  // shared.ts:138 and this file's own callers below), so two calls for the
  // SAME sessionDbId can genuinely run concurrently. Both branches of the
  // method below have an async gap — an `await` between reading
  // `session.generatorPromise`/`session.currentProvider` and the eventual
  // `startGeneratorWithProvider` call that reassigns them — during which a
  // second concurrent call sees stale state and starts its own generator,
  // producing two live generators for one session. This map serializes
  // ensureGeneratorRunning calls per sessionDbId (a promise-chained mutex) so
  // only one call's body runs at a time; calls for different sessionDbIds
  // remain fully concurrent. See ensureGeneratorRunningLocked for the actual
  // logic this now gates.
  private ensureGeneratorLocks = new Map<number, Promise<void>>();
  private onTurnArchived?: IngestContext['onTurnArchived'];

  constructor(
    private sessionManager: SessionManager,
    private dbManager: DatabaseManager,
    private sdkAgent: ClaudeProvider,
    private geminiAgent: GeminiProvider,
    private openRouterAgent: OpenRouterProvider,
    private eventBroadcaster: SessionEventBroadcaster,
    private workerService: WorkerService,
    private completionHandler: SessionCompletionHandler,
    private codexAgent?: CodexProvider,
    // After codexAgent, so every existing positional caller keeps its argument order.
    private openAICompatAgent?: OpenAICompatProvider,
  ) {
    super();
    this.sessionManager.setTelegramWrapupFormatter?.(this.formatTelegramWrapup);
    this.sessionManager.setConversationObserver?.(this.observeConversation);
  }

  setOnTurnArchived(listener: IngestContext['onTurnArchived']): void {
    this.onTurnArchived = listener;
  }

  /**
   * A worker process self-heals the stale-Claude-spawn wedge at most once: the
   * restart replaces this process, so concurrent sessions hitting the same wedge
   * must not each burn a slot in the per-generation persistent budget.
   */
  private claudeSelfHealTriggered = false;

  /**
   * When the Claude CLI is present on disk but this worker process can no longer
   * spawn it (ENOENT after a CLI auto-update swapped the binary underneath a
   * long-running process), an in-process re-probe can never recover — only a
   * fresh process can. Self-restart the worker via the successor-handoff path,
   * bounded by a cross-process-persistent budget so a genuinely broken install
   * cannot thrash. Returns true when a restart was triggered.
   */
  private maybeSelfHealStaleClaudeSpawn(error: unknown, source: string, sessionDbId: number): boolean {
    const cause = isClassified(error) ? (error as ClassifiedProviderError).cause : undefined;
    const unspawnable = isClaudeExecutableUnspawnable(error) || isClaudeExecutableUnspawnable(cause);
    if (!unspawnable) return false;

    // Restart already scheduled by an earlier session in this process — the
    // successor will re-resolve the CLI; do not record another attempt.
    if (this.claudeSelfHealTriggered) return true;

    if (!canAttemptClaudeCliSelfHeal()) {
      logger.warn('SESSION', 'Claude CLI present but unspawnable; self-heal restart budget exhausted — leaving in setup_required (restart claude-mem manually / verify the CLI)', {
        sessionId: sessionDbId,
        source,
        attemptsInWindow: claudeCliSelfHealAttemptsInWindow(),
        maxAttempts: SELF_HEAL_MAX_ATTEMPTS,
      });
      return false;
    }

    const attempt = recordClaudeCliSelfHealAttempt();
    logger.warn('SESSION', 'Claude CLI present on disk but unspawnable from this worker (stale process after CLI auto-update) — self-restarting to recover', {
      sessionId: sessionDbId,
      source,
      selfHealAttempt: attempt,
      maxAttempts: SELF_HEAL_MAX_ATTEMPTS,
    });
    this.claudeSelfHealTriggered = true;
    // A shutdown already in flight owns the exit: ending the process here would cut its drain and successor spawn.
    if (this.workerService.shutdownInProgress) return true;
    void runThenExitWorkerProcess(() => this.workerService.shutdown('restart'));
    return true;
  }

  /**
   * The provider a standalone request (wrap-up, conversation observation)
   * goes to: the session's current provider when it has one, otherwise the
   * one a new generator would pick.
   */
  private selectStandaloneProvider(input: { sessionDbId: number; platformSource: string }) {
    const activeSession = this.sessionManager.getSession(input.sessionDbId);
    const claudeProfile = activeSession ? sessionObserverProfileKey(activeSession) : undefined;
    const selection = activeSession?.currentProvider
      ? { provider: activeSession.currentProvider, gatewayProbeClaimId: null }
      : claudeProfile === undefined
        ? selectProviderForGenerator(activeSession?.platformSource ?? input.platformSource, activeSession?.observerModel)
        : selectProviderForGenerator(
            activeSession?.platformSource ?? input.platformSource,
            activeSession?.observerModel,
            activeSession?.observerProvider,
            getLastSessionHostCwd(activeSession),
            claudeProfile,
          );
    if (selection.capBlocked) throw new Error('CMEM credits are exhausted and the configured fallback is unavailable');
    const activeModelId = activeSession?.currentProvider ? activeSession.lastModelId : undefined;
    return { selection, activeModelId };
  }

  /** TITANS: one conversation-observation request (worker/conversation-observation.ts). */
  private observeConversation = async (input: ConversationObserverInput): Promise<ConversationObserverReply> => {
    const { selection, activeModelId } = this.selectStandaloneProvider(input);
    try {
      switch (selection.provider) {
        case 'codex':
          if (!this.codexAgent) throw new Error('Codex provider is not available');
          return await this.codexAgent.observeConversation(
            input, activeModelId === 'codex-default' ? undefined : activeModelId,
          );
        case 'gemini':
          return await this.geminiAgent.observeConversation(input, activeModelId);
        case 'openrouter':
          return await this.openRouterAgent.observeConversation(input, activeModelId);
        case 'openai-compatible':
          if (!this.openAICompatAgent) throw new Error('OpenAI-compatible provider is not available');
          return await this.openAICompatAgent.observeConversation(input, activeModelId);
        default:
          return await this.sdkAgent.observeConversation(input, activeModelId);
      }
    } catch (error) {
      if (selection.provider === 'openrouter') {
        recordCmemFallbackIfEligible(error, selection.gatewayProbeClaimId);
      }
      throw error;
    } finally {
      releaseCmemGatewayProbe(selection.gatewayProbeClaimId);
    }
  };

  private formatTelegramWrapup = async (input: TelegramWrapupFormatterInput): Promise<string> => {
    const { selection, activeModelId } = this.selectStandaloneProvider(input);

    try {
      switch (selection.provider) {
        case 'codex':
          if (!this.codexAgent) throw new Error('Codex provider is not available');
          return await this.codexAgent.formatTelegramWrapup(
            input, activeModelId === 'codex-default' ? undefined : activeModelId,
          );
        case 'gemini':
          return await this.geminiAgent.formatTelegramWrapup(input, activeModelId);
        case 'openrouter':
          return await this.openRouterAgent.formatTelegramWrapup(input, activeModelId);
        case 'openai-compatible':
          if (!this.openAICompatAgent) throw new Error('OpenAI-compatible provider is not available');
          return await this.openAICompatAgent.formatTelegramWrapup(input, activeModelId);
        default:
          return await this.sdkAgent.formatTelegramWrapup(input, activeModelId);
      }
    } catch (error) {
      // A wrap-up is a gateway request like any other: a terminal rejection
      // records the fallback, and when this wrap-up holds the post-window
      // re-probe claim, its failure keeps memory on Claude.
      if (selection.provider === 'openrouter') {
        recordCmemFallbackIfEligible(error, selection.gatewayProbeClaimId);
      }
      throw error;
    } finally {
      releaseCmemGatewayProbe(selection.gatewayProbeClaimId);
    }
  };

  /** Schedule retries through the normal provider gates and per-session mutex.
   * The count is attempts scheduled, not generators admitted by those gates.
   *
   * The automatic sweep is paced by the provider's quota breaker (read-only):
   * nothing is scheduled while the breaker withholds requests, since every
   * attempt would only log a skip (#4127 counted 159 of those). Once the window
   * elapses, one session per tick goes through to carry the recovery probe; the
   * rest follow after that probe succeeds and clears the breaker. A breaker
   * armed under another Claude account paces nothing: admission would drop it
   * and admit, so holding this account's backlog behind it only delays it.
   * The operator retry (`POST /api/processing`) is not paced.
   */
  public resumePendingSessions(source: string, includeOperatorOnly: boolean = false): number {
    let sessionIds = this.sessionManager.getResumableSessionIds(includeOperatorOnly);
    if (!includeOperatorOnly && sessionIds.length > 0) {
      // Each session is paced on the provider its own source dispatches to.
      const probed = new Set<string>();
      sessionIds = sessionIds.filter(sessionDbId => {
        const session = this.sessionManager.getSession(sessionDbId);
        const hostCwd = getLastSessionHostCwd(session);
        const claudeProfile = session ? sessionObserverProfileKey(session) : undefined;
        const scopeContext: ProviderScopeContext = {
          ...(session?.observerModel ? { sessionModel: session.observerModel } : {}),
          ...(session?.observerProvider ? { sessionProvider: session.observerProvider } : {}),
          ...(hostCwd ? { hostCwd } : {}),
          ...(claudeProfile ? { claudeProfile } : {}),
        };
        const provider = claudeProfile === undefined
          ? getSelectedProvider(session?.platformSource, session?.observerModel, session?.observerProvider, hostCwd)
          : getSelectedProvider(session?.platformSource, session?.observerModel, session?.observerProvider, hostCwd, claudeProfile);
        const cooldown = getQuotaCooldown(provider, scopeContext);
        // The quota-fallback credential serves while the primary one is held, so it paces nothing.
        if (!cooldown || !cooldownAppliesToCurrentAccount(cooldown, scopeContext)
          || (provider === 'claude' && claudeQuotaStandIn())) return true;
        if (isQuotaCooldownActive(provider, undefined, undefined, scopeContext)) return false;
        const probeKey = `${provider}::${cooldown.scope ?? ''}`;
        if (probed.has(probeKey)) return false;
        probed.add(probeKey);
        return true;
      });
    }
    for (const sessionDbId of sessionIds) {
      void this.ensureGeneratorRunning(sessionDbId, source).catch((error: unknown) => {
        logger.warn('SESSION', 'Failed to resume buffered session', { sessionId: sessionDbId, source },
          error instanceof Error ? error : new Error(String(error)));
      });
    }
    return sessionIds.length;
  }

  public hasPendingGeneratorStart(sessionDbId: number): boolean {
    return this.ensureGeneratorLocks.has(sessionDbId);
  }

  public ensureGeneratorRunning(sessionDbId: number, source: string): Promise<void> {
    const priorTail = this.ensureGeneratorLocks.get(sessionDbId) ?? Promise.resolve();
    // .catch(() => {}) on the PRIOR tail only: one call's rejection must
    // never jam the queue for the next call on this session. `tail` itself
    // is left un-caught here so its own rejection still propagates to ITS
    // caller (the caller of ensureGeneratorRunning gets back `tail`).
    const tail: Promise<void> = priorTail
      .catch(() => {})
      .then(() => this.ensureGeneratorRunningLocked(sessionDbId, source));

    this.ensureGeneratorLocks.set(sessionDbId, tail);

    // Drop the map entry once this call is the last one queued, so the map
    // doesn't grow forever for sessions that stop calling in. Identity
    // check against `tail` itself: if a later call has already replaced
    // this entry with its own tail, leave that one in place. The `.catch`
    // here is only to stop bun/node from reporting an unhandled rejection
    // on this cleanup-only branch — it does not affect the `tail` promise
    // returned below, which callers still see reject normally.
    tail.catch(() => {}).finally(() => {
      if (this.ensureGeneratorLocks.get(sessionDbId) === tail) {
        this.ensureGeneratorLocks.delete(sessionDbId);
      }
    });

    return tail;
  }

  private discardOnProviderHold(
    session: NonNullable<ReturnType<typeof this.sessionManager.getSession>>,
    reason: 'auth' | 'quota',
  ): void {
    this.sessionManager.discardBufferedWork(session.sessionDbId);
    session.pendingAgentId = null;
    session.pendingAgentType = null;
    session.paidSendBudget = undefined;
    session.pausedReason = reason;
  }

  /** A deferred retry found nothing left to do after SessionEnd: complete the session (#6892). */
  private async completeIdleDeferredSessionEnd(sessionDbId: number, source: string): Promise<void> {
    if (!this.sessionManager.takeIdleDeferredSessionEnd?.(sessionDbId)) return;
    logger.debug('SESSION', 'Completing a session whose SessionEnd waited on work that is now gone', { sessionId: sessionDbId, source });
    await this.completionHandler.finalizeSession(sessionDbId);
  }

  private async ensureGeneratorRunningLocked(sessionDbId: number, source: string): Promise<void> {
    const session = this.sessionManager.getSession(sessionDbId);
    if (!session) return;

    if (!isObserverCaptureEnabled(SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH))) {
      // A request already in flight still needs its claimed messages to join
      // file evidence when the response returns. Drop only work that has not
      // been handed to a provider.
      const discarded = this.sessionManager.getMessageBuffer().clearUnclaimed(sessionDbId);
      if (discarded > 0) {
        logger.info('SESSION', 'Observer capture disabled; discarding buffered work without starting a provider', {
          sessionId: sessionDbId,
          source,
          discarded,
        });
      }
      await this.completeIdleDeferredSessionEnd(sessionDbId, source);
      return;
    }

    // Nothing is buffered, so a generator would only open with its INIT turn
    // and idle out: one paid request per user prompt, including prompts that
    // never use a tool (#3454). Gated BEFORE provider selection, so this path
    // never takes the single cmem-gateway re-probe (or a quota probe) that it
    // would then have to release. The first observation or summarize enqueues
    // work and starts the generator, INIT turn included, through this same
    // method. Resume sources (overflow-recycle, response-stall, rate-limit,
    // cmem-fallback, the periodic sweep) pass the same gate: with nothing
    // buffered there is nothing to resume.
    if (this.sessionManager.getMessageBuffer().getPendingCount(sessionDbId) === 0) {
      logger.debug('SESSION', 'Skipping generator start with an empty queue', { sessionId: sessionDbId, source });
      await this.completeIdleDeferredSessionEnd(sessionDbId, source);
      return;
    }

    // The claiming variant: this path is about to SEND, so it must take the
    // single gateway re-probe rather than merely reading the clock.
    const claudeProfile = sessionObserverProfileKey(session);
    const selection = claudeProfile === undefined
      ? selectProviderForGenerator(
          session.platformSource,
          session.observerModel,
          session.observerProvider,
          getLastSessionHostCwd(session),
        )
      : selectProviderForGenerator(
          session.platformSource,
          session.observerModel,
          session.observerProvider,
          getLastSessionHostCwd(session),
          claudeProfile,
        );
    const selectedProvider = selection.provider;
    if (selection.capBlocked || (source === 'cmem-cap-fallback' && selectedProvider === 'openrouter')) {
      releaseCmemGatewayProbe(selection.gatewayProbeClaimId);
      if (!session.generatorPromise) {
        this.discardOnProviderHold(session, 'quota');
      }
      logger.warn('SESSION', 'CMEM credits exhausted and no local provider can take this work', { sessionId: sessionDbId });
      return;
    }

    if (!session.generatorPromise) {
      // Overflow breaker (#3800). Recycling twice without producing a
      // conversation that fits means a restart can only abort on the same
      // budget check — one spawn and one abort per captured tool call. Withhold
      // restarts for a cooldown, then let one through to re-probe.
      if (session.overflowPausedUntilMs && Date.now() < session.overflowPausedUntilMs) {
        logger.warn('SESSION', 'Skipping generator start while the observer overflow cooldown is active', {
          sessionId: sessionDbId,
          source,
          retryInMs: session.overflowPausedUntilMs - Date.now(),
        });
        releaseCmemGatewayProbe(selection.gatewayProbeClaimId);
        return;
      }
      if (session.overflowPausedUntilMs) {
        // Cooldown elapsed: clear the gate and the recycle debt so the probe
        // starts from a clean slate rather than tripping the exhausted branch
        // on its first budget check.
        session.overflowPausedUntilMs = undefined;
        session.consecutiveContextOverflows = 0;
      }

      if (selectedProvider === 'claude') {
        const claudeStatus = getDependencyStatus('claude_cli');
        if (claudeStatus?.kind === 'setup_required') {
          if (isDependencyStatusInCooldown(claudeStatus, CLAUDE_CLI_SETUP_RECHECK_COOLDOWN_MS)) {
            logger.warn('SESSION', 'Skipping Claude generator start until setup is repaired', {
              sessionId: sessionDbId,
              source,
              dependency: claudeStatus.dependency,
              status: claudeStatus.kind,
              message: claudeStatus.message,
            });
            releaseCmemGatewayProbe(selection.gatewayProbeClaimId);
            return;
          }

          try {
            const resolvedPath = await findClaudeExecutable('SDK');
            // A spawn failure recorded the executable it could not launch (a
            // .cmd/.bat shim passes discovery but not the SDK's spawn). While
            // discovery still resolves that same, unchanged file, a start would
            // fail the same way: keep skipping. A repair in place (reinstalling
            // over the same path) changes the fingerprint and gets one start.
            if (claudeStatus.executablePath === resolvedPath
              && claudeStatus.executableFingerprint === executableFingerprint(resolvedPath)) {
              recordClaudeCliSetupRequired(claudeStatus.message, resolvedPath);
              logger.warn('SESSION', 'Claude executable still cannot be launched; skipping until it changes', {
                sessionId: sessionDbId,
                source,
                executablePath: resolvedPath,
              });
              releaseCmemGatewayProbe(selection.gatewayProbeClaimId);
              return;
            }
            clearDependencyStatus('claude_cli');
            clearClaudeCliSelfHealAttempts();
            logger.info('SESSION', 'Claude setup dependency repaired; resuming generator start', {
              sessionId: sessionDbId,
              source,
            });
          } catch (error) {
            if (this.maybeSelfHealStaleClaudeSpawn(error, source, sessionDbId)) {
              // The self-heal restart can be delayed or fail to hand off, and a
              // second session hitting the already-triggered flag returns here
              // while the first restart is still pending — in any of those
              // windows this worker keeps running. No generator is started to
              // carry the claim, so release it now like every other early
              // return in this block; otherwise the gateway probe stays
              // in-flight and suppresses later gateway checks in a worker that
              // survived its own restart trigger.
              releaseCmemGatewayProbe(selection.gatewayProbeClaimId);
              return;
            }
            const err = error instanceof Error ? error : new Error(String(error));
            const classified = classifyClaudeError(error);
            if (classified.kind === 'setup_required') {
              recordClaudeCliSetupRequired(classified.message);
            }
            logger.warn('SESSION', 'Claude setup dependency still unavailable after cooldown', {
              sessionId: sessionDbId,
              source,
              error: classified.message,
            }, err);
            releaseCmemGatewayProbe(selection.gatewayProbeClaimId);
            return;
          }
        }

        // An unusable observer working directory has its own recheck (#4117):
        // until the directory can be created, a start only repeats the slot
        // wait, the keychain read and the same failure. Creating it is the
        // whole probe.
        if (getDependencyStatus('observer_dir')) {
          try {
            ensureObserverSessionsDir();
          } catch (error) {
            logger.warn('SESSION', 'Skipping Claude generator start until the observer working directory is usable', {
              sessionId: sessionDbId,
              source,
              error: error instanceof Error ? error.message : String(error),
            });
            releaseCmemGatewayProbe(selection.gatewayProbeClaimId);
            return;
          }
          clearDependencyStatus('observer_dir');
          logger.info('SESSION', 'Observer working directory repaired; resuming generator start', {
            sessionId: sessionDbId,
            source,
          });
        }
      }
      await this.admitAndStartGenerator(
        session, sessionDbId, selectedProvider, source, selection.gatewayProbeClaimId, null, selection.fallbackFrom ?? null,
      );
      return;
    }

    // #2756: a generator that never acquired its concurrency slot (still
    // parked in waitForSlot) can wait indefinitely — it never idles-out,
    // because the idle monitor only runs once the generator loop is
    // consuming messages. Abort the parked wait and restart with the new
    // provider immediately instead of leaving it stuck. A generator that HAS
    // acquired its slot (mid-response) is not aborted here — it switches at
    // its next message boundary (see below).
    const providerChanged = Boolean(session.currentProvider && session.currentProvider !== selectedProvider);
    if (providerChanged && isSessionParkedForSlot(sessionDbId)) {
      // Defensive re-guard: `session` is already narrowed non-null by the
      // early return above, but this branch spans a 3-operand `&&` plus a
      // trailing function call before any property access — re-asserting
      // the guard here costs nothing and removes any dependency on TS
      // control-flow narrowing surviving that shape across the awaits below.
      if (!session) return;
      logger.info('SESSION', 'Provider changed while generator parked waiting for a slot; aborting the wait to switch now', {
        sessionId: sessionDbId,
        currentProvider: session.currentProvider,
        selectedProvider,
        historyLength: session.conversationHistory.length
      });

      const oldGeneratorPromise = session.generatorPromise;
      session.abortReason = 'provider_switch';
      session.abortController.abort();

      await this.admitAndStartGenerator(
        session, sessionDbId, selectedProvider, source, selection.gatewayProbeClaimId, oldGeneratorPromise,
        selection.fallbackFrom ?? null,
      );
      return;
    }

    // A generator is already running, so this call never sends and must not
    // keep the gateway re-probe it claimed on the way in.
    releaseCmemGatewayProbe(selection.gatewayProbeClaimId);

    // A running generator in an active session never idles out, so it ends at
    // its next message boundary and the runner resumes on the selected
    // provider (#4846). Not when dispatch routes around the provider this
    // generator runs on: it is that provider's probe, or its own failure moves
    // the work to the fallback, so a switch would only restart a healthy run.
    const switchNeeded = providerChanged && (selection.fallbackFrom ?? null) !== session.currentProvider;
    if (switchNeeded && !session.providerSwitchPending) {
      logger.info('SESSION', 'Provider changed, will switch at the next message boundary', {
        sessionId: sessionDbId,
        currentProvider: session.currentProvider,
        selectedProvider,
        historyLength: session.conversationHistory.length
      });
    }
    session.providerSwitchPending = switchNeeded;
  }

  /**
   * Claim the quota probe (if the breaker permits it) and start a generator
   * for `selectedProvider`. Shared by the fresh-start path above and the
   * #2756 parked-generator provider-switch path (which is itself a fresh
   * start for the newly-selected provider, just triggered from the
   * "already running" branch instead of "no generator yet").
   */
  private async admitAndStartGenerator(
    session: NonNullable<ReturnType<typeof this.sessionManager.getSession>>,
    sessionDbId: number,
    selectedProvider: SelectableProvider,
    source: string,
    gatewayProbeClaimId: number | null,
    /** The parked generator a provider switch is replacing, if any. */
    previousGenerator: Promise<void> | null = null,
    /** The provider this run stands in for when dispatch took the quota fallback, else null. */
    fallbackFrom: SelectableProvider | null = null,
  ): Promise<void> {
    let quotaProbeClaimId: number | null = null;
    try {
      // Must fully await the OLD generator's .catch().finally() chain (which
      // runs handleGeneratorExit) before starting a new one: handleGeneratorExit
      // nulls session.generatorPromise/currentProvider unconditionally with no
      // identity check, so racing this would let the old generator's async
      // cleanup stomp the freshly-started generator's state.
      if (previousGenerator) {
        await previousGenerator;
      }

      // A missing Codex CLI or ChatGPT login (codex_cli) has its own recheck,
      // like the Claude CLI's: until it is repaired, a start only fails the same
      // way. Once the window elapses, the start is the probe: if setup is still
      // broken its first request records the status again, and every request
      // queued behind it is withheld (CodexProvider's beforeSend).
      if (selectedProvider === 'codex') {
        const codexStatus = getDependencyStatus('codex_cli');
        if (codexStatus && isDependencyStatusInCooldown(codexStatus, CODEX_CLI_SETUP_RECHECK_COOLDOWN_MS)) {
          releaseCmemGatewayProbe(gatewayProbeClaimId);
          if (codexStatus.loginRequired) {
            this.discardOnProviderHold(session, 'auth');
          }
          logger.warn('SESSION', 'Skipping Codex generator start until setup is repaired', {
            sessionId: sessionDbId,
            source,
            message: codexStatus.message,
          });
          return;
        }
        if (codexStatus) clearDependencyStatus('codex_cli');
      }

      // Quota breaker (#3634). Without this, an exhausted allowance produced one
      // doomed request per captured tool call for the rest of the billing cycle:
      // the generator exits on the refusal, and the next observation starts a
      // fresh one that earns the same refusal. Withhold requests for a cooldown,
      // then let exactly one through to re-probe.
      // Claim the probe rather than merely reading the clock: every live session
      // sees the window elapse at the same instant, so a bare check would let
      // them all through together.
      const hostCwd = getLastSessionHostCwd(session);
      const claudeProfile = sessionObserverProfileKey(session);
      const scopeContext: ProviderScopeContext = {
        ...(session.observerModel ? { sessionModel: session.observerModel } : {}),
        ...(session.observerProvider ? { sessionProvider: session.observerProvider } : {}),
        ...(hostCwd ? { hostCwd } : {}),
        ...(claudeProfile ? { claudeProfile } : {}),
      };
      const admission = tryAdmitQuotaProbe(selectedProvider, undefined, scopeContext);
      // The primary Claude credential is held: run on the quota-fallback one
      // (dispatch logs the switch). No probe claim is taken; the primary's own
      // probe still runs when its window elapses.
      const standIn = !admission.admitted && selectedProvider === 'claude' ? claudeQuotaStandIn() : null;
      session.claudeAuthOverride = standIn;
      if (!admission.admitted && !standIn) {
        // This run is not starting, so it must not hold the gateway re-probe.
        releaseCmemGatewayProbe(gatewayProbeClaimId);
        const cooldown = getQuotaCooldown(selectedProvider, scopeContext);
        // A quota/auth outage must not turn later hooks into a backlog. A
        // short rate limit may retain the bounded live buffer; spent quota
        // and refused credentials skip it, including legacy paused work.
        if (cooldown?.window !== 'rate_limit') {
          this.discardOnProviderHold(session, cooldown?.cause === 'auth' ? 'auth' : 'quota');
        }
        logger.warn('SESSION', 'Skipping generator start while the provider cooldown is active', {
          sessionId: sessionDbId,
          source,
          provider: selectedProvider,
          ...(cooldown?.cause ? { cause: cooldown.cause } : {}),
          ...(cooldown?.window ? { window: cooldown.window } : {}),
          probeInFlight: cooldown?.probeInFlightSinceMs !== null,
          // Asked of the window for the same reason the breaker is: a throttle
          // resolves in ninety seconds, and reporting the quota cooldown here
          // would log a half-hour wait that nobody is actually serving.
          retryInMs: cooldown
            ? Math.max(0, resolveQuotaCooldownMs(cooldown.window) - (Date.now() - cooldown.armedAtMs))
            : 0,
        });
        return;
      }
      quotaProbeClaimId = admission.claimId;

      await this.applyTierRouting(session);
      // Tier routing yields before the generator is installed. Deletion can
      // remove the session in that gap; do not restart its aborted controller or
      // retain either probe claim for an orphaned generator.
      if (this.sessionManager.getSession(sessionDbId) !== session
        || this.sessionManager.isSessionDeleting?.(sessionDbId)
        || session.abortReason === 'shutdown') {
        releaseQuotaProbe(selectedProvider, quotaProbeClaimId);
        releaseCmemGatewayProbe(gatewayProbeClaimId);
        return;
      }
      this.applyQuotaFallbackModel(session, selectedProvider, fallbackFrom);
      session.fallbackFrom = fallbackFrom;
      // The claim travels with the run that took it: only that run may release
      // it, or an earlier generator's exit would clear a later session's probe.
      await this.startGeneratorWithProvider(
        session, selectedProvider, source, quotaProbeClaimId, gatewayProbeClaimId,
      );
    } catch (error) {
      // Neither claim may outlive a run that never started, or it wedges its
      // probe shut until it goes stale. A generator that did start releases
      // its own on exit; releasing again is a no-op, scoped to the claim id.
      releaseQuotaProbe(selectedProvider, quotaProbeClaimId);
      releaseCmemGatewayProbe(gatewayProbeClaimId);
      throw error;
    }
  }

  private startGeneratorWithProvider(
    session: ReturnType<typeof this.sessionManager.getSession>,
    provider: SelectableProvider,
    source: string,
    /** The quota probe this run claimed, or null when it was admitted without one. */
    quotaProbeClaimId: number | null,
    /** The cmem-gateway re-probe this run claimed, or null when it took none. */
    gatewayProbeClaimId: number | null = null,
  ): Promise<void> {
    return startGeneratorWithProvider(session, provider, source, quotaProbeClaimId, gatewayProbeClaimId, {
      sessionManager: this.sessionManager,
      sdkAgent: this.sdkAgent,
      geminiAgent: this.geminiAgent,
      openRouterAgent: this.openRouterAgent,
      codexAgent: this.codexAgent,
      openAICompatAgent: this.openAICompatAgent,
      workerService: this.workerService,
      completionHandler: this.completionHandler,
      ensureGeneratorRunning: (id, trigger) => this.ensureGeneratorRunning(id, trigger),
      maybeSelfHealStaleClaudeSpawn: (error, trigger, id) => this.maybeSelfHealStaleClaudeSpawn(error, trigger, id),
    });
  }

  setupRoutes(app: express.Application): void {
    // Operator repair route: it starts generators and retries auth/transport
    // pauses that the automatic sweep leaves alone, so it is localhost-only
    // like the other admin routes. The origin guard keeps a browser page on
    // another local port from triggering those unpaced paid retries; the
    // Origin-less script callers keep working.
    app.post(
      '/api/processing',
      requireLocalhost,
      rejectForeignLoopbackBrowserWrite,
      validateBody(SessionRoutes.processingSchema),
      this.handleProcessing.bind(this)
    );
    // Read-only admission probe: older workers must not silently ignore nativePromptId.
    app.get('/api/sessions/native-prompt-capability', (_req: Request, res: Response) => {
      // `dynamicRules` appears only while the person has it on, so a host that
      // cannot read the settings asks for no rules, and sends no prompt, otherwise.
      const sendsRules = parseRulesInjectMode(SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH).CLAUDE_MEM_RULES_INJECT_MODE) === 'smart';
      res.json({ nativePromptId: 1, ...(sendsRules ? { dynamicRules: 1 } : {}) });
    });
    app.post(
      '/api/sessions/init',
      rejectForeignLoopbackBrowserWrite,
      validateBody(SessionRoutes.sessionInitByClaudeIdSchema),
      this.handleSessionInitByClaudeId.bind(this)
    );
    app.post(
      '/api/sessions/observations',
      rejectForeignLoopbackBrowserWrite,
      validateBody(SessionRoutes.observationsByClaudeIdSchema),
      this.handleObservationsByClaudeId.bind(this)
    );
    app.post(
      '/api/sessions/summarize',
      rejectForeignLoopbackBrowserWrite,
      validateBody(SessionRoutes.summarizeByClaudeIdSchema),
      this.handleSummarizeByClaudeId.bind(this)
    );
    app.post(
      '/api/sessions/session-end',
      rejectForeignLoopbackBrowserWrite,
      validateBody(SessionRoutes.sessionEndSchema),
      this.handleSessionEnd.bind(this)
    );
  }

  private static readonly processingSchema = z.object({
    isProcessing: z.boolean(),
  });

  private handleProcessing = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    // Legacy callers request false to unstick processing. There is no global
    // processing flag to reset: retry existing buffered sessions instead.
    const scheduledSessions = req.body.isProcessing ? 0 : this.resumePendingSessions('processing-api', true);
    const queueDepth = this.sessionManager.getTotalQueueDepth();
    res.json({
      status: 'ok',
      isProcessing: queueDepth > 0,
      queueDepth,
      activeSessions: this.sessionManager.getActiveSessionCount(),
      scheduledSessions,
    });
  });

  /**
   * The event's source time (eventOccurredAtEpochMs on init and observation
   * bodies). A caller that sends none is a live host posting as events happen
   * (= now), like enqueuedAtEpochMs. Null, which the transcript watcher sends
   * for a line without a timestamp, means unknown and proves nothing.
   */
  private static eventOccurredAtFromBody(body: Record<string, unknown>): number | null {
    const value = body.eventOccurredAtEpochMs;
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    return value === undefined ? Date.now() : null;
  }

  /**
   * The per-session account marker (#6996), sent only by our own hooks.
   * undefined = omitted (keep the session's current/worker-wide account),
   * null = the default profile.
   */
  private static observerClaudeConfigDirFromBody(body: Record<string, unknown>): string | null | undefined {
    const value = body.observerClaudeConfigDir;
    if (value === null) return null;
    if (typeof value === 'string') return value.trim() ? value : null;
    return undefined;
  }

  /**
   * The project's mode for this prompt. A hook that read `.claude-mem.json`
   * sends `projectMode` (a mode id, or null for none). An older hook sends
   * nothing, so the worker reads the file from the request's `cwd` itself.
   */
  private static projectModeFromBody(body: Record<string, unknown>): string | undefined {
    const value = body.projectMode;
    if (typeof value === 'string') return isValidModeId(value) ? value : undefined;
    if (value === null) return undefined;
    return readProjectModeId(typeof body.cwd === 'string' ? body.cwd : undefined);
  }

  private static readonly sessionInitByClaudeIdSchema = z.object({
    contentSessionId: z.string().min(1),
    project: z.string().optional(),
    prompt: z.string().optional(),
    // A host's real user-turn ID, scoped by platform + content session.
    nativePromptId: z.string().min(1).max(256).regex(/^[^\s\x00-\x1f\x7f]+$/).optional(),
    platformSource: z.string().optional(),
    customTitle: z.string().optional(),
    // The checkout `project` was resolved from, and how (gate P1-2).
    cwd: z.string().optional(),
    projectKeySource: z.string().optional(),
    // Endpoint-ready observer model id from the host's session-init. `.catch`
    // drops a malformed value instead of failing the prompt on safeParse:
    // validateBody would otherwise turn it into a 400 before this handler runs.
    observerModel: z.string().min(1).max(200).refine(value => value.trim().length > 0).optional().catch(undefined),
    // The host provider id that selected observerModel: a map key for the
    // session's endpoints, never a model name. Same drop-don't-fail rule; it
    // must also be a single token (no whitespace or control characters).
    observerProvider: z.string().min(1).max(200).refine(value => value.trim().length > 0 && !/[\s\x00-\x1f\x7f]/.test(value)).optional().catch(undefined),
    observerClaudeConfigDir: z.string().min(1).max(4096).nullable().optional(),
    // The mode the project picked in .claude-mem.json, read by the hook; null
    // means the project picked none. Same drop-don't-fail rule.
    projectMode: z.string().max(128).nullable().optional().catch(undefined),
    // The hook can show the person a line, so this is the moment to ask about a new app.
    canNotify: z.boolean().optional().catch(undefined),
    canAddContext: z.boolean().optional().catch(undefined),
  }).passthrough();

  private static readonly observationsByClaudeIdSchema = z.object({
    contentSessionId: z.string().min(1),
    tool_name: z.string().min(1),
    native_tool_name: z.string().min(1).optional(),
    mcp_tool_name: z.string().min(1).optional(),
    tool_input: z.unknown().optional(),
    tool_response: z.unknown().optional(),
    cwd: z.string().optional(),
    agentId: z.string().optional(),
    turnProject: z.string().min(1).max(1024).optional().catch(undefined),
    agentType: z.string().optional(),
    platformSource: z.string().optional(),
    tool_use_id: z.string().optional(),
    toolUseId: z.string().optional(),
    observerClaudeConfigDir: z.string().min(1).max(4096).nullable().optional(),
    // Receipt join keys (frozen 2026-09-06). Pure pass-through onto tool_uses;
    // Claude-Mem never derives them and stores no cost field of its own.
    or_generation_id: z.string().optional(),
    orGenerationId: z.string().optional(),
    or_session_id: z.string().optional(),
    orSessionId: z.string().optional(),
  }).passthrough();

  private static readonly summarizeByClaudeIdSchema = z.object({
    contentSessionId: z.string().min(1),
    last_assistant_message: z.string().optional(),
    agentId: z.string().optional(),
    platformSource: z.string().optional(),
    observedModel: z.string().min(1).max(200).optional(),
    observedBilling: z.string().min(1).max(40).optional(),
    observerClaudeConfigDir: z.string().min(1).max(4096).nullable().optional(),
    turnProject: z.string().min(1).max(1024).optional().catch(undefined),
    // The checkout, from hosts that cannot check exclusions themselves.
    cwd: z.string().optional(),
  }).passthrough();

  private static readonly sessionEndSchema = z.object({
    contentSessionId: z.string().min(1),
    platformSource: z.string().optional(),
    reason: z.string().optional(),
    cwd: z.string().optional(),
  }).passthrough();

  private handleObservationsByClaudeId = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const {
      contentSessionId,
      tool_name,
      native_tool_name,
      mcp_tool_name,
      tool_input,
      tool_response,
      cwd,
      agentId,
      agentType,
      tool_use_id,
      toolUseId,
      or_generation_id,
      orGenerationId,
      or_session_id,
      orSessionId,
    } = req.body;
    const platformSource = this.getPlatformSourceFromRequest(req);

    const result = await ingestObservation({
      unconfirmedCodexPromptId: req.body.unconfirmedCodexPromptId,
      contentSessionId,
      toolName: tool_name,
      observerClaudeConfigDir: SessionRoutes.observerClaudeConfigDirFromBody(req.body),
      nativeToolName: native_tool_name,
      mcpToolName: mcp_tool_name,
      toolInput: tool_input,
      toolResponse: tool_response,
      cwd,
      turnProject: req.body.turnProject,
      platformSource,
      telemetryPlatformSource: typeof req.body.telemetryPlatformSource === 'string'
        ? req.body.telemetryPlatformSource : SessionRoutes.rawPlatformSourceFromRequest(req) ?? 'unknown',
      enqueuedAtEpochMs: typeof req.body.enqueuedAtEpochMs === 'number' ? req.body.enqueuedAtEpochMs : undefined,
      telemetryToolEpochMs: typeof req.body.telemetryToolEpochMs === 'number' ? req.body.telemetryToolEpochMs : undefined,
      eventOccurredAtEpochMs: SessionRoutes.eventOccurredAtFromBody(req.body),
      agentId,
      agentType,
      toolUseId: typeof tool_use_id === 'string' ? tool_use_id : (typeof toolUseId === 'string' ? toolUseId : undefined),
      orGenerationId: typeof or_generation_id === 'string' ? or_generation_id : (typeof orGenerationId === 'string' ? orGenerationId : undefined),
      orSessionId: typeof or_session_id === 'string' ? or_session_id : (typeof orSessionId === 'string' ? orSessionId : undefined),
      // Branch-scoped memory; ingest validates both.
      branch: req.body.branch,
      commitSha: req.body.commitSha,
    });

    if (!result.ok) {
      res.status(result.status ?? 500).json({ stored: false, reason: result.reason });
      return;
    }

    if ('status' in result && result.status === 'skipped') {
      res.json({ status: 'skipped', reason: result.reason });
      return;
    }

    res.json({ status: 'queued' });
  });

  private handleSummarizeByClaudeId = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const { contentSessionId, last_assistant_message, agentId, observedModel, observedBilling, cwd } = req.body;
    const outcome = await ingestSummarize({
      unconfirmedCodexPromptId: req.body.unconfirmedCodexPromptId,
      contentSessionId,
      platformSource: this.getPlatformSourceFromRequest(req),
      lastAssistantMessage: last_assistant_message,
      fromSessionEnd: req.body.fromSessionEnd === true,
      // The optional evidence cannot make an otherwise valid summary fail.
      transcriptTurn: req.body.transcriptTurn && req.socket && isTrustedMediaRead(req)
        ? transcriptTurnSchema.safeParse(req.body.transcriptTurn).data : undefined,
      enqueuedAtEpochMs: typeof req.body.enqueuedAtEpochMs === 'number' ? req.body.enqueuedAtEpochMs : undefined,
      agentId,
      observedModel,
      observedBilling,
      observerClaudeConfigDir: SessionRoutes.observerClaudeConfigDirFromBody(req.body),
      cwd,
      turnProject: req.body.turnProject,
      branch: req.body.branch,
      commitSha: req.body.commitSha,
    }, this.ingestDeps());

    if (outcome.status === 'unknown_session') {
      res.json({ status: 'skipped', reason: 'unknown_session' });
      return;
    }
    if (outcome.status === 'skipped') {
      res.json({ status: 'skipped', reason: outcome.reason });
      return;
    }
    res.json({ status: 'queued' });
  });

  private handleSessionEnd = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const outcome = await ingestSessionEnd({
      contentSessionId: req.body.contentSessionId,
      platformSource: this.getPlatformSourceFromRequest(req),
    }, this.ingestDeps());
    res.json({ status: outcome.status });
  });

  /** The route's own collaborators, so the shared ingest behaves exactly as the inline handler did. */
  private ingestDeps(): IngestContext {
    return {
      sessionManager: this.sessionManager,
      dbManager: this.dbManager,
      eventBroadcaster: this.eventBroadcaster,
      completionHandler: this.completionHandler,
      hasPendingGeneratorStart: (sessionDbId) => this.hasPendingGeneratorStart(sessionDbId),
      ensureGeneratorRunning: (sessionDbId, source) => this.ensureGeneratorRunning(sessionDbId, source),
      onTurnArchived: this.onTurnArchived,
    };
  }

  private handleSessionInitByClaudeId = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const outcome = await ingestSessionInit({
      contentSessionId: req.body.contentSessionId,
      platformSource: this.getPlatformSourceFromRequest(req),
      prompt: typeof req.body.prompt === 'string' ? req.body.prompt : undefined,
      nativePromptId: req.body.nativePromptId as string | undefined,
      project: req.body.project,
      projectKeySource: req.body.projectKeySource,
      customTitle: req.body.customTitle,
      cwd: typeof req.body.cwd === 'string' ? req.body.cwd : undefined,
      eventOccurredAtEpochMs: SessionRoutes.eventOccurredAtFromBody(req.body),
      telemetryPromptEpochMs: typeof req.body.telemetryPromptEpochMs === 'number' ? req.body.telemetryPromptEpochMs : undefined,
      telemetryPlatformSource: typeof req.body.telemetryPlatformSource === 'string'
        ? req.body.telemetryPlatformSource : SessionRoutes.rawPlatformSourceFromRequest(req),
      agentId: typeof req.body.agentId === 'string' ? req.body.agentId : undefined,
      agentType: typeof req.body.agentType === 'string' ? req.body.agentType : undefined,
      // The schema already dropped a malformed model or provider (`.catch`).
      observerModel: typeof req.body.observerModel === 'string' ? req.body.observerModel : undefined,
      observerProvider: typeof req.body.observerProvider === 'string' ? req.body.observerProvider : undefined,
      observerClaudeConfigDir: SessionRoutes.observerClaudeConfigDirFromBody(req.body),
      projectMode: SessionRoutes.projectModeFromBody(req.body),
    }, this.ingestDeps());

    switch (outcome.status) {
      case 'conflict':
        res.status(409).json({ error: outcome.error });
        return;
      case 'skipped':
        res.json(outcome.reason === 'private'
          ? { sessionDbId: outcome.sessionDbId, promptNumber: outcome.promptNumber, skipped: true, reason: 'private' }
          : { skipped: true, reason: outcome.reason });
        return;
      case 'duplicate':
        res.json({
          sessionDbId: outcome.sessionDbId,
          promptNumber: outcome.promptNumber,
          skipped: true,
          reason: 'duplicate',
          ...(outcome.nativePromptId ? { nativePromptId: outcome.nativePromptId, nativePromptCurrent: outcome.nativePromptCurrent } : {}),
          contextInjected: outcome.contextInjected,
          // A retry whose first answer was lost.
          ...this.accessRequests(req, { project: req.body.project ?? '', promptNumber: outcome.promptNumber }),
        });
        return;
      case 'initialized':
        res.json({
          sessionDbId: outcome.sessionDbId,
          promptNumber: outcome.promptNumber,
          skipped: false,
          ...(outcome.nativePromptId ? { nativePromptId: outcome.nativePromptId, nativePromptCurrent: outcome.nativePromptCurrent } : {}),
          contextInjected: outcome.contextInjected,
          ...this.teamAppAsks(req.body.canNotify === true, outcome.project),
          ...this.accessRequests(req, outcome),
          status: 'initialized',
        });
        return;
    }
  });

  /** TeamBrain access requests for this install's person, when the caller can put them in the agent's context. */
  private accessRequests(req: Request, outcome: { project: string; promptNumber: number }): { accessRequests?: string } {
    if (req.body.canAddContext !== true || req.body.agentId) return {};
    const accessRequests = takeAccessRequests(SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH), {
      contentSessionId: req.body.contentSessionId,
      project: outcome.project,
      promptNumber: outcome.promptNumber,
    });
    return accessRequests ? { accessRequests } : {};
  }

  /** Connected apps first used in a folder this install shares with a TeamBrain, each returned once. */
  private teamAppAsks(canNotify: boolean, project: string): { teamAppAsks?: string[] } {
    if (!canNotify || !teamBrainConnection(SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH))) return {};
    const teamAppAsks = takeTeamAppAsks(project);
    return teamAppAsks.length > 0 ? { teamAppAsks } : {};
  }

  private async applyTierRouting(session: NonNullable<ReturnType<typeof this.sessionManager.getSession>>): Promise<void> {
    const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
    session.simpleTierRun = false;
    if (settings.CLAUDE_MEM_TIER_ROUTING_ENABLED === 'false') {
      session.modelOverride = undefined;
      return;
    }

    session.modelOverride = undefined;

    const pending = this.sessionManager.getMessageBuffer().peekTypes(session.sessionDbId);

    if (pending.length === 0) {
      session.modelOverride = undefined;
      return;
    }

    const hasSummarize = pending.some(m => m.message_type === 'summarize');
    const allSimple = pending.every(m => isSimpleTierMessage(m.message_type, m.tool_name));

    if (hasSummarize) {
      const summaryModel = settings.CLAUDE_MEM_TIER_SUMMARY_MODEL;
      if (summaryModel) {
        session.modelOverride = summaryModel;
        logger.debug('SESSION', `Tier routing: summary model`, {
          sessionId: session.sessionDbId, model: summaryModel
        });
      }
    } else if (allSimple) {
      const simpleModel = settings.CLAUDE_MEM_TIER_SIMPLE_MODEL;
      if (simpleModel) {
        session.modelOverride = simpleModel;
        // Hold the run to the simple tier only when that tier is a different
        // model from the one a non-simple message would get; otherwise ending
        // the run at the next Bash/Edit/summarize only resends the prompt.
        session.simpleTierRun = !namesSameClaudeModel(
          resolveTierAlias(simpleModel, settings),
          resolveTierAlias(settings.CLAUDE_MEM_MODEL, settings),
        );
        logger.debug('SESSION', `Tier routing: simple model`, {
          sessionId: session.sessionDbId, model: simpleModel
        });
      }
    } else {
      session.modelOverride = undefined;
    }
  }

  /**
   * On a quota-fallback run, run Claude on CLAUDE_MEM_QUOTA_FALLBACK_MODEL.
   * Applied after tier routing so it wins for this run only; a deliberate
   * Claude-primary run, or an empty setting, keeps whatever tier routing and
   * CLAUDE_MEM_MODEL chose. Only ClaudeProvider reads modelOverride, which is
   * why the setting does nothing for any other fallback.
   */
  private applyQuotaFallbackModel(
    session: NonNullable<ReturnType<typeof this.sessionManager.getSession>>,
    provider: SelectableProvider,
    fallbackFrom: SelectableProvider | null,
  ): void {
    if (fallbackFrom === null || provider !== 'claude') return;
    const model = (SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH).CLAUDE_MEM_QUOTA_FALLBACK_MODEL ?? '').trim();
    if (!model) return;
    session.modelOverride = model;
    session.simpleTierRun = false;
    logger.info('SESSION', 'Quota fallback run uses the configured fallback model', {
      sessionId: session.sessionDbId,
      model,
      fallbackFrom,
    });
  }
}
