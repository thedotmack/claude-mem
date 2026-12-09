// SPDX-License-Identifier: Apache-2.0

/**
 * Some models (claude-haiku-5-5, fixed-temperature reasoning models) reject
 * any explicit `temperature`. Remember the rejection per endpoint+model so a
 * resend succeeds and later requests omit the field up front. The observer,
 * Work View summaries, server runtime, and API agent steps share this helper,
 * because they send to the same configured endpoint and model.
 */
const endpointsThatRejectTemperature = new Set<string>();

function temperatureRejectionKey(url: string, model: string): string {
  return `${url}\u0000${model}`;
}

export function endpointRejectsTemperature(url: string, model: string): boolean {
  return endpointsThatRejectTemperature.has(temperatureRejectionKey(url, model));
}

/** Remember an endpoint+model that rejects `temperature`. True the first time. */
export function rememberEndpointRejectsTemperature(url: string, model: string): boolean {
  const key = temperatureRejectionKey(url, model);
  if (endpointsThatRejectTemperature.has(key)) return false;
  endpointsThatRejectTemperature.add(key);
  return true;
}

export function resetTemperatureRejectionsForTesting(): void {
  endpointsThatRejectTemperature.clear();
}

/**
 * A 400 that names a non-default/unsupported temperature, not a generic bad
 * request. The last alternative is LiteLLM's generic form, which v1.110.0
 * returned for any temperature on fixed-sampling Claude models:
 * "anthropic does not support parameters: ['temperature'], for model=..."
 * (BerriAI/litellm#5884, #52341, #44307). A list that names only other
 * fields, such as ['top_p'], does not match.
 */
export function isTemperatureRejection(text: string): boolean {
  const lower = text.toLowerCase();
  if (!lower.includes('temperature')) return false;
  return /non-default temperature|does not support (?:a )?temperature|temperature (?:is )?not supported|unsupported temperature|temperature.*(?:must be|only).*(?:default|1(?:\.0)?)|fixed temperature|does(?: not|n't) support (?:parameters: )?[\[{][^\]}]*'temperature'/.test(lower);
}
