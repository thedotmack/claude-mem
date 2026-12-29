import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isAgyCliEffort } from '../../ui/provider-options.js';
export { AGY_CLI_EFFORTS, isAgyCliEffort } from '../../ui/provider-options.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { ensureDir, OBSERVER_SESSIONS_DIR, USER_SETTINGS_PATH } from '../../shared/paths.js';
import { spawnHidden } from '../../shared/spawn.js';
import { killProcessTree } from '../../shared/kill-process-tree.js';
import { sanitizeEnv } from '../../supervisor/env-sanitizer.js';
import { getSupervisor } from '../../supervisor/index.js';
import { scrubErrorMessage } from '../../shared/observer-health.js';
import {
  clearQuotaCooldown,
  getQuotaCooldown,
  isQuotaCooldownActive,
  recordAuthCooldown,
  recordQuotaExhausted,
  type QuotaCooldownState,
} from '../../shared/quota-cooldown.js';
import {
  AGY_CLI_SETUP_RECHECK_COOLDOWN_MS,
  clearDependencyStatus,
  getDependencyStatus,
  isDependencyStatusInCooldown,
  recordAgyCliSetupRequired,
} from '../../shared/dependency-health.js';
import type { ActiveSession, ConversationMessage } from '../worker-types.js';
import {
  OpenAICompatibleProvider,
  type ObserverRequestLabel,
  type ProviderQueryResult,
} from './OpenAICompatibleProvider.js';
import { boundedInteger } from './CodexAppServerPool.js';
import {
  AGY_COOLDOWN_REFUSAL_CODE,
  AGY_LOGIN_REQUIRED_CODE,
  ClassifiedProviderError,
  DEADLINE_EXCEEDED_CODE,
  isClassified,
  type PaidSendOutcome,
} from './provider-errors.js';
import type { PaidSendBudget } from './paid-send-budget.js';
import { resolveLlmTimeoutMs, withRetry } from './retry.js';
import { AGY_DEFAULT_COMMAND, buildAgyLaunch, resolveAgyExecutable } from './agy-executable.js';
import { logger } from '../../utils/logger.js';

export interface AgyCliConfig {
  apiKey: string;
  model: string;
  agyPath: string;
  reasoningEffort: string | null;
  signal?: AbortSignal;
}

export const AGY_SETUP_REQUIRED_CODE = 'agy_setup_required';
export const AGY_NO_RESPONSE_CODE = 'agy_no_response';
export const AGY_MALFORMED_OUTPUT_CODE = 'agy_malformed_output';
export const AGY_ISOLATION_UNATTESTED_CODE = 'agy_isolation_unattested';

const MAX_STDERR_TAIL_BYTES = 64 * 1024;
const MAX_LINE_BYTES = 4 * 1024 * 1024;
const CLOSE_AFTER_KILL_WAIT_MS = 3_000;
const AGY_EXIT_REPORT_LINES = 8;

/**
 * Tools denied in the temporary headless settings file so the observer stays
 * strictly text-only even if the model attempts a tool call.
 */
const AGY_DENIED_TOOLS = [
  'run_command',
  'send_command_input',
  'command_status',
  'write_to_file',
  'edit_file',
  'replace_file_content',
  'multi_replace_file_content',
  'sed_file',
  'notebook_edit',
  'notebook_execution',
  'view_file',
  'read_file',
  'find_by_name',
  'grep_search',
  'list_dir',
  'search_web',
  'read_url_content',
  'open_browser_url',
  'browser_subagent',
  'read_browser_page',
  'invoke_subagent',
  'define_subagent',
  'run_workflow',
  'schedule',
  'call_mcp_tool',
  'list_resources',
  'read_resource',
  'delete_knowledge',
  'generate_image',
  'mcp_*',
] as const;

const ALLOWED_STEP_TYPES = new Set([
  'user_input',
  'system_message',
  'agent_response',
  'thinking',
  'thought',
  'planner_response',
  'finish',
]);

const AGY_LOGIN_TEXT = /not logged in|not signed in|agy login|login required|sign in required|no active session|run [`'"]?agy login/i;
const AGY_AUTH_TEXT = /unauthorized|invalid[_\s-]?token|token expired|authentication failed|unauthenticated|forbidden|\b40[13]\b/i;
const AGY_QUOTA_TEXT = /quota exceeded|quota exhausted|usage limit|credit[s]? exhausted|insufficient credit|billing|plan limit|\b402\b/i;
const AGY_RATE_LIMIT_TEXT = /rate limit|too many requests|resource[_\s-]?exhausted|\b429\b/i;
const AGY_CONTEXT_OVERFLOW_TEXT = /context (?:length|window)|prompt (?:is )?too long|maximum context|exceeds? (?:the )?(?:max(?:imum)? )?token limit/i;
const AGY_REQUEST_REFUSAL_TEXT = /unknown (?:flag|option|argument|model)|invalid (?:model|effort)|unsupported model|model[_\s-]?not[_\s-]?found|flag provided but not defined/i;
const AGY_SIGNALED_EXIT = /^Antigravity CLI exited with code \S+ signal (?!null\b)\S+/;
const AGY_EXIT_PREFIX = /^Antigravity CLI exited with code \S+ signal \S+/;

const AGY_REQUEST_REMEDY =
  'Check CLAUDE_MEM_AGY_CLI_MODEL and CLAUDE_MEM_AGY_CLI_REASONING_EFFORT in ~/.claude-mem/settings.json '
  + '(leave them empty for Antigravity CLI defaults) and update the `agy` CLI.';

const AGY_ISOLATION_REMEDY =
  'Antigravity CLI attempted tool execution during an isolated observer turn. '
  + 'Check `agy` CLI version and permissions settings before retrying.';

type AgyErrorKind = ConstructorParameters<typeof ClassifiedProviderError>[1]['kind'];

export interface AgyStreamResult {
  content: string;
  servedModel?: string;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  tokensUsed?: number;
}

interface AgyTurnOptions {
  agyPath: string;
  model: string;
  reasoningEffort: string | null;
  prompt: string;
  timeoutMs: number;
  signal?: AbortSignal;
  beforeSend?: () => void;
  onFailure?: (error: unknown) => void;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asNonNegativeInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function agyStoredMessage(message: string): string {
  return scrubErrorMessage(message).slice(0, 500);
}

function agyDecidingText(message: string): string {
  if (!AGY_EXIT_PREFIX.test(message)) return message;
  return message.split(/\r?\n/).slice(-AGY_EXIT_REPORT_LINES).join('\n');
}

function isAgySignaledExit(cause: unknown, message: string): boolean {
  const exitSignal = (cause as { exitSignal?: unknown } | null)?.exitSignal;
  if (typeof exitSignal === 'string' && exitSignal.length > 0 && exitSignal !== 'null') return true;
  return AGY_SIGNALED_EXIT.test(message);
}

export function classifyAgyCliError(cause: unknown): ClassifiedProviderError {
  if (isClassified(cause)) return cause;
  const message = cause instanceof Error ? cause.message : String(cause);
  const code = (cause as { code?: unknown } | null)?.code;
  const decidingText = agyDecidingText(message);

  let kind: AgyErrorKind = 'transient';
  let action: string | undefined;
  let verdictCode: string | undefined;
  let paidSendOutcome: PaidSendOutcome | undefined;

  if (code === AGY_NO_RESPONSE_CODE || code === AGY_MALFORMED_OUTPUT_CODE) {
    return new ClassifiedProviderError(agyStoredMessage(message), {
      kind: 'unrecoverable',
      paidSendOutcome: 'output_failure',
      cause,
      code,
    });
  } else if (code === DEADLINE_EXCEEDED_CODE) {
    return new ClassifiedProviderError(agyStoredMessage(message), {
      kind: 'transient',
      paidSendOutcome: 'ambiguous',
      cause,
      code: DEADLINE_EXCEEDED_CODE,
    });
  } else if (code === AGY_LOGIN_REQUIRED_CODE) {
    kind = 'setup_required';
    verdictCode = AGY_LOGIN_REQUIRED_CODE;
  } else if (code === AGY_ISOLATION_UNATTESTED_CODE) {
    kind = 'setup_required';
    verdictCode = AGY_ISOLATION_UNATTESTED_CODE;
    action = AGY_ISOLATION_REMEDY;
    paidSendOutcome = 'ambiguous';
  } else if (isAgySignaledExit(cause, message)) {
    kind = 'transient';
  } else if (
    code === AGY_SETUP_REQUIRED_CODE
    || code === 'ENOENT'
    || /executable not found|command not found|ENOENT/i.test(decidingText)
  ) {
    kind = 'setup_required';
  } else if (AGY_LOGIN_TEXT.test(decidingText)) {
    kind = 'setup_required';
    verdictCode = AGY_LOGIN_REQUIRED_CODE;
  } else if (AGY_AUTH_TEXT.test(decidingText)) {
    kind = 'auth_invalid';
  } else if (AGY_QUOTA_TEXT.test(decidingText)) {
    kind = 'quota_exhausted';
  } else if (AGY_RATE_LIMIT_TEXT.test(decidingText)) {
    kind = 'rate_limit';
  } else if (AGY_CONTEXT_OVERFLOW_TEXT.test(decidingText)) {
    kind = 'context_overflow';
  } else if (AGY_REQUEST_REFUSAL_TEXT.test(decidingText)) {
    kind = 'setup_required';
    action = AGY_REQUEST_REMEDY;
  }

  return new ClassifiedProviderError(agyStoredMessage(message), {
    kind,
    cause,
    ...(action ? { action } : {}),
    ...(verdictCode ? { code: verdictCode } : {}),
    ...(paidSendOutcome ? { paidSendOutcome } : {}),
  });
}

function cooldownRefusal(cooldown: QuotaCooldownState): ClassifiedProviderError {
  const kind: AgyErrorKind = cooldown.cause === 'auth'
    ? 'auth_invalid'
    : cooldown.window === 'rate_limit' ? 'rate_limit' : 'quota_exhausted';
  return new ClassifiedProviderError(cooldown.message, {
    kind,
    cause: null,
    code: AGY_COOLDOWN_REFUSAL_CODE,
  });
}

function publishAgyCliFailure(error: ClassifiedProviderError): void {
  if (error.code === AGY_COOLDOWN_REFUSAL_CODE) return;
  switch (error.kind) {
    case 'quota_exhausted':
      recordQuotaExhausted('agy-cli', error.message);
      logger.warn('SDK', 'Antigravity CLI usage limit reached; pausing agy-cli requests until a quota probe succeeds', {
        message: error.message,
      });
      break;
    case 'auth_invalid':
      recordAuthCooldown('agy-cli', error.message);
      logger.warn('SDK', 'Antigravity CLI refused authentication; pausing agy-cli requests until a probe succeeds', {
        message: error.message,
      });
      break;
    case 'setup_required':
      recordAgyCliSetupRequired(error.message, error.action, error.code === AGY_LOGIN_REQUIRED_CODE);
      logger.warn('SDK', 'Antigravity CLI or login is not set up; pausing agy-cli starts until a recovery probe succeeds', {
        message: error.message,
      });
      break;
  }
}

/** Build the argv passed to `agy`. Prompt content is NEVER passed in argv. */
export function buildAgyCliArgs(options: {
  settingsFilePath: string;
  model: string;
  reasoningEffort: string | null;
}): string[] {
  const args = [
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--disable-slash-commands',
    '--no-server',
    '--settings', options.settingsFilePath,
  ];
  if (options.model) args.push('--model', options.model);
  if (options.reasoningEffort && isAgyCliEffort(options.reasoningEffort)) {
    args.push('--effort', options.reasoningEffort);
  }
  return args;
}

/** Build the temporary 0600 settings JSON that locks down headless `agy`. */
export function buildAgyHeadlessSettings(): Record<string, unknown> {
  return {
    toolPermission: 'strict',
    disableSlashCommands: true,
    permissions: {
      deny: [...AGY_DENIED_TOOLS],
    },
  };
}

/** Format one stdin NDJSON user message for `agy --input-format stream-json`. */
export function formatAgyStdinEvent(prompt: string): string {
  return `${JSON.stringify({ event: 'user', message: { content: prompt } })}\n`;
}

/** FIFO bounded concurrency gate for one-shot `agy` subprocess turns. */
class AgyConcurrencyPool {
  private readonly limit: number;
  private inFlight = 0;
  private readonly queue: Array<{
    signal?: AbortSignal;
    admit: () => void;
    reject: (error: unknown) => void;
    cleanup: () => void;
  }> = [];
  private closed = false;
  private readonly shutdown = new AbortController();
  private readonly active = new Set<Promise<void>>();

  constructor(limit: number) {
    this.limit = boundedInteger(limit, 2, 8);
  }

  run<T>(work: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (this.closed) return Promise.reject(new Error('Antigravity CLI pool closed'));
    if (signal?.aborted) return Promise.reject(signal.reason);

    return new Promise<T>((resolve, reject) => {
      const start = () => {
        this.inFlight++;
        const combined = signal
          ? AbortSignal.any([signal, this.shutdown.signal])
          : this.shutdown.signal;
        const p = Promise.resolve()
          .then(() => {
            combined.throwIfAborted();
            return work(combined);
          })
          .then(resolve, reject)
          .finally(() => {
            this.active.delete(p);
            this.inFlight--;
            this.drain();
          });
        this.active.add(p);
      };

      if (this.inFlight < this.limit) {
        start();
        return;
      }

      const abort = () => {
        const idx = this.queue.indexOf(entry);
        if (idx < 0) return;
        this.queue.splice(idx, 1);
        entry.cleanup();
        reject(signal!.reason);
      };
      const entry = {
        signal,
        admit: () => {
          entry.cleanup();
          start();
        },
        reject,
        cleanup: () => signal?.removeEventListener('abort', abort),
      };
      signal?.addEventListener('abort', abort, { once: true });
      this.queue.push(entry);
    });
  }

  private drain(): void {
    while (!this.closed && this.inFlight < this.limit && this.queue.length > 0) {
      const next = this.queue.shift()!;
      next.admit();
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const err = new Error('Antigravity CLI pool closed');
    this.shutdown.abort(err);
    for (const entry of this.queue.splice(0)) {
      entry.cleanup();
      entry.reject(err);
    }
    await Promise.allSettled([...this.active]);
  }
}

/**
 * Antigravity CLI (`agy`) observer provider using local authenticated headless
 * streaming mode (`--input-format stream-json --output-format stream-json`).
 */
export class AgyCliProvider extends OpenAICompatibleProvider<AgyCliConfig> {
  protected readonly providerName = 'Antigravity CLI';
  protected readonly syntheticIdPrefix = 'agy';
  protected readonly observerUsageProvider = 'agy-cli';
  protected readonly forwardEmptyMessageResponse = true;
  protected override readonly rejectAbortedObservation = true;

  private readonly pool = new AgyConcurrencyPool(boundedInteger(
    SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH).CLAUDE_MEM_AGY_CLI_MAX_CONCURRENT_AGENTS,
    2,
    8,
  ));
  private readonly activeChildren = new Set<ChildProcessWithoutNullStreams>();

  protected observerUsageBilling() {
    return 'subscription' as const;
  }

  protected override fieldCompressionMaxOutputTokens(): number | undefined {
    return undefined;
  }

  async close(): Promise<void> {
    const kills = [...this.activeChildren]
      .filter(child => child.pid !== undefined)
      .map(child => killProcessTree(child.pid!, { signalMode: 'graceful' }).catch(() => {}));
    await Promise.allSettled(kills);
    await this.pool.close();
  }

  protected getConfig(): AgyCliConfig {
    const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
    const agyPath = settings.CLAUDE_MEM_AGY_CLI_PATH.trim() || AGY_DEFAULT_COMMAND;
    if (process.platform === 'win32' && /[\0\r\n&|<>()^%!"]/.test(agyPath)) {
      throw new Error('CLAUDE_MEM_AGY_CLI_PATH contains unsafe shell characters');
    }
    const effortRaw = settings.CLAUDE_MEM_AGY_CLI_REASONING_EFFORT.trim().toLowerCase();
    return {
      // Auth stays in local `agy login`; marker satisfies base lifecycle.
      apiKey: 'agy-cli-subscription',
      model: settings.CLAUDE_MEM_AGY_CLI_MODEL.trim(),
      agyPath,
      reasoningEffort: effortRaw || null,
    };
  }

  protected missingApiKeyError(): Error {
    return Object.assign(
      new Error('Sign in to Antigravity CLI with `agy login`'),
      { code: AGY_LOGIN_REQUIRED_CODE },
    );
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

  protected prepareSessionExtras(session: ActiveSession, config: AgyCliConfig): void {
    config.signal = session.abortController.signal;
    session.lastModelId = config.model || 'agy-default';
  }

  protected async query(
    history: ConversationMessage[],
    config: AgyCliConfig,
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
      'You are the claude-mem memory compression worker. Use only the supplied conversation; do not call tools or inspect the workspace.',
      'Follow the latest user request: XML for observations/summaries, plain text for payload compression.',
      ...history.map(message => `${message.role.toUpperCase()}:\n${message.content}`),
    ].join('\n\n');

    const admittedQuota = getQuotaCooldown('agy-cli');
    const admittedSetup = getDependencyStatus('agy_cli');

    const result = await this.pool.run(admittedSignal => withRetry(async attemptSignal => {
      try {
        return await this.runTurn({
          agyPath: config.agyPath,
          model: config.model,
          reasoningEffort: config.reasoningEffort,
          prompt,
          timeoutMs,
          signal: attemptSignal,
          beforeSend: () => {
            attemptSignal.throwIfAborted();
            const setup = getDependencyStatus('agy_cli');
            if (setup && isDependencyStatusInCooldown(setup, AGY_CLI_SETUP_RECHECK_COOLDOWN_MS)) {
              throw new ClassifiedProviderError(setup.message, {
                kind: setup.loginRequired ? 'auth_invalid' : 'setup_required',
                cause: null,
                code: AGY_COOLDOWN_REFUSAL_CODE,
              });
            }
            const cooldown = getQuotaCooldown('agy-cli');
            if (cooldown && isQuotaCooldownActive('agy-cli')) {
              throw cooldownRefusal(cooldown);
            }
          },
          onFailure: error => {
            if (attemptSignal.aborted) return;
            publishAgyCliFailure(isClassified(error) ? error : classifyAgyCliError(error));
          },
        });
      } catch (error) {
        if (attemptSignal.aborted && !admittedSignal.aborted) {
          throw classifyAgyCliError(Object.assign(
            new Error(`Antigravity CLI turn timed out after ${timeoutMs}ms`),
            { code: DEADLINE_EXCEEDED_CODE },
          ));
        }
        if (attemptSignal.aborted || isClassified(error)) throw error;
        throw classifyAgyCliError(error);
      }
    }, {
      label: 'Antigravity CLI',
      maxRetries: 1,
      perAttemptTimeoutMs: timeoutMs,
      abortSignal: admittedSignal,
      paidSendBudget,
    }), abortSignal);

    const quota = getQuotaCooldown('agy-cli');
    if (quota && quota === admittedQuota) clearQuotaCooldown('agy-cli');
    if (getDependencyStatus('agy_cli') === admittedSetup) clearDependencyStatus('agy_cli');

    if (label?.onUsage && (result.inputTokens !== undefined || result.outputTokens !== undefined)) {
      label.onUsage({
        inputTokens: result.inputTokens ?? 0,
        outputTokens: result.outputTokens ?? 0,
        cachedInputTokens: result.cacheReadTokens ?? 0,
      }, result.servedModel ?? (config.model || undefined));
    }

    return {
      content: result.content,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      tokensUsed: result.tokensUsed,
    };
  }

  /** Execute one isolated headless `agy` subprocess turn via stdin/stdout NDJSON. */
  protected async runTurn(options: AgyTurnOptions): Promise<AgyStreamResult> {
    options.beforeSend?.();
    const supervisor = getSupervisor();
    supervisor.assertCanSpawn('agy-cli');

    const resolvedCommand = resolveAgyExecutable(options.agyPath);
    const baseWorkspace = join(OBSERVER_SESSIONS_DIR, 'agy-cli');
    ensureDir(baseWorkspace);
    const turnDir = mkdtempSync(join(baseWorkspace, 'turn-'));
    const settingsFilePath = join(turnDir, 'settings.json');
    writeFileSync(settingsFilePath, JSON.stringify(buildAgyHeadlessSettings()), { mode: 0o600 });
    if (process.platform !== 'win32') {
      try {
        chmodSync(settingsFilePath, 0o600);
      } catch { /* best effort */ }
    }

    const args = buildAgyCliArgs({
      settingsFilePath,
      model: options.model,
      reasoningEffort: options.reasoningEffort,
    });
    const launch = buildAgyLaunch(resolvedCommand, args);

    try {
      return await new Promise<AgyStreamResult>((resolve, reject) => {
        let settled = false;
        let closed = false;
        let closeWaiter: (() => void) | null = null;
        let stderrTail = '';
        let lineBuffer = '';
        let servedModel: string | undefined;
        let finalResult: Record<string, unknown> | null = null;
        let protocolError: Error | null = null;
        let processId: string | null = null;

        const child = spawnHidden(launch.command, launch.args, {
          cwd: turnDir,
          env: sanitizeEnv({
            ...process.env,
            CLAUDE_MEM_DISABLE_TOOL_HOOKS: '1',
            CLAUDE_MEM_DISABLE_OBSERVATION: '1',
            CLAUDE_MEM_DISABLE_SUMMARY: '1',
          }),
          stdio: ['pipe', 'pipe', 'pipe'],
          shell: false,
          windowsVerbatimArguments: launch.windowsVerbatimArguments,
        }) as ChildProcessWithoutNullStreams;

        this.activeChildren.add(child);
        if (child.pid) {
          processId = `agy-cli:${child.pid}`;
          supervisor.registerProcess(processId, {
            pid: child.pid,
            type: 'agy-cli',
            startedAt: new Date().toISOString(),
          }, child);
        }

        const unregister = () => {
          this.activeChildren.delete(child);
          if (processId) {
            supervisor.unregisterProcess(processId);
            processId = null;
          }
        };

        const waitForClose = (): Promise<void> => {
          if (closed) return Promise.resolve();
          return new Promise<void>(done => {
            const timer = setTimeout(done, CLOSE_AFTER_KILL_WAIT_MS);
            timer.unref?.();
            closeWaiter = () => {
              clearTimeout(timer);
              done();
            };
          });
        };

        const cleanupListeners = () => {
          clearTimeout(timeoutTimer);
          options.signal?.removeEventListener('abort', onAbort);
        };

        const finishReject = (error: Error, reportFailure = true) => {
          if (settled) return;
          settled = true;
          cleanupListeners();
          unregister();
          if (reportFailure) options.onFailure?.(error);
          reject(error);
        };

        const finishResolve = (result: AgyStreamResult) => {
          if (settled) return;
          settled = true;
          cleanupListeners();
          unregister();
          resolve(result);
        };

        const terminateAndReject = (error: Error, reportFailure: boolean) => {
          if (settled) return;
          settled = true;
          cleanupListeners();
          const killPromise = child.pid !== undefined && !closed
            ? killProcessTree(child.pid, { signalMode: 'graceful' }).catch(() => {})
            : Promise.resolve();
          void Promise.allSettled([killPromise, waitForClose()]).finally(() => {
            unregister();
            if (reportFailure) options.onFailure?.(error);
            reject(error);
          });
        };

        const onAbort = () => {
          const reason = options.signal?.reason instanceof Error
            ? options.signal.reason
            : new Error('Antigravity CLI turn aborted');
          terminateAndReject(reason, false);
        };

        if (options.signal?.aborted) {
          onAbort();
          return;
        }
        options.signal?.addEventListener('abort', onAbort, { once: true });

        const timeoutTimer = setTimeout(() => {
          terminateAndReject(
            Object.assign(
              new Error(`Antigravity CLI turn timed out after ${options.timeoutMs}ms`),
              { code: DEADLINE_EXCEEDED_CODE },
            ),
            false,
          );
        }, options.timeoutMs);
        timeoutTimer.unref?.();

        const handleLine = (rawLine: string) => {
          const trimmed = rawLine.trim();
          if (!trimmed) return;
          let parsed: unknown;
          try {
            parsed = JSON.parse(trimmed);
          } catch {
            // Ignore non-JSON diagnostic lines unless no valid result arrives.
            return;
          }
          if (!isObject(parsed)) return;

          if (parsed.event === 'init' && isObject(parsed.init)) {
            if (typeof parsed.init.model === 'string' && parsed.init.model.trim()) {
              servedModel = parsed.init.model.trim();
            }
            return;
          }

          if (parsed.event === 'step_update' && isObject(parsed.step_update)) {
            const stepType = parsed.step_update.step_type;
            if (typeof stepType === 'string' && stepType && !ALLOWED_STEP_TYPES.has(stepType)) {
              protocolError = Object.assign(
                new Error(`Antigravity CLI attempted disallowed step type: ${stepType}`),
                { code: AGY_ISOLATION_UNATTESTED_CODE },
              );
              terminateAndReject(protocolError, true);
            }
            return;
          }

          if (parsed.event === 'result' && isObject(parsed.result)) {
            finalResult = parsed.result;
          }
        };

        child.stdin.on('error', (error: NodeJS.ErrnoException) => {
          // EPIPE happens when `agy` exits immediately (e.g. bad flag or auth
          // failure); let the `close` handler surface stderr cleanly.
          if (error.code === 'EPIPE' || error.code === 'ERR_STREAM_DESTROYED') return;
          finishReject(error);
        });

        child.stdout.setEncoding('utf8');
        child.stderr.setEncoding('utf8');

        child.stdout.on('data', (chunk: string) => {
          if (settled) return;
          lineBuffer += chunk;
          if (Buffer.byteLength(lineBuffer, 'utf8') > MAX_LINE_BYTES) {
            terminateAndReject(
              Object.assign(
                new Error('Antigravity CLI stream-json line exceeded size limit'),
                { code: AGY_MALFORMED_OUTPUT_CODE },
              ),
              true,
            );
            return;
          }
          let newlineIndex = lineBuffer.indexOf('\n');
          while (newlineIndex !== -1) {
            const line = lineBuffer.slice(0, newlineIndex);
            lineBuffer = lineBuffer.slice(newlineIndex + 1);
            handleLine(line);
            if (settled) return;
            newlineIndex = lineBuffer.indexOf('\n');
          }
        });

        child.stderr.on('data', (chunk: string) => {
          stderrTail = `${stderrTail}${chunk}`.slice(-MAX_STDERR_TAIL_BYTES);
        });

        child.on('error', (error: Error) => {
          closed = true;
          closeWaiter?.();
          finishReject(error);
        });

        child.on('close', (code, childSignal) => {
          closed = true;
          closeWaiter?.();
          if (settled) return;
          if (lineBuffer.trim()) {
            handleLine(lineBuffer);
            lineBuffer = '';
            if (settled) return;
          }
          if (protocolError) {
            finishReject(protocolError);
            return;
          }

          if (finalResult) {
            const status = typeof finalResult.status === 'string' ? finalResult.status : '';
            if (status !== 'SUCCESS') {
              const detail = typeof finalResult.error === 'string' && finalResult.error.trim()
                ? finalResult.error.trim()
                : stderrTail.trim() || `status ${status || 'UNKNOWN'}`;
              finishReject(new Error(`Antigravity CLI turn failed (${status || 'UNKNOWN'}): ${detail}`));
              return;
            }
            if (typeof finalResult.response !== 'string') {
              finishReject(Object.assign(
                new Error('Antigravity CLI result event omitted response text'),
                { code: AGY_NO_RESPONSE_CODE },
              ));
              return;
            }
            const usage = isObject(finalResult.usage) ? finalResult.usage : null;
            const inputTokens = asNonNegativeInt(usage?.input_tokens);
            const outputTokens = asNonNegativeInt(usage?.output_tokens);
            const cacheReadTokens = asNonNegativeInt(usage?.cache_read_tokens);
            const tokensUsed = asNonNegativeInt(usage?.total_tokens)
              ?? (inputTokens !== undefined && outputTokens !== undefined ? inputTokens + outputTokens : undefined);
            finishResolve({
              content: finalResult.response,
              ...(servedModel ? { servedModel } : {}),
              ...(inputTokens !== undefined ? { inputTokens } : {}),
              ...(outputTokens !== undefined ? { outputTokens } : {}),
              ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
              ...(tokensUsed !== undefined ? { tokensUsed } : {}),
            });
            return;
          }

          if (code === 0 && childSignal === null) {
            finishReject(Object.assign(
              new Error('Antigravity CLI exited cleanly without a stream-json result event'),
              { code: AGY_NO_RESPONSE_CODE },
            ));
            return;
          }

          const err = new Error(
            `Antigravity CLI exited with code ${String(code)} signal ${String(childSignal)}: ${stderrTail.trim()}`,
          );
          Object.assign(err, { exitCode: code, exitSignal: childSignal });
          finishReject(err);
        });

        // Deliver prompt exclusively through stdin (never argv).
        child.stdin.end(formatAgyStdinEvent(options.prompt));
      });
    } finally {
      try {
        rmSync(turnDir, { recursive: true, force: true });
      } catch { /* best effort */ }
    }
  }
}

export function isAgyCliSelected(): boolean {
  return SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH).CLAUDE_MEM_PROVIDER === 'agy-cli';
}
