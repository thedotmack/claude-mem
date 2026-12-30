/** One name per platform in the agent list, conversations and setup. Unknown sources get a neutral mark. */
export const AGENT_TOOL_NAME = {
  claude: 'Claude Code',
  codex: 'Codex',
  gemini: 'Gemini',
  chatgpt: 'ChatGPT',
  'grok-bot': 'Grok Bot',
  cursor: 'Cursor',
  other: null,
} as const
export type AgentTool = keyof typeof AGENT_TOOL_NAME

/** Match platform identifiers only. A session title, OAuth display name or project can mention any agent. */
export function agentTool(source: string | null | undefined): AgentTool {
  switch (source?.trim().toLowerCase().replace(/[ _]+/g, '-')) {
    case 'claude': case 'claude-code': return 'claude'
    case 'codex': case 'codex-cli': return 'codex'
    case 'gemini': case 'gemini-cli': return 'gemini'
    case 'chatgpt': case 'chatgpt-work': return 'chatgpt'
    case 'grokbot': case 'grok-bot': return 'grok-bot'
    case 'cursor': case 'cursor-ide': return 'cursor'
    default: return 'other'
  }
}
