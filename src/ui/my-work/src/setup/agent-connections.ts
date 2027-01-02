export const CMEM_MCP_URL = 'https://cmem.ai/api/mcp'
export const CMEM_CONNECT_FINISH_URL = 'https://cmem.ai/connect?from=finish_setup'
export const CMEM_TEAMBRAIN_CONNECT_URL = 'https://cmem.ai/teambrain/connect'

/** Canonical IDs for the 8 local coding agents that support remote MCP auto-configuration. */
export const REMOTE_CODING_AGENT_IDS = [
  'claude-code',
  'codex-cli',
  'cursor',
  'windsurf',
  'antigravity',
  'copilot-vscode',
  'opencode',
  'gemini-cli',
] as const

export type RemoteCodingAgentId = (typeof REMOTE_CODING_AGENT_IDS)[number]

export const CODING_AGENT_LABELS: Record<RemoteCodingAgentId, string> = {
  'claude-code': 'Claude Code',
  'codex-cli': 'Codex CLI',
  cursor: 'Cursor',
  windsurf: 'Windsurf',
  antigravity: 'Antigravity',
  'copilot-vscode': 'Copilot in VS Code',
  opencode: 'OpenCode',
  'gemini-cli': 'Gemini CLI',
}

const CODING_AGENT_ALIASES: Record<string, RemoteCodingAgentId> = {
  'claude-code': 'claude-code',
  codex: 'codex-cli',
  'codex-cli': 'codex-cli',
  cursor: 'cursor',
  windsurf: 'windsurf',
  antigravity: 'antigravity',
  'antigravity-cli': 'antigravity',
  vscode: 'copilot-vscode',
  'copilot-vscode': 'copilot-vscode',
  opencode: 'opencode',
  'gemini-cli': 'gemini-cli',
}

export function canonicalCodingAgentId(rawId: string): RemoteCodingAgentId | null {
  return CODING_AGENT_ALIASES[rawId.trim().toLowerCase()] ?? null
}

export interface DetectedCodingAgent {
  id: RemoteCodingAgentId
  name: string
}

/** Collects and deduplicates all detected/installed coding agents across install catalog and prompt scan. */
export function collectDetectedCodingAgents(input: {
  installAgents?: Array<{ id: string; detected: boolean }>
  selectedInstallAgents?: string[]
  scanAgents?: Array<{ id: string; detected: boolean }>
  detectedTools?: string[]
}): DetectedCodingAgent[] {
  const found = new Set<RemoteCodingAgentId>()
  const add = (rawId: string): void => {
    const canonical = canonicalCodingAgentId(rawId)
    if (canonical) found.add(canonical)
  }
  for (const id of input.selectedInstallAgents ?? []) add(id)
  for (const agent of input.installAgents ?? []) if (agent.detected) add(agent.id)
  for (const agent of input.scanAgents ?? []) if (agent.detected) add(agent.id)
  for (const id of input.detectedTools ?? []) add(id)

  return REMOTE_CODING_AGENT_IDS
    .filter((id) => found.has(id))
    .map((id) => ({ id, name: CODING_AGENT_LABELS[id] }))
}

/** Finish Setup tools. Names, descriptions and steps come from the PROTO workspace tool list and CONNECTOR-EVIDENCE.md. */
export interface SetupTool {
  id: string
  name: string
  /** Local tools capture work on this machine; cloud readers only exist with On The Go. */
  kind: 'local' | 'cloud'
  /** Already configured by the install step; shown as connected in Finish Setup. */
  installed?: boolean
  steps?: string[]
  commands?: string[]
  guide?: { href: string; label: string }
}

export const SETUP_TOOLS: SetupTool[] = [
  { id: 'claude-code', name: 'Claude Code', kind: 'local', commands: ['claude mcp add --transport http --scope user cmem https://cmem.ai/api/mcp', 'claude mcp login cmem', 'claude mcp list'], guide: { href: 'https://code.claude.com/docs/en/mcp', label: 'Claude Code connection guide' } },
  { id: 'codex-cli', name: 'Codex CLI', kind: 'local', commands: ['codex mcp add cmem --url https://cmem.ai/api/mcp', 'codex mcp login cmem', 'codex mcp list'], guide: { href: 'https://learn.chatgpt.com/docs/extend/mcp', label: 'Codex connection guide' } },
  { id: 'cursor', name: 'Cursor', kind: 'local', guide: { href: 'https://cmem.ai/connect?from=finish_setup', label: 'Cursor connection guide' } },
  { id: 'windsurf', name: 'Windsurf', kind: 'local', guide: { href: 'https://cmem.ai/connect?from=finish_setup', label: 'Windsurf connection guide' } },
  { id: 'antigravity', name: 'Antigravity', kind: 'local', guide: { href: 'https://cmem.ai/connect?from=finish_setup', label: 'Antigravity connection guide' } },
  { id: 'copilot-vscode', name: 'Copilot in VS Code', kind: 'local', guide: { href: 'https://cmem.ai/connect?from=finish_setup', label: 'VS Code connection guide' } },
  { id: 'opencode', name: 'OpenCode', kind: 'local', guide: { href: 'https://cmem.ai/connect?from=finish_setup', label: 'OpenCode connection guide' } },
  { id: 'gemini-cli', name: 'Gemini CLI', kind: 'local', steps: ['Add CMEM as a remote HTTP MCP server.', 'Authenticate CMEM inside Gemini CLI, then check the available tools.'], commands: ['gemini mcp add --transport http --scope user cmem https://cmem.ai/api/mcp', '/mcp auth cmem', '/mcp list'], guide: { href: 'https://geminicli.com/docs/tools/mcp-server/', label: 'Gemini CLI connection guide' } },
  { id: 'claude-ai', name: 'Claude.ai', kind: 'cloud', steps: ['Open Customize, then Connectors, and choose + Add.', 'Choose Add custom connector, name it CMEM, paste the URL, and continue.', 'Complete the OAuth sign-in and add the connector. Enable it in a chat from +, then Connectors.'], guide: { href: 'https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp', label: 'Claude connection guide' } },
  { id: 'chatgpt', name: 'ChatGPT', kind: 'cloud', steps: ['Open ChatGPT Plugins and choose +, then Add custom MCP server.', 'Paste the CMEM URL, choose OAuth, and create the plugin.', 'Review the available tools, install the plugin, then @mention it in a chat.'], guide: { href: 'https://developers.openai.com/plugins/deploy/connect-chatgpt', label: 'ChatGPT connection guide' } },
]
