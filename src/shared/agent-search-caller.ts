// SPDX-License-Identifier: Apache-2.0
/**
 * The header the MCP search tool sends with an agent's own memory search: its
 * value is the agent's checkout project, URI-encoded. The worker records such
 * a search that found nothing as a top-of-mind miss, filed under the turn in
 * progress in that project (TopOfMindRoutes.recordAgentMiss). Hook lookups and
 * the viewer never send it.
 */
export const AGENT_SEARCH_HEADER = 'x-claude-mem-agent-search';

/** The header for an agent's search from this checkout project. */
export function agentSearchHeaders(project: string): Record<string, string> {
  return { [AGENT_SEARCH_HEADER]: encodeURIComponent(project) };
}

/**
 * What the header says: null when it is absent (not an agent's search), else
 * the checkout project, or undefined when it names none or cannot be read.
 */
export function readAgentSearchHeader(value: string | undefined): { project: string | undefined } | null {
  if (value === undefined) return null;
  try {
    const project = decodeURIComponent(value).trim();
    return { project: project || undefined };
  } catch {
    return { project: undefined };
  }
}
