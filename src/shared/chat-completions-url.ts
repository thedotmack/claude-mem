// SPDX-License-Identifier: Apache-2.0

/**
 * Shared base-URL resolution for OpenAI-compatible `/chat/completions`
 * endpoints.
 *
 * Used by both the generic OpenAI-compatible provider (OpenAICompatProvider)
 * and the OpenRouter provider (via openrouter-base-url.ts).
 */

import { logger } from '../utils/logger.js';
import { isPrivateNetworkHostname } from './network-failure.js';

const CHAT_COMPLETIONS_PATH = '/chat/completions';
const HTTP_URL_PROTOCOLS = new Set(['http:', 'https:']);
const TRAILING_SLASHES = /\/+$/;
const MAX_WARNED_SETTINGS = 16;

export function isHttpUrl(value: string): boolean {
  try {
    return HTTP_URL_PROTOCOLS.has(new URL(value).protocol);
  } catch {
    return false;
  }
}

export interface ChatCompletionsUrlOptions {
  defaultUrl?: string;
  settingName?: string;
}

/** Last unusable base URL warned about per settingName: once per value, not per status poll. */
const lastWarnedBaseUrlBySetting = new Map<string, string>();

function warnUnusableBaseUrl(
  value: string,
  settingName: string,
  reason = 'is not an http(s) URL; requests to it will fail until it is fixed',
): void {
  if (lastWarnedBaseUrlBySetting.get(settingName) === value) return;
  if (!lastWarnedBaseUrlBySetting.has(settingName) && lastWarnedBaseUrlBySetting.size >= MAX_WARNED_SETTINGS) {
    const oldestKey = lastWarnedBaseUrlBySetting.keys().next().value;
    if (oldestKey !== undefined) {
      lastWarnedBaseUrlBySetting.delete(oldestKey);
    }
  }
  lastWarnedBaseUrlBySetting.set(settingName, value);
  logger.warn('SDK', `${settingName} ${reason}`, { baseUrl: value });
}

export function resetUnusableBaseUrlWarningsForTesting(): void {
  lastWarnedBaseUrlBySetting.clear();
}

/**
 * Resolve the chat-completions endpoint from an optional configured base URL.
 *
 * Rules:
 *   - unset/blank  -> `options?.defaultUrl ?? ''`
 *   - a full URL already ending in `/chat/completions` -> kept as-is
 *   - a base URL (e.g. `https://api.deepseek.com/v1`) -> `/chat/completions` appended
 *   - trailing slashes are normalized before matching/appending
 *   - a query string or fragment on the base URL is preserved, and the suffix
 *     stays in the request path (`https://gw.example.com/v1?key=abc` ->
 *     `https://gw.example.com/v1/chat/completions?key=abc`)
 *
 * The result is a parsed URL, so the origin is returned in canonical form: the
 * host is lower-cased and a default port is dropped (`https://API.EXAMPLE.com:443/v1`
 * -> `https://api.example.com/v1/chat/completions`). Both are semantics-preserving
 * for the request; the path keeps its original case.
 */
export function resolveChatCompletionsUrl(
  baseUrl: string | undefined | null,
  options?: ChatCompletionsUrlOptions,
): string {
  const trimmed = (baseUrl ?? '').trim();
  if (!trimmed) {
    return options?.defaultUrl ?? '';
  }

  if (!isHttpUrl(trimmed)) {
    // Never throw — every status poll and dispatch resolves this URL — and
    // never swap in a default host, which would send credentials to an endpoint
    // the user did not name.
    warnUnusableBaseUrl(trimmed, options?.settingName || 'Base URL');
    const normalized = trimmed.replace(TRAILING_SLASHES, '');
    return normalized.toLowerCase().endsWith(CHAT_COMPLETIONS_PATH)
      ? normalized
      : `${normalized}${CHAT_COMPLETIONS_PATH}`;
  }

  // Extend the pathname rather than the raw string: concatenating onto a base
  // URL that carries a query string or fragment would push the suffix into the
  // query/hash and leave the request pointing at the bare base path.
  const url = new URL(trimmed);

  // Inference requests carry API keys. Plain http to a public host would send
  // them across the internet in cleartext. Refuse (empty URL, requests fail)
  // rather than silently substituting another host. Private destinations (a LAN
  // model server, Tailscale, a docker-compose service) keep working over http.
  if (url.protocol === 'http:' && !isPrivateNetworkHostname(url.hostname)) {
    warnUnusableBaseUrl(trimmed, options?.settingName || 'Base URL',
      `uses plain http to a public host (${url.hostname}), which would send API keys in cleartext; requests to it will fail until it uses https`);
    return '';
  }
  // Normalize trailing slashes so `.../v1/` and `.../v1` behave identically.
  const path = url.pathname.replace(TRAILING_SLASHES, '');

  url.pathname = path.toLowerCase().endsWith(CHAT_COMPLETIONS_PATH)
    ? path
    : `${path}${CHAT_COMPLETIONS_PATH}`;

  return url.href;
}
