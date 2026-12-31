import type { SelectedRuntime } from '../services/hooks/runtime-selector.js';
import { logger } from '../utils/logger.js';

export const SERVER_BETA_ONLY_TOOL_NAMES = [
  'observation_add',
  'observation_record_event',
  'observation_search',
  'observation_context',
  'observation_generation_status',
  'memory_add',
  'memory_search',
  'memory_context',
] as const;

const serverBetaOnlyToolNameSet = new Set<string>(SERVER_BETA_ONLY_TOOL_NAMES);

/**
 * Tools whose handlers require worker runtime (local search, note writes and raw tool I/O). Advertising them there only invites a call
 * that always fails with unsupported_runtime.
 */
export const WORKER_ONLY_TOOL_NAMES = ['team_guardrails', 'team_set_guardrails', 'team_backfill', 'team_connections', 'team_requests', 'team_request_answer', 'dumb_search', 'save_memory', 'get_tool_uses', 'get_transcript_segment', 'reobserve_transcript', 'save_meta_observation', 'get_review_stack', 'import_review_cards', 'repo_index_trace', 'top_of_mind', 'top_of_mind_mark'] as const;

const workerOnlyToolNameSet = new Set<string>(WORKER_ONLY_TOOL_NAMES);

export function getAdvertisedMcpToolsForRuntime<T extends { name: string }>(
  allTools: readonly T[],
  runtime: SelectedRuntime
): T[] {
  if (runtime === 'server') {
    return allTools.filter((tool) => !workerOnlyToolNameSet.has(tool.name));
  }
  logger.debug('SYSTEM', 'Filtering server-beta-only MCP tools from worker runtime advertisement', {
    runtime,
    hiddenToolCount: SERVER_BETA_ONLY_TOOL_NAMES.length,
  });
  return allTools.filter((tool) => !serverBetaOnlyToolNameSet.has(tool.name));
}

/**
 * The recall tools share one definition for both runtimes, but the server handlers refuse the local-only
 * arguments the worker accepts. In server runtime the advertised schema and description list only what the
 * handler takes, so an agent reading tools/list is not led into a call that always errors. `omit` must match
 * the arguments the server branch of each handler rejects (checked by tests/servers/mcp-tool-schemas.test.ts).
 */
export const SERVER_RUNTIME_RECALL_SCHEMAS: Readonly<Record<string, { description: string; omit: readonly string[] }>> = {
  search: {
    description: 'Smart search (default), step 1: search server memory for an index with IDs. Review it, use timeline for context, then get_observations only for selected IDs. Params: query, limit, projectId, platformSource',
    omit: ['deep', 'includeTranscripts', 'project', 'type', 'obs_type', 'dateStart', 'dateEnd', 'offset', 'orderBy'],
  },
  timeline: {
    description: 'Step 2: Get context around results. Params: anchor (observation ID from search, required), depth_before, depth_after, projectId',
    omit: ['query', 'project'],
  },
  get_observations: {
    description: 'Step 3: Fetch selected useful details for the IDs chosen after reviewing the index and timeline. Any shortening is marked. Params: ids (required), projectId. At most 100 ids per call; split larger selections across several calls.',
    omit: ['orderBy', 'limit', 'project'],
  },
};

export function withRuntimeRecallSchemas<T extends { name: string; description: string; inputSchema: any }>(
  advertisedTools: readonly T[],
  runtime: SelectedRuntime
): T[] {
  if (runtime !== 'server') {
    return [...advertisedTools];
  }
  return advertisedTools.map((tool) => {
    const server = SERVER_RUNTIME_RECALL_SCHEMAS[tool.name];
    if (!server) return tool;
    const properties = Object.fromEntries(
      Object.entries(tool.inputSchema?.properties ?? {}).filter(([key]) => !server.omit.includes(key))
    );
    return { ...tool, description: server.description, inputSchema: { ...tool.inputSchema, properties } };
  });
}

export const WORK_STATE_TOOL_NAMES = ['work_state_write', 'work_state_read'] as const;

const workStateToolNameSet = new Set<string>(WORK_STATE_TOOL_NAMES);

/**
 * With CLAUDE_MEM_WORK_STATE_ENABLED=false the work_state_* tools are not
 * advertised: their descriptions ask the agent to use them as its canonical
 * to-do list, which a host that tracks work its own way does not want (#4606).
 */
export function withoutDisabledWorkStateTools<T extends { name: string }>(
  advertisedTools: readonly T[],
  workStateEnabled: boolean
): T[] {
  if (workStateEnabled) {
    return [...advertisedTools];
  }
  return advertisedTools.filter((tool) => !workStateToolNameSet.has(tool.name));
}

export const TEAMBRAIN_TOOL_NAMES = ['team_brief', 'team_search', 'team_connections', 'team_requests', 'team_request_answer', 'team_guardrails', 'team_set_guardrails', 'team_backfill'] as const;

const teamBrainToolNameSet = new Set<string>(TEAMBRAIN_TOOL_NAMES);

/**
 * The team_* tools are advertised only once this install has joined a
 * TeamBrain team (CLAUDE_MEM_TEAMBRAIN_URL set): before that they could only
 * answer that TeamBrain is not set up.
 */
export function withoutUnjoinedTeamBrainTools<T extends { name: string }>(
  advertisedTools: readonly T[],
  teamBrainJoined: boolean
): T[] {
  if (teamBrainJoined) {
    return [...advertisedTools];
  }
  return advertisedTools.filter((tool) => !teamBrainToolNameSet.has(tool.name));
}

export const REPO_INDEX_TOOL_NAMES = ['repo_index_trace'] as const;

const repoIndexToolNameSet = new Set<string>(REPO_INDEX_TOOL_NAMES);

/**
 * repo_index_trace is opt-in: advertise it only once the user has enrolled a
 * local workspace with recall enabled.
 */
export function withoutUnenrolledRepoIndexTools<T extends { name: string }>(
  advertisedTools: readonly T[],
  repoIndexEnabled: boolean
): T[] {
  if (repoIndexEnabled) {
    return [...advertisedTools];
  }
  return advertisedTools.filter((tool) => !repoIndexToolNameSet.has(tool.name));
}
