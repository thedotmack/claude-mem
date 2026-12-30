import { agentTool, AGENT_TOOL_NAME } from '../../shared/agent-platform.js'
import { agentIcon } from '../../ui/agent-icons.js'
import type { AgentGrant, ConnectedAgent } from '../../../integrations/cloud-work-view/types/index.d.mts'

/** For the signed-in owner's page only. A personal connection never grants team access.
 * Grants come from the host's authorization store, never from captured work or a last-use date. */
export function connectedAgents(accountId: string, teamId: string, grants: readonly AgentGrant[]) {
  const personal = new Map<string, ConnectedAgent>()
  const workspace = new Map<string, ConnectedAgent>()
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
    if (!rows.has(key)) rows.set(key, { platform, verified, name: AGENT_TOOL_NAME[tool] ?? source, icon: agentIcon(tool) })
  }
  return { personal: [...personal.values()], workspace: [...workspace.values()] }
}
