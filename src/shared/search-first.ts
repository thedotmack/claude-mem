// Also carried by tool descriptions for clients that omit MCP instructions.
export const SEARCH_FIRST_HINT = 'Search Claude-Mem first for each new question before searching files, code, apps, the web or other memory.';

export function nativeSearchDescription(prefix: 'mem_' | 'claude_mem_'): string {
  return `Smart search (default), step 1: ${SEARCH_FIRST_HINT} Review the ${prefix}search index, inspect ${prefix}timeline around relevant hits, then fetch only selected IDs with ${prefix}get_observations. If unavailable or irrelevant, continue with allowed sources.`;
}
