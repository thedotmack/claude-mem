// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'bun:test';
import { SETTINGS_SCHEMA } from '../../src/shared/settings-schema.js';
import { FILE_ONLY_SETTING_KEYS } from '../../src/services/worker/http/routes/SettingsRoutes.js';
import { isClaudeMemObserverBaseUrl } from '../../src/ui/viewer/utils/observer-endpoint.js';
import {
  OPENAI_COMPAT_PRESET_OPTIONS,
  openAICompatPresetOption,
} from '../../src/ui/viewer/constants/openai-compat-presets.js';
import { OPENAI_COMPAT_PRESETS } from '../../src/shared/openai-compat-presets.js';

describe('openai-compatible settings surface', () => {
  it('lists Claude, Gemini and the observer before Codex and OpenAI-compatible', () => {
    const field = SETTINGS_SCHEMA.CLAUDE_MEM_PROVIDER;
    if (field.kind !== 'select') throw new Error('Expected a provider select');
    expect(field.options.map(option => option.value)).toEqual(['claude', 'gemini', 'openrouter', 'codex', 'openai-compatible']);
  });

  it('edits both model fields while endpoint, preset and key stay outside the viewer', () => {
    expect(SETTINGS_SCHEMA.CLAUDE_MEM_OPENAI_COMPAT_MODEL).toMatchObject({ kind: 'text', fileOnly: false });
    expect(SETTINGS_SCHEMA.CLAUDE_MEM_OPENAI_COMPAT_DEFAULT_MODEL).toMatchObject({ kind: 'text', fileOnly: false });
    for (const key of ['CLAUDE_MEM_OPENROUTER_BASE_URL', 'CLAUDE_MEM_OPENAI_COMPAT_BASE_URL', 'CLAUDE_MEM_OPENAI_COMPAT_PRESET'] as const) {
      expect(SETTINGS_SCHEMA[key]).toMatchObject({ kind: 'readonly', fileOnly: true });
      expect(FILE_ONLY_SETTING_KEYS.has(key)).toBe(true);
    }
    expect(SETTINGS_SCHEMA.CLAUDE_MEM_OPENAI_COMPAT_API_KEY).toMatchObject({ kind: 'secret', fileOnly: true });
  });

  it('offers exactly the worker\'s presets, in the same order', () => {
    expect(OPENAI_COMPAT_PRESET_OPTIONS.map(({ id, label, baseUrl, defaultModel }) => ({ id, label, baseUrl, defaultModel })))
      .toEqual(OPENAI_COMPAT_PRESETS.map(({ id, label, baseUrl, defaultModel }) => ({ id, label, baseUrl, defaultModel })));
  });

  it('reads an unknown or blank stored preset as custom, like the worker', () => {
    expect(openAICompatPresetOption('nvidia-nimm').id).toBe('custom');
    expect(openAICompatPresetOption('').id).toBe('custom');
    expect(openAICompatPresetOption(' NVIDIA-NIM ').id).toBe('nvidia-nim');
  });
});

describe('isClaudeMemObserverBaseUrl', () => {
  it('recognizes the observer gateway', () => {
    expect(isClaudeMemObserverBaseUrl('https://cmem.ai/api/inference/v1')).toBe(true);
    expect(isClaudeMemObserverBaseUrl(' https://CMEM.ai/api/inference/v1 ')).toBe(true);
  });

  it('does not label other endpoints as managed by the observer', () => {
    for (const value of [
      undefined, '', 'https://openrouter.ai/api/v1', 'https://api.deepseek.com',
      'http://localhost:1234/v1', 'https://cmem.ai.evil.example/v1', 'not a url',
    ]) {
      expect(isClaudeMemObserverBaseUrl(value)).toBe(false);
    }
  });
});
