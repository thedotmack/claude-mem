// SPDX-License-Identifier: Apache-2.0

import { isPrivateNetworkHostname } from './network-failure.js';

/**
 * True for an endpoint on this machine or this network, where an
 * OpenAI-compatible server (Ollama, LM Studio, a bare vLLM) legitimately
 * accepts any bearer token or none.
 *
 * A remote endpoint is assumed to want a key. That is the safe default: being
 * told to set one is a clear, fixable message, whereas the alternative is a
 * provider that reports itself available and fails every observation with a
 * 401. A remote server that genuinely needs no auth still works — set
 * CLAUDE_MEM_OPENAI_COMPAT_API_KEY to any non-empty value.
 */
export function isLocalEndpointUrl(rawUrl: string): boolean {
  let host: string;
  try {
    host = new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return false;
  }
  // The same private hosts plain http is allowed to reach (chat-completions-url.ts).
  return host === '0.0.0.0' || host === '[::]' || (host !== '' && isPrivateNetworkHostname(host));
}
