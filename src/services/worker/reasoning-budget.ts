// SPDX-License-Identifier: Apache-2.0

/**
 * Reasoning models count their thinking against max_tokens. When the whole
 * budget is spent thinking, the reply is empty content with finish_reason
 * "length" (Gemini: MAX_TOKENS) and the observer stores nothing (#2995).
 *
 * The safe request is reasoning off. A length-truncated empty reply is a
 * failure: log it and retry once with reasoning forced off. A finish_reason
 * of "stop" with an empty body is a different case (#3569) and stays a
 * non-error.
 */

import { logger } from '../../utils/logger.js';
import type { PaidSendBudget } from './paid-send-budget.js';
import { resolveLlmTimeoutMs } from './retry.js';
import type { OpenAICompatReasoningOff } from '../../shared/openai-compat-presets.js';
import { OPENAI_COMPAT_REASONING_EFFORTS, parseOpenAICompatReasoningEffort, type OpenAICompatReasoningEffort } from '../../ui/provider-options.js';

export const REASONING_DISABLED: { enabled: false } = { enabled: false };

export type CompatReasoningBody = { reasoning: typeof REASONING_DISABLED } | { reasoning_effort: OpenAICompatReasoningEffort };

/** MiniMax M4 always thinks on the first-party Chat Completions endpoints. */
export function isDirectMiniMaxM4(url: string, model: string): boolean {
  if (model !== 'MiniMax-M4') return false;
  return /^https:\/\/api\.(?:minimax\.(?:io|cn)|minimaxi\.com)(?::443)?\/v1\/chat\/completions\/?$/i.test(url);
}

/** An explicit effort selects the top-level wire field, including on custom endpoints. */
export function openAICompatReasoningBody(mode: OpenAICompatReasoningOff | undefined, effort?: OpenAICompatReasoningEffort, alwaysThinking = false): CompatReasoningBody {
  if (alwaysThinking && (!effort || effort === 'none')) return { reasoning_effort: 'low' };
  if (effort) return { reasoning_effort: effort };
  return mode === 'effort-none' ? { reasoning_effort: 'none' } : { reasoning: REASONING_DISABLED };
}

/**
 * Reasoning's own token budget per CLAUDE_MEM_OPENROUTER_REASONING_EFFORT
 * value, sent to openrouter.ai as `reasoning.max_tokens`. OpenRouter takes
 * `reasoning.effort` or `reasoning.max_tokens`, never both, and only
 * `max_tokens` is a cap; the request's own `max_tokens` is this budget plus the
 * answer's CLAUDE_MEM_OBSERVER_MAX_OUTPUT_TOKENS, because reasoning counts
 * against it.
 *
 * Reason for the numbers: OpenRouter's documented effort shares of max_tokens
 * (minimal 10%, low 20%, medium 50%, high 80%) applied to the default 4,096
 * answer: budget = 4096 * share / (1 - share). OpenRouter gives an effort-only
 * model (OpenAI, Grok) the effort matching the budget's share of max_tokens, so
 * at the default answer cap that model gets exactly the typed effort.
 * Measured 2026-10-23 on six real observer inputs (deepseek-v4-flash-0731):
 * 56-423 reasoning tokens at effort "low" (budget 1,024), up to 1,098 at the
 * provider's default effort. Unused budget is not billed.
 *
 * Models that take a token budget (Anthropic, Gemini, Qwen) enforce it;
 * Anthropic raises anything under 1,024 to 1,024, so `minimal` there may use up
 * to 569 tokens of the answer's share. A model with neither control reasons
 * uncapped inside the request's max_tokens.
 */
export const OBSERVER_REASONING_BUDGET_TOKENS_BY_EFFORT = {
  minimal: 455,
  low: 1024,
  medium: 4096,
  high: 16384,
} as const;

/** '' | off | false | disabled | none → off. on | true | enabled → on. Anything else is invalid. */
export function parseOpenAICompatReasoning(raw: unknown): 'off' | 'on' | undefined {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (value === '' || value === 'off' || value === 'false' || value === 'disabled' || value === 'none') return 'off';
  if (value === 'on' || value === 'true' || value === 'enabled') return 'on';
  return undefined;
}

let lastWarnedCompatReasoning: string | null = null;

/**
 * The openai-compatible reasoning mode. Empty and the off aliases disable
 * reasoning. An unrecognized value warns once and disables too: an install
 * that cannot say "on" must not silently burn the output budget.
 */
export function resolveOpenAICompatReasoning(raw: unknown): 'off' | 'on' {
  const parsed = parseOpenAICompatReasoning(raw);
  if (parsed) return parsed;
  const text = typeof raw === 'string' ? raw.trim() : String(raw);
  if (text && lastWarnedCompatReasoning !== text) {
    lastWarnedCompatReasoning = text;
    logger.warn('SDK', `Ignoring CLAUDE_MEM_OPENAI_COMPAT_REASONING "${text}": use "off" (default) or "on"`);
  }
  return 'off';
}

let lastWarnedCompatReasoningEffort: string | null = null;

/**
 * CLAUDE_MEM_OPENAI_COMPAT_REASONING_EFFORT for a request. Empty means no
 * override. An unrecognized value warns once and is not sent, so a typo shows
 * in the log instead of silently keeping the preset's behavior.
 */
export function resolveOpenAICompatReasoningEffort(raw: unknown): OpenAICompatReasoningEffort | undefined {
  const parsed = parseOpenAICompatReasoningEffort(raw);
  if (parsed) return parsed;
  const text = typeof raw === 'string' ? raw.trim() : raw == null ? '' : String(raw);
  if (text && lastWarnedCompatReasoningEffort !== text) {
    lastWarnedCompatReasoningEffort = text;
    logger.warn('SDK', `Ignoring CLAUDE_MEM_OPENAI_COMPAT_REASONING_EFFORT "${text}": use one of ${OPENAI_COMPAT_REASONING_EFFORTS.join(', ')}, or leave it empty`);
  }
  return undefined;
}

/** Empty (or whitespace) assistant text cut off by the output cap. "stop" is not this. */
export function isLengthTruncatedEmptyReply(content: string | null | undefined, finishReason: string | undefined): boolean {
  if (typeof content === 'string') {
    if (content.trim() !== '') return false;
  } else if (content != null) {
    return false;
  }
  const reason = (finishReason ?? '').trim().toLowerCase();
  return reason === 'length' || reason === 'max_tokens';
}

/** The request already asked the model not to reason (OpenRouter's enabled:false, or effort "none"). */
export function requestDisablesReasoning(body: Record<string, unknown>): boolean {
  if (body.reasoning_effort === 'none') return true;
  const reasoning = body.reasoning;
  if (!reasoning || typeof reasoning !== 'object' || Array.isArray(reasoning)) return false;
  const record = reasoning as { enabled?: unknown; effort?: unknown };
  return record.enabled === false || record.effort === 'none';
}

export function reasoningTokenCount(usage: { completion_tokens_details?: { reasoning_tokens?: unknown }; reasoning_tokens?: unknown } | undefined): number | undefined {
  const detailed = usage?.completion_tokens_details?.reasoning_tokens;
  if (typeof detailed === 'number') return detailed;
  return typeof usage?.reasoning_tokens === 'number' ? usage.reasoning_tokens : undefined;
}

const endpointsThatRejectReasoningField = new Set<string>();

// A server may support reasoning_effort even after rejecting the nested reasoning field.
function reasoningFieldKey(url: string, body?: CompatReasoningBody): string {
  return (body && 'reasoning_effort' in body ? 'reasoning_effort:' : 'reasoning:') + url;
}

export function endpointRejectsReasoningField(url: string, body?: CompatReasoningBody): boolean {
  return endpointsThatRejectReasoningField.has(reasoningFieldKey(url, body));
}

/** Remember a URL and wire field its schema rejects. True the first time. */
export function rememberEndpointRejectsReasoningField(url: string, body?: CompatReasoningBody): boolean {
  const key = reasoningFieldKey(url, body);
  if (endpointsThatRejectReasoningField.has(key)) return false;
  endpointsThatRejectReasoningField.add(key);
  return true;
}

export function resetReasoningFieldRejectionsForTesting(): void {
  endpointsThatRejectReasoningField.clear();
  lastWarnedCompatReasoning = null;
}

/**
 * Some models (claude-haiku-5-5, fixed-temperature reasoning models) reject
 * any explicit `temperature`. Remember the rejection per endpoint+model so a
 * resend succeeds and later requests omit the field up front. The observer,
 * Work View summaries and API agent steps share this memory, because they
 * send to the same configured endpoint and model.
 */
const endpointsThatRejectTemperature = new Set<string>();

function temperatureRejectionKey(url: string, model: string): string {
  return `${url}\u0000${model}`;
}

export function endpointRejectsTemperature(url: string, model: string): boolean {
  return endpointsThatRejectTemperature.has(temperatureRejectionKey(url, model));
}

/** Remember an endpoint+model that rejects `temperature`. True the first time. */
export function rememberEndpointRejectsTemperature(url: string, model: string): boolean {
  const key = temperatureRejectionKey(url, model);
  if (endpointsThatRejectTemperature.has(key)) return false;
  endpointsThatRejectTemperature.add(key);
  return true;
}

export function resetTemperatureRejectionsForTesting(): void {
  endpointsThatRejectTemperature.clear();
}

/**
 * A 400 that names a non-default/unsupported temperature, not a generic bad
 * request. The last alternative is LiteLLM's generic form, which v1.110.0
 * returned for any temperature on fixed-sampling Claude models:
 * "anthropic does not support parameters: ['temperature'], for model=..."
 * (BerriAI/litellm#5884, #52341, #44307). A list that names only other
 * fields, such as ['top_p'], does not match.
 */
export function isTemperatureRejection(text: string): boolean {
  const lower = text.toLowerCase();
  if (!lower.includes('temperature')) return false;
  return /non-default temperature|does not support (?:a )?temperature|temperature (?:is )?not supported|unsupported temperature|temperature.*(?:must be|only).*(?:default|1(?:\.0)?)|fixed temperature|does(?: not|n't) support (?:parameters: )?[\[{][^\]}]*'temperature'/.test(lower);
}

function isMandatoryReasoningRejection(lower: string): boolean {
  return lower.includes('mandatory')
    || lower.includes('cannot be disabled')
    || lower.includes('cannot disable')
    || lower.includes('does not support none')
    || lower.includes('reasoning is required')
    || lower.includes('requires reasoning');
}

/**
 * A 400/422 that names `reasoning` as a field the schema does not have.
 * Only that shape is stripped and retried. "unsupported", "invalid
 * parameter", and "requires reasoning" are value or policy refusals: a model
 * that will not disable reasoning must not have the field forgotten for
 * every later request to that URL. "cannot be represented" (OpenCode Go's
 * openai-responses wording, #4581's endpoint) is a schema rejection: the
 * field has no wire representation at all, so stripping it is correct.
 */
export function isUnknownReasoningParameter(text: string): boolean {
  const lower = text.toLowerCase();
  if (!lower.includes('reasoning')) return false;
  if (isMandatoryReasoningRejection(lower)) return false;
  // "unsupported parameter" is OpenAI's unknown-field wording. A bare
  // "unsupported" is not: "unsupported reasoning effort" is a value refusal.
  return /unknown (?:parameter|field|argument)|unrecognized (?:parameter|field|argument)|unexpected (?:parameter|field|argument)|unsupported parameter|extra fields?|additional propert|not permitted|cannot be represented/.test(lower);
}

/**
 * OpenRouter's 400 when the endpoint refuses `reasoning.enabled: false`:
 * "Reasoning is mandatory for this endpoint and cannot be disabled."
 * The request is resent once without the field (#5265). This is not an
 * unknown-field 400, which {@link isUnknownReasoningParameter} matches, and
 * it is not remembered against the URL: a router picks a different model
 * next time.
 */
export function isReasoningDisabledRejection(text: string): boolean {
  const lower = text.toLowerCase();
  return lower.includes('reasoning') && isMandatoryReasoningRejection(lower);
}

export function reasoningBudgetRetryMessage(label: string): string {
  return `${label} reply was empty because reasoning consumed the output budget; retrying with reasoning disabled`;
}

export function reasoningBudgetGiveUpMessage(label: string, finishReason: string | undefined): string {
  return `${label} reply was empty with finish_reason=${finishReason ?? 'unknown'} even though reasoning was disabled; reasoning consumed the output budget and the model ignored the flag or reasoning is mandatory, so this turn stores no observations`;
}

/** The batch already used its paid-send allowance, so the reasoning retry is not bought. */
export function reasoningBudgetSkippedMessage(label: string, spentPaidSends: number): string {
  return `${label} reply was empty because reasoning consumed the output budget; not retrying because this batch already made ${spentPaidSends} paid sends, so this turn stores no observations`;
}

/**
 * One more paid send for the reasoning-off retry, counted on the same budget
 * withRetry already charged for this batch. False when the allowance is spent:
 * the caller logs and keeps the empty reply instead of buying another request.
 * No budget (an init turn) still allows the single retry.
 */
export function claimReasoningBudgetRetry(budget: PaidSendBudget | undefined): boolean {
  if (budget && !budget.hasRemainingPaidSend()) return false;
  budget?.recordPaidSend();
  return true;
}

/**
 * The same per-attempt deadline withRetry arms. A reasoning retry that runs
 * outside that loop used to pass a signal nothing ever aborted.
 */
export function startReasoningRetryDeadline(
  external: AbortSignal | undefined,
  perAttemptTimeoutMs?: number,
): { signal: AbortSignal; finish(): void } {
  const controller = new AbortController();
  const timeoutMs = perAttemptTimeoutMs ?? resolveLlmTimeoutMs();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onExternal = () => controller.abort();
  if (external?.aborted) controller.abort();
  else external?.addEventListener('abort', onExternal, { once: true });
  return {
    signal: controller.signal,
    finish() {
      clearTimeout(timer);
      external?.removeEventListener('abort', onExternal);
    },
  };
}

export interface BilledChatUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  costUsd?: number;
}

function sumDefined(left: number | undefined, right: number | undefined): number | undefined {
  if (typeof left !== 'number' && typeof right !== 'number') return undefined;
  return (typeof left === 'number' ? left : 0) + (typeof right === 'number' ? right : 0);
}

/**
 * Context size is the retry's prompt (the conversation we kept). Billed output
 * and cost add both requests: the empty length reply was paid for too.
 * totalTokens follows that split when both sides exist, so it does not count
 * the first prompt a second time.
 */
export function combineBilledChatUsage(
  first: BilledChatUsage | undefined,
  retry: BilledChatUsage | undefined,
): BilledChatUsage {
  const promptTokens = typeof retry?.promptTokens === 'number' ? retry.promptTokens : first?.promptTokens;
  const completionTokens = sumDefined(first?.completionTokens, retry?.completionTokens);
  const totalTokens = typeof promptTokens === 'number' && typeof completionTokens === 'number'
    ? promptTokens + completionTokens
    : sumDefined(first?.totalTokens, retry?.totalTokens);
  return {
    promptTokens,
    completionTokens,
    totalTokens,
    costUsd: sumDefined(first?.costUsd, retry?.costUsd),
  };
}

export interface BilledGeminiUsage {
  promptTokenCount?: number;
  candidatesTokenCount?: number;
  thoughtsTokenCount?: number;
  totalTokenCount?: number;
}

/** Gemini's split of {@link combineBilledChatUsage}: last prompt, both answers and both thought counts. */
export function combineBilledGeminiUsage(
  first: BilledGeminiUsage | undefined,
  retry: BilledGeminiUsage | undefined,
): BilledGeminiUsage {
  const promptTokenCount = typeof retry?.promptTokenCount === 'number' ? retry.promptTokenCount : first?.promptTokenCount;
  const candidatesTokenCount = sumDefined(first?.candidatesTokenCount, retry?.candidatesTokenCount);
  const thoughtsTokenCount = sumDefined(first?.thoughtsTokenCount, retry?.thoughtsTokenCount);
  const hasOutput = typeof candidatesTokenCount === 'number' || typeof thoughtsTokenCount === 'number';
  const totalTokenCount = typeof promptTokenCount === 'number' && hasOutput
    ? promptTokenCount + (candidatesTokenCount ?? 0) + (thoughtsTokenCount ?? 0)
    : sumDefined(first?.totalTokenCount, retry?.totalTokenCount);
  return { promptTokenCount, candidatesTokenCount, thoughtsTokenCount, totalTokenCount };
}

/**
 * Tokens a server job should meter after a reasoning retry. Unlike the worker,
 * the server has one billed quantity and no context-size counter, so both
 * requests' totals are added (each prompt was sent and billed).
 */
export function billedTokensAcrossRetry(
  first: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number } | undefined,
  retry: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number } | undefined,
): number | undefined {
  const totalOf = (usage: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number } | undefined) => {
    if (typeof usage?.total_tokens === 'number') return usage.total_tokens;
    return sumDefined(usage?.prompt_tokens, usage?.completion_tokens);
  };
  return sumDefined(totalOf(first), totalOf(retry));
}
