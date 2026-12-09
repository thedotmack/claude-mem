// SPDX-License-Identifier: Apache-2.0

/**
 * Provider-specific request fields merged into `/chat/completions` requests,
 * such as `{"reasoning":{"enabled":false}}` or `{"chat_template_kwargs":{"enable_thinking":false}}`
 * for a reasoning model that otherwise spends the output budget thinking and
 * answers with nothing (#2995).
 *
 * Shared by the worker providers, the api agent, and the server runtime, so
 * they all apply the same rules:
 *  - it is a JSON object, or it is ignored with a warning — it is read during
 *    status polling, so a typo must never throw;
 *  - it never replaces the fields that carry the conversation, the model
 *    routing, streaming or the output cap (PROTECTED_EXTRA_BODY_KEYS);
 *  - it is never sent to the cmem gateway, which sets its own request policy
 *    on traffic it pays for.
 */

import { isCmemGatewayUrl } from './cmem-gateway.js';

/**
 * Fields the extra body can never set. `max_tokens` is the observer output cap
 * (CLAUDE_MEM_OBSERVER_MAX_OUTPUT_TOKENS) that the #4003 retry reads back as
 * `max_completion_tokens`; `stream` / `stream_options` decide how the reply is
 * read and whether it carries usage.
 */
export const PROTECTED_EXTRA_BODY_KEYS: readonly string[] = [
  'model',
  'models',
  'messages',
  'stream',
  'stream_options',
  'max_tokens',
  'max_completion_tokens',
];

export const REASONING_EXTRA_BODY_KEYS = ['reasoning', 'reasoning_effort'] as const;

/** Output controls owned by plain-text / compatibility retries, which the extra body never overrides. */
const PLAIN_TEXT_KEYS = ['reasoning', 'reasoning_effort', 'response_format'] as const;

export function hasReasoningExtraBodyKeys(extraBody: Record<string, unknown> | undefined): boolean {
  if (!extraBody) return false;
  return REASONING_EXTRA_BODY_KEYS.some(key => key in extraBody);
}

/**
 * Strip `reasoning` and `reasoning_effort` from an extra-body object while
 * preserving all other fields, returning `undefined` when nothing remains.
 */
export function withoutReasoningExtraBody(
  extraBody: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!extraBody) return undefined;
  if (!hasReasoningExtraBodyKeys(extraBody)) {
    return Object.keys(extraBody).length > 0 ? extraBody : undefined;
  }
  const filtered = Object.fromEntries(
    Object.entries(extraBody).filter(([key]) => !(REASONING_EXTRA_BODY_KEYS as readonly string[]).includes(key)),
  );
  return Object.keys(filtered).length > 0 ? filtered : undefined;
}

/**
 * Strip `temperature` from an extra-body object while preserving all other
 * fields, returning `undefined` when nothing remains.
 */
export function withoutTemperatureExtraBody(
  extraBody: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!extraBody) return undefined;
  if (!('temperature' in extraBody)) {
    return Object.keys(extraBody).length > 0 ? extraBody : undefined;
  }
  const filtered = Object.fromEntries(
    Object.entries(extraBody).filter(([key]) => key !== 'temperature'),
  );
  return Object.keys(filtered).length > 0 ? filtered : undefined;
}

export interface ParsedExtraBody {
  /** The usable fields, protected keys removed; undefined when unset or invalid. */
  extraBody?: Record<string, unknown>;
  /** Why the setting was ignored or trimmed, for a one-time warning. */
  warning?: string;
}

/**
 * Parse the setting: an object written straight into settings.json, or a
 * string holding one (an environment variable is always a string). Never
 * throws. `setting` is the name a warning gives the value.
 */
export function parseChatCompletionsExtraBody(raw: unknown, setting: string = 'extra body'): ParsedExtraBody {
  let parsed: unknown = raw;
  if (raw === undefined || raw === null) return {};
  if (typeof raw === 'string') {
    const text = raw.trim();
    if (!text) return {};
    try {
      parsed = JSON.parse(text);
    } catch {
      return { warning: `${setting} is not valid JSON; ignoring it` };
    }
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { warning: `${setting} must be a JSON object; ignoring it` };
  }
  const entries = Object.entries(parsed as Record<string, unknown>);
  const dropped = entries.map(([key]) => key).filter(key => PROTECTED_EXTRA_BODY_KEYS.includes(key));
  const extraBody = Object.fromEntries(entries.filter(([key]) => !PROTECTED_EXTRA_BODY_KEYS.includes(key)));
  return {
    ...(Object.keys(extraBody).length > 0 ? { extraBody } : {}),
    ...(dropped.length > 0
      ? { warning: `${setting} cannot set ${dropped.join(', ')}; ignoring ${dropped.length === 1 ? 'that field' : 'those fields'}` }
      : {}),
  };
}

/**
 * The request body with the extra fields merged over it: they may override
 * ordinary fields such as `temperature` or add vendor ones, but never a
 * protected field, never a wrap-up's output controls, and never on the way to
 * the cmem gateway.
 */
export function withChatCompletionsExtraBody(
  body: Record<string, unknown>,
  extraBody: Record<string, unknown> | undefined,
  apiUrl: string,
  plainText: boolean = false,
): Record<string, unknown> {
  if (!extraBody || isCmemGatewayUrl(apiUrl)) return body;
  const merged = { ...body };
  for (const [key, value] of Object.entries(extraBody)) {
    if (PROTECTED_EXTRA_BODY_KEYS.includes(key)) continue;
    if (plainText && (PLAIN_TEXT_KEYS as readonly string[]).includes(key)) continue;
    merged[key] = value;
  }
  return merged;
}
