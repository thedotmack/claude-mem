/**
 * One yes/no scoring interface over the decision models claude-mem can ask: Drex and Jev (the clients in
 * work-view/request-judge.mjs), Gemini, and any OpenAI-compatible server that returns token logprobs.
 */
import {
  drexClientFromSettings,
  jevClientFromSettings,
  MAX_DECISION_BODY_BYTES,
  type DecisionClient,
} from '../work-view/request-judge.mjs';
import { isKeyAllowedForEndpoint } from '../../shared/cmem-gateway.js';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import { SettingsDefaultsManager, type SettingsDefaults } from '../../shared/SettingsDefaultsManager.js';
import { logger } from '../../utils/logger.js';

export const DECISION_PROVIDERS = ['drex', 'jev', 'gemini', 'openai-logprobs'] as const;
export type DecisionProviderName = (typeof DECISION_PROVIDERS)[number];

export function normalizeDecisionProviderName(raw: string | undefined): DecisionProviderName | null {
  const name = String(raw ?? '').trim().toLowerCase();
  if (name === 'local') return 'openai-logprobs';
  return DECISION_PROVIDERS.find(known => known === name) ?? null;
}

export interface DecisionBinaryItem {
  id: string;
  instructions: string;
  criteria?: { true?: string; false?: string };
}

export interface DecisionProviderLimits {
  readonly supportsBatch: boolean;
  readonly maxSessionsToScore: number;
  readonly maxObservationsToScore: number;
  readonly maxQuestionsPerRequest: number;
  readonly maxBodyBytes: number;
  readonly maxConcurrency: number;
}

export interface DecisionProvider {
  readonly name: DecisionProviderName;
  readonly model: string;
  readonly limits: DecisionProviderLimits;
  /** The probability of "yes" for every item, keyed by item id. */
  scoreBinary(
    sharedState: unknown,
    items: readonly DecisionBinaryItem[],
    options?: { signal?: AbortSignal; timeoutMs?: number },
  ): Promise<Record<string, number>>;
}

type ScoreOptions = { signal?: AbortSignal; timeoutMs?: number };

/** A model that answered an item without a usable probability. */
export class DecisionAnswerError extends Error {
  constructor(readonly provider: DecisionProviderName, readonly itemId: string) {
    super(`${provider} answered without a probability for item ${itemId}.`);
  }
}

export class DecisionHttpError extends Error {
  constructor(readonly status: number) {
    super(`The decision request failed with status ${status}.`);
  }
}

const BATCH_LIMITS = {
  supportsBatch: true,
  maxSessionsToScore: Infinity,
  maxObservationsToScore: Infinity,
  maxQuestionsPerRequest: 512,
  maxConcurrency: 8,
} as const;
const SYSTEM_ONE_LIMITS: DecisionProviderLimits = { ...BATCH_LIMITS, maxBodyBytes: MAX_DECISION_BODY_BYTES };
const GEMINI_LIMITS: DecisionProviderLimits = { ...BATCH_LIMITS, maxBodyBytes: 256 * 1024 };
/** One request per item, so far fewer items are read. */
const SINGLE_ITEM_LIMITS: DecisionProviderLimits = {
  supportsBatch: false,
  maxSessionsToScore: 20,
  maxObservationsToScore: 30,
  maxQuestionsPerRequest: 1,
  maxBodyBytes: 256 * 1024,
  maxConcurrency: 4,
};
const DEFAULT_TIMEOUT_MS = 5000;

/** Room in each request body for the state and the JSON around the questions. */
const BODY_MARGIN_BYTES = 8 * 1024;

const withTimeout = (signal: AbortSignal, timeoutMs: number): AbortSignal =>
  AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);

/** Runs `tasks` with bounded concurrency. The first failure aborts the rest, so no more of them are paid for. */
async function runAll<T>(tasks: readonly T[], concurrency: number, signal: AbortSignal | undefined,
  run: (task: T, signal: AbortSignal) => Promise<void>): Promise<void> {
  const failed = new AbortController();
  const shared = signal ? AbortSignal.any([signal, failed.signal]) : failed.signal;
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, tasks.length) }, async () => {
    while (next < tasks.length) {
      shared.throwIfAborted();
      await run(tasks[next++], shared);
    }
  })).catch((error: unknown) => {
    failed.abort(error);
    throw error;
  });
}

type Question = { type: 'noul'; instructions: string; criteria?: DecisionBinaryItem['criteria'] };
type Answers = Record<string, { noul?: unknown } | undefined> | undefined;

const question = ({ instructions, criteria }: DecisionBinaryItem): Question =>
  ({ type: 'noul', instructions, ...(criteria ? { criteria } : {}) });

/** Items grouped into as few requests as the question and body limits allow. */
function batches(sharedState: unknown, items: readonly DecisionBinaryItem[], limits: DecisionProviderLimits): DecisionBinaryItem[][] {
  const budget = limits.maxBodyBytes - BODY_MARGIN_BYTES - Buffer.byteLength(JSON.stringify(sharedState) ?? '', 'utf8');
  const all: DecisionBinaryItem[][] = [];
  let batch: DecisionBinaryItem[] = [];
  let bytes = 0;
  for (const item of items) {
    const size = Buffer.byteLength(JSON.stringify({ [item.id]: question(item) }), 'utf8');
    if (batch.length && (batch.length >= limits.maxQuestionsPerRequest || bytes + size > budget)) {
      all.push(batch);
      batch = [];
      bytes = 0;
    }
    batch.push(item);
    bytes += size;
  }
  if (batch.length) all.push(batch);
  return all;
}

const isProbability = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;

async function scoreInBatches(provider: DecisionProviderName, limits: DecisionProviderLimits, sharedState: unknown,
  items: readonly DecisionBinaryItem[], signal: AbortSignal | undefined,
  ask: (questions: Record<string, Question>, signal: AbortSignal) => Promise<Answers>): Promise<Record<string, number>> {
  const scores: Record<string, number> = {};
  await runAll(batches(sharedState, items, limits), limits.maxConcurrency, signal, async (batch, batchSignal) => {
    const answers = await ask(Object.fromEntries(batch.map(item => [item.id, question(item)])), batchSignal);
    for (const { id } of batch) {
      const noul = answers?.[id]?.noul;
      if (!isProbability(noul)) throw new DecisionAnswerError(provider, id);
      scores[id] = noul;
    }
  });
  return scores;
}

/** Drex and Jev speak the same decisions shape through their request-judge clients. */
class SystemOneDecisionProvider implements DecisionProvider {
  readonly limits = SYSTEM_ONE_LIMITS;
  readonly model: string;

  constructor(readonly name: 'drex' | 'jev', private readonly client: DecisionClient, private readonly timeoutMs?: number) {
    this.model = client.model ?? '';
  }

  scoreBinary(sharedState: unknown, items: readonly DecisionBinaryItem[], options: ScoreOptions = {}): Promise<Record<string, number>> {
    const timeoutMs = options.timeoutMs ?? this.timeoutMs;
    return scoreInBatches(this.name, this.limits, sharedState, items, options.signal, async (questions, signal) => {
      const reply = await this.client.decide(sharedState as object, questions, {
        signal: timeoutMs ? withTimeout(signal, timeoutMs) : signal,
      });
      return reply.answers as Answers;
    });
  }
}

export class DrexDecisionProvider extends SystemOneDecisionProvider {
  constructor(client: DecisionClient, timeoutMs?: number) {
    super('drex', client, timeoutMs);
  }
}

export class JevDecisionProvider extends SystemOneDecisionProvider {
  constructor(client: DecisionClient, timeoutMs?: number) {
    super('jev', client, timeoutMs);
  }
}

/** HTTPS, or plain HTTP to this machine, with nothing that could hide another host. Null otherwise. */
export function secureEndpoint(base: string): URL | null {
  const text = base.trim();
  if (!/^https?:\/\//i.test(text) || /[?#@\\\s]/.test(text) || !URL.canParse(text)) return null;
  const url = new URL(text);
  if (url.protocol !== 'https:' && !/^http:\/\/(127\.0\.0\.1|\[::1\]|localhost)(:\d+)?(\/|$)/i.test(text)) return null;
  return url;
}

function endpoint(base: string, apiKey: string | undefined): URL {
  const url = secureEndpoint(base);
  if (!url) throw new Error('A decision base URL must be https, or http to this machine.');
  if (apiKey && !isKeyAllowedForEndpoint(url.href, apiKey)) throw new Error('This key may not be sent to the decision base URL.');
  return url;
}

async function postJson<Reply>(fetchImpl: typeof fetch, url: string, headers: Record<string, string>, body: unknown, signal: AbortSignal): Promise<Reply | null> {
  const response = await fetchImpl(url, {
    method: 'POST', redirect: 'manual', signal,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new DecisionHttpError(response.status);
  return await response.json() as Reply | null;
}

/** A log probability may round to a hair above 0; anything more is not a probability. */
const LOGPROB_EPSILON = 1e-6;

/**
 * P(yes) from the top candidates for the first answer token. A side missing from the list is not zero: it only
 * fell outside the top few, so one side alone counts when it is likely enough to leave the other at most 0.1.
 */
export function scoreYesNoLogprobs(candidates: readonly { token: string; logprob: number }[]): number {
  let yes = 0;
  let no = 0;
  for (const { token, logprob } of candidates) {
    if (typeof logprob !== 'number' || !Number.isFinite(logprob) || logprob > LOGPROB_EPSILON) {
      throw new Error('Indeterminate yes/no logprobs: a candidate has an invalid log probability.');
    }
    const word = String(token).trim().toLowerCase();
    if (word === 'yes' || word === 'true' || word === '1') yes += Math.exp(Math.min(0, logprob));
    else if (word === 'no' || word === 'false' || word === '0') no += Math.exp(Math.min(0, logprob));
  }
  if (yes > 0 && no > 0) {
    if (yes + no >= 0.5) return Math.min(1, Math.max(0, yes / (yes + no)));
  } else if (yes >= 0.9) {
    return Math.min(1, yes);
  } else if (no >= 0.9) {
    return Math.max(0, 1 - no);
  }
  throw new Error('Indeterminate yes/no logprobs.');
}

const SINGLE_ITEM_SYSTEM = 'You answer a yes/no question about the context. Reply with exactly one word: Yes or No.';
const stateText = (state: unknown): string => typeof state === 'string' ? state : JSON.stringify(state);

function singleItemPrompt(sharedState: unknown, { instructions, criteria }: DecisionBinaryItem): string {
  return [
    `Context:\n${stateText(sharedState)}`,
    `Question:\n${instructions}`,
    criteria?.true ? `Answer Yes when: ${criteria.true}` : '',
    criteria?.false ? `Answer No when: ${criteria.false}` : '',
  ].filter(Boolean).join('\n\n');
}

async function scoreOneByOne(items: readonly DecisionBinaryItem[], signal: AbortSignal | undefined,
  ask: (item: DecisionBinaryItem, signal: AbortSignal) => Promise<number>): Promise<Record<string, number>> {
  if (items.length > SINGLE_ITEM_LIMITS.maxObservationsToScore) {
    throw new RangeError(`Single-item decision provider accepts at most ${SINGLE_ITEM_LIMITS.maxObservationsToScore} items per call (got ${items.length}).`);
  }
  const scores: Record<string, number> = {};
  await runAll(items, SINGLE_ITEM_LIMITS.maxConcurrency, signal, async (item, itemSignal) => {
    scores[item.id] = await ask(item, itemSignal);
  });
  return scores;
}

export const GEMINI_DECISION_BASE_URL = 'https://generativelanguage.googleapis.com';
export const GEMINI_DECISION_MODEL = 'gemini-decision-1';

type GenerateContentReply = {
  candidates?: { logprobsResult?: { topCandidates?: { candidates?: { token: string; logProbability?: number }[] }[] } }[];
};

export class GeminiDecisionProvider implements DecisionProvider {
  readonly name = 'gemini';
  readonly model: string;
  readonly limits: DecisionProviderLimits;
  readonly #apiKey: string;
  private readonly base: string;
  private readonly mode: 'decisions' | 'logprobs';

  constructor(private readonly config: {
    apiKey: string;
    model?: string;
    baseUrl?: string;
    mode?: 'decisions' | 'logprobs';
    /** Asks the same model through generateContent when the Decisions API answers 400 or 404. */
    allowLogprobsFallback?: boolean;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
  }) {
    if (!config.apiKey) throw new TypeError('A Gemini decision provider needs an apiKey.');
    this.#apiKey = config.apiKey;
    this.model = config.model || GEMINI_DECISION_MODEL;
    this.base = endpoint(config.baseUrl || GEMINI_DECISION_BASE_URL, config.apiKey).href.replace(/\/+$/, '').replace(/\/v1beta$/, '');
    this.mode = config.mode ?? (this.model.startsWith('gemini-decision') ? 'decisions' : 'logprobs');
    this.limits = this.mode === 'decisions' ? GEMINI_LIMITS : SINGLE_ITEM_LIMITS;
  }

  async scoreBinary(sharedState: unknown, items: readonly DecisionBinaryItem[], options: ScoreOptions = {}): Promise<Record<string, number>> {
    if (this.mode === 'logprobs') return this.generate(sharedState, items, options);
    try {
      return await scoreInBatches(this.name, this.limits, sharedState, items, options.signal, async (questions, signal) => {
        const reply = await this.post<{ answers?: Answers }>('v1beta/decisions',
          { model: this.model, input: stateText(sharedState), questions }, signal, options);
        return reply?.answers;
      });
    } catch (error) {
      // A batch can hold thousands of items; the fallback asks once per item, so it only takes a small set.
      if (!this.config.allowLogprobsFallback || !(error instanceof DecisionHttpError) || (error.status !== 400 && error.status !== 404)
          || items.length > SINGLE_ITEM_LIMITS.maxObservationsToScore) throw error;
      return this.generate(sharedState, items, options);
    }
  }

  private post<Reply>(path: string, body: unknown, signal: AbortSignal, options: ScoreOptions): Promise<Reply | null> {
    return postJson<Reply>(this.config.fetchImpl ?? fetch, `${this.base}/${path}`, { 'x-goog-api-key': this.#apiKey }, body,
      withTimeout(signal, options.timeoutMs ?? this.config.timeoutMs ?? DEFAULT_TIMEOUT_MS));
  }

  private generate(sharedState: unknown, items: readonly DecisionBinaryItem[], options: ScoreOptions): Promise<Record<string, number>> {
    return scoreOneByOne(items, options.signal, async (item, signal) => {
      const reply = await this.post<GenerateContentReply>(`v1beta/models/${encodeURIComponent(this.model)}:generateContent`, {
        systemInstruction: { parts: [{ text: SINGLE_ITEM_SYSTEM }] },
        contents: [{ role: 'user', parts: [{ text: singleItemPrompt(sharedState, item) }] }],
        generationConfig: {
          maxOutputTokens: 1, temperature: 0, responseMimeType: 'text/x.enum',
          responseSchema: { type: 'STRING', enum: ['Yes', 'No'] }, responseLogprobs: true, logprobs: 5,
        },
      }, signal, options);
      const top = reply?.candidates?.[0]?.logprobsResult?.topCandidates?.[0]?.candidates ?? [];
      // Protobuf JSON leaves a zero out, so a missing logProbability is a certain token.
      return scoreYesNoLogprobs(top.map(({ token, logProbability = 0 }) => ({ token, logprob: logProbability })));
    });
  }
}

export class OpenAICompatibleDecisionProvider implements DecisionProvider {
  readonly name = 'openai-logprobs';
  readonly model: string;
  readonly limits = SINGLE_ITEM_LIMITS;
  readonly #apiKey?: string;
  private readonly url: string;

  constructor(private readonly config: {
    baseUrl: string;
    model: string;
    /** Optional: a local llama-server or vLLM needs none. */
    apiKey?: string;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
  }) {
    this.#apiKey = config.apiKey || undefined;
    this.model = config.model;
    const url = endpoint(config.baseUrl, this.#apiKey);
    const path = url.pathname.replace(/\/+$/, '');
    url.pathname = path.endsWith('/chat/completions') ? path : `${path || '/v1'}/chat/completions`;
    this.url = url.href;
  }

  scoreBinary(sharedState: unknown, items: readonly DecisionBinaryItem[], options: ScoreOptions = {}): Promise<Record<string, number>> {
    return scoreOneByOne(items, options.signal, async (item, signal) => {
      const reply = await postJson<{ choices?: { logprobs?: { content?: { top_logprobs?: { token: string; logprob: number }[] }[] } }[] }>(
        this.config.fetchImpl ?? fetch, this.url,
        this.#apiKey ? { Authorization: `Bearer ${this.#apiKey}` } : {},
        {
          model: this.model,
          messages: [{ role: 'system', content: SINGLE_ITEM_SYSTEM }, { role: 'user', content: singleItemPrompt(sharedState, item) }],
          max_tokens: 1, temperature: 0, logprobs: true, top_logprobs: 5,
        },
        withTimeout(signal, options.timeoutMs ?? this.config.timeoutMs ?? DEFAULT_TIMEOUT_MS));
      return scoreYesNoLogprobs(reply?.choices?.[0]?.logprobs?.content?.[0]?.top_logprobs ?? []);
    });
  }
}

export interface DecisionProviderOptions {
  /** Which provider: a name, or `decision` for CLAUDE_MEM_DECISION_PROVIDER (the default). */
  selector?: string;
  fetchImpl?: typeof fetch;
  env?: NodeJS.ProcessEnv;
}

export function decisionTimeoutMs(settings: Partial<SettingsDefaults>): number {
  const value = Number(settings.CLAUDE_MEM_DECISION_TIMEOUT_MS);
  return Number.isSafeInteger(value) && value > 0 ? value : DEFAULT_TIMEOUT_MS;
}

/**
 * The provider the settings describe, or null when none is named or it lacks a key, URL or model.
 * Throws on a base URL that is unsafe or may not receive the key.
 */
export function decisionProviderFromSettings(settings: Partial<SettingsDefaults>, options: DecisionProviderOptions = {}): DecisionProvider | null {
  const { fetchImpl, env = process.env } = options;
  const text = (value: unknown): string => String(value ?? '').trim();
  let selector = text(options.selector ?? settings.CLAUDE_MEM_DECISION_PROVIDER).toLowerCase();
  if (selector === 'decision') selector = text(settings.CLAUDE_MEM_DECISION_PROVIDER);
  const name = normalizeDecisionProviderName(selector);
  if (!name) return null;

  const configuredProvider = normalizeDecisionProviderName(text(settings.CLAUDE_MEM_DECISION_PROVIDER));
  // Never reuse shared CLAUDE_MEM_DECISION_* credentials/URLs/models when
  // CLAUDE_MEM_DECISION_PROVIDER explicitly targets a different provider.
  const sharedDecisionConfig = !configuredProvider || configuredProvider === name;
  const decisionKey = sharedDecisionConfig ? text(settings.CLAUDE_MEM_DECISION_API_KEY) : '';
  const model = sharedDecisionConfig ? text(settings.CLAUDE_MEM_DECISION_MODEL) : '';
  const baseUrl = sharedDecisionConfig ? text(settings.CLAUDE_MEM_DECISION_BASE_URL) : '';
  const timeoutMs = decisionTimeoutMs(settings);
  const missing = (what: string): null => {
    logger.debug('HTTP', `The ${name} decision provider is selected without ${what}`);
    return null;
  };

  switch (name) {
    case 'drex': {
      const apiKey = text(settings.CLAUDE_MEM_DREX_API_KEY) || decisionKey;
      if (!apiKey) return missing('CLAUDE_MEM_DREX_API_KEY');
      const drexBaseUrl = text(settings.CLAUDE_MEM_DREX_BASE_URL) || 'https://console.nace.ai/v1';
      endpoint(drexBaseUrl, apiKey);
      const client = drexClientFromSettings({ ...settings, CLAUDE_MEM_DREX_API_KEY: apiKey, CLAUDE_MEM_DREX_BASE_URL: drexBaseUrl }, { fetchImpl });
      // `drex` named directly keeps the Drex client's own timeout, as before this interface.
      const direct = text(options.selector).toLowerCase() === 'drex';
      return client ? new DrexDecisionProvider(client, direct ? undefined : timeoutMs) : missing('CLAUDE_MEM_DREX_API_KEY');
    }
    case 'jev': {
      // Jev keeps its own gateway and key rules; the CLAUDE_MEM_DECISION_* key and URL do not apply.
      const client = jevClientFromSettings(settings, {
        fetchImpl, env,
        persistedBaseUrl: SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH, false, { readOnly: true }).CLAUDE_MEM_OPENROUTER_BASE_URL,
      });
      return client ? new JevDecisionProvider(client, timeoutMs) : missing('an OpenRouter or CMEM Pro setup');
    }
    case 'gemini': {
      const resolvedUrl = endpoint(baseUrl || GEMINI_DECISION_BASE_URL, undefined);
      const isDefaultGeminiHost = resolvedUrl.origin === new URL(GEMINI_DECISION_BASE_URL).origin;
      // Only reuse observer Gemini credentials for the official Gemini host, never a custom decision URL.
      const apiKey = decisionKey || (isDefaultGeminiHost ? (text(settings.CLAUDE_MEM_GEMINI_API_KEY) || text(env.GEMINI_API_KEY)) : '');
      return apiKey ? new GeminiDecisionProvider({ apiKey, model, baseUrl: resolvedUrl.href, timeoutMs, fetchImpl }) : missing('an API key');
    }
    case 'openai-logprobs': {
      if (!baseUrl || !model) return missing('CLAUDE_MEM_DECISION_BASE_URL and CLAUDE_MEM_DECISION_MODEL');
      const targetUrl = endpoint(baseUrl, undefined);
      const observerBase = text(settings.CLAUDE_MEM_OPENAI_COMPAT_BASE_URL);
      const sameOriginAsObserver = Boolean(observerBase) && secureEndpoint(observerBase)?.origin === targetUrl.origin;
      // A borrowed observer key goes only to the observer's own origin; a local server works without one.
      const borrowed = sameOriginAsObserver ? text(settings.CLAUDE_MEM_OPENAI_COMPAT_API_KEY) : '';
      const apiKey = decisionKey || (borrowed && isKeyAllowedForEndpoint(targetUrl.href, borrowed) ? borrowed : '');
      return new OpenAICompatibleDecisionProvider({ baseUrl: targetUrl.href, model, apiKey, timeoutMs, fetchImpl });
    }
  }
}
