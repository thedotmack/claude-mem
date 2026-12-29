// SPDX-License-Identifier: Apache-2.0

/**
 * The health endpoint's authMethod. It used to describe the Claude credential
 * for every provider except Codex, so an OpenRouter or Gemini install was
 * reported as "Claude Code OAuth token".
 */

import { getAuthMethodDescription } from '../../shared/EnvManager.js';
import { resolveOpenAICompatPreset } from '../../shared/openai-compat-presets.js';
import {
  configuredOpenRouterEndpointClass,
  resolveEffectiveOpenRouterBaseUrl,
  type OpenRouterEndpointClass,
} from '../../shared/openrouter-endpoint.js';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import { SettingsDefaultsManager, type SettingsDefaults } from '../../shared/SettingsDefaultsManager.js';

const OPENROUTER_AUTH_METHOD_LABELS: Record<OpenRouterEndpointClass, string> = {
  openrouter: 'OpenRouter API key',
  cmem: 'cmem.ai gateway',
  custom: 'Custom OpenRouter-compatible API key',
};

export function describeObserverAuthMethod(provider: string, settings?: SettingsDefaults): string {
  const resolved = settings ?? SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
  // A caller that passes settings already chose the values to name. Reading the
  // on-disk file here would let a persisted cmem tuple override that, and the
  // unit tests would depend on whatever settings.json this machine has.
  const persistedBaseUrl = settings
    ? ''
    : SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH, false).CLAUDE_MEM_OPENROUTER_BASE_URL;
  switch (provider) {
    case 'codex':
      return 'Codex CLI subscription';
    case 'agy-cli':
      return 'Antigravity CLI login';
    case 'gemini':
      return 'Gemini API key';
    case 'openrouter': {
      const effectiveBaseUrl = resolveEffectiveOpenRouterBaseUrl(
        persistedBaseUrl,
        resolved.CLAUDE_MEM_OPENROUTER_BASE_URL,
      );
      return OPENROUTER_AUTH_METHOD_LABELS[configuredOpenRouterEndpointClass(effectiveBaseUrl)];
    }
    case 'openai-compatible': {
      const preset = resolveOpenAICompatPreset(resolved.CLAUDE_MEM_OPENAI_COMPAT_PRESET);
      return preset.id === 'custom'
        ? 'OpenAI-compatible API key'
        : `${preset.label} API key`;
    }
    default:
      return getAuthMethodDescription();
  }
}
