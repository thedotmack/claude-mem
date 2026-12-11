/** Observation types shown individually by the viewer. All other types are grouped under Other. */
export const KNOWN_OBSERVATION_TYPES = new Set([
  'bugfix', 'feature', 'refactor', 'discovery', 'change', 'decision', 'security_alert', 'security_note', 'sensitive',
]);

export const MEMORY_SEARCH_MATCHES = ['keyword', 'meaning'] as const;
export type MemorySearchMatch = typeof MEMORY_SEARCH_MATCHES[number];

export const MEMORY_SEARCH_CAPABILITY = { memorySearch: true } as const;

export const MEMORY_SEARCH_TOOL_ERROR_PARAM = 'hasToolError' as const;

/**
 * How long one search waits on Chroma in total before it falls back to
 * SQLite/FTS5 (#6323).
 *
 * The MCP `search` tool gives the worker 30 s for `/api/search`. A Chroma read
 * inherits the MCP SDK's 60 s request deadline, so on a large collection a
 * query that took 30-60 s outlived the caller and the search failed even
 * though the worker would have fallen back a little later. A search makes
 * several reads (the strategy widens its window, a filtered query can retry,
 * SearchManager walks up to five windows), so they share this one deadline.
 * 20 s leaves the rest of the caller's 30 s for the fallback.
 */
export const CHROMA_SEARCH_BUDGET_MS = 20_000;

/**
 * Bounds for CLAUDE_MEM_CHROMA_SEARCH_BUDGET_MS. The largest budget plus the
 * fallback must still fit in the 30 s the MCP `search` tool, OpenCode and the
 * viewer (which cannot read worker settings and assumes the default) give a
 * search. The 5 s minimum: #7074 measured 1.5 s idle for the fastest path
 * (0.3 s query embedding + 1.2 s unfiltered n=2000 query) on a 735k-document
 * collection, so a lower budget would send search by meaning to the keyword
 * fallback on large collections under any load.
 */
export const CHROMA_SEARCH_BUDGET_BOUNDS = { min: 5_000, max: 25_000 } as const;

export const MEMORY_SEARCH_CALLER_TIMEOUT_MS = CHROMA_SEARCH_BUDGET_MS + 10_000;
