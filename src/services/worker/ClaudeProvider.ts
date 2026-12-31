
import { DatabaseManager } from './DatabaseManager.js';
import { SessionManager } from './SessionManager.js';
import { logger } from '../../utils/logger.js';
import { redactedLogPreview } from '../../utils/redaction.js';
import { buildInitPrompt, buildObservationPrompt, buildSummaryPrompt, buildContinuationPrompt, buildObserverSystemPrompt } from '../../sdk/prompts.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH, OBSERVER_WORKING_DIRECTORY_ERROR_PREFIX, paths } from '../../shared/paths.js';
import {
  buildIsolatedEnvWithFreshOAuth,
  getAuthMethodDescription,
  resolveConfigDirProfileKey,
  resolveSessionConfigDirProfileKey,
} from '../../shared/EnvManager.js';
import { sessionObserverConfigDir } from '../../shared/observer-account.js';
import { findClaudeExecutable } from '../../shared/find-claude-executable.js';
import type { ActiveSession, PendingMessageWithId, SDKUserMessage } from '../worker-types.js';
import { canTriageClaim, shouldSummarizeObservation } from './write-triage-model.js';
import { extendObservationPrompt, queuedObservationFields } from './observation-batch.js';
import { boundedInteger } from './CodexAppServerPool.js';
import { confirmWithoutStorage, processAgentResponse, snapshotResponseContext, takeObserverSchemaReminder, type WorkerRef } from './agents/index.js';
import {
  createSdkSpawnFactory,
  createStandaloneSdkSpawnFactory,
  getSdkProcessForSession,
  ensureSdkProcessExit,
  waitForSlot,
  type SpawnedSdkProcess,
} from '../../supervisor/process-registry.js';
import { sanitizeEnv } from '../../supervisor/env-sanitizer.js';
import {
  globalRateLimitStore,
  buildUsageLimitHitProps,
  extractRateLimitInfo,
  shouldAbortForQuota,
} from './RateLimitStore.js';

// @ts-ignore - Agent SDK types may not be available
import { query } from '@anthropic-ai/claude-agent-sdk';
import { buildHardenedSdkOptions, resolveClaudeEffort, resolveObserverThinkingOption } from '../../sdk/hardened-options.js';
import { describeObserverOutputShape, formatEmptyOutputReason, isContextOverflowObserverOutput, isRateLimitedObserverOutput } from '../../sdk/output-classifier.js';
import { ClassifiedProviderError, isClassified, PAID_SEND_BUDGET_EXHAUSTED_CODE } from './provider-errors.js';
import { resolveSummaryTierModel, resolveTierAlias } from './model-aliases.js';
import { accumulateClaudeUsage, normalizeObserverCallUsage, observerCallRecorder, observerUsageLogFields, type ClaudeUsageSample } from './observer-usage.js';
import { claudeCloudBackendOf } from '../../shared/observed-billing.js';
import {
  shouldRecycleConversation,
  describeGenerationUsage,
  resolveConversationMaxChars,
  windowAwareConversationMaxChars,
} from '../../shared/observer-recycle.js';
import { resolveContextWindowTokens, observationFieldMaxChars, resolveObserverMaxOutputTokens } from './context-window.js';
import { recycleObserverConversation, loadSessionStartContext, openObserverGeneration, appendObserverTurn, observesBarePrompts } from './session/recycle-conversation.js';
import { MAX_CONSECUTIVE_SDK_STREAM_EXITS, RESPONSE_STALL_MS, ObserverResponsePacer } from './session/response-pacer.js';
import { recordObserverFailure } from '../../shared/observer-health.js';
import type { ClaudeCredential } from '../../shared/quota-cooldown.js';
import { prepareObservationFields, optimizeObservationFields, buildFieldCompressionPrompt, type CompressedField, type FieldCompressor } from './field-optimizer.js';
import {
  resolveFieldCondenseEnabled,
  resolveFieldCondenseMaxReplyChars,
  resolveFieldCondenseMaxThinkingTokens,
  resolveFieldOptimizeTimeoutMs,
} from './retry.js';
import { buildTelegramWrapupPrompt, type TelegramWrapupFormatterInput } from '../integrations/TelegramWrapupNotifier.js';
import type { ConversationObserverInput, ConversationObserverReply } from './conversation-observation.js';
import { telemetryBuffer } from '../telemetry/buffer.js';
import { captureEvent } from '../telemetry/telemetry.js';
import { clearDependencyStatus, recordClaudeCliSetupRequired, OBSERVER_DIR_UNUSABLE_CODE } from '../../shared/dependency-health.js';
import { clearClaudeCliSelfHealAttempts } from './stale-spawn-recovery.js';
import { isClaimedBatchOutOfPaidSends, paidSendBudgetForClaimedBatch, type PaidSendBudget } from './paid-send-budget.js';
import { isObserverCaptureEnabled } from '../../shared/observer-capture.js';
import { resolveSessionMode } from './session/session-mode.js';

/**
 * Module-scoped guard so the "effort parameter" hint only fires once per
 * worker process. The underlying cause (CLAUDE_MEM_OBSERVER_EFFORT set for a
 * model without effort support, or a leaked CLAUDE_CODE_EFFORT_LEVEL in
 * ~/.claude-mem/.env, see #2357) is configuration — re-logging it on every
 * SDK call would spam the logs without adding signal.
 *
 * Exported solely for tests to reset the latch between cases.
 */
let effortHintLogged = false;
export function __resetEffortHintLatchForTesting(): void {
  effortHintLogged = false;
}

/**
 * The registry session id a standalone observer SDK call (field compression,
 * Telegram wrap-up) is registered under: the session id negated. The child is
 * a STANDALONE_SDK_PROCESS_TYPE record, which is what keeps it from stopping,
 * or being stopped by, the generation and the session's other standalone
 * calls. The negated id gives it its own OBSERVER_SESSIONS_DIR/<id> working
 * directory and keeps it out of lookups by the real session id.
 */
export function standaloneObserverRegistrySessionId(sessionDbId: number): number {
  return -Math.abs(sessionDbId);
}

/**
 * Whether provider feedback says the request itself was rejected over the
 * `thinking` parameter (#4732): an always-thinking upstream behind an
 * Anthropic-compatible gateway refuses `thinking:{type:"disabled"}` with
 * HTTP 400 / `invalid_request_error` (GLM words it "[1210][该模型始终思考，
 * 不支持关闭思考…]" — no English "thinking", hence the 1210 and the Chinese
 * phrasing in the match; the SDK's own "status 400" wrapping counts too).
 * Both halves must agree, so ordinary prose that happens to contain
 * "thinking", and invalid-request errors over some other parameter, never
 * match.
 */
export function isThinkingRejectFeedback(text: string): boolean {
  if (!text) return false;
  const namesThinking = /\bthinking\b|该模型始终思考|不支持关闭思考/.test(text);
  const invalidRequest = /\binvalid_request_error\b|\b1210\b|\bstatus:?\s*400\b|\bHTTP\s*400\b/i.test(text);
  return namesThinking && invalidRequest;
}

/**
 * Flatten a thrown provider error into the text the thinking-reject match runs
 * against: the message, the structured HTTP status (`status 400`, so a thrown
 * 400 whose message only names thinking still matches), and any structured
 * body (the SDK attaches the 400 JSON to `.body`, mirroring the effort-hint
 * inspection in classifyClaudeError).
 */
export function describeErrorFeedbackText(error: unknown): string {
  const errAny = error as { message?: unknown; body?: unknown; status?: unknown; statusCode?: unknown } | null;
  const parts: string[] = [];
  if (typeof errAny?.message === 'string') parts.push(errAny.message);
  const status = errAny?.status ?? errAny?.statusCode;
  if (typeof status === 'number' || typeof status === 'string') parts.push(`status ${status}`);
  const body = errAny?.body;
  if (typeof body === 'string') {
    parts.push(body);
  } else if (body && typeof body === 'object') {
    try { parts.push(JSON.stringify(body)); } catch { /* unserializable body: the message stands alone */ }
  }
  return parts.join('\n');
}

/**
 * A process launch that failed: Node's spawn error (code ENOENT/EINVAL, a
 * spawn syscall) or the same failure carried in a wrapping message
 * ("spawn claude ENOENT", "Failed to spawn …: spawn EINVAL"). An ENOENT from a
 * file read is not one.
 */
function isSpawnFailure(error: unknown): boolean {
  for (const candidate of [error, (error as { cause?: unknown } | null)?.cause]) {
    if (!candidate || typeof candidate !== 'object') continue;
    const { code, syscall, message } = candidate as { code?: unknown; syscall?: unknown; message?: unknown };
    if ((code === 'ENOENT' || code === 'EINVAL') && typeof syscall === 'string' && syscall.startsWith('spawn')) return true;
    if (typeof message === 'string' && /\bspawn\b.*\b(ENOENT|EINVAL)\b/.test(message)) return true;
  }
  return false;
}

/**
 * Classify a ClaudeProvider error (executable spawn failures, SDK errors,
 * Anthropic API errors). Provider-specific because it relies on:
 *   - SDK error class names (e.g. OverloadedError) when present
 *   - spawn errors (ENOENT/EINVAL) when the executable is missing or is a
 *     Windows .cmd/.bat shim the SDK cannot launch without a shell
 *   - Anthropic-specific message strings ("Invalid API key", "Prompt is too long")
 */
const CLAUDE_MODEL_REFUSAL_STATUS_LINE = /^There's an issue with the selected model \([^)\n]*\)\. It may not exist or you may not have access to it\.(?: Run --model to pick a different model\.)?$/;

/** model_unavailable is the code the session-start warning reads to say a restart will not help. */
function claudeModelRefused(message: string, cause: unknown): ClassifiedProviderError {
  return new ClassifiedProviderError(message, {
    kind: 'unrecoverable',
    code: 'model_unavailable',
    action: 'Set CLAUDE_MEM_MODEL in ~/.claude-mem/settings.json to a model this account or gateway serves. The worker also inherits ANTHROPIC_MODEL and ANTHROPIC_DEFAULT_*_MODEL from the environment it started in, so check those too.',
    cause,
  });
}

interface ClaudeTurn {
  current: ReturnType<typeof snapshotResponseContext>;
  // Set only when a claimed prompt reaches the SDK. A claim can precede
  // dispatch by a whole field-compression request.
  liveSend?: PaidSendBudget;
}

function settleLiveSend(turn: ClaudeTurn, refusedBeforeInference = false): void {
  // Text, a result frame and stream termination can all describe one send.
  // A 429 and "Prompt is too long" end the turn before inference. Clear the
  // marker so a later frame or stream exit cannot charge the refused send.
  if (!refusedBeforeInference) turn.liveSend?.recordPaidSend();
  turn.liveSend = undefined;
}

export function classifyClaudeError(err: unknown): ClassifiedProviderError {
  const message = err instanceof Error ? err.message : String(err);
  const errAny = err as { name?: string; status?: number; error?: { type?: string }; body?: unknown };

  // The observer working directory cannot be created: the data dir is a file,
  // sits under one, or is not writable (ensureObserverSessionsDir). Retrying
  // cannot fix that, so it is a setup problem. The CLI's own
  // `Path "..." does not exist` result is deliberately NOT matched here:
  // telemetry shows it once per install and never again (occurrence_count 1
  // across 13.10-13.25), so parking Claude starts behind the setup cooldown
  // for it would cost more than the retry.
  if (message.startsWith(`${OBSERVER_WORKING_DIRECTORY_ERROR_PREFIX}: `)) {
    return new ClassifiedProviderError(message, { kind: 'setup_required', code: OBSERVER_DIR_UNUSABLE_CODE, cause: err });
  }

  // Executable / spawn issues — unrecoverable, no point retrying. EINVAL is the
  // shape modern Node raises when the SDK spawns a Windows .cmd/.bat shim
  // (e.g. a codex or uv shim reached via CLAUDE_CODE_PATH) without a shell.
  if (
    message.includes('Claude executable not found') ||
    message.includes('Every Claude CLI found is too old') ||
    message.includes('CLAUDE_CODE_PATH') ||
    (message.includes('desktop app') && message.includes('headless mode')) ||
    message.includes('ENOENT') ||
    message.includes('EINVAL') ||
    message.startsWith('spawn ')
  ) {
    return new ClassifiedProviderError(message, { kind: 'setup_required', cause: err });
  }

  // Anthropic auth failures.
  if (
    errAny.status === 401 ||
    errAny.status === 403 ||
    message.includes('Invalid API key') ||
    message.includes('API_KEY_INVALID') ||
    message.includes('API key expired') ||
    message.includes('API key not valid')
  ) {
    return new ClassifiedProviderError(message, { kind: 'auth_invalid', cause: err });
  }

  // SDK-level overloaded — Anthropic emits OverloadedError or 529 with type:'overloaded_error'.
  if (
    errAny.name === 'OverloadedError' ||
    errAny.status === 529 ||
    errAny.error?.type === 'overloaded_error'
  ) {
    return new ClassifiedProviderError(message || 'Anthropic overloaded', { kind: 'transient', cause: err });
  }

  // Rate limit.
  if (errAny.status === 429) {
    return new ClassifiedProviderError(message, { kind: 'rate_limit', cause: err });
  }

  // Quota. A spent API key's credit balance comes back as a 400
  // invalid_request_error ("API Error: 400 {…credit balance is too low…}"),
  // so it is matched here, before the 400 branches call it unrecoverable.
  if (
    message.toLowerCase().includes('quota exceeded') ||
    /\bcredit balance is too low\b/i.test(describeErrorFeedbackText(err))
  ) {
    return new ClassifiedProviderError(message, { kind: 'quota_exhausted', cause: err });
  }

  // Context overflow — unrecoverable in this session, requires reset.
  if (
    message.includes('Prompt is too long') ||
    message.includes('prompt is too long') ||
    message.includes('context window')
  ) {
    return new ClassifiedProviderError(message, { kind: 'unrecoverable', cause: err });
  }

  // HTTP 400 from the Anthropic SDK — bad request, never recoverable. Mirrors
  // the pattern in GeminiProvider.classifyGeminiError / classifyOpenRouterError
  // (see #2357: the SDK forwards `effort` to the Messages API when
  // CLAUDE_CODE_EFFORT_LEVEL leaks into the subprocess env, and models like
  // Haiku/Sonnet 4.5 reject with 400 — without this branch the default
  // `transient` classification retried indefinitely). CLAUDE_MEM_OBSERVER_EFFORT
  // can cause the same 400 on a model Claude Code does not recognise, such as
  // a gateway model.
  if (errAny.status === 400) {
    // Inspect both the message and any structured body for the effort marker.
    const bodyText = (() => {
      const body = errAny.body;
      if (typeof body === 'string') return body;
      if (body && typeof body === 'object') {
        try { return JSON.stringify(body); } catch { return ''; }
      }
      return '';
    })();
    const haystack = `${message}\n${bodyText}`;
    if (/effort parameter/i.test(haystack) && !effortHintLogged) {
      effortHintLogged = true;
      logger.warn(
        'SDK',
        'Anthropic API rejected request with HTTP 400: this model does not support the `effort` parameter. ' +
          'If CLAUDE_MEM_OBSERVER_EFFORT is set, clear it or choose a model that supports effort. ' +
          'Otherwise CLAUDE_CODE_EFFORT_LEVEL is likely leaking into the SDK subprocess env via ~/.claude-mem/.env — ' +
          'remove it or scope it to models that support effort. See https://github.com/thedotmack/claude-mem/issues/2357.',
        { status: 400 }
      );
    }
    return new ClassifiedProviderError(
      message || 'Anthropic bad request (status 400)',
      { kind: 'unrecoverable', cause: err },
    );
  }

  // Status-less Anthropic 400s — SDK wrapping can drop `.status`, leaving only
  // the message or an `invalid_request_error` body; classify those as
  // unrecoverable so the worker stops retrying a permanent config error (#2656).
  // The status guard keeps statused 4xx/5xx on their own branches.
  if (
    typeof errAny.status !== 'number' &&
    (errAny.error?.type === 'invalid_request_error' ||
      /\bthe provided model identifier is invalid\b/i.test(message) ||
      /\binvalid_request_error\b/i.test(message))
  ) {
    return new ClassifiedProviderError(message, { kind: 'unrecoverable', cause: err });
  }

  // The same refusal as a thrown error: the SDK raises "Claude Code returned an
  // error result: There's an issue with the selected model (...)".
  if (
    typeof errAny.status !== 'number' &&
    (/\bunrecognized_model\b/i.test(message) || /\bthere's an issue with the selected model\b/i.test(message))
  ) {
    return claudeModelRefused(message, err);
  }

  // Server errors → transient.
  if (typeof errAny.status === 'number' && errAny.status >= 500 && errAny.status < 600) {
    return new ClassifiedProviderError(message, { kind: 'transient', cause: err });
  }

  // Default: treat unknown errors as transient (preserve old behavior of
  // retrying everything not explicitly marked unrecoverable).
  return new ClassifiedProviderError(message, { kind: 'transient', cause: err });
}

/**
 * The full context the model read on a turn: fresh input + cache writes +
 * cache reads. This is the value that grows across an observer generation and
 * eventually meets the model's window (#2956).
 */
export function computeFullContextTokens(
  usage: {
    input_tokens?: number | null;
    cache_creation_input_tokens?: number | null;
    cache_read_input_tokens?: number | null;
  } | undefined | null
): number {
  if (!usage) return 0;
  return (
    (usage.input_tokens || 0) +
    (usage.cache_creation_input_tokens || 0) +
    (usage.cache_read_input_tokens || 0)
  );
}

/**
 * The credential a Claude spawn bills, from the env it is spawned with. With no
 * key, no gateway token and no gateway URL the CLI runs on the Claude Code
 * login, whether a fresh token was injected or the CLI uses its own stored one
 * (the token read came back expired or absent). A gateway run is neither.
 */
export function observerCredentialOf(spawnEnv: Record<string, string | undefined>): ClaudeCredential | undefined {
  if (spawnEnv.ANTHROPIC_API_KEY) return 'api-key';
  if (spawnEnv.ANTHROPIC_AUTH_TOKEN || spawnEnv.ANTHROPIC_BASE_URL) return undefined;
  return 'subscription';
}

/** Model name the Claude Code CLI puts on assistant messages it writes itself, such as an API error notice. */
const SYNTHETIC_ASSISTANT_MODEL = '<synthetic>';

type ClaudeCallFrame = { id?: string; model?: string; usage?: ClaudeUsageSample };
const CLAUDE_USAGE_FIELDS = [
  'input_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens', 'output_tokens',
] as const;

/**
 * Assistant frames may repeat while streaming; result.usage is per turn.
 * Accounting is a local receipt: add() and finish() never throw, so a failure
 * here cannot replace the turn's own error or skip the cleanup that follows
 * them in the providers' finally blocks.
 */
function collectClaudeTurnUsage(record: ReturnType<typeof observerCallRecorder>) {
  const calls = new Map<string, ClaudeCallFrame>();
  let unidentifiedFrames = 0;
  let unidentified: ClaudeCallFrame | undefined;
  let sawSynthetic = false;

  function mergeUsage(prior?: ClaudeUsageSample, latest?: ClaudeUsageSample): ClaudeUsageSample {
    const merged = { ...prior };
    for (const field of CLAUDE_USAGE_FIELDS) {
      if (latest?.[field] != null) merged[field] = latest[field];
    }
    if (latest?.cache_creation !== undefined) merged.cache_creation = latest.cache_creation;
    return merged;
  }

  function addFrame(frame: ClaudeCallFrame): void {
    if (frame.model === SYNTHETIC_ASSISTANT_MODEL) {
      sawSynthetic = true;
      return;
    }
    if (frame.id) {
      const prior = calls.get(frame.id);
      calls.set(frame.id, {
        model: frame.model || prior?.model,
        usage: mergeUsage(prior?.usage, frame.usage),
      });
    } else {
      unidentifiedFrames++;
      unidentified = frame;
    }
  }

  function recordTurn(usage?: ClaudeUsageSample, succeeded = false): void {
    const observed = [...calls.values()];
    const finalized = succeeded && usage?.output_tokens != null;
    const reported = (sample?: ClaudeUsageSample) =>
      CLAUDE_USAGE_FIELDS.some(field => (sample?.[field] ?? 0) > 0);
    const mixedFrames = unidentifiedFrames > 0 && observed.length > 0;

    if (observed.length <= 1 && !(mixedFrames && usage)) {
      const frame = observed[0] ?? unidentified;
      const ambiguous = unidentifiedFrames > 0 || observed.length === 0;
      const snapshot = mergeUsage(frame?.usage, usage);
      if ((succeeded && (frame || !sawSynthetic)) || reported(snapshot)) {
        const normalized = normalizeObserverCallUsage(snapshot, 'disjoint-input');
        record({ ...normalized, hasReportedUsage: normalized.hasReportedUsage && !ambiguous && finalized }, frame?.model);
      }
    } else {
      // Opaque frames could duplicate a known reply. Only the finalized
      // usage establishes additional tokens, and it cannot assign a model.
      let reconciled = true;
      const observedTotals: ClaudeUsageSample = {};
      const remainder: ClaudeUsageSample = {};
      for (const field of CLAUDE_USAGE_FIELDS) {
        const missing = observed.filter(call => call.usage?.[field] == null);
        const known = observed.reduce((sum, call) => sum + (call.usage?.[field] ?? 0), 0);
        observedTotals[field] = known;
        const final = usage?.[field];
        if (final == null) continue;
        if (mixedFrames && final >= known) {
          remainder[field] = final - known;
        } else if (!mixedFrames && missing.length === 1 && final >= known) {
          missing[0].usage = { ...missing[0].usage, [field]: final - known };
        } else if (final !== known) {
          reconciled = false;
        }
      }
      if (!reconciled) {
        // Final totals replace provisional counts without assigning them to a model.
        const normalized = normalizeObserverCallUsage(mergeUsage(observedTotals, usage), 'disjoint-input');
        record({ ...normalized, hasReportedUsage: false, callCount: observed.length }, null);
      } else {
        const attributed = !mixedFrames || CLAUDE_USAGE_FIELDS.every(field => remainder[field] === 0);
        for (const frame of observed) {
          if (!succeeded && !reported(frame.usage)) continue;
          const normalized = normalizeObserverCallUsage(frame.usage ?? {}, 'disjoint-input');
          record({ ...normalized, hasReportedUsage: normalized.hasReportedUsage && finalized && attributed }, frame.model);
        }
        if (reported(remainder)) {
          const normalized = normalizeObserverCallUsage(remainder, 'disjoint-input');
          record({ ...normalized, hasReportedUsage: false }, null);
        }
      }
    }
  }

  function warnAccountingFailure(step: 'add' | 'finish', error: unknown): void {
    logger.warn('SDK', `Could not account observer usage (${step})`, {},
      error instanceof Error ? error : new Error(String(error)));
  }

  return {
    add(frame: ClaudeCallFrame): void {
      try {
        addFrame(frame);
      } catch (error) {
        warnAccountingFailure('add', error);
      }
    },
    finish(usage?: ClaudeUsageSample, succeeded = false): void {
      try {
        recordTurn(usage, succeeded);
      } catch (error) {
        warnAccountingFailure('finish', error);
      } finally {
        calls.clear();
        unidentified = undefined;
        unidentifiedFrames = 0;
        sawSynthetic = false;
      }
    },
  };
}

function claudeUsageBilling(env: Record<string, string | undefined>) {
  if (env.ANTHROPIC_BASE_URL || claudeCloudBackendOf(env)) return 'unknown' as const;
  const credential = observerCredentialOf(env);
  return credential === 'api-key' ? 'api' as const : credential ?? 'unknown';
}

export class ClaudeProvider {
  private dbManager: DatabaseManager;
  private sessionManager: SessionManager;

  /**
   * Character budget for one observer generation: operator-overridable (#3800)
   * and never more than half this generation's model window (#3625).
   */
  private conversationMaxChars(session: ActiveSession): number {
    return windowAwareConversationMaxChars(
      resolveConversationMaxChars(
        SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH).CLAUDE_MEM_OBSERVER_MAX_CONVERSATION_CHARS
      ),
      session.observerContextWindowTokens,
    );
  }

  /** How long an unanswered prompt may go without SDK activity (#4066). */
  private responseStallMs(): number {
    return RESPONSE_STALL_MS;
  }

  constructor(dbManager: DatabaseManager, sessionManager: SessionManager) {
    this.dbManager = dbManager;
    this.sessionManager = sessionManager;
  }

  /**
   * Reset a carried memory_session_id before a fresh SDK spawn. Observer spawns
   * opt out of Claude transcript persistence, so a session_id carried from an
   * earlier no-persist spawn is not safe to feed back into `resume` on a later
   * fresh process.
   *
   * Reset the in-memory ID only. Do NOT write NULL to the database: the stored
   * ID is never read back for resumption (hasRealMemorySessionId and
   * shouldResume in startSession are both false), and the foreign key that
   * links observations and session_summaries carries ON UPDATE CASCADE plus a
   * NOT NULL column. A NULL write cascades into the child rows and violates
   * NOT NULL, which rolls back the whole storage transaction (#3628).
   * Legitimate re-keying flows through updateMemorySessionId.
   * ensureMemorySessionIdRegistered only fills a NULL id.
   */
  private resetCarriedMemorySessionId(session: ActiveSession): void {
    if (session.memorySessionId) {
      session.memorySessionId = null;
    }
  }

  /**
   * Classify a thrown provider error and rethrow. A setup_required failure (a
   * missing or unspawnable executable) is recorded and rethrown as the
   * classified error so SessionRoutes reports it once and skips future Claude
   * starts until it is repaired; every other error keeps its original shape so
   * genuine bugs still reach exception capture. `executablePath` is the resolved
   * path a spawn failure could not launch — carried on the error and status so
   * the setup-recheck gate does not re-run a query against the same shim.
   */
  private recordAndThrowClassified(error: unknown, executablePath?: string): never {
    // Already classified (an observer-dir failure carries its own code): keep it.
    if (isClassified(error)) throw error;
    const err = error instanceof Error ? error : new Error(String(error));
    const classified = classifyClaudeError(err);
    if (classified.kind === 'setup_required') {
      recordClaudeCliSetupRequired(classified.message, executablePath);
      throw executablePath
        ? new ClassifiedProviderError(classified.message, { kind: 'setup_required', cause: err, executablePath })
        : classified;
    }
    throw err;
  }

  async startSession(session: ActiveSession, worker?: WorkerRef): Promise<void> {
    const cwdTracker = { lastCwd: undefined as string | undefined };
    const observerExtraArgs = ['--no-session-persistence'];

    // Find and validate Claude executable (shared utility, closes #2222)
    let claudePath: string;
    try {
      claudePath = await findClaudeExecutable('SDK');
      clearDependencyStatus('claude_cli');
      clearClaudeCliSelfHealAttempts();
    } catch (error) {
      this.recordAndThrowClassified(error);
    }

    const modelId = session.modelOverride || this.getModelId();
    session.lastModelId = typeof modelId === 'string' ? modelId : undefined;
    // Resolved once per generation: the generation budget and the per-field
    // cap both scale with the model's window (#3625).
    session.observerContextWindowTokens = await resolveContextWindowTokens('claude', String(modelId ?? ''));
    // Each query() starts a fresh SDK process, so its total_cost_usd
    // accumulator starts from zero — reset the per-turn cost baseline with it.
    session.lastResultTotalCostUsd = null;

    const activeResponseContext: ClaudeTurn = { current: snapshotResponseContext(session) };
    const compressField: FieldCompressor = (text, budgetChars, signal) =>
      this.compressField(text, budgetChars, session, modelId, claudePath, signal);
    // Paces the streaming feed to one unanswered prompt per generation (#4066).
    const pacer = new ObserverResponsePacer();
    const messageGenerator = this.createMessageGenerator(session, cwdTracker, activeResponseContext, worker, compressField, pacer);

    this.resetCarriedMemorySessionId(session);

    const hasRealMemorySessionId = false;
    const shouldResume = false;

    if (session.forceInit) {
      logger.info('SDK', 'forceInit flag set, starting fresh SDK session', {
        sessionDbId: session.sessionDbId,
        previousMemorySessionId: session.memorySessionId
      });
      session.forceInit = false;
    }

    // waitForSlot reserves the slot it grants (#3287). The spawn factory
    // releases the reservation once the spawned process is a registry record;
    // the finally below covers every path where the spawn never happens
    // (OAuth failure, abort, query() throwing). release() is idempotent.
    //
    // #2756: pass a thunk, not a frozen number — re-reads settings on every
    // recheck so raising CLAUDE_MEM_MAX_CONCURRENT_AGENTS releases an
    // already-parked waiter without a worker restart. sessionId lets
    // SessionRoutes detect via isSessionParkedForSlot() whether this session
    // is parked here (vs. mid-response) when the selected provider changes.
    const slotReservation = await waitForSlot(
      () => parseInt(SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH).CLAUDE_MEM_MAX_CONCURRENT_AGENTS, 10) || 2,
      session.abortController.signal,
      session.sessionDbId
    );

    // Set when processAgentResponse itself throws (storage, FK): that is not a
    // broken stream, so the catch below leaves it to the runner, which books
    // it in observer health.
    let responseProcessingThrew = false;
    let turnUsage: ReturnType<typeof collectClaudeTurnUsage> | undefined;
    try {
      session.unusableClaudeLoginReason = null;
      // #6996: with the opt-in on, this session's own account fixes the SDK
      // child's env for its whole life, just as the worker-wide profile did.
      const sessionConfigDir = sessionObserverConfigDir(session);
      const isolatedEnv = sanitizeEnv(await buildIsolatedEnvWithFreshOAuth(true, {
        standIn: session.claudeAuthOverride ?? undefined,
        onUnusableLogin: reason => { session.unusableClaudeLoginReason = reason; },
        ...(sessionConfigDir !== undefined ? { sessionConfigDir } : {}),
      }));
      session.observerAuth = observerCredentialOf(isolatedEnv);
      turnUsage = collectClaudeTurnUsage(observerCallRecorder(() => this.dbManager.getSessionStore().db, {
        sessionDbId: session.sessionDbId, provider: 'claude',
        billing: claudeUsageBilling(isolatedEnv), model: modelId || null,
      }));
      // A quota-fallback run is labelled by what it actually bills: the quota
      // guard protects a login it runs on, and never pauses a key.
      const authMethod = !session.claudeAuthOverride ? getAuthMethodDescription()
        : session.observerAuth === 'api-key' ? 'API key (quota fallback run)'
          : 'Claude Code OAuth token (quota fallback run)';
      // The account this generator bills for its whole life: its env (and so
      // its OAuth identity) is fixed at spawn, even if the setting changes
      // while it runs. Quota snapshots are tagged with it and checked against
      // it, and a refusal it hits arms the breaker under it.
      const observerProfile = sessionConfigDir !== undefined
        ? resolveSessionConfigDirProfileKey(sessionConfigDir)
        : resolveConfigDirProfileKey();
      session.observerProfile = observerProfile;

      logger.info('SDK', 'Starting SDK query', {
        sessionDbId: session.sessionDbId,
        contentSessionId: session.contentSessionId,
        memorySessionId: session.memorySessionId ?? undefined,
        hasRealMemorySessionId,
        shouldResume,
        resume_parameter: shouldResume ? session.memorySessionId : '(none - fresh start)',
        lastPromptNumber: session.lastPromptNumber,
        authMethod
      });

      if (session.lastPromptNumber > 1) {
        logger.debug('SDK', `[ALIGNMENT] Resume Decision | contentSessionId=${session.contentSessionId} | memorySessionId=${session.memorySessionId} | prompt#=${session.lastPromptNumber} | hasRealMemorySessionId=${hasRealMemorySessionId} | shouldResume=${shouldResume} | resumeWith=${shouldResume ? session.memorySessionId : 'NONE'}`);
      } else {
        const hasStaleMemoryId = hasRealMemorySessionId;
        logger.debug('SDK', `[ALIGNMENT] First Prompt (INIT) | contentSessionId=${session.contentSessionId} | prompt#=${session.lastPromptNumber} | hasStaleMemoryId=${hasStaleMemoryId} | action=START_FRESH | Will capture new memorySessionId from SDK response`);
        if (hasStaleMemoryId) {
          logger.warn('SDK', `Skipping resume for INIT prompt despite existing memorySessionId=${session.memorySessionId} - SDK context was lost (worker restart or crash recovery)`);
        }
      }

      let observerOptions: ReturnType<typeof buildHardenedSdkOptions>;
      try {
        observerOptions = buildHardenedSdkOptions({
          source: 'Observer',
          sessionDbId: session.sessionDbId,
          contentSessionId: session.contentSessionId,
          project: session.project,
          model: modelId,
          env: isolatedEnv,  // Use isolated credentials from ~/.claude-mem/.env, not process.env
          pathToClaudeCodeExecutable: claudePath,
          abortController: session.abortController,
          // Anchor the observer framing as the system prompt. Without it the
          // init/summary text and the observed transcript all arrive as user
          // turns, and a small model can read the summary request as an
          // instruction injected by the session it is observing (#7041).
          systemPrompt: buildObserverSystemPrompt(resolveSessionMode(session)),
          // #4732: the thinking param is operator-configurable, and a session
          // whose gateway already refused `disabled` sends nothing at all —
          // re-sending a refused request would just reproduce the 400.
          thinking: resolveObserverThinkingOption(
            session.observerThinkingStripped
              ? 'omit'
              : SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH).CLAUDE_MEM_OBSERVER_THINKING,
          ),
          // #8040: independent of thinking, so a stripped param keeps it.
          effort: resolveClaudeEffort(
            SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH).CLAUDE_MEM_OBSERVER_EFFORT,
            'CLAUDE_MEM_OBSERVER_EFFORT',
          ),
          ...(shouldResume && session.memorySessionId ? { resume: session.memorySessionId } : {}),
          spawnClaudeCodeProcess: createSdkSpawnFactory(session.sessionDbId, slotReservation, observerExtraArgs),
        });
      } catch (error) {
        // Building the options creates the working directory. An unusable data
        // dir classifies as setup_required, so the generator-start catch records
        // it for the SessionStart notice instead of retrying every ingest.
        throw classifyClaudeError(error);
      }
      const queryResult = query({ prompt: messageGenerator, options: observerOptions });

      // Baseline for the next dispatched response's discovery-token delta.
      // Textless frames are not dispatched (see below), so their usage rolls
      // into the next dispatch instead of going unattributed.
      let discoveryTokenBaseline = session.cumulativeInputTokens + session.cumulativeOutputTokens;
      // Whether the current turn has dispatched any text yet. A turn that ends
      // without one still needs the idle hand-off, otherwise the claimed batch
      // is left dangling for session teardown to discard.
      let turnDispatchedText = false;
      // Shape of the turn's last textless frame (block kinds only, never
      // content), so an idle hand-off can say WHY the turn was empty (#3454).
      let turnEmptyOutputReason: string | undefined;
      // One re-queue per generator pass for a batch a failed turn never read.
      let retriedAfterErrorResult = false;
      // #3664: whether any assistant frame of the current turn reported input,
      // and the rows the turn stored. A gateway that synthesizes streaming
      // reports zero input on every frame, so the session counters and the
      // stored discovery_tokens miss the input; the turn's result message
      // carries the real usage, applied at the turn boundary below.
      let turnReportedInput = false;
      let turnInsertedObservationIds: number[] = [];
      let turnSummaryId: number | null = null;
      // The MEMORY_ID_CAPTURED/CHANGED line is a spawn-health signal for log
      // monitors, but the id arrives on the SDK's first system frame — before
      // any output is classified — so a spawn that only ever returns auth or
      // quota prose logged "captured" and looked healthy (#4150). Hold the line
      // here and emit it once the parser has accepted real output. Signed-out,
      // quota and transport prose return normally from the parser but pause
      // the generator (session.abortReason), so they keep it held.
      let pendingMemoryIdLog: { message: string; memorySessionId: string; previousId: string | null } | null = null;
      const flushPendingMemoryIdLog = (): void => {
        if (!pendingMemoryIdLog || session.abortReason) return;
        const { message, memorySessionId, previousId } = pendingMemoryIdLog;
        pendingMemoryIdLog = null;
        logger.info('SESSION', message, {
          sessionId: session.sessionDbId,
          memorySessionId,
          previousId,
        });
      };

      // Whether the provider answered the current turn's request: set by its
      // first assistant frame, cleared when the turn's result arrives. The
      // quota guard reads it to tell a refusal from a served request that
      // carries a rejected overage bucket (#5182).
      let turnServed = false;
      for await (const message of queryResult) {
        // A stall already handed the claimed batch back to pending; a frame
        // processed now would be stored twice once the batch is re-sent (#4066).
        if (pacer.hasStalled) break;
        // Any SDK message means the turn is alive, so the feed's stall window
        // restarts; an announced API retry also buys its backoff delay (#4066).
        pacer.activity(
          message.type === 'system' && message.subtype === 'api_retry' && typeof message.retry_delay_ms === 'number'
            ? message.retry_delay_ms
            : 0,
        );
        // Quota-aware wall-clock guard (#2234): the SDK pushes
        // `rate_limit_event` messages carrying live subscription quota state
        // (see extractRateLimitInfo for the shape). Capture the snapshot, then
        // bail out of the loop before issuing another request if we've
        // crossed a per-window threshold. API-key users are exempt — they
        // authorized per-call spend.
        const info = extractRateLimitInfo(message);
        if (info) {
          // The observer runs on the same account as the observed session,
          // so a `rejected` snapshot here means the user's own Claude Code
          // session is out of usage too. set() dedupes: one event per
          // exhausted window, not one per observer request against the wall.
          if (globalRateLimitStore.set({ ...info, profile: observerProfile })) {
            logger.warn('SDK', 'Subscription usage limit hit', {
              sessionDbId: session.sessionDbId,
              window: info.rateLimitType,
              overageStatus: info.overageStatus,
            });
            captureEvent('usage_limit_hit', {
              ...buildUsageLimitHitProps(info),
              ide: session.platformSource,
              provider: 'claude',
              observed_model: session.observedModel,
              observed_billing: session.observedBilling,
            });
          }
          // A rejection on an overage bucket that arrives with a served
          // response is not a refusal of this request (#5182).
          const decision = shouldAbortForQuota(authMethod, globalRateLimitStore, Date.now(), observerProfile, {
            requestServed: turnServed,
            currentEvent: info,
          });
          if (decision.abort) {
            logger.warn('SDK', `Aborting session for quota guard: ${decision.reason}`, {
              sessionDbId: session.sessionDbId,
              window: decision.window,
              authMethod,
            });
            // 'quota:<window>:<kind>': the category stays quota and the window
            // stays the second field, and the kind travels with the abort so
            // the runner books what the guard actually decided, whatever the
            // shared snapshot says by the time the generator exits.
            session.abortReason = `quota:${decision.window ?? 'unknown'}:${decision.pause?.kind ?? 'quota_exhausted'}`;
            try {
              session.abortController.abort();
            } catch {
              // best-effort
            }
            break;
          }
        }

        if (message.session_id && message.session_id !== session.memorySessionId) {
          const previousId = session.memorySessionId;
          session.memorySessionId = message.session_id;
          const registeredId = this.dbManager.getSessionStore().ensureMemorySessionIdRegistered(
            session.sessionDbId,
            message.session_id
          );
          const dbVerified = registeredId === message.session_id;
          const logMessage = previousId
            ? `MEMORY_ID_CHANGED | sessionDbId=${session.sessionDbId} | from=${previousId} | to=${message.session_id} | dbVerified=${dbVerified}`
            : `MEMORY_ID_CAPTURED | sessionDbId=${session.sessionDbId} | memorySessionId=${message.session_id} | dbVerified=${dbVerified}`;
          // Defer the info line until output is classified (see
          // flushPendingMemoryIdLog); the id state is registered now so resume
          // still works even if the spawn produces no valid output.
          pendingMemoryIdLog = {
            message: logMessage,
            memorySessionId: message.session_id,
            previousId,
          };
          if (!dbVerified) {
            // Expected on later turns: ensure keeps the first registered id.
            logger.debug('SESSION', `Keeping the registered memory_session_id | sessionDbId=${session.sessionDbId} | registered=${registeredId} | offered=${message.session_id}`, {
              sessionId: session.sessionDbId
            });
          }
          logger.debug('SDK', `[ALIGNMENT] ${previousId ? 'Updated' : 'Captured'} | contentSessionId=${session.contentSessionId} → memorySessionId=${message.session_id} | Future prompts will resume with this ID`);
        }

        if (message.type === 'assistant') {
          turnServed = true;
          const content = message.message.content;
          // A turn can arrive as several assistant messages, and a frame that
          // holds only thinking or tool_use blocks carries no text at all.
          // Flattening such a frame to '' and handing it to
          // processAgentResponse makes the parser read the turn as idle and
          // confirm-and-drop the claimed batch before the real XML frame
          // arrives (#3492). A frame that does contain a text block still goes
          // through even when that text is empty: that is the provider saying
          // it had nothing to record, which stays a confirmed no-op batch. A
          // turn that never produces a text frame gets the same idle hand-off
          // once, from the `result` branch below.
          const hasTextBlock = Array.isArray(content)
            ? content.some((c: any) => c?.type === 'text')
            : typeof content === 'string';
          const emptyOutputReason = formatEmptyOutputReason(describeObserverOutputShape(content));
          const textContent = Array.isArray(content)
            ? content.filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n')
            : typeof content === 'string' ? content : '';

          const responseSize = textContent.length;

          const usage = message.message.usage;
          if (!message.error || message.message.model === SYNTHETIC_ASSISTANT_MODEL) turnUsage.add(message.message);
          if (usage) {
            accumulateClaudeUsage(session, usage);
            if (computeFullContextTokens(usage) > 0) turnReportedInput = true;

            // Real per-response usage for telemetry (tokens_input includes the
            // full context the model read: fresh + cache writes + cache reads).
            session.lastUsage = {
              input: computeFullContextTokens(usage),
              output: usage.output_tokens || 0,
            };

            logger.debug('SDK', 'Token usage captured', {
              sessionId: session.sessionDbId,
              inputTokens: usage.input_tokens,
              outputTokens: usage.output_tokens,
              cacheCreation: usage.cache_creation_input_tokens || 0,
              cacheRead: usage.cache_read_input_tokens || 0,
              cumulativeInput: session.cumulativeInputTokens,
              cumulativeOutput: session.cumulativeOutputTokens
            });
          }

          if (!hasTextBlock) {
            turnEmptyOutputReason = emptyOutputReason;
            logger.debug('SDK', 'Assistant frame carried no text block, leaving queued batch intact', {
              sessionId: session.sessionDbId,
              promptNumber: activeResponseContext.current?.promptNumber ?? session.lastPromptNumber,
              blockTypes: Array.isArray(content)
                ? [...new Set(content.map((c: any) => String(c?.type)))].join(',')
                : typeof content,
            });
            continue;
          }

          const discoveryTokens = (session.cumulativeInputTokens + session.cumulativeOutputTokens) - discoveryTokenBaseline;

          const originalTimestamp = session.earliestPendingTimestamp;

          if (responseSize > 0) {
            logger.dataOut('SDK', `Response received (${responseSize} chars)`, {
              sessionId: session.sessionDbId,
              promptNumber: activeResponseContext.current?.promptNumber ?? session.lastPromptNumber
            }, redactedLogPreview(textContent, 100));
          }

          // Only the CLI's own auth-failure status line; an observation may quote the phrase (#4253).
          if (
            message.error === 'authentication_failed' &&
            /^Invalid API key(?: · (?:Fix external API key|Please run \/login))?$/.test(textContent.trim())
          ) {
            throw new ClassifiedProviderError('Invalid API key for the Claude observer', {
              kind: 'auth_invalid', cause: null,
              action: 'Check the API key configured for the Claude observer before starting new work.',
            });
          }

          // The CLI's own model refusal (#5315). Without this it reaches the
          // parser as prose and the batch is dropped with restart advice that
          // cannot help. An observation may quote the phrase (#4253), so only
          // the structured error or the whole status line counts.
          if (message.error === 'model_not_found' || CLAUDE_MODEL_REFUSAL_STATUS_LINE.test(textContent.trim())) {
            throw claudeModelRefused(textContent.trim(), null);
          }

          // Only the assistant frame can resolve an alias such as `haiku`.
          const reportedModel = message.message.model;
          const servedModel = typeof reportedModel === 'string' ? reportedModel : undefined;

          settleLiveSend(activeResponseContext,
            isRateLimitedObserverOutput(textContent) || isContextOverflowObserverOutput(textContent));
          pacer.processingStarted();
          try {
            const stored = await processAgentResponse(
              textContent,
              session,
              this.dbManager,
              this.sessionManager,
              worker,
              discoveryTokens,
              originalTimestamp,
              'SDK',
              cwdTracker.lastCwd,
              servedModel,
              activeResponseContext.current,
              emptyOutputReason
            );
            if (stored) {
              turnInsertedObservationIds.push(...(stored.insertedObservationIds ?? []));
              // A summary a repeated Stop reused is tracked too: the result's
              // usage can only raise it, because updateDiscoveryTokens keeps the maximum.
              turnSummaryId = stored.summaryId ?? turnSummaryId;
            }
          } catch (processingError) {
            responseProcessingThrew = true;
            throw processingError;
          } finally {
            pacer.processingFinished();
          }

          discoveryTokenBaseline = session.cumulativeInputTokens + session.cumulativeOutputTokens;
          turnDispatchedText = true;
          flushPendingMemoryIdLog();
        }

        if (message.type === 'result') {
          turnServed = false;
          // The result message carries the turn's finalized usage (per-turn,
          // not cumulative — verified empirically against the SDK) plus a
          // CUMULATIVE total_cost_usd; per-compression cost is the delta
          // between consecutive results. The assistant message's
          // usage.output_tokens is an early-streaming placeholder and must
          // never feed telemetry.
          const resultUsage: ClaudeUsageSample | undefined = message.usage;
          turnUsage.finish(resultUsage, !message.is_error && message.subtype === 'success');
          // What this turn actually read feeds the generation budget (#2957):
          // the proxy history misses the SDK's system prompt and tool schemas.
          // An init turn's reading is not kept, so a budget smaller than the
          // init prompt cannot recycle every fresh generation on it. With the
          // feed paced to one unanswered prompt, lastGeneratorSource names the
          // prompt this result answers.
          if (resultUsage && session.lastGeneratorSource !== 'init') {
            session.lastContextTokens = computeFullContextTokens(resultUsage);
          }
          // No frame of this turn reported input, yet the turn read some: an
          // SSE-synthesizing gateway (#3664). Count the input the frames left
          // out, moving the baseline with it so the next response's discovery
          // delta stays its own, and give the rows this turn inserted the
          // turn's real cost (fresh input + cache writes + output, the basis
          // the frames normally give).
          if (resultUsage && !turnReportedInput) {
            const missedInput = (resultUsage.input_tokens || 0) + (resultUsage.cache_creation_input_tokens || 0);
            if (missedInput > 0) {
              session.cumulativeInputTokens += missedInput;
              discoveryTokenBaseline += missedInput;
              if (resultUsage.cache_read_input_tokens) {
                session.cumulativeCacheReadTokens =
                  (session.cumulativeCacheReadTokens ?? 0) + resultUsage.cache_read_input_tokens;
              }
              if (turnInsertedObservationIds.length > 0 || turnSummaryId !== null) {
                this.dbManager.getSessionStore().updateDiscoveryTokens(
                  turnInsertedObservationIds,
                  turnSummaryId,
                  missedInput + (resultUsage.output_tokens || 0),
                );
                this.dbManager.getCloudSync()?.notify();
              }
            }
          }
          turnReportedInput = false;
          turnInsertedObservationIds = [];
          turnSummaryId = null;

          const totalCostUsd = (message as any).total_cost_usd as number | undefined;
          let turnCostUsd: number | undefined;
          if (typeof totalCostUsd === 'number') {
            const prior = session.lastResultTotalCostUsd ?? 0;
            // A total below the prior baseline means the SDK session restarted
            // and its accumulator reset — the new total IS the turn's cost.
            turnCostUsd = totalCostUsd >= prior ? totalCostUsd - prior : totalCostUsd;
            session.lastResultTotalCostUsd = totalCostUsd;
          }

          const pending = session.pendingCompressionEvent;
          if (pending) {
            session.pendingCompressionEvent = null;
            const finalInput = resultUsage ? computeFullContextTokens(resultUsage) : undefined;
            const finalOutput = resultUsage ? resultUsage.output_tokens || 0 : undefined;
            telemetryBuffer.record('session_compressed', session.sessionDbId, {
              ...pending,
              tokens_input: finalInput,
              tokens_output: finalOutput,
              cost_usd: turnCostUsd,
              compression_ratio:
                finalInput && finalOutput
                  ? Math.round((finalInput / finalOutput) * 100) / 100
                  : undefined,
            });
          }

          const resultSubtype = (message as any).subtype as string | undefined;
          const resultIsError = (message as any).is_error === true || resultSubtype !== 'success';

          // the result frame is authoritative for this turn's usage. keep the
          // fields flat so the info logger prints every count, and skip the
          // synthetic init prompt because it is not an observer response.
          if (resultUsage && session.lastGeneratorSource !== 'init') {
            logger.info('SDK', 'Observer turn usage', {
              sessionId: session.sessionDbId,
              promptNumber: activeResponseContext.current?.promptNumber ?? session.lastPromptNumber,
              inputTokens: resultUsage.input_tokens ?? 0,
              cacheCreationInputTokens: resultUsage.cache_creation_input_tokens ?? 0,
              cacheReadInputTokens: resultUsage.cache_read_input_tokens ?? 0,
              fullContextTokens: computeFullContextTokens(resultUsage),
              outputTokens: resultUsage.output_tokens ?? 0,
            });
          }

          // The turn is over and the model never emitted text. Only a
          // successful turn means the model read the batch — forward its empty
          // answer once, and ResponseProcessor holds it to the skip contract
          // (asked for once more in a fresh generation, then dropped) instead
          // of it being retried forever. A failed turn never reached that
          // judgement, so its batch goes back to the buffer for the drain to
          // re-yield. Exactly one such retry per generator pass: a message is
          // always pending while a batch is re-queued, so the buffer never
          // idles out, and an endlessly failing turn would spin on it.
          if (!turnDispatchedText) {
            // #4732: an always-thinking gateway upstream rejects the
            // thinking param with 400/1210 and the CLI reports it as a
            // failed turn whose empty reply would flow down the
            // no-observation-XML path and drop the claimed batch. Name the
            // rejection on the first sight, strip the param for every later
            // generation on this session, and pause this one as a transport
            // exit: the claimed batch is re-queued and the transport resume
            // opens the next generation with thinking omitted. One strip
            // per session — if the gateway refused the param once it keeps
            // refusing it, and a second pause here would just loop. This sits
            // above the ordinary one-retry gate: an earlier textless failure
            // that already used that retry must not hide the rejection.
            const resultErrorFeedback = [
              typeof (message as any).result === 'string' ? (message as any).result : '',
              ...(((message as any).errors as string[] | undefined) ?? []),
            ].join('\n');
            if (resultIsError && !session.observerThinkingStripped && isThinkingRejectFeedback(resultErrorFeedback)) {
              session.observerThinkingStripped = true;
              logger.warn('SDK', 'Upstream rejected the thinking parameter; retrying the next generation with it stripped (#4732)', {
                sessionId: session.sessionDbId,
                claimed: session.claimedMessageIds.length,
              });
              await this.resetProcessingFor(session);
              session.abortReason = 'transport:thinking_rejected';
              try {
                session.abortController.abort();
              } catch {
                // best-effort
              }
              break;
            }
            // A textless error result can carry the same 429 as an assistant
            // frame. Give it to the normal throttle handler before any retry.
            const throttled = resultIsError && isRateLimitedObserverOutput(resultErrorFeedback);
            settleLiveSend(activeResponseContext, throttled);
            // With no paid send left, a re-queue would only park the batch
            // unreported: ResponseProcessor reports it and routes around Claude.
            if (resultIsError && !throttled && !retriedAfterErrorResult && !isClaimedBatchOutOfPaidSends(session)) {
              retriedAfterErrorResult = true;
              logger.warn('SDK', 'SDK turn failed before emitting text, re-queueing the claimed batch', {
                sessionId: session.sessionDbId,
                subtype: resultSubtype,
              });
              await this.resetProcessingFor(session);
            } else {
              pacer.processingStarted();
              try {
                await processAgentResponse(
                  throttled ? resultErrorFeedback : '',
                  session,
                  this.dbManager,
                  this.sessionManager,
                  worker,
                  (session.cumulativeInputTokens + session.cumulativeOutputTokens) - discoveryTokenBaseline,
                  session.earliestPendingTimestamp,
                  'SDK',
                  cwdTracker.lastCwd,
                  undefined,
                  activeResponseContext.current,
                  turnEmptyOutputReason ?? 'no-content-blocks'
                );
              } catch (processingError) {
                responseProcessingThrew = true;
                throw processingError;
              } finally {
                pacer.processingFinished();
              }
              discoveryTokenBaseline = session.cumulativeInputTokens + session.cumulativeOutputTokens;
              flushPendingMemoryIdLog();
            }
          }
          if (!resultIsError) {
            retriedAfterErrorResult = false;
          }
          turnDispatchedText = false;
          turnEmptyOutputReason = undefined;
          // The result frame is the one turn boundary every outcome passes
          // through — XML, empty/prose, and the failed-turn re-queue above,
          // which never reaches processAgentResponse. Opening the feed per text
          // frame instead would let a multi-frame turn release it early (#4066).
          pacer.answer();
        }
      }
      // The stream ended on its own: no result-driven exit (quota guard, stall,
      // ResponseProcessor pause) and no abort (idle, shutdown, recycle, switch)
      // named a reason. The SDK child exited mid-conversation, so the prompt it
      // was answering will never be answered. Left here, the exit reaches
      // GeneratorExitHandler as null and the buffered work is finalized away;
      // a `transport` reason keeps the session, and releasing the claim lets
      // the next generation re-send the batch instead of leaving it claimed.
      // The abort also wakes a generator parked in the message drain between
      // turns, which pacer.close() alone does not reach.
      if (!session.abortReason) {
        settleLiveSend(activeResponseContext);
        await this.releaseClaimedBatchForTransportExit(session, 'transport:sdk_eof');
      }
    } catch (error) {
      // A raw 401 used to reach the runner as a generic failure, which
      // finalized the session and hid the access problem until repeated
      // failures. Limit this to explicit provider refusals. Storage errors,
      // arbitrary prose and permission-only 403s are not login diagnoses.
      if (!session.abortReason && !session.abortController.signal.aborted && !responseProcessingThrew) {
        const refusal = isClassified(error)
          ? error.kind === 'auth_invalid' ? error : null
          : error instanceof Error && 'status' in error && error.status === 401
            ? new ClassifiedProviderError('Claude observer access refused (HTTP 401)', {
                kind: 'auth_invalid', cause: error,
                action: 'Check the observer login or API key before starting new work.',
              })
            : null;
        if (refusal) {
          session.abortReason = 'auth:claude_refused';
          session.abortController.abort();
          await this.resetProcessingFor(session);
          throw refusal;
        }
      }
      // A missing binary (ENOENT) or a Windows .cmd/.bat shim that cannot be
      // launched without a shell (EINVAL) surfaces here as a raw spawn error.
      // Left unclassified it is a generic failure, retried on every later
      // observation; classified, the setup problem is reported once, like the
      // findClaudeExecutable guard at the top of startSession. The resolved path
      // goes with it, so the recheck gate does not re-run the same file. Any
      // other error keeps its own shape.
      if (isSpawnFailure(error)) this.recordAndThrowClassified(error, claudePath);
      // #4732: the CLI can also surface the thinking rejection as a thrown
      // 400 instead of an error result frame. Same response as the result-frame
      // branch above: name it, strip the param for the next generation, and
      // release the claimed batch through the transport exit so the resume
      // retries with thinking omitted. The transport exit aborts the session
      // controller and keeps the session, so the error rethrown below is
      // ignored by the generator's catch (SessionRoutes: an error after abort
      // is not booked as an observer failure) and the batch is retried.
      if (
        !session.abortReason &&
        !responseProcessingThrew &&
        !session.observerThinkingStripped &&
        isThinkingRejectFeedback(describeErrorFeedbackText(error))
      ) {
        session.observerThinkingStripped = true;
        logger.warn('SDK', 'Upstream rejected the thinking parameter; retrying the next generation with it stripped (#4732)', {
          sessionId: session.sessionDbId,
          claimed: session.claimedMessageIds.length,
        });
        await this.releaseClaimedBatchForTransportExit(session, 'transport:thinking_rejected');
      }
      // A spent allowance thrown by the CLI (a spent API key's credit balance
      // arrives as a 400) pauses like the quota prose path: the claimed batch
      // goes back to pending, and the classified error tells the runner to
      // book a quota pause instead of a generic failure.
      if (!session.abortReason && !responseProcessingThrew && !isClassified(error)) {
        const classified = classifyClaudeError(error);
        if (classified.kind === 'quota_exhausted') {
          session.abortReason = 'quota:unknown:quota_exhausted';
          try {
            session.abortController.abort();
          } catch {
            // best-effort
          }
          await this.resetProcessingFor(session);
          throw classified;
        }
      }
      // The stream broke with the batch still claimed. Only a transient fault
      // of the stream itself is released for the transport resume. Anything
      // classifyClaudeError calls non-transient (a refused credential, a 400,
      // "Prompt is too long") and any throw from processAgentResponse
      // (storage) is rethrown untouched, so the runner books it in observer
      // health exactly as before instead of resending it on the backoff.
      if (
        !session.abortReason &&
        !responseProcessingThrew &&
        !isClassified(error) &&
        classifyClaudeError(error).kind === 'transient'
      ) {
        settleLiveSend(activeResponseContext);
        await this.releaseClaimedBatchForTransportExit(session, 'transport:sdk_stream');
      }
      throw error;
    } finally {
      // Whatever ended the stream (throw, quota break, abort), nothing will
      // answer the feed's last prompt any more.
      turnUsage?.finish();
      pacer.close();
      // Safety net for paths where the SDK never invoked the spawn factory;
      // a leaked reservation would occupy an agent slot until worker restart.
      slotReservation.release();
      // A stashed compression event whose turn never reached a result message
      // (abort/kill) still ships — without token fields, per the no-estimates
      // rule — instead of being silently dropped.
      if (session.pendingCompressionEvent) {
        telemetryBuffer.record('session_compressed', session.sessionDbId, session.pendingCompressionEvent);
        session.pendingCompressionEvent = null;
      }
      const tracked = getSdkProcessForSession(session.sessionDbId);
      if (tracked && tracked.process.exitCode === null) {
        await ensureSdkProcessExit(tracked, 5000);
      }
    }

    const sessionDuration = Date.now() - session.startTime;
    logger.success('SDK', 'Agent completed', {
      sessionId: session.sessionDbId,
      duration: `${(sessionDuration / 1000).toFixed(1)}s`,
      ...observerUsageLogFields(session)
    });
  }

  /**
   * Reset claimed work on the source this session actually reads. Transient
   * recovery sessions own an isolated queue and must never touch the live
   * SessionManager buffer.
   */
  private async resetProcessingFor(session: ActiveSession): Promise<void> {
    if (session.transientMessageSource) {
      session.transientMessageSource.resetProcessingToPending();
      return;
    }
    await this.sessionManager.resetProcessingToPending(session.sessionDbId);
  }

  /**
   * End a generation whose SDK stream ended or broke without a result (#4066
   * left these two exits unnamed). The `transport` category is one
   * GeneratorExitHandler preserves, so the session and its buffer survive for
   * the transport-backoff resume; the abort ends the feed (and wakes a
   * generator parked in the drain); releasing the claim lets that resume
   * re-send the batch. A reason already set (quota, auth, overflow, stall,
   * idle, shutdown) is never overwritten: callers check before calling.
   */
  private async releaseClaimedBatchForTransportExit(session: ActiveSession, reason: string): Promise<void> {
    session.abortReason = reason;
    logger.warn('SDK', 'SDK stream ended without a result; preserving the claimed batch for the next generation', {
      sessionId: session.sessionDbId,
      reason,
      claimed: session.claimedMessageIds.length,
    });
    try {
      session.abortController.abort();
    } catch {
      // best-effort
    }
    if (session.claimedMessageIds.length > 0) {
      await this.resetProcessingFor(session);
    }
    // Transport resumes are not bounded off the gateway, so a child that keeps
    // exiting would stall capture with nothing booked. Tell observer health
    // once, on the exit that reaches the bound, so SessionStart warns. An
    // answered queued-work turn resets the count (ResponseProcessor).
    session.consecutiveSdkStreamExits = (session.consecutiveSdkStreamExits ?? 0) + 1;
    if (session.consecutiveSdkStreamExits === MAX_CONSECUTIVE_SDK_STREAM_EXITS) {
      recordObserverFailure('claude', {
        kind: 'transient',
        message: `The Claude SDK stream ended ${MAX_CONSECUTIVE_SDK_STREAM_EXITS} times in a row without answering queued work`,
      });
    }
  }

  /** One bounded, standalone SDK call on the same Observer provider path. */
  private async runStandaloneObserverPrompt(
    prompt: string,
    context: {
      sessionDbId: number;
      contentSessionId: string;
      project: string;
      signals?: AbortSignal[];
      /** Set when the session's gateway already refused the thinking param (#4732). */
      thinkingStripped?: boolean;
      /** The session's quota-fallback credential (ActiveSession.claudeAuthOverride). */
      standIn?: ClaudeCredential;
      /** The session's own observer account (#6996), when the opt-in is on. */
      sessionConfigDir?: string | null;
      /**
       * Stream partial messages (`includePartialMessages: true`) so condense
       * calls can track thinking tokens and reply text live (#6503). Absent on
       * non-condense callers such as the Telegram wrap-up.
       */
      includePartialMessages?: boolean;
      recordFieldCompressionUsage?: boolean;
      /**
       * Cap the CLI's own API retries (CLAUDE_CODE_MAX_RETRIES). TITANS passes 0
       * so one conversation observation is one paid send at most.
       */
      maxApiRetries?: number;
      /**
       * Separate streaming hard caps for the condense call (#6503). When either
       * budget is exceeded while streaming, the child is signaled directly and
       * aborted so the CLI never sees a cut and never retries.
       */
      streamBudgets?: {
        maxThinkingTokens?: number;
        maxReplyChars?: number;
      };
    },
    modelId: string,
    claudePath: string,
  ): Promise<{ text: string; stopReason: 'end_turn' | 'max_tokens'; servedModel?: string } | null> {
    const isolatedEnv = sanitizeEnv(await buildIsolatedEnvWithFreshOAuth(true, {
      standIn: context.standIn,
      ...(Object.prototype.hasOwnProperty.call(context, 'sessionConfigDir')
        ? { sessionConfigDir: context.sessionConfigDir } : {}),
    }));
    const turnUsage = context.recordFieldCompressionUsage
      ? collectClaudeTurnUsage(observerCallRecorder(() => this.dbManager.getSessionStore().db, {
        sessionDbId: context.sessionDbId, provider: 'claude',
        billing: claudeUsageBilling(isolatedEnv), model: modelId || null,
      }))
      : undefined;
    const controller = new AbortController();
    const abort = () => controller.abort();
    const signals = context.signals ?? [];
    for (const source of signals) {
      source.addEventListener('abort', abort, { once: true });
      if (source.aborted) abort();
    }
    const baseSpawnFactory = createStandaloneSdkSpawnFactory(standaloneObserverRegistrySessionId(context.sessionDbId));
    let spawnedChild: SpawnedSdkProcess | null = null;
    const spawnClaudeCodeProcess = (spawnOptions: Parameters<typeof baseSpawnFactory>[0]): SpawnedSdkProcess => {
      const child = baseSpawnFactory(spawnOptions);
      spawnedChild = child;
      return child;
    };
    // Signal the child directly before abort(): abort() alone takes ~2s to
    // reach the CLI subprocess, whereas SIGTERM stops it before it can retry
    // or keep streaming (#6503).
    const stopChild = (): void => {
      if (spawnedChild && !spawnedChild.killed && spawnedChild.exitCode === null) {
        try {
          spawnedChild.kill('SIGTERM');
        } catch {
          // best-effort: child may have already exited
        }
      }
      try {
        controller.abort();
      } catch {
        // best-effort
      }
    };
    try {
      if (controller.signal.aborted) return null;
      const result = query({
        prompt,
        options: {
          ...buildHardenedSdkOptions({
            source: 'Observer',
            sessionDbId: context.sessionDbId,
            contentSessionId: context.contentSessionId,
            project: context.project,
            model: modelId,
            // A one-turn prompt has no subsequent turn to reuse its cache.
            env: {
              ...isolatedEnv,
              DISABLE_PROMPT_CACHING: '1',
              ...(context.maxApiRetries !== undefined ? { CLAUDE_CODE_MAX_RETRIES: String(context.maxApiRetries) } : {}),
            },
            pathToClaudeCodeExecutable: claudePath,
            abortController: controller,
            // Same thinking policy as the generation path (#4732): the
            // operator's setting, overridden by a session that already had
            // the param refused once.
            thinking: resolveObserverThinkingOption(
              context.thinkingStripped
                ? 'omit'
                : SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH).CLAUDE_MEM_OBSERVER_THINKING,
            ),
            effort: resolveClaudeEffort(
              SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH).CLAUDE_MEM_OBSERVER_EFFORT,
              'CLAUDE_MEM_OBSERVER_EFFORT',
            ),
            // Register the child so the shutdown cascade reaches it. A
            // standalone record takes no slot and stops no other SDK child:
            // the two field compressions of one observation run at once.
            spawnClaudeCodeProcess,
          }),
          maxTurns: 1,
          ...(context.includePartialMessages ? { includePartialMessages: true } : {}),
        },
      });

      const maxThinkingTokens = context.streamBudgets?.maxThinkingTokens;
      const maxReplyChars = context.streamBudgets?.maxReplyChars;
      let thinkingTokens = 0;
      let replyChars = 0;
      let stoppedByBudget: 'thinking' | 'reply' | null = null;
      let out = '';
      let servedModel: string | undefined;
      let completed = false;
      try {
        for await (const message of result) {
          if (
            message.type === 'system' &&
            (message as any).subtype === 'thinking_tokens' &&
            typeof (message as any).estimated_tokens === 'number'
          ) {
            thinkingTokens = Math.max(thinkingTokens, (message as any).estimated_tokens);
            if (maxThinkingTokens !== undefined && thinkingTokens > maxThinkingTokens) {
              stoppedByBudget = 'thinking';
              stopChild();
              break;
            }
          }
          if (message.type === 'stream_event') {
            const { event } = message;
            if (event?.type === 'message_start') {
              const { id, model, usage } = event.message;
              // Keep the provider's input counts if a cap stops the stream
              // before the complete assistant frame. Output is still provisional.
              turnUsage?.add({ id, model, usage: { ...usage, output_tokens: undefined } });
            }
            if (
              event?.type === 'content_block_delta' &&
              event.delta?.type === 'text_delta' &&
              typeof event.delta.text === 'string'
            ) {
              replyChars += event.delta.text.length;
              if (maxReplyChars !== undefined && replyChars > maxReplyChars) {
                stoppedByBudget = 'reply';
                stopChild();
                break;
              }
            }
          }
          if (message.type === 'assistant') {
            const synthetic = message.message.model === SYNTHETIC_ASSISTANT_MODEL;
            if (!message.error || synthetic) turnUsage?.add(message.message);
            // The CLI's own notices come as assistant messages from the '<synthetic>'
            // model. They are never model text: not condensed text, not a wrap-up.
            if (synthetic) continue;
            const content = (message as any).message.content;
            const text = Array.isArray(content)
              ? content.filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n')
              : typeof content === 'string' ? content : '';
            // A combined reply has a known writer only when all text frames agree.
            if (text) {
              const reported = typeof message.message.model === 'string' ? message.message.model : undefined;
              servedModel = !out || servedModel === reported ? reported : undefined;
              out += text;
            }
          }
          if (message.type === 'result') {
            turnUsage?.finish(message.usage, !message.is_error && message.subtype === 'success');
            // Assistant text can be an API error or a partial answer. Only the
            // terminal result makes it a usable compression/wrap-up response.
            if (message.is_error || message.subtype !== 'success') {
              const details = message.subtype === 'success' ? message.result : message.errors.join('\n');
              throw new Error(`Claude standalone prompt failed (${message.subtype}): ${details}`);
            }
            completed = true;
          }
        }
      } catch (error) {
        if (!stoppedByBudget) throw error;
      }
      if (stoppedByBudget) {
        logger.warn('SDK', 'Stopped Claude condense stream after exceeding output budget', {
          sessionId: context.sessionDbId,
          budget: stoppedByBudget,
          thinkingTokens,
          replyChars,
          ...(maxThinkingTokens !== undefined ? { maxThinkingTokens } : {}),
          ...(maxReplyChars !== undefined ? { maxReplyChars } : {}),
        });
        return { text: '', stopReason: 'max_tokens' };
      }
      if (!completed) throw new Error('Claude standalone prompt ended without a result');
      return out ? { text: out, stopReason: 'end_turn', servedModel } : null;
    } finally {
      turnUsage?.finish();
      for (const source of signals) source.removeEventListener('abort', abort);
    }
  }

  /**
   * The output-token cap a field-compression request is sized by, so the
   * condense prompt never asks for more than the cap can carry (#6503). The
   * HTTP providers also send this value as the request's max_tokens; the
   * Agent SDK exposes no per-request output cap (its Options carry maxTurns,
   * maxThinkingTokens and maxBudgetUsd only), so on this path the sized ask
   * is the control the setting gets — the call site previously passed no cap
   * at all, and condense replies averaged ~3x their target.
   */
  private fieldCompressionMaxOutputTokens(): number {
    return resolveObserverMaxOutputTokens();
  }

  private async compressField(
    text: string,
    budgetChars: number,
    session: ActiveSession,
    modelId: string,
    claudePath: string,
    signal: AbortSignal,
  ): Promise<CompressedField | null> {
    if (!isObserverCaptureEnabled(SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH))) {
      return null;
    }
    const fixedBudget = session.fixedPaidSendBudget;
    if (fixedBudget) {
      if (!fixedBudget.hasRemainingPaidSend()) return null;
      fixedBudget.recordPaidSend();
    }
    const condensed = await this.runStandaloneObserverPrompt(
      buildFieldCompressionPrompt(text, budgetChars),
      {
        sessionDbId: session.sessionDbId,
        contentSessionId: session.contentSessionId,
        project: session.project,
        signals: [signal, session.abortController.signal],
        thinkingStripped: session.observerThinkingStripped,
        standIn: session.claudeAuthOverride ?? undefined,
        sessionConfigDir: sessionObserverConfigDir(session),
        includePartialMessages: true,
        recordFieldCompressionUsage: true,
        streamBudgets: {
          maxThinkingTokens: resolveFieldCondenseMaxThinkingTokens(),
          maxReplyChars: resolveFieldCondenseMaxReplyChars(),
        },
      },
      modelId,
      claudePath,
    );
    if (!condensed) return null;
    return { text: condensed.text, truncated: condensed.stopReason === 'max_tokens' };
  }

  /** Format a stored summary through the same hardened Claude SDK path as summaries. */
  async formatTelegramWrapup(
    input: TelegramWrapupFormatterInput,
    activeModelId?: string,
  ): Promise<string> {
    const claudePath = await findClaudeExecutable('SDK');
    const modelId = activeModelId ?? this.getSummaryModelId();
    const reply = await this.runStandaloneObserverPrompt(
      buildTelegramWrapupPrompt(input.summaryText),
      input,
      modelId,
      claudePath,
    );
    const text = reply?.text;
    if (!text?.trim()) {
      const error = new Error('Claude returned no text for the Telegram wrap-up');
      logger.error('TELEGRAM', error.message, { sessionId: input.sessionDbId, model: modelId }, error);
      throw error;
    }
    return text;
  }

  /**
   * One TITANS conversation-observation request through the same one-turn
   * Claude SDK path as the wrap-up. One paid send at most: nothing retries it
   * here and the CLI's own API retries are turned off, so a failure costs this
   * turn's observation only. It uses the live session's observer account and
   * quota stand-in, as the session's own observer would, and records usage.
   */
  async observeConversation(
    input: ConversationObserverInput,
    activeModelId?: string,
  ): Promise<ConversationObserverReply> {
    const claudePath = await findClaudeExecutable('SDK');
    // Summary tier, as the OpenAI-compatible path does: a running observer's
    // own model gives way to a cheaper summary model when one is set.
    const modelId = activeModelId
      ? resolveSummaryTierModel(activeModelId, SettingsDefaultsManager.loadFromFile(paths.settings()))
      : this.getSummaryModelId();
    const session = this.sessionManager.getSession(input.sessionDbId);
    const reply = await this.runStandaloneObserverPrompt(input.prompt, {
      ...input,
      ...(session ? {
        thinkingStripped: session.observerThinkingStripped,
        standIn: session.claudeAuthOverride ?? undefined,
        sessionConfigDir: sessionObserverConfigDir(session),
      } : {}),
      recordFieldCompressionUsage: true,
      maxApiRetries: 0,
    }, modelId, claudePath);
    return { text: reply?.text ?? '', model: reply?.servedModel, provider: 'claude' };
  }

  private async *createMessageGenerator(
    session: ActiveSession,
    cwdTracker: { lastCwd: string | undefined },
    activeResponseContext: ClaudeTurn,
    worker?: WorkerRef,
    compressField?: FieldCompressor,
    pacer: ObserverResponsePacer = new ObserverResponsePacer(),
  ): AsyncIterableIterator<SDKUserMessage> {
    const mode = resolveSessionMode(session);
    const stopIfCaptureDisabled = async (): Promise<boolean> => {
      if (isObserverCaptureEnabled(SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH))) return false;
      const discarded = session.transientMessageSource
        ? session.transientMessageSource.dropRemaining()
        : await this.sessionManager.clearPendingForSession(session.sessionDbId);
      logger.info('SESSION', 'Observer capture disabled before provider send; discarding buffered work', {
        sessionId: session.sessionDbId,
        discarded,
      });
      return true;
    };

    // Prompt 0 means no user_prompts row was ever written for this session
    // (a transcript-ingested turn with no anchor). Treat it, like the genuine
    // first prompt, as an init: a self-contained prompt the observer can act
    // on — never a continuation that expects a resumed conversation it never
    // had, which the model rejects as prose and the batch is then dropped
    // (#3653).
    const isInitPrompt = session.lastPromptNumber <= 1;
    logger.info('SDK', 'Creating message generator', {
      sessionDbId: session.sessionDbId,
      contentSessionId: session.contentSessionId,
      lastPromptNumber: session.lastPromptNumber,
      isInitPrompt,
      promptType: isInitPrompt ? 'INIT' : 'CONTINUATION'
    });

    // Release claims a previous generation left unconfirmed (a quota-guard
    // abort does not reset them) BEFORE the init prompt goes out. The iterator
    // resets them too, but only once the init reply has been awaited — and that
    // reply would otherwise confirm the stale claim unanswered (#4066).
    await this.resetProcessingFor(session);
    // A provider switch can arrive with a spent batch at the head. Park it
    // before claiming or condensing anything, leaving new inputs sendable.
    if (!session.fixedPaidSendBudget) this.sessionManager.parkBatchOnSpentPaidSendBudget?.(session);

    // Brief the generation with the same session-start context a new Claude Code
    // session gets, so a conversation that starts partway through continues from
    // the memory rather than from nothing (#3800).
    const priorContext = await loadSessionStartContext(session, cwdTracker.lastCwd);
    const buildFramingPrompt = (includeObserverInstructions: boolean): string => isInitPrompt
      ? buildInitPrompt(session.project, session.contentSessionId, session.userPrompt, mode, priorContext, includeObserverInstructions)
      : buildContinuationPrompt(session.userPrompt, session.lastPromptNumber, session.contentSessionId, mode, priorContext, includeObserverInstructions);
    // The observer instructions already go out as the SDK system prompt
    // (#7041), so the turn the SDK receives leaves them out. The proxy history
    // keeps the full framing prompt: it stands in for the whole conversation
    // the SDK holds, system prompt included, when the budget is checked.
    const initPrompt = buildFramingPrompt(false);
    activeResponseContext.current = snapshotResponseContext(session);

    // This SDK process never resumes, so the proxy history starts over with it.
    openObserverGeneration(session, buildFramingPrompt(true));

    // By default the init prompt is not a turn of its own: it goes out in the
    // same message as the first observation or summary prompt.
    const observeBarePrompt = observesBarePrompts();
    let pendingInitPrompt: string | null = observeBarePrompt ? null : initPrompt;
    const withPendingInitPrompt = (prompt: string): string => {
      if (pendingInitPrompt === null) return prompt;
      const combined = `${pendingInitPrompt}\n\n${prompt}`;
      pendingInitPrompt = null;
      return combined;
    };

    const beginBatchSend = (): boolean => {
      const budget = paidSendBudgetForClaimedBatch(session);
      if (!budget) return true;
      if (!budget.hasRemainingPaidSend()) {
        if (!session.fixedPaidSendBudget) {
          session.abortReason = `transport:${PAID_SEND_BUDGET_EXHAUSTED_CODE}`;
          session.abortController.abort();
        }
        return false;
      }
      // Recovery counts at dispatch. Live turns wait for the outcome so a
      // known pre-inference refusal (e.g. thinking rejected) is still free.
      if (session.fixedPaidSendBudget) budget.recordPaidSend();
      else activeResponseContext.liveSend = budget;
      return true;
    };

    let answeredBeforeSend: number;
    if (observeBarePrompt) {
      if (await stopIfCaptureDisabled()) return;
      const fixedInitBudget = session.fixedPaidSendBudget;
      if (fixedInitBudget) {
        if (!fixedInitBudget.hasRemainingPaidSend()) return;
        fixedInitBudget.recordPaidSend();
      }
      session.lastPromptSentAt = Date.now();
      session.lastGeneratorSource = 'init';
      answeredBeforeSend = pacer.mark();
      yield {
        type: 'user',
        message: {
          role: 'user',
          content: initPrompt
        },
        session_id: session.contentSessionId,
        parent_tool_use_id: null,
        isSynthetic: true
      };
      if (!(await this.awaitObserverAnswer(session, pacer, answeredBeforeSend, activeResponseContext))) return;
    }

    // Each pass waits for the previous prompt's answer at the bottom of the loop,
    // BEFORE the iterator is pulled again, so nothing is claimed while a prompt
    // is still unanswered (#4066).
    const messageIterator = session.transientMessageSource
      ? session.transientMessageSource.getMessageIterator()
      : this.sessionManager.getMessageIterator(session.sessionDbId);
    for await (const message of messageIterator) {
      session.pendingAgentId = message.agentId ?? null;
      session.pendingAgentType = message.agentType ?? null;

      if (message.cwd) {
        cwdTracker.lastCwd = message.cwd;
      }

      if (message.type === 'observation') {
        if (await stopIfCaptureDisabled()) return;
        // Retire a full generation BEFORE yielding. The SDK holds the real
        // conversation server-side, but conversationHistory tracks every prompt
        // fed into it, so its size is the proxy for how close that conversation
        // is to the ceiling (#3800).
        if (shouldRecycleConversation(session.conversationHistory, this.conversationMaxChars(session), session.lastContextTokens)) {
          await recycleObserverConversation(
            session,
            this.sessionManager,
            worker,
            'budget',
            describeGenerationUsage(session.conversationHistory, session.lastContextTokens),
          );
          return;
        }

        // An oversized payload is condensed by a bounded model pass before the
        // prompt is built, so the observation carries a summary of the whole
        // field rather than a head/tail slice with the middle cut out (#3800).
        // The field cap scales with the model's window (#3625).
        // A newer user prompt may arrive while the payload is being condensed.
        activeResponseContext.current = {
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
          if (await stopIfCaptureDisabled()) return;
          if (triage.decision === 'abort' || signal.aborted || !canTriageClaim(session, message._persistentId)) return;
          if (triage.decision === 'skip') {
            await confirmWithoutStorage(session, activeResponseContext.current, this.dbManager, this.sessionManager, worker);
            this.sessionManager.recordTriageModelSkipped();
            continue;
          }
        }
        const fieldMaxChars = observationFieldMaxChars(session.observerContextWindowTokens);
        const optimized = compressField
          ? await optimizeObservationFields(
              { toolInput: message.tool_input, toolOutput: message.tool_response },
              compressField,
              { sessionDbId: session.sessionDbId, toolName: message.tool_name },
              fieldMaxChars,
              resolveFieldOptimizeTimeoutMs,
              session.observerContextWindowTokens,
              () => this.fieldCompressionMaxOutputTokens(),
              resolveFieldCondenseEnabled,
              sanitize,
            )
          : prepareObservationFields({
              toolName: message.tool_name, toolInput: message.tool_input, toolOutput: message.tool_response,
            }, fieldMaxChars, sanitize, false);

        // Field compression is itself a provider request. If capture was
        // disabled while it was in flight, do not follow it with the paid
        // observation request.
        if (await stopIfCaptureDisabled() || session.abortController.signal.aborted) return;

        const obsPrompt = buildObservationPrompt({
          id: 0, // Not used in prompt
          tool_name: message.tool_name!,
          tool_input: JSON.stringify(optimized.toolInput),
          tool_output: JSON.stringify(optimized.toolOutput),
          created_at_epoch: session.isTransientRecovery ? message._originalTimestamp : Date.now(),
          cwd: message.cwd
        }, fieldMaxChars, takeObserverSchemaReminder(session));
        const batchPrompt = this.withQueuedObservations(session, message, obsPrompt, fieldMaxChars);

        if (!beginBatchSend()) return;

        const turn = appendObserverTurn(session, message, batchPrompt);

        session.lastPromptSentAt = Date.now();
        session.lastGeneratorSource = 'ingest';
        answeredBeforeSend = pacer.mark();
        yield {
          type: 'user',
          message: {
            role: 'user',
            content: withPendingInitPrompt(turn)
          },
          session_id: session.contentSessionId,
          parent_tool_use_id: null,
          isSynthetic: true
        };
        if (!(await this.awaitObserverAnswer(session, pacer, answeredBeforeSend, activeResponseContext))) return;
      } else if (message.type === 'summarize') {
        if (await stopIfCaptureDisabled()) return;
        const project = message.captureProject ?? session.project;
        const summaryPrompt = buildSummaryPrompt({
          id: session.sessionDbId,
          memory_session_id: session.memorySessionId,
          project,
          user_prompt: session.userPrompt,
          last_assistant_message: message.last_assistant_message || ''
        }, mode);
        activeResponseContext.current = {
          ...snapshotResponseContext(session),
          project,
          promptNumber: message.prompt_number ?? session.lastPromptNumber,
        };

        if (!beginBatchSend()) return;

        const turn = appendObserverTurn(session, message, summaryPrompt);

        session.lastPromptSentAt = Date.now();
        session.lastGeneratorSource = 'summarize';
        answeredBeforeSend = pacer.mark();
        yield {
          type: 'user',
          message: {
            role: 'user',
            content: withPendingInitPrompt(turn)
          },
          session_id: session.contentSessionId,
          parent_tool_use_id: null,
          isSynthetic: true
        };
        if (!(await this.awaitObserverAnswer(session, pacer, answeredBeforeSend, activeResponseContext))) return;
      }
    }
  }

  /**
   * One prompt per queued event let a busy session's backlog grow faster than
   * its single observer could drain it. Claim the queued observations that
   * come next for this one's prompt number, agent and cwd into the same prompt,
   * passing over other agents' events, within a count and character budget,
   * without waiting for more (the CodexProvider pattern). The claimed ids ride on the session, so
   * the normal confirm/reset covers the whole batch. A field too large for the
   * cap needs its own condensing pass, so it ends the batch.
   */
  private withQueuedObservations(
    session: ActiveSession,
    first: PendingMessageWithId,
    firstPrompt: string,
    fieldMaxChars: number,
  ): string {
    const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
    return extendObservationPrompt(first, {
      count: boundedInteger(settings.CLAUDE_MEM_CLAUDE_OBSERVATION_BATCH_SIZE, 1, 32),
      firstPrompt,
      claim: (accepts, mayPassOver) => session.transientMessageSource
        ? session.transientMessageSource.claimNextObservation(accepts)
        : this.sessionManager.claimNextObservation(session.sessionDbId, accepts, mayPassOver),
      render: candidate => buildObservationPrompt({
        id: 0,
        tool_name: candidate.tool_name!,
        ...queuedObservationFields(candidate, fieldMaxChars, settings.CLAUDE_MEM_SANITIZE_PAYLOADS !== 'false'),
        created_at_epoch: session.isTransientRecovery ? candidate._originalTimestamp : Date.now(),
        cwd: candidate.cwd,
      }, fieldMaxChars),
      needsOwnPass: candidate => [candidate.tool_input, candidate.tool_response].some(field =>
        (JSON.stringify(field, null, 2) ?? '').length > fieldMaxChars),
      fits: (addition, combined) => combined.length + 2 + addition.length <= 2 * fieldMaxChars,
    });
  }

  /**
   * Hold the feed until the prompt just yielded has been answered (#4066).
   * Returns false when the generator should end instead of pulling more work.
   *
   * The wait sits outside the drain, so a slow reply never counts as drain
   * idleness. Nothing else watches a live-but-silent SDK child, though: the
   * drain's idle timeout used to catch it once the unpaced feed had claimed
   * everything. The same window is applied here, but a stall preserves the
   * claimed batch ('transport' exit) instead of finalizing the session and
   * dropping the backlog the way an idle exit does.
   */
  private async awaitObserverAnswer(
    session: ActiveSession,
    pacer: ObserverResponsePacer,
    answeredBeforeSend: number,
    turn: ClaudeTurn,
  ): Promise<boolean> {
    const stallMs = this.responseStallMs();
    const outcome = await pacer.waitForAnswer(answeredBeforeSend, session.abortController.signal, stallMs);
    if (outcome === 'answered') return !session.abortController.signal.aborted;
    if (outcome === 'stalled') {
      logger.warn('SDK', 'Observer prompt went unanswered; preserving the claimed batch and stopping this generation', {
        sessionId: session.sessionDbId,
        waitedMs: stallMs,
        claimed: session.claimedMessageIds.length,
      });
      // Abort before releasing the claims: the pacer has already fenced the SDK
      // loop, and killing the stream first means no late frame can be processed
      // between the release and the abort.
      session.abortReason = 'transport:response_stall';
      settleLiveSend(turn);
      try {
        session.abortController.abort();
      } catch {
        // best-effort
      }
      await this.resetProcessingFor(session);
    }
    return false;
  }

  private getModelId(): string {
    const settingsPath = paths.settings();
    const settings = SettingsDefaultsManager.loadFromFile(settingsPath);
    // Resolve $TIER:<fast|smart|simple|summary> aliases at request time (#2289).
    return resolveTierAlias(settings.CLAUDE_MEM_MODEL, settings);
  }

  private getSummaryModelId(): string {
    const settings = SettingsDefaultsManager.loadFromFile(paths.settings());
    return resolveSummaryTierModel(resolveTierAlias(settings.CLAUDE_MEM_MODEL, settings), settings);
  }
}
