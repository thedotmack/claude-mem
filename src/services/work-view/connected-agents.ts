import { connectedAgentRows } from '../../shared/connected-agents.js'
import { agentTool } from '../../shared/agent-platform.js'
import { agentIcon } from '../../ui/agent-icons.js'
import type { AgentGrant, ConnectedAgent } from '../../../integrations/cloud-work-view/types/index.d.mts'

export function connectedAgents(accountId: string, teamId: string, grants: readonly AgentGrant[]) {
  const { personal, workspace } = connectedAgentRows(accountId, teamId, grants)
  const mark = (row: Omit<ConnectedAgent, 'icon'>) =>
    ({ ...row, icon: row.verified ? agentIcon(agentTool(row.platform)) : null })
  return { personal: personal.map(mark), workspace: workspace.map(mark) }
}
