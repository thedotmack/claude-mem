// Host adapters normalize the `mcp_<server>_<tool>` spelling that Antigravity, Gemini CLI and
// Kiro use for MCP calls into the `mcp__<server>__<tool>` form shared by
// isRecursiveMemoryTool and isExplicitMemoryWrite. Only known claude-mem server
// slugs are rewritten (local claude-mem, CMEM Pro's `cmem` recall server); other
// MCP tools keep their native names. Longest first, so `mcp_claude_mem_` is not
// read as server `claude`.
//
// Known ambiguity: a genuinely unrelated server named `claude` whose tool starts
// with `mem_` is indistinguishable from the `claude_mem` slug and will be
// rewritten; that matches Gemini's pre-existing behavior and is accepted here.
// Antigravity namespaces plugin servers as <plugin>_<server>.
const MEMORY_MCP_SERVERS = [
  'claude-mem_claude-mem', 'claude-mem_cmem', 'cmem_claude-mem', 'cmem_cmem',
  'claude-mem-ro', 'claude-mem', 'claude_mem', 'mcp-search', 'mcp_search', 'cmem',
].sort((a, b) => b.length - a.length);

export function normalizeMemoryMcpToolName(nativeName: string | undefined): string | undefined {
  if (!nativeName) return nativeName;
  for (const server of MEMORY_MCP_SERVERS) {
    const prefix = `mcp_${server}_`;
    if (nativeName.startsWith(prefix) && nativeName.length > prefix.length) {
      return `mcp__${server}__${nativeName.slice(prefix.length)}`;
    }
  }
  return nativeName;
}
