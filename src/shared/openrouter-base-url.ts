// SPDX-License-Identifier: Apache-2.0

/**
 * Shared base-URL resolution for the OpenAI-compatible OpenRouter provider.
 *
 * Delegates URL normalization to `chat-completions-url.ts` while preserving
 * OpenRouter's default endpoint, setting name, and host check.
 */

import { isHttpUrl, resolveChatCompletionsUrl } from './chat-completions-url.js';

export const DEFAULT_OPENROUTER_API_URL = 'https://openrouter.ai/api/v1/chat/completions';

export { isHttpUrl };

export function resolveOpenRouterChatCompletionsUrl(baseUrl: string | undefined | null): string {
  return resolveChatCompletionsUrl(baseUrl, {
    defaultUrl: DEFAULT_OPENROUTER_API_URL,
    settingName: 'CLAUDE_MEM_OPENROUTER_BASE_URL',
  });
}

/**
 * True only when the URL hostname is exactly `openrouter.ai`.
 *
 * Path text and lookalike hosts must not inherit OpenRouter-only behavior —
 * the `models`/`usage` body fields (strict OpenAI-compatible gateways 400 on
 * those) or the retired-default settings migration. Malformed URLs fail closed
 * (treat as non-OpenRouter). Shared by the worker request body,
 * `session.endpointClass` and SettingsDefaultsManager so the sites cannot drift.
 */
export function isOpenRouterApiUrl(apiUrl: string): boolean {
  try {
    return new URL(apiUrl).hostname.toLowerCase() === 'openrouter.ai';
  } catch {
    return false;
  }
}
