# Showing connected agents in TeamBrain

On the owner's **My sharing → Connected agents** page, a person can have active personal connections even when the selected team has no shared projects. Read the same personal grants as [Connected apps](https://cmem.ai/connect) alongside the workspace's grants. The portable renderer exports a display helper for this page.

```ts
import { connectedAgents } from 'claude-mem/cloud-work-view'

const { personal, workspace } = connectedAgents(session.accountId, membership.teamId, [
  ...personalGrants.map(grant => ({ ...grant, teamId: null })),
  ...teamGrants,
])
```

Authenticate the session and check membership before reading either list. Normalize each grant to the package's `AgentGrant` fields on the server. Use its actual account ID, scope, current authorization status and public platform name. Mark the identity verified only when the client registration establishes the platform. A custom client named Cursor can have access while its identity is unverified. Keep that label visible and use a neutral mark. A Cursor grant alone cannot establish a separate Grok Bot connection.

Render **Personal connections** and **Workspace access** independently. Use each row's name and optional icon source and background. A failed lookup needs an error and retry, while a successful empty workspace list can say “No agents have access to this workspace.” Keep personal rows private to the owner. Refresh after a connection change and discard results from previous accounts or teams. Use the original per-grant list for revocation.

The helper groups active grants by platform and verification within each scope. An idle grant stays active until authorization actually ends. The local My Work panel uses recorded platforms for activity only. Neither a saved conversation nor local installation proves current access.

ChatGPT and Grok Bot use the existing setup marks. Cursor uses the [official 2D cube](https://cursor.com/brand). The package embeds these three marks so rendering requires no third-party request; `icon` is `null` for `claude`, `codex`, and `gemini` (which callers render as inline SVGs) as well as unverified or unrecognized platforms.
