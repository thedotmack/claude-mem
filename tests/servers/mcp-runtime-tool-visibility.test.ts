import { describe, it, expect } from 'bun:test';
import {
  getAdvertisedMcpToolsForRuntime,
  REPO_INDEX_TOOL_NAMES,
  SERVER_BETA_ONLY_TOOL_NAMES,
  withoutUnenrolledRepoIndexTools,
  WORKER_ONLY_TOOL_NAMES,
} from '../../src/servers/mcp-tool-visibility.js';

const allTools = [
  { name: 'search', description: '', inputSchema: {} },
  { name: 'timeline', description: '', inputSchema: {} },
  { name: 'get_observations', description: '', inputSchema: {} },
  { name: 'observation_add', description: '', inputSchema: {} },
  { name: 'observation_record_event', description: '', inputSchema: {} },
  { name: 'observation_search', description: '', inputSchema: {} },
  { name: 'observation_context', description: '', inputSchema: {} },
  { name: 'observation_generation_status', description: '', inputSchema: {} },
  { name: 'memory_add', description: '', inputSchema: {} },
  { name: 'memory_search', description: '', inputSchema: {} },
  { name: 'memory_context', description: '', inputSchema: {} },
  { name: 'smart_search', description: '', inputSchema: {} },
  { name: 'get_tool_uses', description: '', inputSchema: {} },
  { name: 'save_memory', description: '', inputSchema: {} },
  { name: 'dumb_search', description: '', inputSchema: {} },
  { name: 'get_review_stack', description: '', inputSchema: {} },
  { name: 'reobserve_transcript', description: '', inputSchema: {} },
  { name: 'save_meta_observation', description: '', inputSchema: {} },
  { name: 'get_transcript_segment', description: '', inputSchema: {} },
  { name: 'import_review_cards', description: '', inputSchema: {} },
  { name: 'work_state_write', description: '', inputSchema: {} },
  { name: 'work_state_read', description: '', inputSchema: {} },
  { name: 'team_brief', description: '', inputSchema: {} },
  { name: 'team_search', description: '', inputSchema: {} },
  { name: 'team_connections', description: '', inputSchema: {} },
  { name: 'team_requests', description: '', inputSchema: {} },
  { name: 'team_request_answer', description: '', inputSchema: {} },
  { name: 'team_guardrails', description: '', inputSchema: {} },
  { name: 'team_set_guardrails', description: '', inputSchema: {} },
  { name: 'team_backfill', description: '', inputSchema: {} },
  { name: 'repo_index_trace', description: '', inputSchema: {} },
  { name: 'top_of_mind', description: '', inputSchema: {} },
  { name: 'top_of_mind_mark', description: '', inputSchema: {} },
];

describe('MCP runtime-aware tool visibility', () => {
  it('base-fails/head-passes: worker hides server-beta-only tool names', () => {
    const workerTools = getAdvertisedMcpToolsForRuntime(allTools, 'worker');
    const names = new Set(workerTools.map(tool => tool.name));

    for (const toolName of SERVER_BETA_ONLY_TOOL_NAMES) {
      expect(names.has(toolName)).toBe(false);
    }
  });

  it('base-fails/head-passes: server runtime keeps server-beta-only tool names', () => {
    const serverTools = getAdvertisedMcpToolsForRuntime(allTools, 'server');
    const names = new Set(serverTools.map(tool => tool.name));

    for (const toolName of SERVER_BETA_ONLY_TOOL_NAMES) {
      expect(names.has(toolName)).toBe(true);
    }
  });

  it('server runtime hides worker-only tools that always refuse it', () => {
    const names = new Set(getAdvertisedMcpToolsForRuntime(allTools, 'server').map(tool => tool.name));

    for (const toolName of WORKER_ONLY_TOOL_NAMES) {
      expect(names.has(toolName)).toBe(false);
    }
    expect(names.has('search')).toBe(true);
    expect(names.has('observation_search')).toBe(true);
    expect(names.has('save_memory')).toBe(false);
    expect(names.has('get_tool_uses')).toBe(false);
  });

  it('worker runtime keeps worker-only tools', () => {
    const names = new Set(getAdvertisedMcpToolsForRuntime(allTools, 'worker').map(tool => tool.name));

    expect([...names]).toEqual(expect.arrayContaining([...WORKER_ONLY_TOOL_NAMES]));
  });

  it('worker runtime still advertises core MCP worker tools', () => {
    const workerTools = getAdvertisedMcpToolsForRuntime(allTools, 'worker');
    const names = new Set(workerTools.map(tool => tool.name));

    expect(names.has('search')).toBe(true);
    expect(names.has('timeline')).toBe(true);
    expect(names.has('get_observations')).toBe(true);
    expect(names.has('smart_search')).toBe(true);
  });

  it('hides opt-in repo_index_trace until the user enrolls a workspace with recall', () => {
    const hidden = new Set(withoutUnenrolledRepoIndexTools(allTools, false).map(tool => tool.name));
    for (const toolName of REPO_INDEX_TOOL_NAMES) {
      expect(hidden.has(toolName)).toBe(false);
    }
    const shown = new Set(withoutUnenrolledRepoIndexTools(allTools, true).map(tool => tool.name));
    for (const toolName of REPO_INDEX_TOOL_NAMES) {
      expect(shown.has(toolName)).toBe(true);
    }
  });

});
