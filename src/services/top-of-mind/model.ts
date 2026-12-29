// SPDX-License-Identifier: Apache-2.0
/**
 * One model call for the top-of-mind question, on the user's own provider and
 * model setting, bounded by the time the prompt hook has left. No pinned model
 * ids: the API providers use their configured model, and Claude uses the
 * CLAUDE_MEM_MODEL tier alias. A provider with no cheap one-shot path answers
 * null, so the prompt is never held for it.
 *
 * With a corpus (docs/architecture/top-of-mind.md, "Asking"), every path asks
 * the corpus of full observations, never a shorter list:
 * - claude: the question forks from a primed session that holds the corpus
 *   (`resume` + `forkSession`, not saved); with no fresh head yet it is one
 *   one-shot with the corpus as its system text, and a prime is scheduled off
 *   the prompt path.
 * - openrouter, openai-compatible, and the cmem.ai gateway: the corpus is a
 *   fixed system message (the same bytes every prompt) and the tail is the
 *   user message. The gateway passes the body's `session_id` on to OpenRouter.
 * - gemini: the corpus is the fixed `systemInstruction` (the same bytes every
 *   prompt, which Gemini's implicit cache reads) and the tail the user turn.
 * - codex: one turn on top of mind's own Codex app-server, the corpus and the
 *   tail as its input. The app-server takes no system text or cache setting
 *   from us, so the corpus goes in the turn's input each prompt.
 */
import { query } from '@anthropic-ai/claude-agent-sdk';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH, ensureObserverSessionsDir } from '../../shared/paths.js';
import { buildIsolatedEnvWithFreshOAuth } from '../../shared/EnvManager.js';
import { findClaudeExecutable } from '../../shared/find-claude-executable.js';
import { sanitizeEnv } from '../../supervisor/env-sanitizer.js';
import { buildHardenedSdkOptions, resolveObserverThinkingOption } from '../../sdk/hardened-options.js';
import { resolveTierAlias } from '../worker/model-aliases.js';
import { getSelectedProvider } from '../worker/provider-dispatch.js';
import { isQuotaCooldownHolding } from '../../shared/quota-cooldown.js';
import { sessionObserverConfigDir, sessionObserverProfileKey } from '../../shared/observer-account.js';
import { askApiTarget, resolveApiTarget } from '../agent-runner/api-agent.js';
import { isSessionResumeError } from '../worker/knowledge/KnowledgeAgent.js';
import { isCmemGatewayUrl } from '../../shared/cmem-gateway.js';
import { logger } from '../../utils/logger.js';
import { readGeminiAnswerText, type GeminiPart } from '../../shared/gemini-answer-text.js';
import { GEMINI_API_URL, resolveGeminiKeys, resolveGeminiModel } from '../worker/GeminiProvider.js';
import { CodexAppServerClient } from '../worker/CodexAppServerClient.js';
import { TOP_OF_MIND_ANSWER_SCHEMA, TOP_OF_MIND_SYSTEM_PROMPT } from './ask.js';
import { TOP_OF_MIND_CORPUS_ANSWER_SCHEMA, TOP_OF_MIND_CORPUS_SYSTEM_PROMPT, systemPromptHash } from './corpus.js';
import type { TopOfMindCorpusService, TopOfMindCorpusSessionKey } from './corpus-session.js';

/**
 * The answer is ids, numbers and a short job, about 25 tokens a match: this
 * leaves room for about 80 matches, so no count of fitting items is cut off.
 * A bound on cost and time only.
 */
const MAX_OUTPUT_TOKENS = 2_000;
/** A prime or extend sends the whole corpus once, off the prompt path. */
const CORPUS_TURN_TIMEOUT_MS = 120_000;
/** One cache lifetime for prime, extend and fork: prompts often come more than 5 minutes apart. */
export const TOP_OF_MIND_PROMPT_CACHE_TTL = '1h' as const;

/** The providers that answer over chat completions with the user's own key and model. */
const API_PROVIDERS = new Set(['openrouter', 'cmem', 'openai-compatible']);

/**
 * Top of mind's own Codex app-server, started on the first Codex question. Its
 * own child, so a question never waits behind the observer's batches in the
 * provider's pool (the prompt has seconds, a batch can take minutes).
 */
let codexClient: CodexAppServerClient | null = null;

/** Stop top of mind's Codex app-server, if one started. The worker calls it on shutdown. */
export async function closeTopOfMindModelClients(): Promise<void> {
  const client = codexClient;
  codexClient = null;
  await client?.close();
}

/** The session the prompt belongs to, as far as it decides which provider and account answer. */
export interface TopOfMindAskSource {
  platformSource?: string;
  /** The session's own Claude account; undefined = the worker-wide one (see observer-account.ts). */
  observerClaudeConfigDir?: string | null;
}

/** The corpus question the route hands the model: the cached part, the tail, and the service that owns the heads. */
export interface TopOfMindCorpusQuestion {
  prefix: string;
  tail: string;
  prefixHash: string;
  entryCount: number;
  service?: TopOfMindCorpusService;
}

/** How the question was asked (telemetry `ask_path`). */
export type TopOfMindAskPath = 'fork' | 'one_shot' | 'short' | 'api' | 'none';
/** Why there is no answer (telemetry `error_reason`). */
export type TopOfMindAskFailure = 'provider_held' | 'no_path' | 'no_api_target' | 'call_failed' | 'fork_failed' | 'no_head';

export interface TopOfMindUsage {
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  ttftMs?: number;
}

export interface TopOfMindAskAnswer {
  answer: string | null;
  path: TopOfMindAskPath;
  /** The provider family that answered (telemetry `provider`). */
  provider: string | null;
  reason?: TopOfMindAskFailure;
  usage?: TopOfMindUsage;
}

export type TopOfMindAsk = (
  question: string,
  budgetMs: number,
  source?: TopOfMindAskSource,
  signal?: AbortSignal,
  corpus?: TopOfMindCorpusQuestion,
) => Promise<string | TopOfMindAskAnswer | null>;

/**
 * The provider the settings name: 'api' (OpenRouter, the cmem.ai gateway or an
 * OpenAI-compatible endpoint), 'claude' (the Agent SDK), 'gemini' (Gemini's
 * generateContent with the user's key), 'codex' (a Codex app-server turn on
 * their ChatGPT login), or null for a provider with no path, which shows nothing.
 */
export function topOfMindProviderPath(provider: string | undefined): 'api' | 'claude' | 'gemini' | 'codex' | null {
  const name = String(provider ?? '').trim() || 'claude';
  if (API_PROVIDERS.has(name)) return 'api';
  if (name === 'claude' || name === 'gemini' || name === 'codex') return name;
  return null;
}

/**
 * The provider that writes this session's memories right now, so the prompt
 * goes nowhere new: the source's mapped provider, the quota fallback, and the
 * session's own Claude account all apply. Null while that provider is held for
 * quota or credentials: a held provider would refuse every prompt in turn.
 */
export function topOfMindProvider(source: TopOfMindAskSource): string | null {
  const claudeProfile = sessionObserverProfileKey(source);
  const provider = getSelectedProvider(source.platformSource, undefined, undefined, undefined, claudeProfile);
  return isQuotaCooldownHolding(provider, Date.now(), claudeProfile === undefined ? undefined : { claudeProfile }) ? null : provider;
}

/**
 * The cmem.ai gateway: OpenRouter-shaped at a cmem.ai URL ('cmem' is its legacy
 * provider name). It is asked the same corpus layout as OpenRouter; this only names it in telemetry.
 */
export function isTopOfMindGatewayTarget(provider: string, target: { provider: string; url: string }): boolean {
  return provider === 'cmem' || (target.provider === 'openrouter' && isCmemGatewayUrl(target.url));
}

/** The provider family for telemetry: a closed set, never a model name or a key. */
function providerLabel(provider: string, authMethod: string | undefined): string {
  if (provider === 'claude') return authMethod === 'api-key' ? 'claude_api_key' : 'claude_plan';
  if (provider === 'openai-compatible') return 'openai_compatible';
  if (provider === 'openrouter' || provider === 'cmem' || provider === 'gemini' || provider === 'codex') return provider;
  return 'other';
}

/**
 * Ask with the session's provider. Without a corpus the answer is the text, or
 * null (version 1). With one, it is a TopOfMindAskAnswer that also says the
 * path, the provider and the tokens.
 */
export const askTopOfMindModel: TopOfMindAsk = async (question, budgetMs, source = {}, signal, corpus) => {
  const answered = await askWithPath(question, budgetMs, source, signal, corpus);
  return corpus ? answered : answered.answer;
};

async function askWithPath(
  question: string,
  budgetMs: number,
  source: TopOfMindAskSource,
  signal: AbortSignal | undefined,
  corpus: TopOfMindCorpusQuestion | undefined,
): Promise<TopOfMindAskAnswer> {
  if (budgetMs <= 0 || signal?.aborted) return { answer: null, path: 'none', provider: null, reason: 'call_failed' };
  const provider = topOfMindProvider(source);
  if (provider === null) return { answer: null, path: 'none', provider: null, reason: 'provider_held' };
  const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
  const label = providerLabel(provider, (settings as unknown as Record<string, string | undefined>).CLAUDE_MEM_CLAUDE_AUTH_METHOD);
  const path = topOfMindProviderPath(provider);
  const fixedPrefix = corpus !== undefined && corpus.entryCount > 0;
  // The same system text and corpus bytes every prompt, so a provider's own prefix cache can hold them.
  const corpusSystem = fixedPrefix ? `${TOP_OF_MIND_CORPUS_SYSTEM_PROMPT}\n\n${corpus!.prefix}` : TOP_OF_MIND_SYSTEM_PROMPT;
  const userText = fixedPrefix ? corpus!.tail : question;
  if (path === 'api') {
    const { target, reason } = resolveApiTarget(USER_SETTINGS_PATH, provider);
    if (!target) {
      logger.debug('WORKER', 'top of mind: no API target', { reason });
      return { answer: null, path: 'api', provider: label, reason: 'no_api_target' };
    }
    // The cmem.ai gateway is OpenRouter-shaped at a cmem.ai URL ('cmem' is its legacy name) and gets the same
    // corpus of full observations; it passes the body's session_id on to OpenRouter.
    const apiLabel = isTopOfMindGatewayTarget(provider, target) ? 'cmem' : label;
    let usage: TopOfMindUsage | undefined;
    try {
      const answer = await askApiTarget(target, userText, {
        systemPrompt: corpusSystem,
        answerSchema: fixedPrefix ? TOP_OF_MIND_CORPUS_ANSWER_SCHEMA : TOP_OF_MIND_ANSWER_SCHEMA,
        limits: { timeoutMs: budgetMs, maxOutputTokens: MAX_OUTPUT_TOKENS },
        abortSignal: signal,
        ...(fixedPrefix ? { routingSessionId: corpus!.prefixHash } : {}),
        onUsage: ({ inputTokens, cacheReadTokens }) => { usage = { inputTokens, cacheReadTokens, cacheWriteTokens: 0 }; },
      });
      return { answer, path: fixedPrefix ? 'api' : 'short', provider: apiLabel, usage };
    } catch (error) {
      if (!signal?.aborted) {
        logger.debug('WORKER', 'top of mind: API one-shot failed', { error: error instanceof Error ? error.message : String(error) });
      }
      return { answer: null, path: fixedPrefix ? 'api' : 'short', provider: apiLabel, reason: 'call_failed' };
    }
  }
  if (path === 'gemini') {
    const asked = await askGemini(corpusSystem, userText, budgetMs, signal);
    return { answer: asked.answer, path: fixedPrefix ? 'api' : 'short', provider: label, usage: asked.usage, ...(asked.reason ? { reason: asked.reason } : {}) };
  }
  if (path === 'codex') {
    const asked = await askCodex(corpusSystem, userText, budgetMs, signal);
    return { answer: asked.answer, path: fixedPrefix ? 'one_shot' : 'short', provider: label, usage: asked.usage, ...(asked.answer === null ? { reason: 'call_failed' as const } : {}) };
  }
  if (path !== 'claude') return { answer: null, path: 'none', provider: label, reason: 'no_path' };
  const model = resolveTierAlias(settings.CLAUDE_MEM_MODEL, settings);
  const configDir = sessionObserverConfigDir(source, settings);
  const thinking = resolveObserverThinkingOption(settings.CLAUDE_MEM_OBSERVER_THINKING);
  const service = corpus?.service;
  if (corpus && service && corpus.entryCount > 0) {
    const key: TopOfMindCorpusSessionKey = {
      profile: sessionObserverProfileKey(source, settings) ?? '',
      configDir: configDir ?? '',
      cwd: ensureObserverSessionsDir(),
      model,
      thinking: JSON.stringify(thinking ?? null),
      systemHash: systemPromptHash(),
      ttl: TOP_OF_MIND_PROMPT_CACHE_TTL,
    };
    const head = service.freshHead(key);
    if (head) {
      const turn = await runClaudeTurn({
        prompt: corpus.tail, budgetMs, model, configDir, signal, thinking,
        systemPrompt: TOP_OF_MIND_CORPUS_SYSTEM_PROMPT, resume: head.sessionId, persist: false,
      });
      if (turn.resumeFailed) {
        service.markStale(key);
        return { answer: null, path: 'fork', provider: label, reason: 'fork_failed', usage: turn.usage };
      }
      return { answer: turn.answer, path: 'fork', provider: label, usage: turn.usage, ...(turn.answer === null ? { reason: 'call_failed' as const } : {}) };
    }
    // No fresh head: the whole corpus as one one-shot now, and a prime off the prompt path.
    service.requestPrime({
      key,
      // A provider held for quota or credentials gets no prime or extend either.
      mayRun: () => topOfMindProvider(source) === 'claude',
      runTurn: async ({ prompt, resume }) => {
        const turn = await runClaudeTurn({
          prompt, budgetMs: CORPUS_TURN_TIMEOUT_MS, model, configDir, thinking,
          systemPrompt: TOP_OF_MIND_CORPUS_SYSTEM_PROMPT, resume, persist: true,
        });
        if (!turn.sessionId || turn.answer === null) throw new Error(turn.resumeFailed ? 'the head could not be resumed' : 'the corpus turn did not finish');
        return { sessionId: turn.sessionId, cacheWriteTokens: turn.usage?.cacheWriteTokens };
      },
    });
    const turn = await runClaudeTurn({ prompt: corpus.tail, budgetMs, model, configDir, signal, thinking, systemPrompt: corpusSystem, persist: false });
    return { answer: turn.answer, path: 'one_shot', provider: label, reason: 'no_head', usage: turn.usage };
  }
  const answer = await askClaudeOneShot(question, budgetMs, model, configDir, signal);
  return { answer, path: 'one_shot', provider: label, ...(answer === null ? { reason: 'call_failed' as const } : {}) };
}

interface ClaudeTurnInput {
  prompt: string;
  budgetMs: number;
  model: string;
  configDir: string | null | undefined;
  signal?: AbortSignal;
  thinking: ReturnType<typeof resolveObserverThinkingOption>;
  systemPrompt: string;
  /** With resume: fork from that session. */
  resume?: string;
  /** True for a prime or extend (the session is kept); false for a question. */
  persist: boolean;
}

interface ClaudeTurnResult {
  answer: string | null;
  sessionId: string | null;
  usage?: TopOfMindUsage;
  resumeFailed: boolean;
}

/**
 * One locked-down Agent SDK turn for the corpus: no tools, no settings or MCP
 * inheritance, the user's model, and the one cache lifetime. Prime, extend and
 * fork all come through here, so they share the config folder, cwd, system
 * text, model, thinking and cache lifetime a fork needs to find its head.
 */
async function runClaudeTurn(input: ClaudeTurnInput): Promise<ClaudeTurnResult> {
  const none: ClaudeTurnResult = { answer: null, sessionId: null, resumeFailed: false };
  if (input.budgetMs <= 0 || input.signal?.aborted) return none;
  const deadlineAt = Date.now() + input.budgetMs;
  const controller = new AbortController();
  const onAbort = () => controller.abort(input.signal?.reason);
  input.signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), input.budgetMs);
  try {
    const claudePath = await findClaudeExecutable('WORKER');
    const env = sanitizeEnv(await buildIsolatedEnvWithFreshOAuth(true, input.configDir === undefined ? {} : { sessionConfigDir: input.configDir }));
    // The env would override the settings' cache lifetime; prime and fork must share one.
    delete (env as Record<string, string | undefined>).CLAUDE_CODE_PROMPT_CACHE_TTL;
    if (controller.signal.aborted || Date.now() >= deadlineAt) return none;
    let answer = '';
    let succeeded = false;
    let sessionId: string | null = null;
    let usage: TopOfMindUsage | undefined;
    const stream = query({
      prompt: input.prompt,
      options: {
        ...buildHardenedSdkOptions({
          source: 'TopOfMind',
          model: input.model,
          env,
          pathToClaudeCodeExecutable: claudePath,
          abortController: controller,
          systemPrompt: input.systemPrompt,
          thinking: input.thinking,
          cwd: ensureObserverSessionsDir(),
          ...(input.resume ? { resume: input.resume, forkSession: true } : {}),
          promptCacheTtl: TOP_OF_MIND_PROMPT_CACHE_TTL,
        }),
        maxTurns: 1,
        persistSession: input.persist,
      },
    });
    for await (const message of stream) {
      if (message.type === 'assistant') {
        const content = (message as any).message?.content;
        answer += Array.isArray(content)
          ? content.filter((block: any) => block?.type === 'text').map((block: any) => block.text).join('')
          : typeof content === 'string' ? content : '';
      }
      if (message.type === 'result') {
        succeeded = message.is_error !== true && message.subtype === 'success';
        sessionId = typeof message.session_id === 'string' ? message.session_id : null;
        const counts = (message as any).usage ?? {};
        const count = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
        usage = {
          inputTokens: count(counts.input_tokens) + count(counts.cache_read_input_tokens) + count(counts.cache_creation_input_tokens),
          cacheReadTokens: count(counts.cache_read_input_tokens),
          cacheWriteTokens: count(counts.cache_creation_input_tokens),
          ...(typeof (message as any).ttft_ms === 'number' ? { ttftMs: (message as any).ttft_ms } : {}),
        };
        if (!succeeded && input.resume) {
          const errors = Array.isArray((message as any).errors) ? (message as any).errors.join(' ') : String((message as any).result ?? '');
          if (isSessionResumeError(new Error(errors))) return { ...none, usage, resumeFailed: true };
        }
        break;
      }
    }
    return { answer: succeeded && answer.trim() ? answer : null, sessionId, usage, resumeFailed: false };
  } catch (error) {
    if (input.resume && isSessionResumeError(error)) return { ...none, resumeFailed: true };
    if (!controller.signal.aborted) {
      logger.debug('WORKER', 'top of mind: Claude turn failed', { error: error instanceof Error ? error.message : String(error) });
    }
    return none;
  } finally {
    input.signal?.removeEventListener('abort', onAbort);
    clearTimeout(timer);
    controller.abort();
  }
}

/**
 * One locked-down Agent SDK turn: no tools, no settings or MCP inheritance,
 * no saved session, the top-of-mind system text, and the user's model. The
 * child is stopped when the budget runs out, and the answer is then null.
 */
export async function askClaudeOneShot(
  question: string,
  budgetMs: number,
  model: string,
  sessionConfigDir?: string | null,
  signal?: AbortSignal,
): Promise<string | null> {
  if (budgetMs <= 0 || signal?.aborted) return null;
  const deadlineAt = Date.now() + budgetMs;
  const controller = new AbortController();
  const onAbort = () => controller.abort(signal?.reason);
  signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), budgetMs);
  try {
    const claudePath = await findClaudeExecutable('WORKER');
    const env = sanitizeEnv(await buildIsolatedEnvWithFreshOAuth(true, sessionConfigDir === undefined ? {} : { sessionConfigDir }));
    if (controller.signal.aborted || Date.now() >= deadlineAt) return null;
    let answer = '';
    let succeeded = false;
    const stream = query({
      prompt: question,
      options: {
        ...buildHardenedSdkOptions({
          source: 'TopOfMind',
          model,
          env,
          pathToClaudeCodeExecutable: claudePath,
          abortController: controller,
          systemPrompt: TOP_OF_MIND_SYSTEM_PROMPT,
          // The prompt waits for this call, so it thinks only when the owner set the observer to.
          thinking: resolveObserverThinkingOption(SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH).CLAUDE_MEM_OBSERVER_THINKING),
        }),
        maxTurns: 1,
        persistSession: false,
      },
    });
    for await (const message of stream) {
      if (message.type === 'assistant') {
        const content = (message as any).message?.content;
        answer += Array.isArray(content)
          ? content.filter((block: any) => block?.type === 'text').map((block: any) => block.text).join('')
          : typeof content === 'string' ? content : '';
      }
      if (message.type === 'result') {
        succeeded = message.is_error !== true && message.subtype === 'success';
        break;
      }
    }
    return succeeded && answer.trim() ? answer : null;
  } catch (error) {
    if (!controller.signal.aborted) {
      logger.debug('WORKER', 'top of mind: Claude one-shot failed', { error: error instanceof Error ? error.message : String(error) });
    }
    return null;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    clearTimeout(timer);
    controller.abort();
  }
}

interface PathAnswer {
  answer: string | null;
  usage?: TopOfMindUsage;
  reason?: TopOfMindAskFailure;
}

/**
 * One generateContent call with the user's first Gemini key and model. Only
 * `responseMimeType` asks for JSON; the shape is in the system text. No output
 * cap is sent: Gemini counts its thinking against `maxOutputTokens`, so a cap
 * could leave no room for the answer. The prompt's deadline bounds the call.
 */
async function askGemini(systemText: string, userText: string, budgetMs: number, signal: AbortSignal | undefined): Promise<PathAnswer> {
  const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
  const apiKey = resolveGeminiKeys(settings)[0];
  if (!apiKey) return { answer: null, reason: 'no_api_target' };
  const model = resolveGeminiModel(settings);
  const timeout = AbortSignal.timeout(Math.max(1, budgetMs));
  try {
    const response = await fetch(`${GEMINI_API_URL}/${model}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemText }] },
        contents: [{ role: 'user', parts: [{ text: userText }] }],
        generationConfig: { temperature: 0.2, responseMimeType: 'application/json' },
      }),
      signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
    });
    if (!response.ok) {
      logger.debug('WORKER', 'top of mind: Gemini refused the question', { status: response.status });
      return { answer: null, reason: 'call_failed' };
    }
    const data = await response.json() as {
      candidates?: Array<{ content?: { parts?: GeminiPart[] } }>;
      usageMetadata?: { promptTokenCount?: unknown; cachedContentTokenCount?: unknown };
    };
    const count = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
    const answer = readGeminiAnswerText(data.candidates?.[0]?.content?.parts).trim();
    const usage: TopOfMindUsage = {
      inputTokens: count(data.usageMetadata?.promptTokenCount),
      cacheReadTokens: count(data.usageMetadata?.cachedContentTokenCount),
      cacheWriteTokens: 0,
    };
    return answer ? { answer, usage } : { answer: null, usage, reason: 'call_failed' };
  } catch (error) {
    if (!signal?.aborted) {
      logger.debug('WORKER', 'top of mind: Gemini one-shot failed', { error: error instanceof Error ? error.message : String(error) });
    }
    return { answer: null, reason: 'call_failed' };
  }
}

/**
 * One turn on top of mind's own Codex app-server, with the user's Codex path,
 * model and reasoning effort. The app-server's own developer text asks for the
 * answer in a JSON `content` field; the JSON top of mind asks for is that field.
 */
async function askCodex(systemText: string, userText: string, budgetMs: number, signal: AbortSignal | undefined): Promise<PathAnswer> {
  const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
  const codexPath = settings.CLAUDE_MEM_CODEX_PATH.trim() || 'codex';
  if (process.platform === 'win32' && /[\0\r\n&|<>()^%!"]/.test(codexPath)) return { answer: null, reason: 'no_api_target' };
  codexClient ??= new CodexAppServerClient();
  let usage: TopOfMindUsage | undefined;
  try {
    const result = await codexClient.runTurn({
      codexPath,
      model: settings.CLAUDE_MEM_CODEX_MODEL.trim(),
      reasoningEffort: settings.CLAUDE_MEM_CODEX_REASONING_EFFORT.trim() || null,
      prompt: `${systemText}\n\n${userText}`,
      timeoutMs: Math.max(1, budgetMs),
      signal,
    });
    if (typeof result.inputTokens === 'number') usage = { inputTokens: result.inputTokens, cacheReadTokens: 0, cacheWriteTokens: 0 };
    return { answer: result.content.trim() || null, usage };
  } catch (error) {
    if (!signal?.aborted) {
      logger.debug('WORKER', 'top of mind: Codex turn failed', { error: error instanceof Error ? error.message : String(error) });
    }
    return { answer: null, usage };
  }
}
