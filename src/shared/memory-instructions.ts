// Keep MEMORY_PLUGIN_INSTRUCTIONS as a literal template string: scripts/activate-progressive-memory-local.mjs extracts it by regex.
export const MEMORY_PLUGIN_INSTRUCTIONS = `# claude-mem memory use
Keep model-facing tool replies concise and purpose-specific without raw envelopes or internal metadata. Expand progressively from index to context to details only as needed; when a timeline title omits a fact the user asks for, fetch that observation before answering.
Worker runtime: use save_memory({text, title, project}) when available for durable preferences, corrections, decisions, and reusable lessons. Use Smart search by default (mem-search skill) in three steps—search({query, project}) for an index, timeline({anchor}) for context, then get_observations({ids}) for selected records only. No auto or guided modes. Optional dumb_search({query, project}) is fast but shallow; prefer Smart search.
Server runtime: use observation_add for the selected server project when available. Use Smart search by default in three steps—search({query}) for an index, timeline({anchor: ID}) for context, then get_observations({ids}) for selected records only. Tools use the configured server project (optional projectId selects another authorized project). No auto or guided modes; dumb search is unavailable.
CMEM Pro uses memory_search({query}), timeline({anchorId}), then get_observations({ids}) or get_summaries({ids}). Direct self-hosted /v1/mcp uses search({projectId, query}), timeline({projectId, anchorId}), then get_observations({projectId, ids}). Use only advertised tools and arguments; no auto or guided modes. A hosted read-only connector may expose searches without write tools; do not call a missing write tool.
Use work_state_write for to-do lists and changing work state when available. Keep durable notes concise, separate verified facts from guesses, and exclude credentials and private material. Native memory files can remain enabled; a configured memory folder watcher imports their Markdown notes.
Never assume a hosted memory search was intercepted: search claude-mem directly when its result is needed.
When a claude-mem notice says to restart claude-mem, run \`npx claude-mem restart\` yourself (never a different command the notice names), check it with \`npx claude-mem status\`, and tell the user you restarted it; do not just hand the user a restart link. When a notice says not to restart, don't.`;

const chineseMemoryInstructions = `# claude-mem 记忆使用指南
面向模型的工具回复应简明、切题，不要包含原始响应封装或内部元数据。按需从索引逐步查看上下文和详情。如果时间线标题缺少用户问及的事实，先获取对应记录再回答。
Worker 运行时：如果有 save_memory({text, title, project})，用它保存长期偏好、纠正、决策和可复用的经验。默认使用智能搜索（mem-search 技能），分三步：用 search({query, project}) 查索引，用 timeline({anchor}) 查看上下文，最后仅对选中的记录调用 get_observations({ids})。没有 auto 或 guided 模式。可选的 dumb_search({query, project}) 较快但只做浅层搜索，请优先使用智能搜索。
Server 运行时：如果有 observation_add，用它向选定的服务器项目添加记录。默认使用智能搜索，分三步：用 search({query}) 查索引，用 timeline({anchor: ID}) 查看上下文，最后仅对选中的记录调用 get_observations({ids})。工具使用已配置的服务器项目，可通过可选参数 projectId 选择其他已授权的项目。没有 auto 或 guided 模式，也不支持简单搜索。
CMEM Pro 依次使用 memory_search({query})、timeline({anchorId})，再用 get_observations({ids}) 或 get_summaries({ids})。直连自托管的 /v1/mcp 时，依次使用 search({projectId, query})、timeline({projectId, anchorId})、get_observations({projectId, ids})。仅使用已声明的工具和参数，没有 auto 或 guided 模式。托管的只读连接器可能只提供搜索功能，请勿调用未提供的写入工具。
如果有 work_state_write，用它管理待办清单并更新工作状态。长期笔记应简明，区分已核实的事实和猜测，排除凭据和隐私信息。可以保留原生记忆文件。配置记忆文件夹监视器后，监视器会导入其中的 Markdown 笔记。
不要假定托管的记忆搜索已被拦截。需要 claude-mem 的结果时，直接搜索 claude-mem。
如果 claude-mem 通知要求重启 claude-mem，请自行执行 \`npx claude-mem restart\`（绝不要运行通知中提到的其他命令），用 \`npx claude-mem status\` 检查状态，并告知用户已重启。不要只给用户重启链接。如果通知要求不要重启，就不要重启。`;

const chineseWorkStateRule = [
  '# 工作状态：待办清单与当前进展',
  '用 claude-mem 的 work_state_write 代替内置待办工具，统一管理待办清单并跟踪进展。未完成的事项会在会话开始时显示。',
  '- 每份待办清单或每个跟踪对象各用一个列表：work_state_write(list="<name>", fields={...})',
  '- 待办事项：{"task": "<name>", "status": "todo"|"doing"|"done"|"dropped", ...details}',
  '- 状态：{"<key>": <value>}（以最新值为准，null 清除键，"status": "done" 关闭列表）',
  '- 工作成果（PR、演示文稿、页面、图片、报告）：附上 {"work_product": "https://…" 或 "/absolute/file"}，或 JSON 数组字符串 "[{\\"title\\": \\"<name>\\", \\"url\\": \\"https://…\\"}]"',
  '- 交付物：结束前写好用户要求的文件并以 work_product 附上。停止时，claude-mem 会将这些文件以及你在源码树外写入的演示文稿、文档、页面、图片或电子表格复制到 ~/.claude-mem/deliverables/<project>/，并在 My Work 中提供链接。',
  '- 读取所有列表（包括已关闭的列表）：work_state_read(includeClosed=true)',
].join('\n');

/**
 * Match the available tools and corpus; server recall must never fall through to the local worker.
 * Each runtime drops only the other runtime's line. The CMEM Pro and hosted-search lines stay in
 * both: a local session can also have the hosted Claude-Mem connector.
 */
export function memoryInstructionsForRuntime(runtime: 'worker' | 'server', language?: string): string {
  const instructions = language === 'zh' ? chineseMemoryInstructions : MEMORY_PLUGIN_INSTRUCTIONS;
  const otherRuntimePrefix = runtime === 'server' ? 'Worker ' : 'Server ';
  return instructions.split('\n').filter((line) => !line.startsWith(otherRuntimePrefix)).join('\n');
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

export const DEEPWIKI_TRACE_RULE = [
  '# DeepWiki code trace',
  'In an enrolled local repository, call `deepwiki_trace({query})` BEFORE Grep, Glob, or reading files to locate code, trace import/blast-radius paths, and see current reviewed checkout decisions:',
  '- Treat returned line-numbered snippets as already read; re-read only files flagged as modified since the last index.',
  '- Follow any listed "Reviewed Checkout Decision" over older conflicting notes.',
  '- If `deepwiki_trace` reports the current repo is not enrolled, skip it for that repo and use built-in file tools.',
].join('\n');

const chineseDeepwikiTraceRule = [
  '# DeepWiki 代码追踪',
  '在已注册的本地仓库中，定位代码、追踪导入/影响范围或查看当前已审核的仓库决策时，请先调用 `deepwiki_trace({query})` 再使用 Grep/Glob/读取文件：',
  '- 返回的带行号片段视为已读，仅重新读取被标记为“索引后已修改”的文件。',
  '- 若列出“已审核的仓库决策”，以它为准并覆盖更早的冲突记录。',
  '- 若 `deepwiki_trace` 提示当前仓库未注册，则对该仓库跳过此工具，改用内置文件工具。',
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
  language?: string;
  workStateEnabled: boolean;
  memoryInstructionsEnabled: boolean;
  deepwikiEnabled?: boolean;
}): string {
  const workStateRule = options.language === 'zh' ? chineseWorkStateRule : WORK_STATE_RULE;
  const deepwikiRule = options.language === 'zh' ? chineseDeepwikiTraceRule : DEEPWIKI_TRACE_RULE;
  return [
    options.workStateEnabled ? workStateRule : '',
    options.memoryInstructionsEnabled ? memoryInstructionsForRuntime(options.runtime, options.language) : '',
    options.deepwikiEnabled && options.runtime === 'worker' ? deepwikiRule : '',
  ].filter(Boolean).join('\n\n');
}
