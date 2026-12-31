import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isCodexReasoningEffort } from '../../ui/provider-options.js';
export { CODEX_REASONING_EFFORTS, isCodexReasoningEffort } from '../../ui/provider-options.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import type { ActiveSession, ConversationMessage, PendingMessageWithId } from '../worker-types.js';
import { OpenAICompatibleProvider, type ObserverRequestLabel, type ProviderQueryResult } from './OpenAICompatibleProvider.js';
import {
  CODEX_ISOLATION_UNATTESTED_CODE,
  CODEX_MALFORMED_OUTPUT_CODE,
  CODEX_NO_AGENT_MESSAGE_CODE,
  CODEX_SETUP_REQUIRED_CODE,
  type CodexAppServerTurnResult,
} from './CodexAppServerClient.js';
import { CodexAppServerPool, boundedInteger } from './CodexAppServerPool.js';
import { ClassifiedProviderError, CODEX_AUTH_FROM_EXIT_TEXT_CODE, CODEX_COOLDOWN_REFUSAL_CODE, CODEX_LOGIN_REQUIRED_CODE, isClassified, type PaidSendOutcome } from './provider-errors.js';
import type { PaidSendBudget } from './paid-send-budget.js';
import { resolveLlmTimeoutMs, withRetry } from './retry.js';
import {
  clearQuotaCooldown,
  getQuotaCooldown,
  isQuotaCooldownActive,
  recordAuthCooldown,
  recordQuotaExhausted,
  type QuotaCooldownState,
} from '../../shared/quota-cooldown.js';
import {
  CODEX_CLI_SETUP_RECHECK_COOLDOWN_MS,
  clearDependencyStatus,
  getDependencyStatus,
  isDependencyStatusInCooldown,
  recordCodexCliSetupRequired,
} from '../../shared/dependency-health.js';
import { OBS_PROMPT_FIELD_MAX_CHARS, type ObservationPromptParts } from '../../sdk/prompts.js';
import { observationMetadata, queuedObservationPrompt, boundObservationPrompt } from './codex-observation-prompt.js';
import { extendObservationPrompt } from './observation-batch.js';
import { LIVE_OBSERVER_MAX_SESSION_MESSAGES } from '../../shared/observer-work-policy.js';
import { observationFieldMaxChars } from './context-window.js';
import { logger } from '../../utils/logger.js';

interface CodexConfig {
  apiKey: string;
  model: string;
  codexPath: string;
  reasoningEffort: string | null;
  signal?: AbortSignal;
  /** The session this config serves, for per-session fault counting. */
  sessionDbId?: number;
}

type CodexErrorKind = ConstructorParameters<typeof ClassifiedProviderError>[1]['kind'];

/**
 * A 4xx Codex answers the same way every time: the model, the effort, or the
 * shape of the request is wrong for this account or this CLI.
 */
const CODEX_REFUSED_REQUEST = 'refused_request';

const CODEX_ERROR_INFO_KINDS: Record<string, CodexErrorKind | typeof CODEX_REFUSED_REQUEST> = {
  usageLimitExceeded: 'quota_exhausted',
  unauthorized: 'auth_invalid',
  rateLimitExceeded: 'rate_limit',
  contextWindowExceeded: 'context_overflow',
  badRequest: CODEX_REFUSED_REQUEST,
  // Refusals of this request's content: the next batch may well pass, so
  // drop this one instead of holding every Codex request behind it.
  cyberPolicy: 'unrecoverable',
  misalignmentPolicyViolation: 'unrecoverable',
};

/**
 * Refused by the app-server or the CLI itself before any model saw the
 * request: a JSON-RPC rejection of its shape (-32600 invalid request, -32601
 * method not found, -32602 invalid params), or an older CLI rejecting our
 * flags.
 */
const CODEX_PROTOCOL_REFUSAL = /RPC error -3260[0-2]\b|unexpected argument|unrecognized subcommand|unknown variant/i;

/**
 * The app-server's own JSON-RPC faults (-32603 internal error, -32700 parse
 * error): nothing about the request or the account to act on, whatever the
 * text quotes, so they stay transient.
 */
const CODEX_SERVER_FAULT = /RPC error -(?:32603|32700)\b/;

/**
 * The close handler's own prefix when the child was stopped by a signal.
 * `signal null` is an ordinary exit. Text on that exit is read only from the
 * recent stderr lines (CODEX_EXIT_REPORT_LINES), not the whole tail.
 * The worker's version-mismatch recycle SIGKILLs this child.
 */
const CODEX_SIGNALED_EXIT = /^Codex app-server exited with code \S+ signal (?!null\b)\S+/;

function isCodexSignaledExit(cause: unknown, message: string): boolean {
  const exitSignal = (cause as { exitSignal?: unknown } | null)?.exitSignal;
  if (typeof exitSignal === 'string' && exitSignal.length > 0 && exitSignal !== 'null') return true;
  return CODEX_SIGNALED_EXIT.test(message);
}

const CODEX_AUTH_TEXT = /not logged in|codex login|unauthorized|authentication|ChatGPT auth|requires Codex CLI|\b40[13]\b/i;

/**
 * Trailing stderr lines of an app-server exit that can describe that exit. The
 * close error quotes the retained tail, up to 64 KiB, so an older line must not
 * decide the verdict. Measured on codex-cli 0.164.0: its longest refusal is an
 * unknown flag with a tip, 7 lines with the error itself on the first, so the
 * final line alone would miss it.
 */
export const CODEX_EXIT_REPORT_LINES = 7;

const CODEX_APP_SERVER_EXIT = /^Codex app-server exited with code \S+ signal \S+/;

/** Causes already logged for a text-heuristic auth verdict (classify runs twice per failure). */
const loggedCodexAuthTextCauses = new WeakSet<object>();

/** The text the classifier may read: an exit's recent stderr, or any other error whole. */
function codexDecidingText(message: string): string {
  if (!CODEX_APP_SERVER_EXIT.test(message)) return message;
  return message.split(/\r?\n/).slice(-CODEX_EXIT_REPORT_LINES).join('\n');
}

function logCodexAuthTextHit(cause: unknown, match: string): void {
  if (typeof cause === 'object' && cause !== null) {
    if (loggedCodexAuthTextCauses.has(cause)) return;
    loggedCodexAuthTextCauses.add(cause);
  }
  logger.warn('SDK', 'Codex auth_invalid classified from text heuristic', { match });
}

/** Sessions whose run of app-server faults is tracked at once (oldest dropped). */
const MAX_TRACKED_FAULT_SESSIONS = 256;

const CODEX_REQUEST_REMEDY =
  'Check CLAUDE_MEM_CODEX_MODEL and CLAUDE_MEM_CODEX_REASONING_EFFORT in ~/.claude-mem/settings.json '
  + "(leave them empty for Codex's defaults) and update the Codex CLI.";

/**
 * Model-specific 4xx refusal from Codex (either a configured model or Codex's
 * own default model is unavailable for this ChatGPT/API login).
 */
const CODEX_MODEL_REFUSED_TEXT =
  /model_not_found|not supported when using Codex|model\b[^.\n]*\bnot\b[^.\n]*\bsupported|unsupported model|invalid model|unknown model|model\b[^.\n]*\bdoes not exist/i;

interface CodexCachedModel {
  slug?: string;
  visibility?: string;
  priority?: number;
  supported_reasoning_levels?: Array<{ effort?: string }>;
}

/** True when Codex rejected the chosen (or default) model for this login. */
export function isCodexModelRefusal(cause: unknown): boolean {
  const message = cause instanceof Error ? cause.message : String(cause ?? '');
  if (!CODEX_MODEL_REFUSED_TEXT.test(message)) return false;
  const infoKind = classifyCodexErrorInfo((cause as { codexErrorInfo?: unknown } | null)?.codexErrorInfo);
  if (infoKind && infoKind !== CODEX_REFUSED_REQUEST) return false;
  return true;
}

/**
 * Pick an allowed fallback model from Codex's own `$CODEX_HOME/models_cache.json`
 * when Codex rejects the configured or default model for this login.
 * Prefers a visible namesake if a configured model failed, otherwise the
 * highest-priority visible model listed for the login.
 */
export function resolveCodexFallbackModel(
  failedModel: string,
  reasoningEffort: string | null,
  env: NodeJS.ProcessEnv = process.env,
): { model: string; reasoningEffort: string | null } | null {
  const userHome = env.HOME || env.USERPROFILE;
  const home = env.CODEX_HOME || (userHome ? join(userHome, '.codex') : null);
  if (!home) return null;
  let listed: CodexCachedModel[];
  try {
    listed = JSON.parse(readFileSync(join(home, 'models_cache.json'), 'utf8')).models;
  } catch {
    return null;
  }
  if (!Array.isArray(listed) || !listed.length) return null;
  const visible = listed
    .filter((m): m is CodexCachedModel & { slug: string } =>
      m.visibility !== 'hide' && typeof m.slug === 'string' && m.slug.trim().length > 0 && m.slug.trim() !== failedModel)
    .sort((a, b) => (a.priority ?? Infinity) - (b.priority ?? Infinity));
  if (!visible.length) return null;
  const family = failedModel ? failedModel.split('-').pop() : null;
  const chosen = (family ? visible.find(m => m.slug.trim().split('-').pop() === family) : undefined) ?? visible[0];
  const slug = chosen.slug.trim();
  const efforts = chosen.supported_reasoning_levels?.map(level => level.effort).filter((e): e is string => typeof e === 'string');
  const nextEffort = reasoningEffort && (!efforts || efforts.length === 0 || efforts.includes(reasoningEffort))
    ? reasoningEffort
    : null;
  return { model: slug, reasoningEffort: nextEffort };
}

const CODEX_ISOLATION_REMEDY =
  'Codex loaded instructions, hooks or MCP servers that the memory observer cannot switch off. Remove them from '
  + 'your Codex configuration, update the Codex CLI, or choose another observer provider.';

/**
 * The stored message is the first 500 characters, and that slice is what the
 * cooldown and the failure log keep. A one-line `401 Unauthorized
 * Authorization: Bearer <token>` sits entirely inside it. Drop the credential
 * the way observer-health's scrubber does, and keep the status.
 */
function codexStoredMessage(message: string): string {
  const scrubbed = message.replace(/\b(Bearer|Basic)\s+[^\s"']+/gi, '$1 …');
  return `Codex: ${scrubbed.slice(0, 500)}`;
}

/** Maps the app-server's structured CodexErrorInfo, which is more stable than its display text. */
function classifyCodexErrorInfo(info: unknown): CodexErrorKind | typeof CODEX_REFUSED_REQUEST | null {
  if (typeof info === 'string') return CODEX_ERROR_INFO_KINDS[info] ?? null;
  if (!info || typeof info !== 'object') return null;
  const [detail] = Object.values(info as Record<string, unknown>);
  const status = (detail as { httpStatusCode?: unknown } | null)?.httpStatusCode;
  if (typeof status !== 'number') return null;
  if (status === 401 || status === 403) return 'auth_invalid';
  if (status === 429) return 'rate_limit';
  // A request timeout is the one 4xx a retry can clear.
  if (status >= 400 && status < 500 && status !== 408) return CODEX_REFUSED_REQUEST;
  return null;
}

export function classifyCodexError(cause: unknown): ClassifiedProviderError {
  const message = cause instanceof Error ? cause.message : String(cause);
  const code = (cause as { code?: unknown } | null)?.code;
  const structuredKind = classifyCodexErrorInfo((cause as { codexErrorInfo?: unknown } | null)?.codexErrorInfo);
  let kind: CodexErrorKind = 'transient';
  let action: string | undefined;
  let verdictCode: string | undefined;
  let paidSendOutcome: PaidSendOutcome | undefined;
  const decidingText = codexDecidingText(message);
  if (code === CODEX_NO_AGENT_MESSAGE_CODE || code === CODEX_MALFORMED_OUTPUT_CODE) {
    // A completed, billed turn whose output was missing or malformed: an
    // output failure, never resent. Decided by code, so its diagnostic counts
    // are never read as an HTTP status.
    return new ClassifiedProviderError(codexStoredMessage(message), {
      kind: 'unrecoverable', paidSendOutcome: 'output_failure', cause, code,
    });
  } else if (code === CODEX_LOGIN_REQUIRED_CODE) {
    // A missing auth.json also says ENOENT. Keep it distinct from a missing CLI.
    kind = 'setup_required';
    verdictCode = code;
  } else if (code === CODEX_ISOLATION_UNATTESTED_CODE) {
    kind = 'setup_required';
    action = CODEX_ISOLATION_REMEDY;
    // A setup error normally means nothing was sent, which refunds the paid
    // send. A turn already under way must keep its charge.
    if ((cause as { turnMayBeBilled?: unknown }).turnMayBeBilled === true) paidSendOutcome = 'ambiguous';
  } else if (structuredKind && structuredKind !== CODEX_REFUSED_REQUEST) {
    kind = structuredKind;
  } else if (isCodexSignaledExit(cause, message)) {
    // A signal stops the child (a version-mismatch recycle is SIGKILL). The
    // close error quotes the lifetime stderr tail, so an earlier 401 line in
    // that tail must not arm the auth cooldown. The replacement worker retries.
    kind = 'transient';
  } else if (CODEX_SERVER_FAULT.test(decidingText)) {
    // Whatever its text quotes (a usage limit, a login, a parser), a fault of
    // the app-server neither arms the account breaker nor holds capture
    // behind the setup gate.
    kind = 'transient';
  } else if (code === CODEX_SETUP_REQUIRED_CODE || code === 'ENOENT' || /executable not found|command not found|ENOENT/i.test(decidingText)) {
    // Fixed on this machine (install the CLI, `codex login`), never by retrying.
    kind = 'setup_required';
  } else {
    // Only the matched category is kept. The surrounding stderr is arbitrary
    // and can carry a credential (a Bearer token next to "401 Unauthorized").
    const authMatch = decidingText.match(CODEX_AUTH_TEXT)?.[0];
    if (authMatch) {
      kind = 'auth_invalid';
      // The stored message keeps only the first 500 characters, which is the
      // oldest part of a long stderr tail, and a bearer token in that window
      // is removed before it is stored. The matched category is what a false
      // auth cooldown has to be checked against.
      logCodexAuthTextHit(cause, authMatch);
      // An exit's stderr is our reading, not the provider's reply: the
      // session-start warning must not state it as a refusal.
      if (CODEX_APP_SERVER_EXIT.test(message)) verdictCode = CODEX_AUTH_FROM_EXIT_TEXT_CODE;
    } else if (/usage limit|quota|insufficient credits|plan limit|billing/i.test(decidingText)) {
      kind = 'quota_exhausted';
    } else if (/rate limit|\b429\b/i.test(decidingText)) {
      kind = 'rate_limit';
    } else if (/context (length|window)|prompt (is )?too long/i.test(decidingText)) {
      kind = 'context_overflow';
    } else if (structuredKind === CODEX_REFUSED_REQUEST || CODEX_PROTOCOL_REFUSAL.test(decidingText)) {
      // Refused the same way until the settings or the CLI change: a setup
      // failure, held behind the codex_cli gate and shown at SessionStart,
      // never a transport blip resumed forever.
      kind = 'setup_required';
      action = CODEX_REQUEST_REMEDY;
    }
  }
  return new ClassifiedProviderError(codexStoredMessage(message), {
    kind, cause, ...(action ? { action } : {}), ...(verdictCode ? { code: verdictCode } : {}),
    ...(paidSendOutcome ? { paidSendOutcome } : {}),
  });
}

/**
 * The refusal an armed Codex breaker stands for, so a request it withholds
 * pauses its session exactly as the request that armed it did.
 */
function cooldownRefusal(cooldown: QuotaCooldownState): ClassifiedProviderError {
  const kind: CodexErrorKind = cooldown.cause === 'auth'
    ? 'auth_invalid'
    : cooldown.window === 'rate_limit' ? 'rate_limit' : 'quota_exhausted';
  return new ClassifiedProviderError(cooldown.message, { kind, cause: null, code: CODEX_COOLDOWN_REFUSAL_CODE });
}

/**
 * Arm the shared breaker (or the codex_cli setup gate) before the app-server
 * releases its queue, so a request another session queued behind this one is
 * withheld instead of earning the same refusal. The session runner books the
 * failure again when it reaches it; re-arming within the same moment is a
 * no-op in effect.
 */
function publishCodexFailure(error: ClassifiedProviderError): void {
  if (error.code === CODEX_COOLDOWN_REFUSAL_CODE) return;
  switch (error.kind) {
    case 'quota_exhausted':
      recordQuotaExhausted('codex', error.message);
      logger.warn('SDK', 'Codex usage limit reached; pausing Codex requests until a quota probe succeeds', {
        message: error.message,
      });
      break;
    case 'auth_invalid':
      recordAuthCooldown('codex', error.message);
      logger.warn('SDK', 'Codex refused the ChatGPT login; pausing Codex requests until a probe succeeds', {
        message: error.message,
      });
      break;
    case 'setup_required':
      recordCodexCliSetupRequired(error.message, error.action, error.code === CODEX_LOGIN_REQUIRED_CODE);
      logger.warn('SDK', 'Codex CLI or login is not set up; pausing Codex starts until a recovery probe succeeds', {
        message: error.message,
      });
      break;
  }
}

/** Native subscription transport using the existing observer session lifecycle. */
export class CodexProvider extends OpenAICompatibleProvider<CodexConfig> {
  protected readonly providerName = 'Codex';
  protected readonly syntheticIdPrefix = 'codex';
  protected readonly observerUsageProvider = 'codex';

  protected observerUsageBilling() { return 'subscription' as const; }
  protected readonly forwardEmptyMessageResponse = true;
  /** Per session: app-server faults since its last served request (see query). */
  private readonly serverFaultsBySession = new Map<number, number>();
  /** Resolved fallback model keyed by configured CLAUDE_MEM_CODEX_MODEL after a login model refusal. */
  private readonly fallbackModelByConfigured = new Map<string, { model: string; reasoningEffort: string | null }>();
  private readonly appServer = new CodexAppServerPool(boundedInteger(
    SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH).CLAUDE_MEM_CODEX_MAX_CONCURRENT_AGENTS, 2, 8,
  ));

  async close(): Promise<void> {
    await this.appServer.close();
  }

  protected getConfig(): CodexConfig {
    const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
    const codexPath = settings.CLAUDE_MEM_CODEX_PATH.trim() || 'codex';
    if (process.platform === 'win32' && /[\0\r\n&|<>()^%!\"]/.test(codexPath)) {
      throw new Error('CLAUDE_MEM_CODEX_PATH contains unsafe shell characters');
    }
    return {
      // The shared lifecycle expects a credential marker; auth stays in Codex CLI.
      apiKey: 'codex-subscription',
      model: settings.CLAUDE_MEM_CODEX_MODEL.trim(),
      codexPath,
      reasoningEffort: settings.CLAUDE_MEM_CODEX_REASONING_EFFORT.trim() || null,
    };
  }

  protected override readonly rejectAbortedObservation = true;

  /** A Codex turn carries no output-token cap, so the condense budget stays the field cap's. */
  protected override fieldCompressionMaxOutputTokens(): number | undefined {
    return undefined;
  }

  // Behind a slow turn, optional per-field model calls can consume the
  // five-minute live window before the next FIFO batch gets a chance. Use
  // the ordinary bounded, image-stripped head/tail rendering under pressure.
  // Keep manual recovery and its previewed paid-send budget unchanged.
  protected override preferBoundedFields(session: ActiveSession, settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH)): boolean {
    if (session.transientMessageSource || session.fixedPaidSendBudget) return false;
    const depth = boundedInteger(settings.CLAUDE_MEM_CODEX_FIELD_CONDENSE_BACKLOG, 0, LIVE_OBSERVER_MAX_SESSION_MESSAGES);
    return depth >= 2 && this.sessionManager.getPendingMessageCount(session.sessionDbId) >= depth;
  }

  /**
   * A Codex backlog would pay one round trip, and one full history replay on
   * a fresh ephemeral thread, per observation. Claim the queued observations
   * that come next for this one's prompt number, agent and cwd into the same
   * turn, passing over other agents' events, within a count and character budget, without
   * waiting for more. The claimed ids ride on the session, so the normal
   * confirm/reset acknowledges or preserves the whole batch.
   */
  protected override observationTurnPrompt(session: ActiveSession, first: PendingMessageWithId, prompt: ObservationPromptParts): string {
    const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
    const configuredChars = boundedInteger(settings.CLAUDE_MEM_CODEX_OBSERVATION_BATCH_MAX_CHARS, 32_000, 128_000);
    const maxChars = configuredChars >= 4_000 ? configuredChars : 32_000;
    const bounded = this.preferBoundedFields(session, settings);
    const fieldLimit = bounded ? observationFieldMaxChars(session.observerContextWindowTokens) : OBS_PROMPT_FIELD_MAX_CHARS;
    return extendObservationPrompt(first, {
      count: boundedInteger(settings.CLAUDE_MEM_CODEX_OBSERVATION_BATCH_SIZE, 8, 32),
      firstPrompt: boundObservationPrompt(prompt, maxChars, observationMetadata(first)),
      claim: (accepts, mayPassOver) => session.transientMessageSource
        ? session.transientMessageSource.claimNextObservation(accepts)
        : this.sessionManager.claimNextObservation(session.sessionDbId, accepts, mayPassOver),
      render: candidate => queuedObservationPrompt(candidate, fieldLimit, settings.CLAUDE_MEM_SANITIZE_PAYLOADS !== 'false'),
      // Keep media isolated. A bounded addition must still fit the batch.
      needsOwnPass: candidate => {
        if (bounded) return !!candidate.mediaRefs?.length;
        return [candidate.tool_input, candidate.tool_response].some(field =>
          (JSON.stringify(field, null, 2) ?? '').length > OBS_PROMPT_FIELD_MAX_CHARS);
      },
      fits: (addition, combined, candidate) => {
        const size = bounded ? addition.length
          : Math.max(JSON.stringify([candidate.tool_input, candidate.tool_response]).length, addition.length);
        return size + combined.length + 2 <= maxChars;
      },
    });
  }

  protected missingApiKeyError(): Error {
    return new Error('Sign in to Codex CLI with codex login');
  }

  protected estimateTokens(text: string): number {
    return Math.ceil(text.length / 4);
  }

  protected buildLastUsage(result: ProviderQueryResult): ActiveSession['lastUsage'] {
    return {
      input: result.inputTokens ?? 0,
      output: result.outputTokens ?? 0,
    };
  }

  protected prepareSessionExtras(session: ActiveSession, config: CodexConfig): void {
    config.signal = session.abortController.signal;
    config.sessionDbId = session.sessionDbId;
    session.lastModelId = config.model || 'codex-default';
  }

  /**
   * One request on the persistent app-server. `signal` (a field condensation
   * racing its own deadline) is honoured alongside the session's, and the
   * per-attempt deadline is the observer's CLAUDE_MEM_LLM_TIMEOUT_MS unless
   * the caller passes its own (the field pass does).
   */
  protected async query(
    history: ConversationMessage[],
    config: CodexConfig,
    signal?: AbortSignal,
    perAttemptTimeoutMs?: number,
    paidSendBudget?: PaidSendBudget,
    label?: ObserverRequestLabel,
  ): Promise<ProviderQueryResult> {
    const abortSignal = config.signal && signal
      ? AbortSignal.any([config.signal, signal])
      : signal ?? config.signal;
    const timeoutMs = perAttemptTimeoutMs ?? resolveLlmTimeoutMs();
    const prompt = [
      'You are the claude-mem memory compression worker. Use only the supplied conversation; do not call tools.',
      'Follow the latest user request: XML for observations/summaries, plain text for payload compression.',
      ...history.map(message => `${message.role.toUpperCase()}:\n${message.content}`),
    ].join('\n\n');
    // Pool slots run concurrently: a success may only clear the breaker or
    // setup status it was admitted under, never a newer failure another slot
    // recorded meanwhile (each record installs a new object).
    const admittedQuota = getQuotaCooldown('codex');
    const admittedSetup = getDependencyStatus('codex_cli');
    // Auth recovery probe: the running app-server children still hold the old
    // OAuth token in memory. Kill the idle ones so ensureStarted() spawns
    // fresh processes that read the current auth.json from disk.
    if (admittedQuota?.cause === 'auth' && admittedQuota.probeClaimId !== null) {
      await this.appServer.recycleIdle();
    }
    let result: CodexAppServerTurnResult;
    try {
      result = await this.runTurnWithRetry(prompt, config, timeoutMs, abortSignal, paidSendBudget, label?.onUsage);
    } catch (error) {
      this.noteServerFault(error, config.sessionDbId);
      // A completed turn with no agent message, or with malformed structured
      // output, surfaces as an output failure; the session turn passes it on
      // as an empty reply (OpenAICompatibleProvider.queryObserverTurn).
      throw error;
    }
    if (config.sessionDbId !== undefined) this.serverFaultsBySession.delete(config.sessionDbId);
    // A served request is the recovery probe succeeding.
    const quota = getQuotaCooldown('codex');
    if (quota && quota === admittedQuota) clearQuotaCooldown('codex');
    if (getDependencyStatus('codex_cli') === admittedSetup) clearDependencyStatus('codex_cli');
    return result;
  }

  /**
   * An app-server internal fault is transient: the session resumes on the
   * transport backoff, which has no cap off the cmem gateway. From the second
   * in a row for the same session, say at WARN what keeps failing and how many
   * times, so a fault that never clears is not lost among routine retry lines.
   * Counted per session: another session's served request does not hide one
   * whose own requests keep failing.
   */
  private noteServerFault(error: unknown, sessionDbId: number | undefined): void {
    if (sessionDbId === undefined) return;
    if (!isClassified(error) || error.kind !== 'transient' || !CODEX_SERVER_FAULT.test(error.message)) return;
    const consecutive = (this.serverFaultsBySession.get(sessionDbId) ?? 0) + 1;
    this.serverFaultsBySession.delete(sessionDbId);
    this.serverFaultsBySession.set(sessionDbId, consecutive);
    if (this.serverFaultsBySession.size > MAX_TRACKED_FAULT_SESSIONS) {
      const oldest = this.serverFaultsBySession.keys().next().value;
      if (oldest !== undefined) this.serverFaultsBySession.delete(oldest);
    }
    if (consecutive < 2) return;
    logger.warn('SDK', 'Codex app-server keeps failing with an internal error; retrying on the transport backoff', {
      sessionId: sessionDbId,
      consecutive,
      message: error.message,
    });
  }

  private runTurnWithRetry(
    prompt: string,
    config: CodexConfig,
    timeoutMs: number,
    abortSignal: AbortSignal | undefined,
    paidSendBudget: PaidSendBudget | undefined,
    onUsage: ObserverRequestLabel['onUsage'],
  ): Promise<CodexAppServerTurnResult> {
    return this.appServer.withClient((client, admittedSignal) => withRetry(async attemptSignal => {
      const cached = this.fallbackModelByConfigured.get(config.model);
      const activeModel = cached ? cached.model : config.model;
      const activeReasoningEffort = cached ? cached.reasoningEffort : config.reasoningEffort;

      const executeTurn = (model: string, reasoningEffort: string | null, allowModelFallback: boolean) => client.runTurn({
        codexPath: config.codexPath,
        model,
        reasoningEffort,
        timeoutMs,
        prompt,
        onUsage,
        signal: attemptSignal,
        // Rechecked after the wait for the serialized app-server: the request
        // this one queued behind may have found setup broken or armed the
        // breaker.
        beforeSend: () => {
          attemptSignal.throwIfAborted();
          const setup = getDependencyStatus('codex_cli');
          if (setup && isDependencyStatusInCooldown(setup, CODEX_CLI_SETUP_RECHECK_COOLDOWN_MS)) {
            throw new ClassifiedProviderError(setup.message, {
              // The first failure owns the setup timer. A queued request
              // withheld for missing credentials takes the normal auth discard.
              kind: setup.loginRequired ? 'auth_invalid' : 'setup_required',
              cause: null, code: CODEX_COOLDOWN_REFUSAL_CODE,
            });
          }
          const cooldown = getQuotaCooldown('codex');
          if (cooldown && isQuotaCooldownActive('codex')) throw cooldownRefusal(cooldown);
        },
        onFailure: error => {
          if (attemptSignal.aborted) return;
          if (allowModelFallback && isCodexModelRefusal(error) && resolveCodexFallbackModel(model, reasoningEffort)) {
            return;
          }
          publishCodexFailure(isClassified(error) ? error : classifyCodexError(error));
        },
      });

      try {
        try {
          return await executeTurn(activeModel, activeReasoningEffort, true);
        } catch (error) {
          if (!attemptSignal.aborted && isCodexModelRefusal(error)) {
            const fallback = resolveCodexFallbackModel(activeModel, activeReasoningEffort);
            if (fallback && fallback.model !== activeModel) {
              logger.warn('SDK', 'Codex refused model for this login; retrying with fallback model from models_cache.json', {
                refusedModel: activeModel || 'codex-default',
                fallbackModel: fallback.model,
              });
              const retried = await executeTurn(fallback.model, fallback.reasoningEffort, false);
              this.fallbackModelByConfigured.set(config.model, fallback);
              return retried;
            }
            publishCodexFailure(isClassified(error) ? error : classifyCodexError(error));
          }
          throw error;
        }
      } catch (error) {
        // Acknowledging turn/interrupt does not prove the child can run a new turn.
        // Retire it while the slot is still exclusively held. Caller cancellation
        // and pool shutdown are not evidence of a stalled process.
        if (attemptSignal.aborted && !admittedSignal.aborted) {
          await client.recycle().catch(() => {
            logger.warn('SDK', 'Timed-out Codex observer client cleanup failed');
          });
        }
        if (attemptSignal.aborted || isClassified(error)) throw error;
        throw classifyCodexError(error);
      }
      // maxRetries bounds in-place retries of refusals only (a rate limit, an
      // armed breaker); the paid-send budget bounds every resend of the batch.
    }, { label: 'Codex', maxRetries: 1, perAttemptTimeoutMs: timeoutMs, abortSignal: admittedSignal, paidSendBudget }), abortSignal);
  }
}

export function isCodexSelected(): boolean {
  return SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH).CLAUDE_MEM_PROVIDER === 'codex';
}
