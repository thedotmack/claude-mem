// SPDX-License-Identifier: Apache-2.0

import { describe, expect, test } from 'bun:test';
import { MAX_POOL_KEYS } from '../../src/shared/api-key-pool.js';
import {
  MAX_NAMED_PROFILES,
  MAX_PROFILE_NAME_LENGTH,
  parseOpenAICompatProfiles,
  resolveOpenAICompatEffectiveEndpoint,
  safeProfileNameForLog,
  selectProfileKeys,
} from '../../src/shared/openai-compat-profiles.js';

describe('parseOpenAICompatProfiles', () => {
  test('returns empty map with no warning for empty or absent values', () => {
    expect(parseOpenAICompatProfiles('').profiles.size).toBe(0);
    expect(parseOpenAICompatProfiles('').warning).toBeUndefined();
    expect(parseOpenAICompatProfiles('   ').profiles.size).toBe(0);
    expect(parseOpenAICompatProfiles('   ').warning).toBeUndefined();
    expect(parseOpenAICompatProfiles(undefined).profiles.size).toBe(0);
    expect(parseOpenAICompatProfiles(null).profiles.size).toBe(0);
  });

  test('parses valid multi-profile JSON with baseUrl, preset, model, keyIndexes, and extraBody', () => {
    const raw = JSON.stringify({
      omniroute: {
        baseUrl: 'http://127.0.0.1:20128/v1',
        model: 'deepseek-chat',
        keyIndexes: [0, 0],
        extraBody: { chat_template_kwargs: { enable_thinking: false } },
      },
      'opencode-go': {
        preset: 'opencode-go',
        model: 'kimi-k3',
        keyIndexes: [1],
      },
    });

    const result = parseOpenAICompatProfiles(raw);
    expect(result.warning).toBeUndefined();
    expect(result.profiles.size).toBe(2);

    const omniroute = result.profiles.get('omniroute');
    expect(omniroute).toEqual({
      name: 'omniroute',
      baseUrl: 'http://127.0.0.1:20128/v1',
      model: 'deepseek-chat',
      keyIndexes: [0],
      extraBody: { chat_template_kwargs: { enable_thinking: false } },
    });

    const opencodeGo = result.profiles.get('opencode-go');
    expect(opencodeGo).toEqual({
      name: 'opencode-go',
      preset: 'opencode-go',
      model: 'kimi-k3',
      keyIndexes: [1],
    });
  });

  test('drops embedded credential fields (apiKey, api_key, token) with a redacted warning', () => {
    const secretA = 'sk-never-log-alpha-12345';
    const secretB = 'tok-never-log-beta-67890';
    const secretC = 'key-never-log-gamma-99999';
    const raw = JSON.stringify({
      alpha: {
        baseUrl: 'https://alpha.example.com/v1',
        model: 'model-a',
        apiKey: secretA,
        keyIndexes: [0],
      },
      beta: {
        baseUrl: 'https://beta.example.com/v1',
        token: secretB,
      },
      gamma: {
        baseUrl: 'https://gamma.example.com/v1',
        api_key: secretC,
      },
    });

    const result = parseOpenAICompatProfiles(raw);
    expect(result.profiles.size).toBe(3);
    expect(result.warning).toBeDefined();
    expect(result.warning).toContain('alpha');
    expect(result.warning).toContain('beta');
    expect(result.warning).toContain('gamma');
    expect(result.warning).not.toContain(secretA);
    expect(result.warning).not.toContain(secretB);
    expect(result.warning).not.toContain(secretC);
    expect(result.warning).not.toContain('apiKey');
    expect(result.warning).not.toContain('api_key');
    expect(result.warning).not.toContain('token');

    // Dropped fields must not survive on the parsed object
    expect('apiKey' in (result.profiles.get('alpha') as unknown as Record<string, unknown>)).toBe(false);
    expect('token' in (result.profiles.get('beta') as unknown as Record<string, unknown>)).toBe(false);
    expect('api_key' in (result.profiles.get('gamma') as unknown as Record<string, unknown>)).toBe(false);
  });

  test('rejects profile names with spaces, control chars, blank, or exceeding MAX_PROFILE_NAME_LENGTH', () => {
    const tooLong = 'a'.repeat(MAX_PROFILE_NAME_LENGTH + 1);
    const raw = JSON.stringify({
      '': { baseUrl: 'https://blank.example.com/v1' },
      'bad name': { baseUrl: 'https://space.example.com/v1' },
      'bad\nname': { baseUrl: 'https://ctrl.example.com/v1' },
      ' padded ': { baseUrl: 'https://padded.example.com/v1' },
      [tooLong]: { baseUrl: 'https://long.example.com/v1' },
      'valid-profile_1': { baseUrl: 'https://ok.example.com/v1' },
    });

    const result = parseOpenAICompatProfiles(raw);
    expect(result.profiles.size).toBe(1);
    expect(result.profiles.has('valid-profile_1')).toBe(true);
    expect(result.warning).toBeDefined();
    expect(result.warning).not.toContain(tooLong);
  });

  test('caps profiles at MAX_NAMED_PROFILES with an aggregated warning', () => {
    const input: Record<string, { baseUrl: string }> = {};
    for (let i = 0; i < MAX_NAMED_PROFILES + 5; i++) {
      input[`p${i}`] = { baseUrl: `https://p${i}.example.com/v1` };
    }

    const result = parseOpenAICompatProfiles(JSON.stringify(input));
    expect(result.profiles.size).toBe(MAX_NAMED_PROFILES);
    expect(result.warning).toBeDefined();
    expect(result.warning).toContain(String(MAX_NAMED_PROFILES));
    expect(result.warning).toContain(`p${MAX_NAMED_PROFILES}`);
  });

  test('rejects invalid keyIndexes (negative, float, >= MAX_POOL_KEYS, empty)', () => {
    const raw = JSON.stringify({
      neg: { baseUrl: 'https://neg.example.com/v1', keyIndexes: [-1] },
      flt: { baseUrl: 'https://flt.example.com/v1', keyIndexes: [1.5] },
      oob: { baseUrl: 'https://oob.example.com/v1', keyIndexes: [MAX_POOL_KEYS] },
      empty: { baseUrl: 'https://empty.example.com/v1', keyIndexes: [] },
      good: { baseUrl: 'https://good.example.com/v1', keyIndexes: [0, MAX_POOL_KEYS - 1] },
    });

    const result = parseOpenAICompatProfiles(raw);
    expect(result.profiles.size).toBe(1);
    expect(result.profiles.get('good')?.keyIndexes).toEqual([0, MAX_POOL_KEYS - 1]);
    expect(result.warning).toBeDefined();
    expect(result.warning).toContain('neg');
    expect(result.warning).toContain('flt');
    expect(result.warning).toContain('oob');
    expect(result.warning).toContain('empty');
  });

  test('rejects malformed JSON, non-string values, userinfo URLs, and profiles without destination', () => {
    expect(parseOpenAICompatProfiles('{not-json').warning).toContain('valid JSON');
    expect(parseOpenAICompatProfiles('[]').warning).toContain('JSON object');
    expect(parseOpenAICompatProfiles({ a: { baseUrl: 'https://a.example.com/v1' } }).warning).toContain('JSON string');

    const raw = JSON.stringify({
      withAuth: { baseUrl: 'https://user:secretpass@host.example.com/v1' },
      noDest: { model: 'orphan-model' },
      customNoUrl: { preset: 'custom', model: 'orphan-model' },
      badPreset: { preset: 'not-a-real-preset' },
    });
    const result = parseOpenAICompatProfiles(raw);
    expect(result.profiles.size).toBe(0);
    expect(result.warning).toBeDefined();
    expect(result.warning).not.toContain('secretpass');
  });

  test('treats empty optional fields as absent and keeps a valid destination', () => {
    const raw = JSON.stringify({
      emptyBaseUrlWithPreset: { baseUrl: '', preset: 'deepseek' },
      emptyModel: { baseUrl: 'https://model.example.com/v1', model: '' },
      emptyPreset: { baseUrl: 'https://preset.example.com/v1', preset: '' },
      nullExtraBody: { baseUrl: 'https://extra.example.com/v1', extraBody: null },
      unknownPresetWithBaseUrl: { baseUrl: 'https://kept.example.com/v1', preset: 'not-a-real-preset' },
      emptyBaseUrlOnly: { baseUrl: '' },
    });

    const result = parseOpenAICompatProfiles(raw);
    expect(result.profiles.get('emptyBaseUrlWithPreset')?.preset).toBe('deepseek');
    expect(result.profiles.get('emptyModel')?.model).toBeUndefined();
    expect(result.profiles.get('emptyPreset')?.baseUrl).toBe('https://preset.example.com/v1');
    expect(result.profiles.get('nullExtraBody')?.baseUrl).toBe('https://extra.example.com/v1');
    expect(result.profiles.get('unknownPresetWithBaseUrl')?.baseUrl).toBe('https://kept.example.com/v1');
    expect(result.profiles.has('emptyBaseUrlOnly')).toBe(false);
    expect(result.warning).toContain('unknownPresetWithBaseUrl');
  });

  test('formats a profile name for logs without control characters', () => {
    expect(safeProfileNameForLog('')).toBe('(blank profile name)');
    expect(safeProfileNameForLog('bad\nname')).toBe('"bad\\nname"');
  });
});

describe('resolveOpenAICompatEffectiveEndpoint', () => {
  test('returns legacy flat settings unchanged when PRIMARY_PROFILE is unset', () => {
    const resolved = resolveOpenAICompatEffectiveEndpoint({
      CLAUDE_MEM_OPENAI_COMPAT_PRESET: 'deepseek',
      CLAUDE_MEM_OPENAI_COMPAT_BASE_URL: 'https://custom.example.com/v1',
      CLAUDE_MEM_OPENAI_COMPAT_MODEL: 'my-model',
    });
    expect(resolved.fromProfile).toBe(false);
    expect(resolved.profileName).toBeUndefined();
    expect(resolved.preset.id).toBe('deepseek');
    expect(resolved.baseUrl).toBe('https://custom.example.com/v1');
    expect(resolved.hasExplicitBaseUrl).toBe(true);
    expect(resolved.model).toBe('my-model');
    expect(resolved.warning).toBeUndefined();
  });

  test('resolves named primary profile over flat settings', () => {
    const resolved = resolveOpenAICompatEffectiveEndpoint({
      CLAUDE_MEM_OPENAI_COMPAT_PROFILES: JSON.stringify({
        primary: {
          preset: 'opencode-go',
          model: 'kimi-k3',
          keyIndexes: [1],
        },
      }),
      CLAUDE_MEM_OPENAI_COMPAT_PRIMARY_PROFILE: 'primary',
      CLAUDE_MEM_OPENAI_COMPAT_BASE_URL: 'https://flat.example.com/v1',
      CLAUDE_MEM_OPENAI_COMPAT_MODEL: 'flat-model',
    });
    expect(resolved.fromProfile).toBe(true);
    expect(resolved.profileName).toBe('primary');
    expect(resolved.preset.id).toBe('opencode-go');
    expect(resolved.baseUrl).toBe('https://opencode.ai/inference/go/openai/v1');
    expect(resolved.hasExplicitBaseUrl).toBe(false);
    expect(resolved.model).toBe('kimi-k3');
    expect(resolved.keyIndexes).toEqual([1]);
    expect(resolved.warning).toBeUndefined();
  });

  test('warns and falls back cleanly to flat settings when PRIMARY_PROFILE is unknown', () => {
    const resolved = resolveOpenAICompatEffectiveEndpoint({
      CLAUDE_MEM_OPENAI_COMPAT_PROFILES: JSON.stringify({
        known: { baseUrl: 'https://known.example.com/v1', model: 'm1' },
      }),
      CLAUDE_MEM_OPENAI_COMPAT_PRIMARY_PROFILE: 'missing',
      CLAUDE_MEM_OPENAI_COMPAT_BASE_URL: 'https://flat.example.com/v1',
      CLAUDE_MEM_OPENAI_COMPAT_MODEL: 'flat-model',
    });
    expect(resolved.fromProfile).toBe(false);
    expect(resolved.unknownProfileName).toBe('missing');
    expect(resolved.baseUrl).toBe('https://flat.example.com/v1');
    expect(resolved.model).toBe('flat-model');
    expect(resolved.warning).toContain('missing');
  });
});

describe('selectProfileKeys', () => {
  test('gives exactly the named positions, and reports a list that names none of the pool', () => {
    expect(selectProfileKeys(['k0', 'k1', 'k2'], [2, 0])).toEqual({ keys: ['k2', 'k0'] });
    expect(selectProfileKeys(['k0'], [3])).toEqual({ keys: [], problem: 'out-of-pool' });
    expect(selectProfileKeys([], [0])).toEqual({ keys: [] });
  });

  test('without keyIndexes, gives the pool only while it holds at most one key', () => {
    expect(selectProfileKeys([], undefined)).toEqual({ keys: [] });
    expect(selectProfileKeys(['k0'], undefined)).toEqual({ keys: ['k0'] });
    expect(selectProfileKeys(['k0', 'k1'], undefined)).toEqual({ keys: [], problem: 'omitted-with-multi-key-pool' });
  });
});
