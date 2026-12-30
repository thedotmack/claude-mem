import { agentTool, AGENT_TOOL_NAME } from '../../shared/agent-platform.js'
import { agentIcon } from '../../ui/agent-icons.js'
import type { AgentConnection, AgentGrant, ConnectedAgent } from '../../../integrations/cloud-work-view/types/index.d.mts'

function instant(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)) return
  const time = Date.parse(value)
  return Number.isFinite(time) ? new Date(time).toISOString() : undefined
}

// Copy only public display fields. In particular, never spread OAuth records into the viewer.
function displayConnection(grant: AgentGrant): AgentConnection {
  const detail: AgentConnection = {}
  const label = typeof grant.deviceLabel === 'string' ? grant.deviceLabel.trim() : ''
  if (label && label.length <= 96 && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(label)) detail.deviceLabel = label
  const connectedAt = instant(grant.connectedAt)
  const lastUsedAt = instant(grant.lastUsedAt)
  if (connectedAt) detail.connectedAt = connectedAt
  if (lastUsedAt) detail.lastUsedAt = lastUsedAt
  if (typeof grant.captureVerified === 'boolean') detail.captureVerified = grant.captureVerified
  return detail
}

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
    // A Claude account grant does not identify the Claude Code client.
    const claude = tool === 'claude' && source.toLowerCase() === 'claude'
    const platform = tool === 'other' ? source : tool === 'claude' && !claude ? 'claude-code' : tool
    const name = claude ? 'Claude' : AGENT_TOOL_NAME[tool] ?? source
    const key = JSON.stringify([verified, platform.toLowerCase()])
    const row = rows.get(key) ?? {
      platform,
      verified,
      name,
      icon: verified ? agentIcon(agentTool(platform)) : null,
      connections: [] as AgentConnection[],
    }
    row.connections.push(displayConnection(grant))
    rows.set(key, row)
  }
  for (const row of [...personal.values(), ...workspace.values()]) {
    row.connections.sort((a, b) => (b.lastUsedAt ?? '').localeCompare(a.lastUsedAt ?? '')
      || (b.connectedAt ?? '').localeCompare(a.connectedAt ?? ''))
  }
  return { personal: [...personal.values()], workspace: [...workspace.values()] }
}
