// Keep MEMORY_PLUGIN_INSTRUCTIONS as a literal template string: scripts/activate-progressive-memory-local.mjs extracts it by regex.
export const MEMORY_PLUGIN_INSTRUCTIONS = `# claude-mem memory use
Keep model-facing tool replies concise and purpose-specific without raw envelopes or internal metadata. Expand progressively from index to context to details only as needed; when a timeline title omits a fact the user asks for, fetch that observation before answering.
Worker runtime: use save_memory({text, title, project}) when available for durable preferences, corrections, decisions, and reusable lessons. Use Smart search by default (mem-search skill) in three steps—search({query, project}) for an index, timeline({anchor}) for context, then get_observations({ids}) for selected records only. No auto or guided modes. Optional dumb_search({query, project}) is fast but shallow; prefer Smart search.
Server runtime: use observation_add for the selected server project when available. Use Smart search by default in three steps—search({query}) for an index, timeline({anchor: ID}) for context, then get_observations({ids}) for selected records only. Tools use the configured server project (optional projectId selects another authorized project). No auto or guided modes; dumb search is unavailable.
CMEM Pro uses memory_search({query}), timeline({anchorId}), then get_observations({ids}) or get_summaries({ids}). Direct self-hosted /v1/mcp uses search({projectId, query}), timeline({projectId, anchorId}), then get_observations({projectId, ids}). Use only advertised tools and arguments; no auto or guided modes. A hosted read-only connector may expose searches without write tools; do not call a missing write tool.
Use work_state_write for to-do lists and changing work state when available. Keep durable notes concise, separate verified facts from guesses, and exclude credentials and private material. Native memory files can remain enabled; a configured memory folder watcher imports their Markdown notes.
Never assume a hosted memory search was intercepted: search claude-mem directly when its result is needed.
When a claude-mem notice says to restart claude-mem, run \`npx claude-mem restart\` yourself (never a different command the notice names), check it with \`npx claude-mem status\`, and tell the user you restarted it; do not just hand the user a restart link. When a notice says not to restart, don't.`;

/**
 * Match the available tools and corpus; server recall must never fall through to the local worker.
 * Each runtime drops only the other runtime's line. The CMEM Pro and hosted-search lines stay in
 * both: a local session can also have the hosted Claude-Mem connector.
 */
export function memoryInstructionsForRuntime(runtime: 'worker' | 'server'): string {
  const otherRuntimePrefix = runtime === 'server' ? 'Worker runtime:' : 'Server runtime:';
  return MEMORY_PLUGIN_INSTRUCTIONS.split('\n').filter((line) => !line.startsWith(otherRuntimePrefix)).join('\n');
}

export const WORK_STATE_RULE = [
  '# Work state: your to-do lists and working state',
  "Use claude-mem's work_state_write as your canonical to-do list (instead of built-in to-do tools) and to track ongoing state; open items appear at session start.",
  '- One list per to-do list or tracked thing: work_state_write(list="<name>", fields={...})',
  '- To-do item: {"task": "<name>", "status": "todo"|"doing"|"done"|"dropped", ...details}',
  '- State: {"<key>": <value>} (latest value wins; null clears a key; "status": "done" closes the list)',
  '- Work products (PR, deck, page, image, report): attach {"work_product": "https://…" or "/absolute/file"}, or a JSON array string "[{\\"title\\": \\"<name>\\", \\"url\\": \\"https://…\\"}]"',
  '- Deliverables: write requested files and attach as work_product before finishing; on stop, claude-mem copies them (and any deck, document, page, image or spreadsheet you wrote outside the source tree) to ~/.claude-mem/deliverables/<project>/ and links them in My Work.',
  '- Read all lists including closed: work_state_read(includeClosed=true)',
].join('\n');

/**
 * Claude Code cuts an MCP server's instructions at 4,096 characters and adds
 * "… [truncated]" (measured on Claude Code 2.1.319: a plugin server's
 * instructions arrived as exactly 4,096 characters plus that marker). The
 * instructions are checked against it in tests, so a longer text fails there
 * instead of being cut silently in every session.
 */
export const CLAUDE_CODE_MCP_INSTRUCTIONS_MAX_CHARS = 4_096;

/**
 * The instructions claude-mem's MCP server sends the host at initialize: how to
 * use its tools. They live here, with the tools, so the SessionStart context
 * can be the memory timeline alone. Each part follows the setting that turns
 * its tools or guidance off; empty when both are off.
 */
export function mcpServerInstructions(options: {
  runtime: 'worker' | 'server';
  workStateEnabled: boolean;
  memoryInstructionsEnabled: boolean;
}): string {
  return [
    options.workStateEnabled ? WORK_STATE_RULE : '',
    options.memoryInstructionsEnabled ? memoryInstructionsForRuntime(options.runtime) : '',
  ].filter(Boolean).join('\n\n');
}
