/** Observation types shown individually by the viewer. All other types are grouped under Other. */
export const KNOWN_OBSERVATION_TYPES = new Set([
  'bugfix', 'feature', 'refactor', 'discovery', 'change', 'decision', 'security_alert', 'security_note', 'sensitive',
]);

export const MEMORY_SEARCH_MATCHES = ['keyword', 'meaning'] as const;
export type MemorySearchMatch = typeof MEMORY_SEARCH_MATCHES[number];

export const MEMORY_SEARCH_CAPABILITY = { memorySearch: true } as const;

export const MEMORY_SEARCH_TOOL_ERROR_PARAM = 'hasToolError' as const;

/**
 * How long a caller (the MCP `search` tool, OpenCode, Pi, the viewer) waits for
 * one search. A query gets 2.5 s for its embedding before keywords answer alone
 * (QUERY_EMBEDDING_WAIT_MS), so this only bounds a worker that is stuck or
 * blocked by a long SQLite write; the MCP server gives every worker call the
 * same 30 s.
 */
export const MEMORY_SEARCH_CALLER_TIMEOUT_MS = 30_000;
