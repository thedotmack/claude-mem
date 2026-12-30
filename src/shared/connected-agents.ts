import { agentTool, AGENT_TOOL_NAME } from './agent-platform.js'
import type { AgentGrant, ConnectedAgent } from '../../integrations/cloud-work-view/types/index.d.mts'

/** For the signed-in owner's page only. A personal connection never grants team access.
 * Grants come from the host's authorization store, never from captured work or a last-use date. */
export function connectedAgentRows(accountId: string, teamId: string, grants: readonly AgentGrant[]) {
  const personal = new Map<string, Omit<ConnectedAgent, 'icon'>>()
  const workspace = new Map<string, Omit<ConnectedAgent, 'icon'>>()
  for (const grant of grants) {
    if (!grant || !accountId || grant.accountId !== accountId || grant.active !== true) continue
    const rows = grant.teamId === null ? personal : teamId && grant.teamId === teamId ? workspace : null
    if (!rows) continue
    const source = typeof grant.platform === 'string' ? grant.platform.trim() : ''
    if (!source) continue
    const verified = grant.verified === true
    const tool = verified ? agentTool(source) : 'other'
    const platform = tool === 'other' ? source : tool
    const key = JSON.stringify([verified, platform.toLowerCase()])
    if (!rows.has(key)) rows.set(key, { platform, verified, name: AGENT_TOOL_NAME[tool] ?? source })
  }
  return { personal: [...personal.values()], workspace: [...workspace.values()] }
}

export type AgentConnections = ReturnType<typeof connectedAgentRows>

/** An absent or incomplete list is unknown. A successful empty list has a distinct meaning. */
export function isAgentGrantList(value: unknown): value is AgentGrant[] {
  return Array.isArray(value) && value.every(row => row && typeof row.accountId === 'string'
    && (row.teamId === null || typeof row.teamId === 'string') && typeof row.active === 'boolean'
    && typeof row.verified === 'boolean' && typeof row.platform === 'string' && row.platform.trim()
    && row.platform.length <= 128 && !/[\x00-\x1f\x7f]/.test(row.platform))
}
