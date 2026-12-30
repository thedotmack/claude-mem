import { AGENT_TOOL_NAME, agentTool } from '../../../../shared/agent-platform.ts'
import { AgentMark } from './brand'

/** One badge per recognized platform. The caller supplies the scope and its heading.
 * Never guess the client from a session title, or treat recorded work as an access grant.
 */
export function AgentPlatforms({ sources }: { sources: readonly string[] }) {
  const tools = new Set(sources.map(agentTool))
  tools.delete('other')
  if (!tools.size) return null
  return (
    <ul className="flex flex-wrap gap-2">
      {Array.from(tools, tool => (
        <li key={tool} className="inline-flex min-h-9 items-center gap-2 rounded-lg border border-border px-3 py-1 text-sm font-medium">
          <AgentMark tool={tool} className="size-5" />
          {AGENT_TOOL_NAME[tool]}
        </li>
      ))}
    </ul>
  )
}
