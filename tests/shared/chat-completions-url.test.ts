// SPDX-License-Identifier: Apache-2.0

import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import {
  isHttpUrl,
  resetUnusableBaseUrlWarningsForTesting,
  resolveChatCompletionsUrl,
} from '../../src/shared/chat-completions-url.js';
import {
  DEFAULT_OPENROUTER_API_URL,
  resolveOpenRouterChatCompletionsUrl,
} from '../../src/shared/openrouter-base-url.js';
import { logger } from '../../src/utils/logger.js';

describe('resolveChatCompletionsUrl', () => {
  afterEach(() => {
    resetUnusableBaseUrlWarningsForTesting();
  });

  it('returns defaultUrl or empty string for blank input', () => {
    expect(resolveChatCompletionsUrl(undefined)).toBe('');
    expect(resolveChatCompletionsUrl(null)).toBe('');
    expect(resolveChatCompletionsUrl('')).toBe('');
    expect(resolveChatCompletionsUrl('   ')).toBe('');
    expect(resolveChatCompletionsUrl('', { defaultUrl: 'https://example.com/v1/chat/completions' })).toBe(
      'https://example.com/v1/chat/completions',
    );
    expect(resolveChatCompletionsUrl('   ', { defaultUrl: DEFAULT_OPENROUTER_API_URL })).toBe(
      DEFAULT_OPENROUTER_API_URL,
    );
  });

  it.each([
    ['https://api.deepseek.com', 'https://api.deepseek.com/chat/completions'],
    ['http://localhost:1234/v1', 'http://localhost:1234/v1/chat/completions'],
    ['http://localhost:1234/v1/', 'http://localhost:1234/v1/chat/completions'],
    ['http://localhost:1234/v1///', 'http://localhost:1234/v1/chat/completions'],
    ['https://api.deepseek.com/v1/chat/completions', 'https://api.deepseek.com/v1/chat/completions'],
    ['https://x.example.com/v1/chat/completions/', 'https://x.example.com/v1/chat/completions'],
    ['https://x.example.com/v1/Chat/Completions', 'https://x.example.com/v1/Chat/Completions'],
    ['https://api.example.com/v1?key=abc', 'https://api.example.com/v1/chat/completions?key=abc'],
    ['https://api.example.com/v1/?key=abc', 'https://api.example.com/v1/chat/completions?key=abc'],
    ['https://api.example.com/v1#frag', 'https://api.example.com/v1/chat/completions#frag'],
    ['https://API.EXAMPLE.com:443/v1', 'https://api.example.com/v1/chat/completions'],
  ])('normalizes %s to %s', (input, expected) => {
    expect(resolveChatCompletionsUrl(input)).toBe(expected);
  });

  // Inference requests carry API keys. Plain http to a public host would send
  // them across the internet in cleartext; private destinations stay usable.
  it('refuses plain http to a public host instead of resolving it for keyed requests', () => {
    expect(resolveChatCompletionsUrl('http://gateway.example.com/v1')).toBe('');
    expect(resolveChatCompletionsUrl('http://8.8.8.8/v1')).toBe('');
    expect(resolveChatCompletionsUrl('http://100.128.0.1/v1')).toBe('');
    expect(resolveChatCompletionsUrl('http://[2001:db8::1]:8080/v1')).toBe('');
    expect(resolveChatCompletionsUrl('https://gateway.example.com/v1')).toBe('https://gateway.example.com/v1/chat/completions');
  });

  // A private address range only counts as an IP literal. Public DNS names that
  // merely start like one resolve wherever their owner points them.
  it.each([
    'http://192.168.attacker.com/v1',
    'http://10.example.com/v1',
    'http://172.16.example.com/v1',
    'http://169.254.example.com/v1',
    'http://100.64.attacker.com/v1',
    'http://10.0.0.5.attacker.com/v1',
  ])('refuses plain http to a public name shaped like a private address: %s', (baseUrl) => {
    expect(resolveChatCompletionsUrl(baseUrl)).toBe('');
  });

  it.each([
    'http://[fc::1]:11434/v1',
    'http://[fd::1]:11434/v1',
    'http://[fc0::1]:11434/v1',
    'http://[fd1::1]:11434/v1',
    'http://[fe8::1]:11434/v1',
    'http://[feb::1]:11434/v1',
    'http://[fbff::1]:11434/v1',
    'http://[fec0::1]:11434/v1',
  ])('refuses plain http to non-private IPv6 addresses with short or out-of-range first hextets: %s', (baseUrl) => {
    expect(resolveChatCompletionsUrl(baseUrl)).toBe('');
  });

  it.each([
    'http://127.0.0.1:1234/v1',
    'http://localhost:11434/v1',
    'http://192.168.1.20:1234/v1',
    'http://10.0.0.5:8000/v1',
    'http://172.20.0.3:8000/v1',
    'http://100.101.102.103:11434/v1',
    'http://[fc00::1]:11434/v1',
    'http://[fd12:3456::1]:11434/v1',
    'http://[fdff::1]:11434/v1',
    'http://[fe80::1]:11434/v1',
    'http://[febf::1]:11434/v1',
    'http://ollama:11434/v1',
    'http://host.docker.internal:11434/v1',
    'http://gpu-box.local:1234/v1',
    'http://gpu-box.lan:1234/v1',
  ])('keeps plain http to a private destination: %s', (baseUrl) => {
    expect(resolveChatCompletionsUrl(baseUrl)).toBe(`${baseUrl}/chat/completions`);
  });

  it('says why a public plain-http URL was refused, without calling it a non-http URL', () => {
    const warnSpy = spyOn(logger, 'warn').mockImplementation(() => {});
    try {
      resolveChatCompletionsUrl('http://gateway.example.com/v1', { settingName: 'CLAUDE_MEM_OPENAI_COMPAT_BASE_URL' });
      expect(warnSpy).toHaveBeenCalledTimes(1);
      const message = String(warnSpy.mock.calls[0][1]);
      expect(message).toContain('CLAUDE_MEM_OPENAI_COMPAT_BASE_URL');
      expect(message).toContain('plain http to a public host (gateway.example.com)');
      expect(message).toContain('https');
      expect(message).not.toContain('is not an http(s) URL');
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('logs a warning naming options.settingName for malformed URLs, deduplicated per settingName', () => {
    const warnSpy = spyOn(logger, 'warn').mockImplementation(() => {});
    try {
      expect(resolveChatCompletionsUrl('ftp://example.com/v1', { settingName: 'CLAUDE_MEM_OPENAI_COMPAT_BASE_URL' })).toBe(
        'ftp://example.com/v1/chat/completions',
      );
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy.mock.calls[0][1]).toContain('CLAUDE_MEM_OPENAI_COMPAT_BASE_URL');
      expect(warnSpy.mock.calls[0][1]).not.toContain('CLAUDE_MEM_OPENROUTER_BASE_URL');

      // Same value + same settingName is deduplicated
      resolveChatCompletionsUrl('ftp://example.com/v1', { settingName: 'CLAUDE_MEM_OPENAI_COMPAT_BASE_URL' });
      expect(warnSpy).toHaveBeenCalledTimes(1);

      // Same value + different settingName warns independently
      resolveChatCompletionsUrl('ftp://example.com/v1', { settingName: 'CLAUDE_MEM_OTHER_BASE_URL' });
      expect(warnSpy).toHaveBeenCalledTimes(2);
      expect(warnSpy.mock.calls[1][1]).toContain('CLAUDE_MEM_OTHER_BASE_URL');

      // Different malformed value for first settingName warns again
      expect(resolveChatCompletionsUrl('not-a-url', { settingName: 'CLAUDE_MEM_OPENAI_COMPAT_BASE_URL' })).toBe(
        'not-a-url/chat/completions',
      );
      expect(warnSpy).toHaveBeenCalledTimes(3);
      expect(warnSpy.mock.calls[2][1]).toContain('CLAUDE_MEM_OPENAI_COMPAT_BASE_URL');
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('bounds the per-setting warning cache to 16 entries', () => {
    const warnSpy = spyOn(logger, 'warn').mockImplementation(() => {});
    try {
      for (let i = 0; i < 17; i++) {
        resolveChatCompletionsUrl('not-a-url', { settingName: `SETTING_${i}` });
      }
      expect(warnSpy).toHaveBeenCalledTimes(17);

      // SETTING_0 was evicted, so warning for SETTING_0 with the same value fires again
      resolveChatCompletionsUrl('not-a-url', { settingName: 'SETTING_0' });
      expect(warnSpy).toHaveBeenCalledTimes(18);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('validates HTTP(S) URLs with isHttpUrl', () => {
    expect(isHttpUrl('https://api.example.com')).toBe(true);
    expect(isHttpUrl('http://localhost:1234/v1')).toBe(true);
    expect(isHttpUrl('ftp://example.com/v1')).toBe(false);
    expect(isHttpUrl('not-a-url')).toBe(false);
  });
});

describe('openrouter-base-url re-exports', () => {
  afterEach(() => {
    resetUnusableBaseUrlWarningsForTesting();
  });

  it('preserves DEFAULT_OPENROUTER_API_URL and CLAUDE_MEM_OPENROUTER_BASE_URL warning', () => {
    expect(resolveOpenRouterChatCompletionsUrl('')).toBe(DEFAULT_OPENROUTER_API_URL);

    const warnSpy = spyOn(logger, 'warn').mockImplementation(() => {});
    try {
      expect(resolveOpenRouterChatCompletionsUrl('not-a-url')).toBe('not-a-url/chat/completions');
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy.mock.calls[0][1]).toBe(
        'CLAUDE_MEM_OPENROUTER_BASE_URL is not an http(s) URL; requests to it will fail until it is fixed',
      );
    } finally {
      warnSpy.mockRestore();
    }
  });
});
