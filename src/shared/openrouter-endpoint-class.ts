/**
 * The single definition of which endpoint the OpenRouter provider talks to.
 *
 * Telemetry segments openrouter.ai responses (which carry real usage/cost)
 * from custom OpenAI-compatible gateways (which often fabricate or omit it).
 * Every site imports this type; none re-types the two values.
 */

export type OpenRouterEndpointClass = 'openrouter' | 'custom';

/**
 * Classifies a concrete request URL. Only the exact host `openrouter.ai`
 * (case-insensitive, any port) is 'openrouter'; lookalike hosts, path text and
 * malformed URLs are 'custom', so OpenRouter-only body fields and settings
 * never follow a user to another gateway.
 */
export function classifyOpenRouterEndpoint(apiUrl: string): OpenRouterEndpointClass {
  try {
    return new URL(apiUrl).hostname.toLowerCase() === 'openrouter.ai' ? 'openrouter' : 'custom';
  } catch {
    return 'custom';
  }
}

/**
 * Classifies a configured base URL. Blank or unset means the default
 * openrouter.ai endpoint, matching resolveOpenRouterChatCompletionsUrl.
 */
export function configuredEndpointClass(baseUrl: unknown): OpenRouterEndpointClass {
  // A hand-edited settings value can be a number or object; the provider's
  // request path treats a non-string as unset, so the display must not throw.
  const trimmed = typeof baseUrl === 'string' ? baseUrl.trim() : '';
  return trimmed ? classifyOpenRouterEndpoint(trimmed) : 'openrouter';
}

/**
 * The words a person reads for each class. The internal spelling never reaches
 * a screen: `openrouter` is the service's own host name and everything else is
 * `custom`. A new class has to add its words here or the Record fails the
 * typecheck, so no screen can show a class it has no label for.
 */
export const OPENROUTER_ENDPOINT_LABELS: Record<OpenRouterEndpointClass, string> = {
  openrouter: 'openrouter.ai',
  custom: 'custom',
};

/** The display label for one class; the one path `doctor` and the viewer share. */
export function openRouterEndpointLabel(endpoint: OpenRouterEndpointClass): string {
  return OPENROUTER_ENDPOINT_LABELS[endpoint];
}
