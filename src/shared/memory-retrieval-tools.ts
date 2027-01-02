/** Show as many links per selected observation as get_tool_uses displays in one reply. */
export const MCP_TOOL_CALLS_SHOWN = 5;

/** Lightweight classifiers shared by hooks, ingestion and raw tool storage. */
const RETRIEVAL_TOOLS = new Set([
  'team_guardrails', 'team_set_guardrails', 'team_backfill', 'team_connections', 'team_requests', 'team_request_answer', 'dumb_search', 'claude_mem_search', 'claude_mem_timeline', 'claude_mem_get_observations', 'mem_search', 'search', 'timeline', 'get_observations', 'get_summaries',
  'get_tool_uses', 'get_transcript_segment', 'reobserve_transcript', 'save_meta_observation', 'session_start_context', 'observation_search', 'observation_context',
  'memory_search', 'memory_context', 'get_review_stack', 'import_review_cards', 'smart_outline',
  'open_memory_board', 'app_fetch_dashboard', 'app_add_memory', 'app_delete_memory', 'app_trigger_backup', 'app_check_update',
]);

// Match complete slugs inside plugin namespaces and suffixed aliases (e.g.
// claude-mem-ro). The letters "cmem" also occur inside "basicmemory".
const CLAUDE_MEM_SERVER = /(?:^|[-_:./])(?:claude[-_]mem|mcp[-_]search|cmem)(?:$|[-_:./])/i;

export function isClaudeMemServer(server: string): boolean {
  return CLAUDE_MEM_SERVER.test(server);
}

/** Return the tool segment only for MCP servers owned by claude-mem. */
export function claudeMemToolName(name: string): string | null {
  if (!name.startsWith('mcp__')) return null;
  const parts = name.split('__');
  if (parts.length < 3 || !isClaudeMemServer(parts[1])) return null;
  return parts.slice(2).join('__');
}

export function isRecursiveMemoryTool(toolName: string): boolean {
  if (!toolName) return false;
  // The wire gateway's hidden memory_search, under the name it takes beside an agent's own memory_search.
  if (/^claude_mem_memory_search(?:_\d+)?$/.test(toolName)) return true;
  // Preserve the OpenClaw adapter's existing native memory_* recursion gate.
  if (toolName.startsWith('memory_')) return true;
  if (toolName === 'claude_mem_search' || toolName === 'claude_mem_timeline' || toolName === 'claude_mem_get_observations') return true;
  if (toolName === 'dumb_search' || toolName === 'mem_search' || toolName === 'get_summaries') return true;
  // An archive read or note can contain source quotes. Even a tool-use
  // receipt would copy them outside the archive's deletion graph.
  if (toolName === 'get_transcript_segment' || toolName === 'reobserve_transcript' || toolName === 'save_meta_observation') return true;
  // These return or store the owner's review data directly; neither their source images nor notes need another observation.
  if (toolName === 'team_guardrails' || toolName === 'team_set_guardrails' || toolName === 'team_backfill') return true;
  // Another person's request from a chat stays with the note it came from.
  if (toolName === 'team_connections' || toolName === 'team_requests' || toolName === 'team_request_answer') return true;
  if (toolName === 'get_review_stack' || toolName === 'import_review_cards') return true;
  if (
    toolName === 'open_memory_board'
    || toolName === 'app_fetch_dashboard'
    || toolName === 'app_add_memory'
    || toolName === 'app_delete_memory'
    || toolName === 'app_trigger_backup'
    || toolName === 'app_check_update'
  ) return true;
  const tool = claudeMemToolName(toolName);
  return tool !== null && RETRIEVAL_TOOLS.has(tool);
}

/** Explicit notes are already durable; their tool echo must not buy another observation. */
export function isExplicitMemoryWrite(toolName: string): boolean {
  return toolName === 'save_memory' || claudeMemToolName(toolName) === 'save_memory';
}
