// SPDX-License-Identifier: Apache-2.0

/**
 * The health endpoint's authMethod. It used to describe the Claude credential
 * for every provider except Codex, so an OpenRouter or Gemini install was
 * reported as "Claude Code OAuth token".
 */

import { isCmemGatewayUrl } from '../../shared/cmem-gateway.js';
import { getAuthMethodDescription } from '../../shared/EnvManager.js';
import { resolveEffectiveOpenRouterBaseUrl } from '../../shared/openrouter-effective-base-url.js';
import { configuredEndpointClass } from '../../shared/openrouter-endpoint-class.js';
import { resolveOpenAICompatPreset } from '../../shared/openai-compat-presets.js';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import { SettingsDefaultsManager, type SettingsDefaults } from '../../shared/SettingsDefaultsManager.js';

/**
 * The base URL resolveOpenRouterConfig will actually call. A hand-built
 * (partial) settings object may carry only the previous spelling, so read the
 * canonical value first and fall back to the legacy one; the shared resolver
 * owns the persisted-cmem lock and the bare OPENROUTER_BASE_URL fallback.
 */
function resolvedOpenRouterBaseUrl(settings: SettingsDefaults, persistedBaseUrl: string): string {
  // Canonical first; the legacy spelling keeps hand-built (partial) settings
  // objects readable while the aliases are retired.
  const configured = String(settings.CLAUDE_MEM_OPENROUTER_SLOT_BASE_URL ?? '').trim()
    || String(settings.CLAUDE_MEM_OPENROUTER_BASE_URL ?? '').trim();
  return resolveEffectiveOpenRouterBaseUrl(persistedBaseUrl, configured);
}

export function describeObserverAuthMethod(provider: string, settings?: SettingsDefaults): string {
  const resolved = settings ?? SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
  // A caller that passes settings already chose the values to name. Reading the
  // on-disk file here would let a persisted cmem tuple override that, and the
  // unit tests would depend on whatever settings.json this machine has.
  const persistedBaseUrl = settings
    ? ''
    : String(SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH, false).CLAUDE_MEM_OPENROUTER_SLOT_BASE_URL ?? '');
  switch (provider) {
    case 'codex':
      return 'Codex CLI subscription';
    case 'gemini':
      return 'Gemini API key';
    case 'openrouter': {
      const baseUrl = resolvedOpenRouterBaseUrl(resolved, persistedBaseUrl);
      if (isCmemGatewayUrl(baseUrl)) return 'cmem.ai gateway';
      return configuredEndpointClass(baseUrl) === 'openrouter'
        ? 'OpenRouter API key'
        : 'OpenRouter-compatible endpoint API key';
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
