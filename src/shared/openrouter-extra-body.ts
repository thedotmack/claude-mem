// SPDX-License-Identifier: Apache-2.0

/**
 * CLAUDE_MEM_OPENROUTER_EXTRA_BODY: backwards-compatible re-exports around
 * `chat-completions-extra-body.ts`.
 */

import {
  PROTECTED_EXTRA_BODY_KEYS,
  parseChatCompletionsExtraBody,
  withChatCompletionsExtraBody,
  type ParsedExtraBody,
} from './chat-completions-extra-body.js';

export { PROTECTED_EXTRA_BODY_KEYS, type ParsedExtraBody };

export function parseOpenRouterExtraBody(
  raw: unknown,
  setting: string = 'CLAUDE_MEM_OPENROUTER_EXTRA_BODY',
): ParsedExtraBody {
  return parseChatCompletionsExtraBody(raw, setting);
}

export const withOpenRouterExtraBody = withChatCompletionsExtraBody;
