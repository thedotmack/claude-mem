// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'bun:test';
import {
  PROTECTED_EXTRA_BODY_KEYS,
  REASONING_EXTRA_BODY_KEYS,
  hasReasoningExtraBodyKeys,
  parseChatCompletionsExtraBody,
  withChatCompletionsExtraBody,
  withoutReasoningExtraBody,
} from '../../src/shared/chat-completions-extra-body.js';
import {
  PROTECTED_EXTRA_BODY_KEYS as OPENROUTER_PROTECTED_KEYS,
  parseOpenRouterExtraBody,
  withOpenRouterExtraBody,
} from '../../src/shared/openrouter-extra-body.js';

const GATEWAY_URL = 'https://cmem.ai/api/inference/v1/chat/completions';
const CUSTOM_URL = 'https://api.deepseek.com/v1/chat/completions';

describe('parseChatCompletionsExtraBody', () => {
  it('parses a valid JSON string and an object', () => {
    expect(parseChatCompletionsExtraBody('{"chat_template_kwargs":{"thinking":false},"top_p":0.9}')).toEqual({
      extraBody: { chat_template_kwargs: { thinking: false }, top_p: 0.9 },
    });
    expect(parseChatCompletionsExtraBody({ top_p: 0.5 })).toEqual({
      extraBody: { top_p: 0.5 },
    });
  });

  it('warns on malformed JSON, arrays, and primitives without throwing', () => {
    expect(parseChatCompletionsExtraBody('{bad', 'MY_EXTRA_BODY')).toEqual({
      warning: 'MY_EXTRA_BODY is not valid JSON; ignoring it',
    });
    expect(parseChatCompletionsExtraBody([1, 2], 'MY_EXTRA_BODY')).toEqual({
      warning: 'MY_EXTRA_BODY must be a JSON object; ignoring it',
    });
    expect(parseChatCompletionsExtraBody(42, 'MY_EXTRA_BODY')).toEqual({
      warning: 'MY_EXTRA_BODY must be a JSON object; ignoring it',
    });
    expect(parseChatCompletionsExtraBody('true', 'MY_EXTRA_BODY')).toEqual({
      warning: 'MY_EXTRA_BODY must be a JSON object; ignoring it',
    });
  });

  it('drops all protected keys and names them in warning', () => {
    const parsed = parseChatCompletionsExtraBody(
      {
        model: 'x',
        models: ['y'],
        messages: [],
        stream: false,
        stream_options: { include_usage: false },
        max_tokens: 1,
        max_completion_tokens: 1,
        top_p: 0.7,
      },
      'CLAUDE_MEM_OPENAI_COMPAT_EXTRA_BODY',
    );
    expect(parsed.extraBody).toEqual({ top_p: 0.7 });
    for (const key of PROTECTED_EXTRA_BODY_KEYS) {
      expect(parsed.warning).toContain(key);
    }
    expect(parsed.warning).toContain('CLAUDE_MEM_OPENAI_COMPAT_EXTRA_BODY');
  });
});

describe('withoutReasoningExtraBody & hasReasoningExtraBodyKeys', () => {
  it('exposes REASONING_EXTRA_BODY_KEYS', () => {
    expect(REASONING_EXTRA_BODY_KEYS).toEqual(['reasoning', 'reasoning_effort']);
  });

  it('detects reasoning keys', () => {
    expect(hasReasoningExtraBodyKeys(undefined)).toBe(false);
    expect(hasReasoningExtraBodyKeys({ top_p: 0.5 })).toBe(false);
    expect(hasReasoningExtraBodyKeys({ reasoning: { enabled: false } })).toBe(true);
    expect(hasReasoningExtraBodyKeys({ reasoning_effort: 'low' })).toBe(true);
  });

  it('removes both reasoning and reasoning_effort while preserving other keys', () => {
    expect(
      withoutReasoningExtraBody({
        reasoning: { enabled: false },
        reasoning_effort: 'low',
        chat_template_kwargs: { enable_thinking: false },
        top_p: 0.8,
      }),
    ).toEqual({
      chat_template_kwargs: { enable_thinking: false },
      top_p: 0.8,
    });
  });

  it('returns undefined when nothing remains', () => {
    expect(withoutReasoningExtraBody(undefined)).toBeUndefined();
    expect(withoutReasoningExtraBody({})).toBeUndefined();
    expect(withoutReasoningExtraBody({ reasoning: { enabled: false } })).toBeUndefined();
    expect(withoutReasoningExtraBody({ reasoning: { enabled: false }, reasoning_effort: 'low' })).toBeUndefined();
  });
});

describe('withChatCompletionsExtraBody', () => {
  const baseBody = { model: 'm', messages: [{ role: 'user', content: 'hi' }], stream: true, max_tokens: 100 };

  it('merges vendor fields such as chat_template_kwargs', () => {
    const result = withChatCompletionsExtraBody(
      baseBody,
      { chat_template_kwargs: { enable_thinking: false }, top_p: 0.9 },
      CUSTOM_URL,
    );
    expect(result.chat_template_kwargs).toEqual({ enable_thinking: false });
    expect(result.top_p).toBe(0.9);
  });

  it('strips reasoning, reasoning_effort, and response_format when plainText=true', () => {
    const result = withChatCompletionsExtraBody(
      baseBody,
      {
        reasoning: { enabled: false },
        reasoning_effort: 'high',
        response_format: { type: 'json_object' },
        chat_template_kwargs: { enable_thinking: false },
      },
      CUSTOM_URL,
      true,
    );
    expect(result.reasoning).toBeUndefined();
    expect(result.reasoning_effort).toBeUndefined();
    expect(result.response_format).toBeUndefined();
    expect(result.chat_template_kwargs).toEqual({ enable_thinking: false });
  });

  it('drops all extra fields on cmem.ai URLs', () => {
    const result = withChatCompletionsExtraBody(
      baseBody,
      { chat_template_kwargs: { enable_thinking: false }, top_p: 0.9 },
      GATEWAY_URL,
    );
    expect(result).toEqual(baseBody);
  });
});

describe('openrouter-extra-body re-exports', () => {
  it('behaves identically to the neutral helpers', () => {
    expect(OPENROUTER_PROTECTED_KEYS).toEqual(PROTECTED_EXTRA_BODY_KEYS);
    expect(parseOpenRouterExtraBody('{bad')).toEqual({
      warning: 'CLAUDE_MEM_OPENROUTER_EXTRA_BODY is not valid JSON; ignoring it',
    });
    const baseBody = { model: 'm', messages: [] };
    expect(withOpenRouterExtraBody(baseBody, { top_p: 0.5 }, CUSTOM_URL)).toEqual(
      withChatCompletionsExtraBody(baseBody, { top_p: 0.5 }, CUSTOM_URL),
    );
  });
});
