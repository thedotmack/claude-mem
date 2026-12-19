import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// The server rejects a longer generationKey: z.string().min(1).max(200) in
// src/server/routes/v1/ServerV1PostgresRoutes.ts (POST /v1/memories).
const SERVER_GENERATION_KEY_MAX_LENGTH = 200;
const GENERATION_KEY_PREFIX = 'dify:';

type WorkflowNode = { id: string; data: Record<string, any> };
type WorkflowEdge = { source: string; target: string };

const workflowPath = join(import.meta.dir, '../../examples/dify/memory.workflow.yml');
const workflow = Bun.YAML.parse(readFileSync(workflowPath, 'utf8')) as any;
const nodes: WorkflowNode[] = workflow.workflow.graph.nodes;
const edges: WorkflowEdge[] = workflow.workflow.graph.edges;
const nodeById = (id: string) => {
  const node = nodes.find(candidate => candidate.id === id);
  if (!node) throw new Error(`Dify workflow has no node "${id}"`);
  return node;
};

describe('Dify memory workflow example', () => {
  it('reads the server address, project and key from environment variables, with the key as an empty secret', () => {
    const variables = Object.fromEntries(workflow.workflow.environment_variables.map((variable: any) => [variable.name, variable]));
    expect(Object.keys(variables).sort()).toEqual(['CLAUDE_MEM_API_KEY', 'CLAUDE_MEM_BASE_URL', 'CLAUDE_MEM_PROJECT_ID']);
    expect(variables.CLAUDE_MEM_API_KEY.value_type).toBe('secret');
    expect(variables.CLAUDE_MEM_API_KEY.value).toBe('');
  });

  it('posts search and save to the server with bearer auth, TLS verification and no automatic retry', () => {
    const httpNodes = nodes.filter(node => node.data.type === 'http-request');
    expect(httpNodes.map(node => node.id).sort()).toEqual(['save', 'search']);
    for (const [id, path] of [['search', '/v1/search'], ['save', '/v1/memories']] as const) {
      const { data } = nodeById(id);
      expect(data.method).toBe('post');
      expect(data.url).toBe(`{{#env.CLAUDE_MEM_BASE_URL#}}${path}`);
      expect(data.authorization).toEqual({ type: 'api-key', config: { type: 'bearer', api_key: '{{#env.CLAUDE_MEM_API_KEY#}}' } });
      expect(data.ssl_verify).toBe(true);
      expect(data.retry_config.retry_enabled).toBe(false);
    }
  });

  it('keeps the prefixed request ID within the server generationKey limit', () => {
    const requestId = nodeById('start').data.variables.find((variable: any) => variable.variable === 'request_id');
    expect(GENERATION_KEY_PREFIX.length + requestId.max_length).toBeLessThanOrEqual(SERVER_GENERATION_KEY_MAX_LENGTH);
    expect(nodeById('prepare').data.code).toContain(`"generationKey": f"${GENERATION_KEY_PREFIX}{request_id}"`);
  });

  it('runs as one chain, so the save cannot run unless the recall step passed', () => {
    expect(edges).toHaveLength(nodes.length - 1);
    const order = ['start'];
    while (order.length <= edges.length) {
      const outgoing = edges.filter(edge => edge.source === order[order.length - 1]);
      expect(outgoing).toHaveLength(1);
      order.push(outgoing[0].target);
    }
    expect(order).toEqual(['start', 'prepare', 'search', 'recall', 'save', 'receipt', 'end']);
  });

  it('stops with a clear message when the search response is not from Claude-Mem Server', () => {
    const recallCode: string = nodeById('recall').data.code;
    expect(recallCode).not.toContain('["observations"]');
    expect(recallCode).toContain('.get("observations")');
    expect(recallCode).toContain('Point CLAUDE_MEM_BASE_URL at the server, not the local worker.');
  });
});
