// SPDX-License-Identifier: Apache-2.0

/**
 * The effective OpenRouter slot base URL.
 *
 * Kept apart from `openrouter-base-url.ts` on purpose: this module imports
 * `cmem-gateway.ts`, which imports `SettingsDefaultsManager.ts`, which imports
 * `openrouter-base-url.ts`. Co-locating the resolver with the URL builder
 * would close that loop; the request builder and this settings resolver share
 * no code beyond the concept of a base URL.
 */

import { isCmemGatewayUrl } from './cmem-gateway.js';
import { hasAliasedEnvOverride } from './settings-aliases.js';

/** A trimmed string, or '' for a non-string (a hand-edited settings value). */
function trimmedBaseUrl(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * The base URL `resolveOpenRouterConfig` will actually call.
 *
 * Three sources, in order:
 *   1. a persisted cmem.ai base URL stays locked unless
 *      CLAUDE_MEM_OPENROUTER_BASE_URL (canonical or legacy) is set in the
 *      environment, so a key-only override never sends a personal key to the
 *      gateway;
 *   2. the configured slot base URL (canonical or legacy, already aliased by
 *      SettingsDefaultsManager);
 *   3. the documented bare `OPENROUTER_BASE_URL` fallback.
 *
 * Non-string values count as unset, exactly as `resolveOpenRouterConfig`
 * treats them, so a malformed settings file makes `doctor` and the health
 * endpoint blank rather than throw.
 */
export function resolveEffectiveOpenRouterBaseUrl(
  persistedBaseUrl: unknown,
  configuredBaseUrl: unknown,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const persisted = trimmedBaseUrl(persistedBaseUrl);
  if (isCmemGatewayUrl(persisted) && !hasAliasedEnvOverride('CLAUDE_MEM_OPENROUTER_BASE_URL', env)) {
    return persisted;
  }
  return trimmedBaseUrl(configuredBaseUrl) || trimmedBaseUrl(env.OPENROUTER_BASE_URL) || '';
}
