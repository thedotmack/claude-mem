import { assistantText } from '../../shared/assistant-text.js';
export { assistantText } from '../../shared/assistant-text.js';
import { createHash } from 'crypto';
import { DatabaseManager } from './DatabaseManager.js';
import { SessionManager } from './SessionManager.js';
import { logger } from '../../utils/logger.js';
import { SettingsDefaultsManager, type SettingsDefaults } from '../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import {
  buildInitPrompt,
  buildObservationPrompt,
  buildObservationPromptParts,
  renderObservationPrompt,
  type ObservationPromptParts,
  buildSummaryPrompt,
  buildContinuationPrompt,
  splitFramingPrompt,
} from '../../sdk/prompts.js';
import type { ActiveSession, ConversationMessage, PendingMessageWithId } from '../worker-types.js';
import type { ModeConfig } from '../domain/types.js';
import { resolveSummaryTierModel } from './model-aliases.js';
import type { SelectableProvider } from '../../ui/provider-options.js';
import type { ObserverUsageBilling } from '../../shared/observer-usage-types.js';
import { accumulateObserverUsage, normalizeObserverCallUsage, observerCallRecorder, observerUsageLogFields, type ObserverUsageSample } from './observer-usage.js';
import { DEADLINE_EXCEEDED_CODE, DEFAULT_MODEL_DISABLED_CODE, HOST_MODEL_NOT_SERVED_CODE, OWN_MODEL_NOT_SERVED_CODE, PAID_SEND_BUDGET_EXHAUSTED_CODE, SESSION_ENDPOINT_REFUSED_CODE, isClassified, paidSendOutcomeOf, type ClassifiedProviderError } from './provider-errors.js';
import { PaidSendBudget, paidSendBudgetForClaimedBatch } from './paid-send-budget.js';
import {
  shouldRecycleConversation,
  describeGenerationUsage,
  resolveConversationMaxChars,
  windowAwareConversationMaxChars,
} from '../../shared/observer-recycle.js';
import { resolveContextWindowTokens, observationFieldMaxChars, resolveObserverMaxOutputTokens } from './context-window.js';
import { recycleObserverConversation, loadSessionStartContext, openObserverGeneration, appendObserverTurn, observesBarePrompts } from './session/recycle-conversation.js';
import { optimizeObservationFields, buildFieldCompressionPrompt, type CompressedField } from './field-optimizer.js';
import { resolveFieldCondenseEnabled, resolveFieldOptimizeTimeoutMs } from './retry.js';
import { buildTelegramWrapupPrompt, type TelegramWrapupFormatterInput } from '../integrations/TelegramWrapupNotifier.js';
import type { ConversationObserverInput, ConversationObserverReply } from './conversation-observation.js';
import { freezeResponseMedia, type PreparedTurnMedia, type TurnImageRequest } from '../media/inference.js';
import { isObserverCaptureEnabled } from '../../shared/observer-capture.js';
import { canTriageClaim, shouldSummarizeObservation } from './write-triage-model.js';
import { extendObservationPrompt, queuedObservationFields } from './observation-batch.js';

import {
  processAgentResponse,
  settleProviderOutputFailure,
  confirmWithoutStorage,
  snapshotResponseContext,
  takeObserverSchemaReminder,
  isAbortError,
  type WorkerRef
} from './agents/index.js';
import { resolveSessionMode } from './session/session-mode.js';

/**
 * Normalized result returned by a concrete provider's `query()`.
 * Optional fields (costUsd, servedModel) are populated only by providers that
 * surface them; absent fields are simply not forwarded.
 */
export interface ProviderQueryResult {
  content: string;
  tokensUsed?: number;
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  cacheWriteInputTokens?: number;
  /** Real provider-reported spend in USD (only some gateways report it). */
  costUsd?: number;
  /** The model that actually served the request, when reported. */
  servedModel?: string;
  /**
   * Why generation stopped, as the provider reported it: OpenRouter's
   * finish_reason ('stop', 'length', …) or Gemini's finishReason ('STOP',
   * 'MAX_TOKENS', …). 'length' / 'MAX_TOKENS' mean the output-token cap cut
   * the reply off (#3868).
   */
  finishReason?: string;
  /**
   * The request labels of the images the accepted request actually carried.
   * Empty when the turn had images but was sent (or resent) text-only; absent
   * when the turn had none.
   */
  deliveredImageLabels?: string[];
}

/** A billed provider failure must never enter the ordinary empty-text retry path. */
type ObserverTurnResult = ProviderQueryResult & { outputFailure?: true };

/**
 * What one request is and whose it is. OpenRouterProvider sends it to
 * OpenRouter-family endpoints as `session_id` and `trace`. The usage sink
 * stays local.
 */
export interface ObserverRequestLabel {
  kind: 'init' | 'observation' | 'summary' | 'field_compression' | 'telegram_wrapup' | 'conversation_observation' | 'history_replay';
  /** anonymousSessionId() of the observed session. */
  sessionId: string;
  /**
   * session.observerGenerationId when the request belongs to an observer
   * generation. Absent for the wrap-up, which belongs to none.
   */
  generationId?: string;
  onUsage?: (sample: ObserverUsageSample, servedModel: string | undefined) => void;
  /**
   * The live session behind the request, for a provider that waits for an
   * agent slot before sending: its abort cancels the wait, and its database id
   * is what SessionRoutes looks a parked session up by. Local only, never sent.
   */
  slotOwner?: { sessionDbId: number; signal: AbortSignal };
}

/**
 * The observed session's id as a provider sees it: a one-way hash, so the
 * session id itself never leaves the machine. Derived rather than stored,
 * because it must hold for the whole session and the session object does
 * not: an idle generator drops it and the next tool call builds a new one.
 */
export function anonymousSessionId(contentSessionId: string): string {
  return createHash('sha256').update(`claude-mem observed session:${contentSessionId}`).digest('hex');
}

/** The label for a request made for the session's current observer generation. */
function generationLabel(session: ActiveSession, kind: ObserverRequestLabel['kind']): ObserverRequestLabel {
  return {
    kind,
    sessionId: anonymousSessionId(session.contentSessionId),
    generationId: session.observerGenerationId,
    slotOwner: { sessionDbId: session.sessionDbId, signal: session.abortController.signal },
  };
}

/** The first user turn of an observer request when the framing prompt carries no request block. */
const OBSERVER_KICKOFF = 'Start observing the primary session.';

/** One message of an OpenAI-shaped `/chat/completions` request. */
export interface OpenAIChatMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

/** Sent when every turn is empty, so a request never carries `messages: []`. */
const EMPTY_HISTORY_FALLBACK = '(context unavailable)';


/**
 * Shared scaffolding for OpenAI-compatible, multi-turn HTTP providers
 * (Gemini, OpenRouter). The session lifecycle — synthetic memory-session-id
 * generation, init/continuation prompt, the observation/summary message loop,
 * cumulative token accounting, abort-aware error handling, and bounded
 * generations — is identical between them. Per-provider differences (config
 * resolution, request shape, token estimation, usage/cost reporting) are
 * supplied by abstract members.
 */
export abstract class OpenAICompatibleProvider<TConfig extends { apiKey: string; model: string; plainText?: boolean; summaryModel?: string }> {
  protected dbManager: DatabaseManager;
  protected sessionManager: SessionManager;

  /** Human-readable provider name passed to logging + processAgentResponse. */
  protected abstract readonly providerName: string;
  /** Prefix for the synthetic memorySessionId (e.g. 'gemini', 'openrouter'). */
  protected abstract readonly syntheticIdPrefix: string;
  protected readonly observerUsageProvider?: SelectableProvider;
  /**
   * When a query returns empty content for an observation/summary message:
   * OpenRouter still calls processAgentResponse('') (forwards the empty batch
   * to the parser/recovery path); Gemini skips it and logs a warning. This flag
   * preserves that per-provider divergence.
   */
  protected abstract readonly forwardEmptyMessageResponse: boolean;

  constructor(dbManager: DatabaseManager, sessionManager: SessionManager) {
    this.dbManager = dbManager;
    this.sessionManager = sessionManager;
  }

  protected observerUsageBilling(_config: TConfig): ObserverUsageBilling {
    return 'unknown';
  }

  private observerRequestLabel(session: ActiveSession, kind: ObserverRequestLabel['kind'], config: TConfig): ObserverRequestLabel {
    const label = generationLabel(session, kind);
    const provider = this.observerUsageProvider;
    if (provider) {
      const record = observerCallRecorder(() => this.dbManager.getSessionStore().db, {
        sessionDbId: session.sessionDbId, provider, billing: this.observerUsageBilling(config), model: config.model || null,
      });
      label.onUsage = (sample, servedModel) => {
        const usage = normalizeObserverCallUsage(sample, 'gross-input');
        // App-server reports the aggregate for the isolated turn.
        if (provider === 'codex') usage.hasReportedUsage = false;
        record(usage, servedModel);
      };
    }
    return label;
  }

  /** Resolve API key, model, and any per-provider request parameters. */
  protected abstract getConfig(): TConfig;

  /**
   * Resolve the config for one live session. The default is the provider's
   * global config; a provider may narrow it with per-session state (e.g. the
   * endpoint-ready observer model id Task 4 parks on the session).
   *
   * The optional host context lets a provider resolve per-project model
   * settings for observation and summary turns without changing init or
   * availability resolution.
   */
  protected configForSession(session: ActiveSession, host?: { cwd?: string }): TConfig {
    void session;
    void host;
    return this.getConfig();
  }

  /** Throw a provider-specific "API key not configured" error. */
  protected abstract missingApiKeyError(): Error;

  /**
   * Whether an empty API key is a misconfiguration for this provider.
   *
   * True for every hosted endpoint, and the default so Gemini and OpenRouter
   * keep failing fast exactly as before. A local OpenAI-compatible server
   * (Ollama, LM Studio, an unauthenticated vLLM) accepts any bearer token or
   * none, so for those an empty key is the correct configuration and must not
   * be treated as an unconfigured provider.
   */
  protected requiresApiKey(_config: TConfig): boolean {
    return true;
  }

  /**
   * A provider whose pinned config cannot serve an init request while a later
   * turn may resolve one returns true here. The init prompt still seeds the
   * generation; only the doomed request is skipped. Default false keeps every
   * other provider's init exactly as it was.
   */
  protected deferInitRequest(_config: TConfig): boolean {
    return false;
  }

  /**
   * Issue the actual HTTP request and normalize its response.
   * `perAttemptTimeoutMs` overrides the CLAUDE_MEM_LLM_TIMEOUT_MS per-attempt
   * deadline for callers racing their own, longer deadline (the field pass).
   * `paidSendBudget` is the claimed batch's allowance (absent for an init
   * turn, a field condensation or a wrap-up, which are not batches); its
   * clientAttemptId goes out as `x-client-request-id`. `label` says what the
   * request is (ObserverRequestLabel).
   */
  protected abstract query(
    history: ConversationMessage[],
    config: TConfig,
    signal?: AbortSignal,
    perAttemptTimeoutMs?: number,
    paidSendBudget?: PaidSendBudget,
    label?: ObserverRequestLabel,
    /**
     * This observation turn's image side refs. Passed only by the observation
     * path, never by summary, wrap-up or condensation requests, and never
     * stored in history. Providers without image support ignore it.
     */
    turnImages?: TurnImageRequest,
  ): Promise<ProviderQueryResult>;

  /**
   * The current observation turn's images, when this provider and its
   * configured endpoint qualify for image input. The default sends none.
   */
  protected async prepareObservationMedia(
    _session: ActiveSession,
    _messages: PendingMessageWithId[],
    _config: TConfig,
  ): Promise<PreparedTurnMedia | null> {
    return null;
  }

  /**
   * One bounded, standalone call that condenses an oversized tool payload.
   *
   * Issued off to the side with its own single-message history: adding it to
   * `session.conversationHistory` would grow the very conversation the recycle
   * logic exists to bound.
   */
  private async compressField(
    text: string,
    budgetChars: number,
    config: TConfig,
    signal: AbortSignal,
    deadlineMs?: number,
    label?: ObserverRequestLabel,
    paidSendBudget?: PaidSendBudget,
  ): Promise<CompressedField | null> {
    if (!isObserverCaptureEnabled(SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH))) {
      return null;
    }
    // The field pass races `deadlineMs` (CLAUDE_MEM_FIELD_OPTIMIZE_TIMEOUT_MS).
    // Without it the request keeps the LLM per-attempt default, and a longer
    // field knob would never take effect on this path (#4134).
    const result = await this.query(
      [{ role: 'user', content: buildFieldCompressionPrompt(text, budgetChars) }],
      config,
      signal,
      deadlineMs,
      paidSendBudget,
      label,
    );
    if (!result.content) return null;
    return { text: result.content, truncated: result.finishReason === 'length' || result.finishReason === 'MAX_TOKENS' };
  }

  /**
   * The output-token cap a field-compression request is sent with, so the
   * condense prompt never asks for more than it can carry. The HTTP providers
   * send CLAUDE_MEM_OBSERVER_MAX_OUTPUT_TOKENS on every request; one that sends
   * no cap returns undefined and keeps the field-cap budget.
   */
  protected fieldCompressionMaxOutputTokens(): number | undefined {
    return resolveObserverMaxOutputTokens();
  }

  /**
   * The model a summary-tier turn pays for. A provider whose endpoint has
   * already refused an id can narrow the choice; `model-aliases` keeps the one
   * precedence rule for everyone else.
   */
  protected resolveSummaryModel(config: TConfig, settings: SettingsDefaults): string {
    return resolveSummaryTierModel(config.model, settings, config.summaryModel);
  }

  /** The config of a request outside the session's own turns: a wrap-up or a conversation observation. */
  protected standaloneConfig(_sessionDbId: number, activeModelId?: string): TConfig {
    const config = this.getConfig();
    return { ...config, model: activeModelId ?? config.model };
  }

  /** Format a stored summary through this provider's normal summary-model query path. */
  async formatTelegramWrapup(
    input: TelegramWrapupFormatterInput,
    activeModelId?: string,
  ): Promise<string> {
    const config = this.standaloneConfig(input.sessionDbId, activeModelId);
    if (!config.apiKey && this.requiresApiKey(config)) {
      throw this.missingApiKeyError();
    }
    const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
    const model = this.resolveSummaryModel(config, settings);
    const summaryConfig = { ...config, model, plainText: true };
    const result = await this.query(
      [{ role: 'user', content: buildTelegramWrapupPrompt(input.summaryText) }],
      summaryConfig,
      undefined,
      undefined,
      undefined,
      { kind: 'telegram_wrapup', sessionId: anonymousSessionId(input.contentSessionId) },
    );
    if (!result.content?.trim()) {
      const error = new Error(`${this.providerName} returned no text for the Telegram wrap-up`);
      logger.error('TELEGRAM', error.message, { sessionId: input.sessionDbId, model }, error);
      throw error;
    }
    return result.content;
  }

  /**
   * One TITANS conversation-observation request (worker/conversation-observation.ts)
   * on the summary-tier model. Its budget is one paid send: no in-place retry
   * and no resume, so a failure costs this turn's observation and nothing later.
   */
  async observeConversation(
    input: ConversationObserverInput,
    activeModelId?: string,
  ): Promise<ConversationObserverReply> {
    const config = this.standaloneConfig(input.sessionDbId, activeModelId);
    if (!config.apiKey && this.requiresApiKey(config)) {
      throw this.missingApiKeyError();
    }
    const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
    const model = this.resolveSummaryModel(config, settings);
    const label: ObserverRequestLabel = {
      kind: input.purpose ?? 'conversation_observation', sessionId: anonymousSessionId(input.contentSessionId),
    };
    const provider = this.observerUsageProvider;
    // A history replay reports the tokens of its requests: the counts the endpoint sent, never an estimate.
    let reported = undefined as ConversationObserverReply['usage'];
    const count = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : undefined;
    const keep = (sample: ObserverUsageSample) => {
      if (input.purpose) reported = { inputTokens: count(sample.inputTokens), outputTokens: count(sample.outputTokens) };
    };
    if (provider) {
      // Record what the TITANS call cost, like every other observer call.
      const record = observerCallRecorder(() => this.dbManager.getSessionStore().db, {
        sessionDbId: input.sessionDbId, provider, billing: this.observerUsageBilling(config), model: model || null,
      });
      label.onUsage = (sample, servedModel) => {
        keep(sample);
        const usage = normalizeObserverCallUsage(sample, 'gross-input');
        if (provider === 'codex') usage.hasReportedUsage = false;
        record(usage, servedModel);
      };
    } else if (input.purpose) {
      label.onUsage = sample => keep(sample);
    }
    const result = await this.query(
      [{ role: 'user', content: input.prompt }],
      { ...config, model },
      undefined,
      undefined,
      new PaidSendBudget(0, 1),
      label,
    );
    return { text: result.content ?? '', model: result.servedModel, provider, ...(reported ? { usage: reported } : {}) };
  }

  /** Estimate token count for a single message body. */
  protected abstract estimateTokens(text: string): number;

  /** Build the session.lastUsage value from a query result. */
  protected abstract buildLastUsage(result: ProviderQueryResult): ActiveSession['lastUsage'];

  /** Hook for per-session setup that runs once config is resolved (e.g. endpointClass). */
  protected prepareSessionExtras(_session: ActiveSession, _config: TConfig): void {}

  /**
   * The system anchor for a request, and the turns sent after it (#3868).
   *
   * A generation's framing prompt carries the observer's instructions and the
   * output schema. Sent as a user turn, a small model loses the schema as the
   * conversation grows, and the batch comes back schema-less. Its instructions
   * go out as the system message instead, and its user-request block (or a
   * fixed kickoff) stays the first user turn, so every request, the init one
   * included, carries at least one user message. A history with no framing
   * prompt (a standalone field condensation or wrap-up request) is sent as is.
   */
  protected anchorFraming(history: ConversationMessage[]): { system: string | null; turns: ConversationMessage[] } {
    const first = history[0];
    if (!first?.framing) {
      return { system: null, turns: history };
    }
    const { instructions, userRequest } = splitFramingPrompt(first.content);
    return {
      system: instructions,
      turns: [{ role: 'user', content: userRequest ?? OBSERVER_KICKOFF }, ...history.slice(1)],
    };
  }

  /**
   * The chat messages for an OpenAI-shaped request. An observer generation's
   * framing prompt goes out as the system message and its user request as the
   * first user turn (anchorFraming). After it, empty turns are dropped,
   * consecutive same-role turns are merged and a leading assistant turn is
   * skipped (#3491): the strict chat templates behind vLLM, Ollama and LM
   * Studio reject all three, and an empty init reply or an empty observation
   * reply produces them. A request never carries an empty message list.
   */
  protected conversationToOpenAIMessages(history: ConversationMessage[]): OpenAIChatMessage[] {
    const { system, turns } = this.anchorFraming(history);
    const anchor: OpenAIChatMessage[] = system ? [{ role: 'system', content: system }] : [];

    let newestNonEmptyContent: string | null = null;
    for (const msg of turns) {
      const trimmed = msg.content.trim();
      if (trimmed.length > 0) {
        newestNonEmptyContent = trimmed;
      }
    }

    const messages: OpenAIChatMessage[] = [];
    for (const msg of turns) {
      const trimmed = msg.content.trim();
      if (!trimmed) {
        continue;
      }

      const role = msg.role === 'assistant' ? 'assistant' : 'user';
      if (messages.length === 0 && role === 'assistant') {
        continue;
      }

      const previous = messages[messages.length - 1];
      if (previous?.role === role) {
        previous.content = `${previous.content}\n\n${msg.content}`;
      } else {
        messages.push({ role, content: msg.content });
      }
    }

    if (messages.length === 0) {
      return [...anchor, {
        role: 'user',
        content: newestNonEmptyContent ?? EMPTY_HISTORY_FALLBACK,
      }];
    }

    return [...anchor, ...messages];
  }

  /**
   * The observer model's context window in tokens (#3625). This default knows
   * only the CLAUDE_MEM_OBSERVER_CONTEXT_WINDOW override and the fallback;
   * providers with a model map or catalogue override it.
   */
  protected resolveContextWindow(config: TConfig): Promise<number> {
    return resolveContextWindowTokens('openrouter', config.model);
  }

  /**
   * Character budget for one observer generation: operator-overridable (#3800)
   * and never more than half this generation's model window (#3625). A caller
   * that will pay with a different model (summary tier) passes that model's
   * window explicitly instead of the session's observation-model window.
   */
  protected conversationMaxChars(session: ActiveSession, windowTokens?: number): number {
    return windowAwareConversationMaxChars(
      resolveConversationMaxChars(
        SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH).CLAUDE_MEM_OBSERVER_MAX_CONVERSATION_CHARS
      ),
      windowTokens ?? session.observerContextWindowTokens,
    );
  }

  async startSession(session: ActiveSession, worker?: WorkerRef): Promise<void> {
    const config = this.configForSession(session);
    const { apiKey, model } = config;
    session.lastModelId = model;
    this.prepareSessionExtras(session, config);

    if (!apiKey && this.requiresApiKey(config)) {
      throw this.missingApiKeyError();
    }

    if (!session.memorySessionId) {
      const persistedMemorySessionId = this.dbManager.getSessionById(session.sessionDbId).memory_session_id;
      const syntheticIdPrefix = `${this.syntheticIdPrefix}-${session.contentSessionId}-`;

      // This is the durable database identity, not a provider resume token.
      // Replacing it on a provider switch cascades stored memories to a new
      // id while leaving their content hashes keyed to the old one, so exact
      // redelivery creates duplicates. Keep the identity once registered.
      if (persistedMemorySessionId) {
        session.memorySessionId = persistedMemorySessionId;
        logger.info('SESSION', `MEMORY_ID_REUSED | sessionDbId=${session.sessionDbId} | provider=${this.providerName}`);
      } else {
        const syntheticMemorySessionId = `${syntheticIdPrefix}${Date.now()}`;
        session.memorySessionId = syntheticMemorySessionId;
        this.dbManager.getSessionStore().updateMemorySessionId(session.sessionDbId, syntheticMemorySessionId);
        logger.info('SESSION', `MEMORY_ID_GENERATED | sessionDbId=${session.sessionDbId} | provider=${this.providerName}`);
      }
    }

    // Resolved once per generation: the generation budget and the per-field
    // cap both scale with the model's window (#3625).
    session.observerContextWindowTokens = await this.resolveContextWindow(config);

    const mode = resolveSessionMode(session);
    // Seed the generation with what this session already observed, so a
    // conversation that starts partway through (a recycle, or a resume after a
    // quota pause) continues from the memory rather than from nothing (#3800).
    const priorContext = await loadSessionStartContext(session);
    // Prompt 0 means no user_prompts row exists for this session (a
    // transcript-ingested turn with no anchor). Treat it, like the genuine
    // first prompt, as an init rather than an empty continuation the model
    // rejects as prose (#3653).
    const initPrompt = session.lastPromptNumber <= 1
      ? buildInitPrompt(session.project, session.contentSessionId, session.userPrompt, mode, priorContext)
      : buildContinuationPrompt(session.userPrompt, session.lastPromptNumber, session.contentSessionId, mode, priorContext);

    // Every request re-sends the history, so a restart must not carry the
    // previous attempt's turns into the new generation.
    openObserverGeneration(session, initPrompt);

    // By default the init prompt is not a request of its own: it stays the
    // generation's opening user turn, and the first observation or summary
    // request carries it (consecutive user turns merge on the wire).
    if (observesBarePrompts() && !this.deferInitRequest(config)) {
      if (await this.stopIfCaptureDisabled(session)) return;
      try {
        session.lastPromptSentAt = Date.now();
        session.lastGeneratorSource = 'init';
        const initResponse = await this.queryObserverTurn(session, config, paidSendBudgetForClaimedBatch(session), 'init');
        this.handleInitResponse(initResponse, session, model);
      } catch (error: unknown) {
        if (await this.recycleOnContextOverflow(error, session, worker)) return;
        // Classified errors are logged once, at SessionRoutes' `Observer failed`
        // line; here they're debug-level so one failure isn't five error lines.
        if (isClassified(error)) {
          logger.debug('SDK', `${this.providerName} init query failed`, { sessionId: session.sessionDbId, model, kind: error.kind }, error);
        } else if (error instanceof Error) {
          logger.error('SDK', `${this.providerName} init query failed`, { sessionId: session.sessionDbId, model }, error);
        } else {
          logger.error('SDK', `${this.providerName} init query failed with non-Error`, { sessionId: session.sessionDbId, model }, new Error(String(error)));
        }
        return this.handleSessionError(error, session, worker);
      }
    }

    try {
      await this.runMessageLoop(session, worker, mode);
    } catch (error: unknown) {
      if (await this.recycleOnContextOverflow(error, session, worker)) return;
      if (isClassified(error)) {
        logger.debug('SDK', `${this.providerName} message loop failed`, { sessionId: session.sessionDbId, model, kind: error.kind }, error);
      } else if (error instanceof Error) {
        logger.error('SDK', `${this.providerName} message loop failed`, { sessionId: session.sessionDbId, model }, error);
      } else {
        logger.error('SDK', `${this.providerName} message loop failed with non-Error`, { sessionId: session.sessionDbId, model }, new Error(String(error)));
      }
      return this.handleSessionError(error, session, worker);
    }

    const sessionDuration = Date.now() - session.startTime;
    logger.success('SDK', `${this.providerName} agent completed`, {
      sessionId: session.sessionDbId,
      duration: `${(sessionDuration / 1000).toFixed(1)}s`,
      historyLength: session.conversationHistory.length,
      ...observerUsageLogFields(session)
    });
  }

  private async runMessageLoop(
    session: ActiveSession,
    worker: WorkerRef | undefined,
    mode: ModeConfig
  ): Promise<void> {
    let lastCwd: string | undefined;
    // Budgets are resolved once at generation start, but a session can pick a
    // different model between two queued turns. Track the model they were
    // resolved for so a switch to a smaller window shrinks the field caps and
    // the retire threshold before the next request is built.
    let budgetModel: string | undefined = session.lastModelId;

    const messageIterator = session.transientMessageSource
      ? session.transientMessageSource.getMessageIterator()
      : this.sessionManager.getMessageIterator(session.sessionDbId);
    for await (const message of messageIterator) {
      session.pendingAgentId = message.agentId ?? null;
      session.pendingAgentType = message.agentType ?? null;

      if (message.cwd) {
        lastCwd = message.cwd;
      }
      const originalTimestamp = session.earliestPendingTimestamp;
      // Resolve the config for THIS turn, with the live working directory so
      // host/project model resolution applies only to observation and summary
      // turns. The init config and session.lastModelId stay pinned to
      // startSession. Resolving per message also lets a model selected in the
      // host session between two queued inputs reach the second request.
      // Synchronous and side-effect free — the buffer, paid-send budget, dedup
      // and generator lifecycle are untouched.
      const observationConfig = this.configForSession(session, { cwd: lastCwd });
      // Re-apply the per-session extras (Codex: abort signal + sessionDbId) to
      // THIS turn's freshly resolved config. getConfig() returns a new object,
      // so without this the observation/summary request loses cancellation and
      // per-session fault accounting even though startSession prepared its own
      // config. Idempotent for providers whose hook only sets endpointClass.
      this.prepareSessionExtras(session, observationConfig);

      if (observationConfig.model !== budgetModel) {
        session.observerContextWindowTokens = await this.resolveContextWindow(observationConfig);
        session.abortController.signal.throwIfAborted();
        budgetModel = observationConfig.model;
        // Wrap-ups, session status and error/cancellation records read
        // lastModelId rather than the per-turn config. Keep them on the
        // model that actually serves this turn so a switch is not billed
        // (or logged) under the previous one. The host-resolved config is
        // the one that serves the turn, so it drives all three values.
        session.lastModelId = observationConfig.model || session.lastModelId;
      }

      if (message.type === 'observation') {
        if (!(await this.processObservationMessage(session, message, worker, observationConfig, originalTimestamp, lastCwd))) return;
      } else if (message.type === 'summarize') {
        if (!(await this.processSummaryMessage(session, message, worker, observationConfig, mode, originalTimestamp, lastCwd))) return;
      }
    }
  }

  private handleInitResponse(
    initResponse: ProviderQueryResult,
    session: ActiveSession,
    model: string
  ): void {
    // The init turn is billed whether or not its reply carried any text.
    accumulateObserverUsage(session, initResponse);

    if (!initResponse.content && !this.forwardEmptyMessageResponse) {
      logger.error('SDK', `Empty ${this.providerName} init response - session may lack context`, {
        sessionId: session.sessionDbId, model
      });
      return;
    }

    // The init prompt carries the user's request and no tool call, so nothing in
    // its reply can be an observation of this session — an <observation> here was
    // invented from <user_request> alone and would be stored as memory for work
    // that never happened. Keep the turn so role alternation holds, but never
    // hand it to the storage path.
    session.conversationHistory.push({ role: 'assistant', content: initResponse.content || '' });
  }

  /**
   * A provider that extends an observation turn with more queued work
   * (observation batching) must not send, or keep processing, after the
   * session aborted: its extra claims would otherwise ride on a turn nobody
   * waits for.
   */
  protected readonly rejectAbortedObservation: boolean = false;

  /** Whether this live request should skip optional field model calls. */
  protected preferBoundedFields(_session: ActiveSession): boolean {
    return false;
  }

  /** Providers may extend an observation request with immediately available work. */
  protected observationTurnPrompt(session: ActiveSession, first: PendingMessageWithId, prompt: ObservationPromptParts): string {
    const fieldMaxChars = observationFieldMaxChars(session.observerContextWindowTokens);
    const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
    return extendObservationPrompt(first, {
      count: this.observationBatchSize(),
      // The first event keeps its normal condensation/rendering path: the
      // batch budget only bounds the events appended after it.
      firstPrompt: renderObservationPrompt(prompt),
      claim: (accepts, mayPassOver) => session.transientMessageSource
        ? session.transientMessageSource.claimNextObservation(accepts)
        : this.sessionManager.claimNextObservation(session.sessionDbId, accepts, mayPassOver),
      render: candidate => buildObservationPrompt({
        id: candidate._persistentId,
        tool_name: candidate.tool_name!,
        ...queuedObservationFields(candidate, fieldMaxChars, settings.CLAUDE_MEM_SANITIZE_PAYLOADS !== 'false'),
        created_at_epoch: candidate._originalTimestamp,
        cwd: candidate.cwd,
      }, fieldMaxChars),
      // Oversized fields need their own asynchronous condensation pass, and
      // media is prepared for the first event only: an event carrying images
      // always gets its own turn rather than being batched text-only.
      needsOwnPass: candidate => Boolean(candidate.mediaRefs?.length)
        || [candidate.tool_input, candidate.tool_response].some(field =>
          (JSON.stringify(field, null, 2) ?? '').length > fieldMaxChars),
      // Add events only within two window-aware field caps, the size one
      // event's prompt can already reach, so a fresh generation still fits.
      fits: (addition, combined) => combined.length + 2 + addition.length <= 2 * fieldMaxChars,
    });
  }

  /**
   * Queued same-context events one observation prompt may carry; 1 keeps one
   * event per prompt. A provider with its own setting overrides this.
   */
  protected observationBatchSize(): number {
    return 1;
  }

  private async processObservationMessage(
    session: ActiveSession,
    message: PendingMessageWithId,
    worker: WorkerRef | undefined,
    config: TConfig,
    originalTimestamp: number | null,
    lastCwd: string | undefined
  ): Promise<boolean> {
    if (await this.stopIfCaptureDisabled(session)) return false;
    if (!session.memorySessionId) {
      throw new Error('Cannot process observations: memorySessionId not yet captured. This session may need to be reinitialized.');
    }

    // Retire a full generation BEFORE sending, so the request that would cross
    // the ceiling is never paid for. The batch is preserved and drained by the
    // fresh generation the next ingest starts (#3800).
    const maxChars = this.conversationMaxChars(session);
    if (shouldRecycleConversation(session.conversationHistory, maxChars, session.lastContextTokens)) {
      // Transient runs cannot resume after a generator exit. Before paying for
      // the next batch, reopen just the approved frame of this same turn.
      // Keep the original queue, abort signal, admission and fixed budget.
      // A rejected request still takes the ordinary failure path.
      const frame = session.conversationHistory[0];
      if (session.isTransientRecovery && session.transientMessageSource && session.fixedPaidSendBudget
          && session.conversationHistory.length > 1 && frame?.framing && frame.role === 'user'
          && session.observerPromptNumber === session.lastPromptNumber
          && message.prompt_number === session.lastPromptNumber
          && !shouldRecycleConversation([frame], maxChars)) {
        openObserverGeneration(session, frame.content);
      } else {
        await recycleObserverConversation(
          session,
          this.sessionManager,
          worker,
          'budget',
          describeGenerationUsage(session.conversationHistory, session.lastContextTokens),
        );
        return true;
      }
    }

    // An oversized payload is condensed by a bounded model pass before the
    // prompt is built, so the observation carries a summary of the whole field
    // rather than a head/tail slice with the middle cut out (#3800). The field
    // cap scales with the model's window (#3625).
    // A newer user prompt may arrive while the payload is being condensed.
    let responseContext = {
      ...snapshotResponseContext(session),
      project: message.captureProject ?? session.project,
      promptNumber: message.prompt_number ?? session.lastPromptNumber,
    };
    const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
    const sanitize = settings.CLAUDE_MEM_SANITIZE_PAYLOADS !== 'false';
    // Decide only the current claim. A later edit must never share its skip receipt.
    if (settings.CLAUDE_MEM_WRITE_TRIAGE_MODEL === 'true' && canTriageClaim(session, message._persistentId)) {
      const { signal } = session.abortController;
      const triage = await shouldSummarizeObservation({
        ...message, isTransientRecovery: session.isTransientRecovery, fixedPaidSendBudget: session.fixedPaidSendBudget,
      }, settings, undefined, signal);
      if (await this.stopIfCaptureDisabled(session)) return false;
      if (triage.decision === 'abort' || signal.aborted || !canTriageClaim(session, message._persistentId)) return false;
      if (triage.decision === 'skip') {
        await confirmWithoutStorage(session, responseContext, this.dbManager, this.sessionManager, worker);
        this.sessionManager.recordTriageModelSkipped();
        return true;
      }
    }
    const fieldMaxChars = observationFieldMaxChars(session.observerContextWindowTokens);
    const optimized = await optimizeObservationFields(
      { toolInput: message.tool_input, toolOutput: message.tool_response },
      (text, budgetChars, signal, deadlineMs) => this.compressField(
        text, budgetChars, config, AbortSignal.any([signal, session.abortController.signal]),
        deadlineMs, this.observerRequestLabel(session, 'field_compression', config), session.fixedPaidSendBudget,
      ),
      { sessionDbId: session.sessionDbId, toolName: message.tool_name },
      fieldMaxChars,
      resolveFieldOptimizeTimeoutMs,
      session.observerContextWindowTokens,
      () => this.fieldCompressionMaxOutputTokens(),
      () => !this.preferBoundedFields(session) && resolveFieldCondenseEnabled(),
      sanitize,
    );
    // A cancelled field pass falls back to its raw value. Its ended session
    // must not turn that fallback into another paid observation request.
    session.abortController.signal.throwIfAborted();
    if (await this.stopIfCaptureDisabled(session)) return false;

    const obsPrompt = buildObservationPromptParts({
      id: 0,
      tool_name: message.tool_name!,
      tool_input: JSON.stringify(optimized.toolInput),
      tool_output: JSON.stringify(optimized.toolOutput),
      created_at_epoch: originalTimestamp ?? Date.now(),
      cwd: message.cwd
    }, fieldMaxChars, takeObserverSchemaReminder(session));
    // Bounded per-turn side refs: loaded here, sent with this request only,
    // and released when the turn returns. History keeps the string turn.
    let turnMedia = message.mediaRefs?.length ? await this.prepareObservationMedia(session, [message], config) : null;
    if (turnMedia) {
      responseContext = { ...responseContext, media: freezeResponseMedia(turnMedia, turnMedia.images.length > 0) };
    }

    if (await this.stopIfCaptureDisabled(session)) {
      if (turnMedia) turnMedia.images.forEach(image => { image.dataUrl = ''; });
      return false;
    }
    const turnPrompt = this.observationTurnPrompt(session, message, obsPrompt);
    if (this.rejectAbortedObservation) session.abortController.signal.throwIfAborted();
    const previousPromptNumber = session.observerPromptNumber;
    appendObserverTurn(session, message, turnPrompt);

    // Keep completed turns unchanged within this bounded generation so every
    // request preserves the provider's cached prefix. Retire the generation
    // through the existing budget/overflow paths rather than rewriting it.

    session.lastPromptSentAt = Date.now();
    session.lastGeneratorSource = 'ingest';
    let obsResponse: ObserverTurnResult;
    try {
      obsResponse = await this.queryObserverTurn(
        session, config, paidSendBudgetForClaimedBatch(session), 'observation',
        turnMedia?.images.length ? { images: turnMedia.images, maxBodyBytes: turnMedia.maxBodyBytes } : undefined,
      );
    } finally {
      // Clear the derivative bytes as soon as the request settles.
      if (turnMedia) turnMedia.images.forEach(image => { image.dataUrl = ''; });
    }
    if (turnMedia && responseContext.media?.imagesDelivered) {
      // Only images the accepted request carried can be inspected; a
      // text-only send or resend marks none.
      const delivered = obsResponse.deliveredImageLabels ?? [];
      responseContext = { ...responseContext, media: freezeResponseMedia(turnMedia, delivered.length > 0, delivered) };
    }
    turnMedia = null;

    // Billed usage counts even when the reply came back empty.
    accumulateObserverUsage(session, obsResponse);
    this.recordMeasuredContext(session, obsResponse);
    // Both sides or nothing: a backend reporting only one of the two counts
    // must not produce a half-real event (input=0 → compression_ratio 0.0).
    session.lastUsage = this.buildLastUsage(obsResponse);
    const tokensUsed = obsResponse.tokensUsed || 0;
    // Billed above either way; an aborted session's reply is not stored.
    if (this.rejectAbortedObservation) session.abortController.signal.throwIfAborted();

    // The assistant turn is appended once, by processAgentResponse below.
    // Appending it here too stored every reply twice (#3619), inflating the
    // window — and therefore every subsequent request — by ~50%.
    if (obsResponse.outputFailure) {
      await settleProviderOutputFailure(session, previousPromptNumber, responseContext, this.dbManager, this.sessionManager, worker);
    } else if (obsResponse.content || this.forwardEmptyMessageResponse) {
      // Scoped to this reply: processAgentResponse consumes and clears it.
      session.lastFinishReason = obsResponse.finishReason ?? null;
      await processAgentResponse(
        obsResponse.content || '', session, this.dbManager, this.sessionManager,
        worker, tokensUsed, originalTimestamp, this.providerName, lastCwd, obsResponse.servedModel, responseContext
      );
    } else {
      logger.warn('SDK', `Empty ${this.providerName} observation response, leaving queue intact`, {
        sessionId: session.sessionDbId
      });
    }
    return true;
  }

  private async processSummaryMessage(
    session: ActiveSession,
    message: PendingMessageWithId,
    worker: WorkerRef | undefined,
    config: TConfig,
    mode: ModeConfig,
    originalTimestamp: number | null,
    lastCwd: string | undefined
  ): Promise<boolean> {
    if (await this.stopIfCaptureDisabled(session)) return false;
    if (!session.memorySessionId) {
      throw new Error('Cannot process summary: memorySessionId not yet captured. This session may need to be reinitialized.');
    }

    // Resolve the paying model FIRST: tier routing (and the host's smallModel)
    // can pick a summary window narrower than the observation one.
    const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
    const summaryModel = this.resolveSummaryModel(config, settings);
    const summaryConfig = summaryModel === config.model ? config : { ...config, model: summaryModel, summaryTurn: true as const };
    if (summaryConfig !== config) {
      logger.debug('SESSION', 'Tier routing: summary model', {
        sessionId: session.sessionDbId, model: summaryModel
      });
    }

    // Same pre-send ceiling as observations, measured against the window of
    // the model that will actually pay for this summary. A session that
    // switches to a smaller model can already hold a history that fit the old
    // window; the summary must not be paid for before the generation is
    // retired and its work returns through the normal live handoff.
    const summaryWindowTokens = await this.resolveContextWindow(summaryConfig);
    session.abortController.signal.throwIfAborted();
    if (shouldRecycleConversation(session.conversationHistory, this.conversationMaxChars(session, summaryWindowTokens), session.lastContextTokens)) {
      await recycleObserverConversation(
        session,
        this.sessionManager,
        worker,
        'budget',
        describeGenerationUsage(session.conversationHistory, session.lastContextTokens),
      );
      return true;
    }

    const project = message.captureProject ?? session.project;
    const summaryPrompt = buildSummaryPrompt({
      id: session.sessionDbId,
      memory_session_id: session.memorySessionId,
      project,
      user_prompt: session.userPrompt,
      last_assistant_message: message.last_assistant_message || ''
    }, mode);
    const responseContext = {
      ...snapshotResponseContext(session),
      project,
      promptNumber: message.prompt_number ?? session.lastPromptNumber,
    };

    const previousPromptNumber = session.observerPromptNumber;
    appendObserverTurn(session, message, summaryPrompt);

    session.lastPromptSentAt = Date.now();
    session.lastGeneratorSource = 'summarize';
    const summaryResponse = await this.queryObserverTurn(session, summaryConfig, paidSendBudgetForClaimedBatch(session), 'summary');

    accumulateObserverUsage(session, summaryResponse);
    this.recordMeasuredContext(session, summaryResponse);
    session.lastUsage = this.buildLastUsage(summaryResponse);
    const tokensUsed = summaryResponse.tokensUsed || 0;

    // Appended once, by processAgentResponse below — see processObservationMessage.
    if (summaryResponse.outputFailure) {
      await settleProviderOutputFailure(session, previousPromptNumber, responseContext, this.dbManager, this.sessionManager, worker);
    } else if (summaryResponse.content || this.forwardEmptyMessageResponse) {
      session.lastFinishReason = summaryResponse.finishReason ?? null;
      await processAgentResponse(
        summaryResponse.content || '', session, this.dbManager, this.sessionManager,
        worker, tokensUsed, originalTimestamp, this.providerName, lastCwd, summaryResponse.servedModel, responseContext
      );
    } else {
      logger.warn('SDK', `Empty ${this.providerName} summary response, leaving queue intact`, {
        sessionId: session.sessionDbId
      });
    }
    return true;
  }

  private async stopIfCaptureDisabled(session: ActiveSession): Promise<boolean> {
    if (isObserverCaptureEnabled(SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH))) return false;
    const discarded = session.transientMessageSource
      ? session.transientMessageSource.dropRemaining()
      : await this.sessionManager.clearPendingForSession(session.sessionDbId);
    logger.info('SESSION', 'Observer capture disabled before provider send; discarding buffered work', {
      sessionId: session.sessionDbId,
      discarded,
    });
    return true;
  }

  /**
   * Send one observer turn (init, observation or summary) on the session's
   * conversation. An output failure (the backend answered and billed it, but
   * the body was unreadable, a 200 carried litellm's "Unable to get json", or
   * Codex completed without usable output) is never resent and never ends the
   * session. Keep the classification so only this batch is settled and the
   * work buffered behind it keeps flowing.
   * withRetry has already charged it to the batch's PaidSendBudget.
   */
  private async queryObserverTurn(
    session: ActiveSession,
    config: TConfig,
    paidSendBudget: PaidSendBudget | undefined,
    kind: ObserverRequestLabel['kind'],
    turnImages?: TurnImageRequest,
  ): Promise<ObserverTurnResult> {
    try {
      return await this.query(
        session.conversationHistory, config, undefined, undefined, paidSendBudget, this.observerRequestLabel(session, kind, config), turnImages,
      );
    } catch (error: unknown) {
      if (!isClassified(error) || paidSendOutcomeOf(error) !== 'output_failure') throw error;
      logger.warn('SDK', `${this.providerName} answered with unusable output, skipping this turn without resending`, {
        sessionId: session.sessionDbId,
        claimedMessageIds: [...session.claimedMessageIds],
        code: error.code,
        message: error.message,
        clientAttemptId: error.clientAttemptId ?? paidSendBudget?.clientAttemptId,
        paidSendsSpent: paidSendBudget?.spentPaidSends,
      });
      return { content: '', outputFailure: true };
    }
  }

  /**
   * The prompt tokens a request actually read feed the generation budget
   * (#2957). Called for observation and summary replies only: an init reading
   * is never kept, so an init prompt larger than the budget cannot recycle
   * every fresh generation on it.
   */
  private recordMeasuredContext(session: ActiveSession, result: ProviderQueryResult): void {
    if (typeof result.inputTokens === 'number' && result.inputTokens > 0) {
      session.lastContextTokens = result.inputTokens;
    }
  }

  /**
   * The reactive net under the generation budget (#3625): a provider that
   * refuses the request as too long for the model's window retires the
   * conversation the way Claude's text-form "Prompt is too long" does. The
   * batch goes back to pending and a fresh generation resumes it. Returns
   * false for every other failure. Before this, an HTTP context-length 400 was
   * an unrecoverable error that finalized the session and dropped the buffer.
   */
  private async recycleOnContextOverflow(
    error: unknown,
    session: ActiveSession,
    worker: WorkerRef | undefined,
  ): Promise<boolean> {
    if (!isClassified(error) || error.kind !== 'context_overflow') return false;
    await recycleObserverConversation(
      session,
      this.sessionManager,
      worker,
      'refused',
      `${this.providerName} refused the request as too long: ${error.message}`,
    );
    return true;
  }

  /**
   * Map a classified provider failure onto the abortReason category that keeps
   * buffered work alive.
   *
   * handleGeneratorExit finalizes the session — dropping whatever is buffered —
   * for every category outside its preserve list. Quota was only ever set by
   * the two PROACTIVE sites (the pre-request rate-limit guard and the
   * observer-text heuristic), so a real 429 coming back from the provider left
   * abortReason null and the session was torn down as if the failure were
   * fatal (#3700). These conditions clear on their own; the work should still
   * be there when they do.
   */
  private preservingAbortReason(error: ClassifiedProviderError): string | null {
    switch (error.kind) {
      case 'quota_exhausted':
        return `quota:${error.kind}`;
      // Its own category: a rate limit clears on its own and is not a spent
      // allowance, so telemetry and the exit path must not count it as one.
      case 'rate_limit':
        return `rate_limit:${error.kind}`;
      // Same shape, same list: handleGeneratorExit already honours 'auth', and
      // credentials that are fixed by /login are no more fatal than a 429.
      case 'auth_invalid':
        return `auth:${error.kind}`;
      // An endpoint that does not serve a model id — host-chosen or our own —
      // must discard its pending inputs like any auth stop, but it is not a
      // refused credential: the `auth` category makes the exit discard without
      // arming GeneratorRunner's auth_invalid cooldown (which would stop the
      // configured model too). A deliberately disabled default stops the same
      // way: no request, no key to rotate, no later paid rescue. A refusal
      // from a session's mapped endpoint discards the same way without arming
      // the provider-wide auth or quota breaker. All four codes share the one
      // reason; no new status.
      case 'unrecoverable':
        return error.code === HOST_MODEL_NOT_SERVED_CODE || error.code === OWN_MODEL_NOT_SERVED_CODE
          || error.code === DEFAULT_MODEL_DISABLED_CODE || error.code === SESSION_ENDPOINT_REFUSED_CODE
          ? 'auth:host_model_not_served'
          : null;
      // A timeout or network fault that outlived the retry policy. Finalizing
      // would turn it into permanent data loss — the same reasoning as the
      // observer-text transport path in ResponseProcessor (#3752). Our own
      // per-attempt deadline keeps its own reason, so an abandoned request
      // stays countable apart from a network fault.
      // A batch whose paid-send budget is spent pauses the same way; the
      // transport resume parks it instead of resending (SessionManager).
      case 'transient':
        return error.code === DEADLINE_EXCEEDED_CODE || error.code === PAID_SEND_BUDGET_EXHAUSTED_CODE
          ? `transport:${error.code}`
          : `transport:${error.kind}`;
      default:
        return null;
    }
  }

  protected handleSessionError(error: unknown, session: ActiveSession, _worker?: WorkerRef): never {
    if (isAbortError(error)) {
      logger.warn('SDK', `${this.providerName} agent aborted`, {
        sessionId: session.sessionDbId,
        ...observerUsageLogFields(session)
      });
      throw error;
    }

    if (isClassified(error)) {
      // Set BEFORE the rethrow: the .finally() in SessionRoutes reads
      // session.abortReason to decide whether to finalize the session, so a
      // reason recorded after unwinding would arrive too late to matter.
      const preserving = this.preservingAbortReason(error);
      if (preserving !== null) {
        session.abortReason = preserving;
        // Abort as well as label. Without it the controller stays live while
        // the error unwinds, and the session route books the failure twice —
        // an observer failure and an error outcome on the way out, then the
        // aborted outcome at finalization — leaving observer-health marked
        // failed for a pause that is not a failure. This is what the two
        // observer-text paths already do for the same conditions.
        try {
          session.abortController.abort();
        } catch {
          // best-effort; AbortController.abort() should not throw in normal use.
        }
        logger.warn('SDK', `${this.providerName} paused on ${error.kind}; preserving buffered work`, {
          sessionId: session.sessionDbId,
          kind: error.kind,
          ...(error.code ? { code: error.code } : {}),
          ...observerUsageLogFields(session)
        });
      }

      // Logged once at SessionRoutes' `Observer failed` line.
      logger.debug('SDK', `${this.providerName} agent error`, {
        sessionDbId: session.sessionDbId,
        kind: error.kind,
        ...observerUsageLogFields(session)
      }, error);
    } else {
      logger.failure('SDK', `${this.providerName} agent error`, {
        sessionDbId: session.sessionDbId,
        ...observerUsageLogFields(session)
      }, error instanceof Error ? error : new Error(String(error)));
    }
    throw error;
  }

}
