// SPDX-License-Identifier: Apache-2.0
//
// Phase 8 — verifies the new /v1/memories, /v1/search, /v1/context, and
// /v1/jobs/:id REST endpoints behave the way the MCP `observation_*` tools
// expect, and verifies the ServerClient (which the MCP tools use) hits
// those endpoints end-to-end.
//
// Postgres-gated: requires CLAUDE_MEM_TEST_POSTGRES_URL.

import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import pg from 'pg';
import { Server } from '../../../src/services/server/Server.js';
import { ServerV1PostgresRoutes } from '../../../src/server/routes/v1/ServerV1PostgresRoutes.js';
import {
  bootstrapServerPostgresSchema,
  createPostgresStorageRepositories,
  type PostgresPoolClient,
  type PostgresStorageRepositories,
} from '../../../src/storage/postgres/index.js';
import { DisabledServerQueueManager } from '../../../src/server/runtime/types.js';
import { ServerClient } from '../../../src/services/hooks/server-client.js';
import { logger } from '../../../src/utils/logger.js';
import { quoteIdentifier, newApiKey } from '../../sdk/pg-isolation.js';

const testDatabaseUrl = process.env.CLAUDE_MEM_TEST_POSTGRES_URL;

describe('Phase 8 MCP-backing REST endpoints (/v1/memories, /v1/search, /v1/context, /v1/jobs/:id)', () => {
  if (!testDatabaseUrl) {
    it.skip('requires CLAUDE_MEM_TEST_POSTGRES_URL', () => {});
    return;
  }

  let pool: pg.Pool;
  let client: PostgresPoolClient;
  let schemaName: string;
  let storage: PostgresStorageRepositories;
  let server: Server;
  let port: number;
  let teamId: string;
  let projectId: string;
  let apiKeyRaw: string;
  let loggerSpies: ReturnType<typeof spyOn>[] = [];

  beforeEach(async () => {
    loggerSpies = [
      spyOn(logger, 'info').mockImplementation(() => {}),
      spyOn(logger, 'warn').mockImplementation(() => {}),
      spyOn(logger, 'error').mockImplementation(() => {}),
      spyOn(logger, 'debug').mockImplementation(() => {}),
    ];
    pool = new pg.Pool({ connectionString: testDatabaseUrl });
    client = await pool.connect();
    schemaName = `cm_phase8_routes_${crypto.randomUUID().replaceAll('-', '_')}`;
    await client.query(`CREATE SCHEMA ${quoteIdentifier(schemaName)}`);
    await client.query(`SET search_path TO ${quoteIdentifier(schemaName)}`);
    await bootstrapServerPostgresSchema(client);
    pool.on('connect', (poolClient) => {
      poolClient.query(`SET search_path TO ${quoteIdentifier(schemaName)}`).catch(() => {});
    });
    storage = createPostgresStorageRepositories(client);

    const team = await storage.teams.create({ name: 'team' });
    const project = await storage.projects.create({ teamId: team.id, name: 'p' });
    teamId = team.id;
    projectId = project.id;

    const { raw, hash } = newApiKey();
    apiKeyRaw = raw;
    await storage.auth.createApiKey({
      keyHash: hash,
      teamId,
      projectId,
      actorId: 'test',
      scopes: ['memories:read', 'memories:write'],
    });

    server = new Server({
      getInitializationComplete: () => true,
      getMcpReady: () => true,
      onShutdown: mock(() => Promise.resolve()),
      onRestart: mock(() => Promise.resolve()),
      workerPath: '/test/worker.cjs',
      runtime: 'server-beta',
      getAiStatus: () => ({ provider: 'disabled', authMethod: 'api-key', lastInteraction: null }),
    });
    server.registerRoutes(new ServerV1PostgresRoutes({
      pool: pool as never,
      queueManager: new DisabledServerQueueManager('disabled in tests'),
      authMode: 'api-key',
      // Capture-only queue stub so /v1/events succeeds without BullMQ.
      getEventQueue: () => ({
        async add() {},
        async getJob() { return null; },
        async remove() {},
      }) as never,
      getSummaryQueue: () => ({
        async add() {},
        async getJob() { return null; },
        async remove() {},
      }) as never,
    }));
    server.finalizeRoutes();
    await server.listen(0, '127.0.0.1');
    const address = server.getHttpServer()?.address();
    if (!address || typeof address === 'string') throw new Error('no port');
    port = address.port;
  });

  afterEach(async () => {
    try { await server.close(); } catch (error: unknown) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code !== 'ERR_SERVER_NOT_RUNNING') throw error;
    }
    await client.query(`DROP SCHEMA IF EXISTS ${quoteIdentifier(schemaName)} CASCADE`);
    client.release();
    await pool.end();
    loggerSpies.forEach(spy => spy.mockRestore());
    mock.restore();
  });

  function buildClient(): ServerClient {
    return new ServerClient({
      serverBaseUrl: `http://127.0.0.1:${port}`,
      apiKey: apiKeyRaw,
    });
  }

  it('observation_add path: POST /v1/memories inserts an observation without enqueuing generation', async () => {
    const c = buildClient();
    const before = await pool.query(`SELECT count(*)::int AS n FROM observation_generation_jobs`);
    const result = await c.addObservation({
      projectId,
      content: 'Manual observation about login bug',
      kind: 'manual',
      metadata: { tag: 'mcp' },
    });
    expect(result.memory.id).toBeTruthy();
    expect(result.memory.projectId).toBe(projectId);
    expect(result.memory.content).toBe('Manual observation about login bug');

    const obsCount = await pool.query(`SELECT count(*)::int AS n FROM observations`);
    expect(obsCount.rows[0]?.n).toBe(1);

    // Anti-pattern guard: /v1/memories MUST NOT create a generation job.
    const after = await pool.query(`SELECT count(*)::int AS n FROM observation_generation_jobs`);
    expect(after.rows[0]?.n).toBe(before.rows[0]?.n);
  });

  it('recalls an explicitly saved checklist over HTTP MCP with a project-scoped read key', async () => {
    const content = 'OutSystems demo checklist: run smoke tests before publishing the release.';
    const input = { projectId, content, kind: 'manual', generationKey: 'outsystems-demo-checklist-1' };
    const save = () => fetch(`http://127.0.0.1:${port}/v1/memories`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKeyRaw}` },
      body: JSON.stringify(input),
    });
    const first = await save();
    expect(first.status).toBe(201);
    const { memory } = await first.json() as { memory: { id: string } };
    const repeated = await save();
    expect(repeated.status).toBe(200);
    expect(await repeated.json()).toMatchObject({ memory: { id: memory.id }, existing: true });

    const other = await storage.projects.create({ teamId, name: 'other' });
    const { raw, hash } = newApiKey();
    await storage.auth.createApiKey({
      keyHash: hash, teamId, projectId, actorId: 'outsystems-test', scopes: ['memories:read'],
    });
    const reader = new Client({ name: 'outsystems-workflow-contract', version: '1' });
    try {
      await reader.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/v1/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${raw}` } },
      }));
      const recall = (id: string) => reader.callTool({
        name: 'get_observations', arguments: { projectId: id, ids: [memory.id] },
      });
      const saved = await recall(projectId);
      expect(saved.isError).not.toBe(true);
      expect(JSON.stringify(saved.content)).toContain(content);
      const rejected = await recall(other.id);
      expect(rejected.isError).toBe(true);
      expect(JSON.stringify(rejected.content)).not.toContain(content);
    } finally {
      await reader.close();
    }
  });

  it('observation_record_event path: POST /v1/events creates event row + outbox row atomically', async () => {
    const c = buildClient();
    const result = await c.recordEvent({
      projectId,
      sourceType: 'api',
      eventType: 'mcp_test_event',
      occurredAtEpoch: Date.now(),
      payload: { hello: 'world' },
    });
    expect(result.event.id).toBeTruthy();

    const eventRows = await pool.query(`SELECT id, project_id FROM agent_events`);
    expect(eventRows.rows).toHaveLength(1);

    // The outbox row should exist because ?generate defaults to true.
    const jobRows = await pool.query(
      `SELECT id, source_type, status FROM observation_generation_jobs WHERE source_type = 'agent_event'`,
    );
    expect(jobRows.rows).toHaveLength(1);
    expect(jobRows.rows[0]?.status).toBe('queued');
  });

  it('observation_search path: POST /v1/search returns FTS-ranked observations from PostgresObservationRepository', async () => {
    // Seed two observations directly via REST so we exercise the same write path.
    const c = buildClient();
    const inserted = await c.addObservation({ projectId, content: 'Refactored authentication middleware to use JWT verification', kind: 'manual' });
    await c.addObservation({ projectId, content: 'Fixed flaky test in payment processing', kind: 'manual' });

    const matches = await c.searchObservations({ projectId, query: 'authentication', limit: 10 });
    expect(matches.observations.length).toBeGreaterThanOrEqual(1);
    expect(matches.observations[0]?.content).toContain('authentication');
    expect(matches.observations.some(observation => observation.id === inserted.memory.id)).toBe(true);

    const noMatches = await c.searchObservations({ projectId, query: 'nonexistent_xyz_term', limit: 10 });
    expect(noMatches.observations).toHaveLength(0);
  });

  it('observation_context path: POST /v1/context returns observations + concatenated context', async () => {
    const c = buildClient();
    await c.addObservation({ projectId, content: 'first observation about deployment pipeline', kind: 'manual' });
    await c.addObservation({ projectId, content: 'second observation about deployment pipeline', kind: 'manual' });

    const result = await c.contextObservations({ projectId, query: 'deployment', limit: 5 });
    expect(result.observations.length).toBeGreaterThanOrEqual(2);
    expect(result.context).toContain('deployment pipeline');
    // Context joins observations with a blank line.
    expect(result.context.split('\n\n').length).toBeGreaterThanOrEqual(2);
  });

  it('observation_generation_status path: GET /v1/jobs/:id returns the same payload as REST', async () => {
    const c = buildClient();
    const recorded = await c.recordEvent({
      projectId,
      sourceType: 'api',
      eventType: 'mcp_status_test',
      occurredAtEpoch: Date.now(),
    });
    const jobId = (recorded.generationJob as { id: string } | undefined)?.id;
    expect(jobId).toBeTruthy();

    const status = await c.getJobStatus(jobId!);
    expect(status.generationJob.id).toBe(jobId);
    expect(status.generationJob.status).toBe('queued');

    // Compare with the raw HTTP response — same payload contract.
    const raw = await fetch(`http://127.0.0.1:${port}/v1/jobs/${encodeURIComponent(jobId!)}`, {
      headers: { Authorization: `Bearer ${apiKeyRaw}` },
    });
    expect(raw.status).toBe(200);
    const rawJson = await raw.json();
    expect(rawJson.generationJob.id).toBe(jobId);
  });

  it('Smart REST stages keep anchors and selected IDs scoped and validate inputs', async () => {
    const own = await storage.observations.create({ projectId, teamId, content: 'Smart recall own observation' });
    const foreignTeam = await storage.teams.create({ name: 'foreign Smart team' });
    const foreignProject = await storage.projects.create({ teamId: foreignTeam.id, name: 'foreign Smart project' });
    const foreign = await storage.observations.create({ projectId: foreignProject.id, teamId: foreignTeam.id, content: 'private foreign record' });
    const request = (path: string, body: unknown) => fetch(`http://127.0.0.1:${port}${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKeyRaw}` }, body: JSON.stringify(body),
    });
    const context = await request('/v1/timeline', { projectId, anchorId: own.id, depthBefore: 0, depthAfter: 0 });
    expect(context.status).toBe(200);
    expect((await context.json()).observations.map((row: { id: string }) => row.id)).toEqual([own.id]);
    const selected = await request('/v1/observations/batch', { projectId, ids: [own.id, foreign.id, 'missing'] });
    expect((await selected.json()).observations.map((row: { id: string }) => row.id)).toEqual([own.id]);
    for (const anchorId of [foreign.id, 'missing']) {
      expect((await (await request('/v1/timeline', { projectId, anchorId })).json()).observations).toEqual([]);
    }
    expect((await request('/v1/timeline', { projectId: foreignProject.id, anchorId: foreign.id })).status).toBe(403);
    expect((await request('/v1/observations/batch', { projectId: foreignProject.id, ids: [foreign.id] })).status).toBe(403);
    expect((await request('/v1/timeline', { projectId, anchorId: own.id, depthBefore: 21 })).status).toBe(400);
    expect((await request('/v1/timeline', { projectId })).status).toBe(400);
    expect((await request('/v1/observations/batch', { projectId, ids: [] })).status).toBe(400);
    const unauthenticated = await fetch(`http://127.0.0.1:${port}/v1/timeline`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ projectId, anchorId: own.id }) });
    expect(unauthenticated.status).toBe(401);
  });

  it('cross-tenant request to /v1/search is rejected', async () => {
    // Create a foreign project under a different team.
    const otherTeam = await storage.teams.create({ name: 'foreign' });
    const otherProject = await storage.projects.create({ teamId: otherTeam.id, name: 'foreign-p' });

    const c = buildClient();
    let caught: unknown;
    try {
      await c.searchObservations({ projectId: otherProject.id, query: 'anything' });
    } catch (error) {
      caught = error;
    }
    // The api-key is scoped to `projectId`; foreign access yields 403.
    expect(String(caught)).toContain('403');
  });
});
