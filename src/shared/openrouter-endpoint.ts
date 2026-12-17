// SPDX-License-Identifier: Apache-2.0

/**
 * Cycle-free OpenRouter endpoint resolution and classification.
 *
 * Imports strictly from `./cmem-gateway.js` and `./openrouter-base-url.js` so
 * SettingsDefaultsManager, providers, and UI/observability surfaces can share
 * a single source of truth without introducing circular dependencies.
 */

import { isCmemGatewayUrl } from './cmem-gateway.js';
import { isOpenRouterApiUrl } from './openrouter-base-url.js';

export const OPENROUTER_ENDPOINT_CLASSES = ['openrouter', 'cmem', 'custom'] as const;

export type OpenRouterEndpointClass = (typeof OPENROUTER_ENDPOINT_CLASSES)[number];

export const OPENROUTER_ENDPOINT_LABELS: Record<OpenRouterEndpointClass, string> = {
  openrouter: 'openrouter.ai',
  cmem: 'cmem.ai',
  custom: 'custom',
};

function trimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Human-readable label for an OpenRouter endpoint class.
 */
export function openRouterEndpointLabel(endpoint: OpenRouterEndpointClass): string {
  return OPENROUTER_ENDPOINT_LABELS[endpoint];
}

/**
 * True when the persisted base URL points to the cmem.ai gateway and no
 * explicit `CLAUDE_MEM_OPENROUTER_BASE_URL` env override is present.
 */
export function isPersistedCmemTupleLocked(
  persistedBaseUrl: unknown,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return (
    isCmemGatewayUrl(trimmedString(persistedBaseUrl))
    && !Object.prototype.hasOwnProperty.call(env, 'CLAUDE_MEM_OPENROUTER_BASE_URL')
  );
}

/**
 * Resolve the effective OpenRouter base URL from persisted settings,
 * configured settings, and environment variables.
 */
export function resolveEffectiveOpenRouterBaseUrl(
  persistedBaseUrl: unknown,
  configuredBaseUrl: unknown,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (isPersistedCmemTupleLocked(persistedBaseUrl, env)) {
    return trimmedString(persistedBaseUrl);
  }
  const configured = trimmedString(configuredBaseUrl);
  if (configured) {
    return configured;
  }
  if (Object.prototype.hasOwnProperty.call(env, 'CLAUDE_MEM_OPENROUTER_BASE_URL')) {
    return '';
  }
  return trimmedString(env.OPENROUTER_BASE_URL);
}

/**
 * Classify a concrete non-empty OpenRouter URL into `'cmem'`, `'openrouter'`,
 * or `'custom'`.
 */
export function classifyOpenRouterEndpoint(url: string): OpenRouterEndpointClass {
  if (isCmemGatewayUrl(url)) return 'cmem';
  if (isOpenRouterApiUrl(url)) return 'openrouter';
  return 'custom';
}

/**
 * Classify a configured base URL (where blank or non-string means the default
 * `openrouter.ai` endpoint).
 */
export function configuredOpenRouterEndpointClass(baseUrl: unknown): OpenRouterEndpointClass {
  const trimmed = trimmedString(baseUrl);
  return trimmed ? classifyOpenRouterEndpoint(trimmed) : 'openrouter';
}
