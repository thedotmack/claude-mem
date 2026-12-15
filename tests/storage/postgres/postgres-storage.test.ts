import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import pg from 'pg';
import {
  SERVER_POSTGRES_TABLES,
  bootstrapServerPostgresSchema,
  buildObservationGenerationKey,
  createPostgresStorageRepositories,
  usesBm25Index,
  type PostgresPoolClient,
  type PostgresStorageRepositories
} from '../../../src/storage/postgres/index.js';
import { quoteIdentifier } from '../../sdk/pg-isolation.js';

const testDatabaseUrl = process.env.CLAUDE_MEM_TEST_POSTGRES_URL;

describe('server beta postgres schema bootstrap', () => {
  it('acquires and releases a client when bootstrapping from a pool', async () => {
    const queries: string[] = [];
    let released = false;
    const pool = {
      totalCount: 0,
      idleCount: 0,
      waitingCount: 0,
      async connect() {
        return {
          release(): void {
            released = true;
          },
          async query(text: string) {
            queries.push(text);
            return { rows: [], rowCount: 0 };
          }
        };
      },
      async query(): Promise<never> {
        throw new Error('pool query should not be used for schema bootstrap');
      }
    };

    await bootstrapServerPostgresSchema(pool);

    expect(queries[0]).toBe('BEGIN');
    expect(queries.at(-1)).toBe('COMMIT');
    expect(released).toBe(true);
  });

  it('uses an already-connected pool client without reconnecting it', async () => {
    const queries: string[] = [];
    const client = {
      async connect(): Promise<never> {
        throw new Error('client should not reconnect');
      },
      release(): void {},
      async query(text: string) {
        queries.push(text);
        return { rows: [], rowCount: 0 };
      }
    } as unknown as PostgresPoolClient;

    await bootstrapServerPostgresSchema(client);

    expect(queries[0]).toBe('BEGIN');
    expect(queries.at(-1)).toBe('COMMIT');
  });

  it('bootstraps platform-scoped server session identity indexes', async () => {
    const queries: string[] = [];
    const client = {
      async query(text: string) {
        queries.push(text);
        return { rows: [], rowCount: 0 };
      }
    };

    await bootstrapServerPostgresSchema(client);

    const schemaSql = queries.find(query => query.includes('CREATE TABLE IF NOT EXISTS server_sessions'));
    expect(schemaSql).toBeDefined();
    expect(schemaSql).not.toContain('UNIQUE (project_id, external_session_id)');
    expect(schemaSql).toContain('DROP CONSTRAINT IF EXISTS server_sessions_project_id_external_session_id_key');
    expect(schemaSql).toContain('idx_server_sessions_external_session_legacy');
    expect(schemaSql).toContain('idx_server_sessions_external_session_platform');
    expect(schemaSql).toContain('DROP INDEX IF EXISTS idx_server_sessions_content_session');
    expect(schemaSql).toContain('idx_server_sessions_content_session_platform');
  });
});

describe('server beta postgres observation storage', () => {
  if (!testDatabaseUrl) {
    it.skip('requires explicit CLAUDE_MEM_TEST_POSTGRES_URL for Postgres integration tests', () => {});
    return;
  }

  const pool = new pg.Pool({ connectionString: testDatabaseUrl });
  let client: PostgresPoolClient;
  let schemaName: string;
  let storage: PostgresStorageRepositories;

  beforeEach(async () => {
    client = await pool.connect();
    schemaName = `cm_pg_test_${crypto.randomUUID().replaceAll('-', '_')}`;
    await client.query(`CREATE SCHEMA ${quoteIdentifier(schemaName)}`);
    await client.query(`SET search_path TO ${quoteIdentifier(schemaName)}`);
    await bootstrapServerPostgresSchema(client);
    storage = createPostgresStorageRepositories(client);
  });

  afterEach(async () => {
    if (client) {
      await client.query(`DROP SCHEMA IF EXISTS ${quoteIdentifier(schemaName)} CASCADE`);
      client.release();
    }
  });

  it('creates the Phase 1 schema idempotently', async () => {
    await bootstrapServerPostgresSchema(client);

    const result = await client.query<{ table_name: string }>(
      `
        SELECT table_name
        FROM information_schema.tables
        WHERE table_schema = $1
      `,
      [schemaName]
    );
    const tables = new Set(result.rows.map(row => row.table_name));

    for (const table of SERVER_POSTGRES_TABLES) {
      expect(tables.has(table)).toBe(true);
    }
  });

  it('enforces project/team ownership for project-scoped writes', async () => {
    const teamA = await storage.teams.create({ name: 'Team A' });
    const teamB = await storage.teams.create({ name: 'Team B' });
    const projectA = await storage.projects.create({ teamId: teamA.id, name: 'Project A' });

    await expect(storage.projects.create({ teamId: 'missing-team', name: 'Invalid' })).rejects.toThrow();
    await expect(storage.sessions.create({
      projectId: projectA.id,
      teamId: teamB.id
    })).rejects.toThrow(/project_id must belong to team_id/);
  });

  it('requires a Library output and its session to belong to the same project', async () => {
    const { project, session } = await createFixtureScope(storage);
    const other = await storage.projects.create({ teamId: project.teamId, name: 'Other project' });
    const insert = (projectId: string) => client.query(
      `INSERT INTO library_outputs (project_id, asset_id, server_session_id, producer_id, event_at, metadata)
       VALUES ($1, 'asset', $2, 'producer', 1, '{}') RETURNING asset_id`,
      [projectId, session.id],
    );
    expect((await insert(project.id)).rows).toEqual([{ asset_id: 'asset' }]);
    await expect(insert(other.id)).rejects.toMatchObject({
      code: '23503', constraint: 'library_outputs_project_session_fk',
    });
  });

  it('upgrades populated Library tables without reassigning a legacy cross-project output', async () => {
    const { project, session } = await createFixtureScope(storage);
    const other = await storage.projects.create({ teamId: project.teamId, name: 'Sibling' });
    await client.query('DROP TABLE library_native_requests');
    await client.query('ALTER TABLE library_turn_permissions DROP COLUMN request_text,DROP COLUMN request_key_id,DROP COLUMN request_proof,DROP COLUMN requires_binding');
    await client.query('ALTER TABLE library_outputs DROP COLUMN inspection,DROP COLUMN bound_request_digest,DROP COLUMN explicit_request');
    await client.query(`ALTER TABLE library_outputs DROP COLUMN request_started_at, DROP CONSTRAINT library_outputs_project_session_fk,
      ADD CONSTRAINT library_outputs_server_session_id_fkey FOREIGN KEY (server_session_id)
        REFERENCES server_sessions(id) ON DELETE CASCADE`);
    await client.query('INSERT INTO library_turn_permissions(server_session_id, starts_at, permitted) VALUES ($1, 10, true), ($1, 20, true)', [session.id]);
    await client.query(`INSERT INTO library_outputs(project_id,server_session_id,asset_id,producer_id,event_at,metadata)
      VALUES ($1,$3,'valid','origin',12,'{}'), ($2,$3,'ambiguous','origin',12,'{}'), ($1,$3,'late','origin',22,'{}')`, [project.id,other.id,session.id]);
    await bootstrapServerPostgresSchema(client);
    const bindings = await client.query('SELECT asset_id, request_started_at::integer FROM library_outputs ORDER BY asset_id');
    expect(bindings.rows).toEqual([{asset_id:'ambiguous',request_started_at:null},{asset_id:'late',request_started_at:null},{asset_id:'valid',request_started_at:10}]);
    expect((await client.query('SELECT 1 FROM library_outputs WHERE explicit_request OR inspection IS NOT NULL OR bound_request_digest IS NOT NULL')).rows).toEqual([]);
    expect((await client.query('SELECT 1 FROM library_turn_permissions WHERE requires_binding OR request_key_id IS NOT NULL OR request_text IS NOT NULL OR request_proof IS NOT NULL')).rows).toEqual([]);
    expect((await client.query('SELECT 1 FROM library_native_requests')).rows).toEqual([]);
    await expect(client.query("UPDATE library_outputs SET project_id=$1 WHERE asset_id='valid'", [other.id]))
      .rejects.toMatchObject({code:'23503',constraint:'library_outputs_project_session_fk'});
    // The old session still owns erasure of both rows.
    await client.query('DELETE FROM server_sessions WHERE id=$1', [session.id]);
    expect((await client.query('SELECT asset_id FROM library_outputs')).rows).toEqual([]);
    await bootstrapServerPostgresSchema(client);
    const rule = await client.query(`SELECT convalidated FROM pg_constraint WHERE conrelid='library_outputs'::regclass
      AND conname='library_outputs_project_session_fk'`);
    expect(rule.rows).toEqual([{convalidated:true}]);
  });

  it('stores agent events whose payload carries NUL bytes from binary tool output', async () => {
    const { project, session } = await createFixtureScope(storage);
    const event = await storage.agentEvents.create({
      projectId: project.id,
      teamId: project.teamId,
      serverSessionId: session.id,
      sourceAdapter: 'claude-code',
      eventType: 'tool_use',
      payload: { tool_response: { stdout: '\x7fELF\u0002\u0000\u0000end' } },
      occurredAt: new Date('2026-11-23T23:00:00.000Z')
    });
    expect((event.payload as { tool_response: { stdout: string } }).tool_response.stdout).toBe('\x7fELF\u0002end');
  });

  it('deduplicates agent events with deterministic idempotency keys when source event IDs are omitted', async () => {
    const { project, session } = await createFixtureScope(storage);
    const occurredAt = new Date('2026-05-07T20:00:00.000Z');
    const payload = { message: 'same payload', nested: { b: 2, a: 1 } };

    const first = await storage.agentEvents.create({
      projectId: project.id,
      teamId: project.teamId,
      serverSessionId: session.id,
      sourceAdapter: 'claude-code',
      eventType: 'user_prompt',
      payload,
      occurredAt
    });
    const second = await storage.agentEvents.create({
      projectId: project.id,
      teamId: project.teamId,
      serverSessionId: session.id,
      sourceAdapter: 'claude-code',
      eventType: 'user_prompt',
      payload: { nested: { a: 1, b: 2 }, message: 'same payload' },
      occurredAt
    });
    const withNativeId = await storage.agentEvents.create({
      projectId: project.id,
      teamId: project.teamId,
      sourceAdapter: 'cursor',
      sourceEventId: 'event-1',
      eventType: 'tool_call',
      payload: { one: true },
      occurredAt
    });
    const duplicateNativeId = await storage.agentEvents.create({
      projectId: project.id,
      teamId: project.teamId,
      sourceAdapter: 'cursor',
      sourceEventId: 'event-1',
      eventType: 'tool_call',
      payload: { two: true },
      occurredAt
    });

    expect(second.id).toBe(first.id);
    expect(second.idempotencyKey).toBe(first.idempotencyKey);
    expect(duplicateNativeId.id).toBe(withNativeId.id);
  });

  it('keeps completed generation state when a session creation is replayed', async () => {
    const { project } = await createFixtureScope(storage);
    const request = { projectId: project.id, teamId: project.teamId, contentSessionId: 'replay' };
    const first = await storage.sessions.create(request);
    await storage.sessions.markGenerationCompleted({ ...request, id: first.id });
    const replay = await storage.sessions.create(request);
    expect(replay.id).toBe(first.id);
    expect(replay.generationStatus).toBe('completed');
    const explicit = await storage.sessions.create({ ...request, generationStatus: 'processing' });
    expect(explicit.generationStatus).toBe('processing');
  });

  it('links an initially unscoped event when its session becomes known on redelivery', async () => {
    const { project, session } = await createFixtureScope(storage);
    const scope = { projectId: project.id, teamId: project.teamId };
    const input = {
      ...scope, contentSessionId: 'local-session', sourceAdapter: 'hook',
      eventType: 'tool_use', occurredAt: new Date('2026-05-07T20:00:00Z')
    };
    const first = await storage.agentEvents.create(input);
    expect(first.serverSessionId).toBeNull();
    const linked = await storage.agentEvents.create({ ...input, serverSessionId: session.id });
    expect(linked.id).toBe(first.id);
    expect(linked.serverSessionId).toBe(session.id);
    const other = await storage.sessions.create(scope);
    const replay = await storage.agentEvents.create({ ...input, serverSessionId: other.id });
    expect(replay.serverSessionId).toBe(session.id);
    expect(await storage.agentEvents.listByProject({ ...scope, serverSessionId: session.id })).toHaveLength(1);
  });

  it('creates observations, searches content, links sources, and preserves generation retry idempotency', async () => {
    const { project, session, event, eventJob } = await createFixtureScopeWithEventJob(storage);
    const generationKey = buildObservationGenerationKey({
      generationJobId: eventJob.id,
      parsedObservationIndex: 0,
      content: 'Postgres is the canonical observation store'
    });

    const observation = await storage.observations.create({
      projectId: project.id,
      teamId: project.teamId,
      serverSessionId: session.id,
      content: 'Postgres is the canonical observation store',
      generationKey,
      createdByJobId: eventJob.id,
      metadata: { generated: true }
    });
    const retry = await storage.observations.create({
      projectId: project.id,
      teamId: project.teamId,
      serverSessionId: session.id,
      content: 'Postgres is the canonical observation store',
      generationKey,
      createdByJobId: eventJob.id
    });
    const source = await storage.observationSources.addSource({
      observationId: observation.id,
      projectId: project.id,
      teamId: project.teamId,
      sourceType: 'agent_event',
      sourceId: event.id,
      generationJobId: eventJob.id
    });
    const duplicateSource = await storage.observationSources.addSource({
      observationId: observation.id,
      projectId: project.id,
      teamId: project.teamId,
      sourceType: 'agent_event',
      sourceId: event.id,
      generationJobId: eventJob.id
    });
    const search = await storage.observations.search({
      projectId: project.id,
      teamId: project.teamId,
      query: 'canonical observation'
    });

    expect(retry.id).toBe(observation.id);
    expect(source.id).toBe(duplicateSource.id);
    expect(search.map(item => item.id)).toContain(observation.id);
    await expect(storage.observationSources.listByObservationForScope({
      observationId: observation.id,
      projectId: project.id,
      teamId: project.teamId
    })).resolves.toHaveLength(1);
  });

  it('anchors context and selected details within both team and project scope', async () => {
    const own = await createFixtureScope(storage);
    const foreign = await createFixtureScope(storage);
    const sibling = await storage.projects.create({ teamId: own.project.teamId, name: 'sibling' });
    const created = [];
    for (const [index, scope] of [own.project, own.project, own.project, sibling, foreign.project].entries()) {
      const row = await storage.observations.create({ projectId: scope.id, teamId: scope.teamId, content: `record ${index}` });
      await client.query('UPDATE observations SET created_at = to_timestamp($2) WHERE id = $1', [row.id, 1000 + index]);
      created.push(row);
    }
    const scope = { projectId: own.project.id, teamId: own.project.teamId };
    expect((await storage.observations.timelineAround({ ...scope, anchorId: created[1].id, depthBefore: 1, depthAfter: 1 })).map(row => row.id))
      .toEqual(created.slice(0, 3).map(row => row.id));
    expect((await storage.observations.timelineAround({ ...scope, anchorId: created[1].id, depthBefore: 0, depthAfter: 0 })).map(row => row.id))
      .toEqual([created[1].id]);
    for (const anchorId of [created[3].id, created[4].id, 'missing']) {
      expect(await storage.observations.timelineAround({ ...scope, anchorId })).toEqual([]);
    }
    expect(await storage.observations.timelineAround({ ...scope, teamId: foreign.project.teamId, anchorId: created[1].id })).toEqual([]);
    expect((await storage.observations.getManyForScope({ ...scope, ids: [created[2].id, created[4].id, 'missing', created[0].id, created[2].id] })).map(row => row.id))
      .toEqual([created[2].id, created[0].id]);
    expect(await storage.observations.getManyForScope({ ...scope, teamId: foreign.project.teamId, ids: [created[1].id] })).toEqual([]);
    expect(await storage.observations.getManyForScope({ ...scope, ids: [] })).toEqual([]);
    await expect(storage.observations.timelineAround({ ...scope, anchorId: created[1].id, depthBefore: 21 })).rejects.toThrow('depth');
  });

  it('matches any term of a question, rare terms first, by bm25 on postgres-pgvector-textsearch', async () => {
    if (!usesBm25Index(client)) {
      // A server that preloads pg_textsearch must end up using it; only
      // Postgres without it may skip.
      const preload = await client.query<{ libs: string }>(`SELECT current_setting('shared_preload_libraries') AS libs`);
      expect(preload.rows[0]!.libs).not.toContain('pg_textsearch');
      console.warn('pg_textsearch is not installed and preloaded here; bm25 ranking not tested');
      return;
    }
    const team = await storage.teams.create({ name: 'team' });
    const project = await storage.projects.create({ teamId: team.id, name: 'project' });
    const create = (content: string) =>
      storage.observations.create({ projectId: project.id, teamId: team.id, content });
    const retry = await create('Raised the retry limit to five for the gateway client.');
    const changes = [
      await create('Change of plans: change the changelog format again.'),
      await create('Change the header font.'),
      await create('Change the footer colour.'),
    ];
    const lunch = await create('Lunch is at noon.');
    const search = async (query: string) =>
      (await storage.observations.search({ projectId: project.id, teamId: team.id, query })).map(o => o.id);

    // "change" is in three observations and "retry" and "limit" in one, so
    // the rare terms rank first; rows with no term are left out.
    const results = await search('when did we change the retry limit');
    expect(results[0]).toBe(retry.id);
    expect(new Set(results)).toEqual(new Set([retry.id, ...changes.map(o => o.id)]));
    expect(await search('retry pizza')).toEqual([retry.id]);

    // Web-search syntax keeps its meaning on the bm25 path: a quoted phrase,
    // an excluded -term and "or" filter as websearch_to_tsquery always did.
    expect(await search('"header font"')).toEqual([changes[1]!.id]);
    expect(await search('"font header"')).toEqual([]);
    expect(await search('retry -gateway')).toEqual([]);
    expect(new Set(await search('change -font'))).toEqual(new Set([changes[0]!.id, changes[2]!.id]));
    expect(new Set(await search('retry or lunch'))).toEqual(new Set([retry.id, lunch.id]));
  });

  it('scopes observation generation_key idempotency to project and team', async () => {
    const firstScope = await createFixtureScope(storage);
    const secondScope = await createFixtureScope(storage);
    const generationKey = 'shared-generation-key';

    const first = await storage.observations.create({
      projectId: firstScope.project.id,
      teamId: firstScope.project.teamId,
      content: 'First scoped generation key observation',
      generationKey
    });
    const retry = await storage.observations.create({
      projectId: firstScope.project.id,
      teamId: firstScope.project.teamId,
      content: 'First scoped generation key observation retry',
      generationKey
    });
    const second = await storage.observations.create({
      projectId: secondScope.project.id,
      teamId: secondScope.project.teamId,
      content: 'Second scoped generation key observation',
      generationKey
    });

    expect(retry.id).toBe(first.id);
    expect(second.id).not.toBe(first.id);
    expect(second.projectId).toBe(secondScope.project.id);
    expect(second.teamId).toBe(secondScope.project.teamId);
  });

  it('scopes observation source reads to the observation project and team', async () => {
    const { project, event, eventJob } = await createFixtureScopeWithEventJob(storage);
    const other = await createFixtureScope(storage);
    const observation = await storage.observations.create({
      projectId: project.id,
      teamId: project.teamId,
      content: 'Scoped observation source reader'
    });

    await storage.observationSources.addSource({
      observationId: observation.id,
      projectId: project.id,
      teamId: project.teamId,
      sourceType: 'agent_event',
      sourceId: event.id,
      generationJobId: eventJob.id
    });

    await expect(storage.observationSources.listByObservationForScope({
      observationId: observation.id,
      projectId: project.id,
      teamId: project.teamId
    })).resolves.toHaveLength(1);
    await expect(storage.observationSources.listByObservationForScope({
      observationId: observation.id,
      projectId: other.project.id,
      teamId: other.project.teamId
    })).resolves.toEqual([]);
  });

  it('does not mutate scoped observation source, job transition, or job event writes with the wrong scope', async () => {
    const { project, event, eventJob } = await createFixtureScopeWithEventJob(storage);
    const other = await createFixtureScope(storage);
    const observation = await storage.observations.create({
      projectId: project.id,
      teamId: project.teamId,
      content: 'Wrong-scope mutation guard'
    });

    await expect(storage.observationSources.addSource({
      observationId: observation.id,
      projectId: other.project.id,
      teamId: other.project.teamId,
      sourceType: 'agent_event',
      sourceId: event.id,
      generationJobId: eventJob.id
    })).rejects.toThrow(/observation_id/);
    await expect(storage.observationGenerationJobs.transitionStatus({
      id: eventJob.id,
      projectId: other.project.id,
      teamId: other.project.teamId,
      status: 'processing',
      lockedBy: 'wrong-scope-worker'
    })).resolves.toBeNull();
    await expect(storage.observationGenerationJobEvents.append({
      generationJobId: eventJob.id,
      projectId: other.project.id,
      teamId: other.project.teamId,
      eventType: 'processing',
      statusAfter: 'processing'
    })).rejects.toThrow(/generation_job_id must belong/);

    await expect(storage.observationSources.listByObservationForScope({
      observationId: observation.id,
      projectId: project.id,
      teamId: project.teamId
    })).resolves.toEqual([]);
    await expect(storage.observationGenerationJobs.getByIdForScope({
      id: eventJob.id,
      projectId: project.id,
      teamId: project.teamId
    })).resolves.toMatchObject({ status: 'queued', attempts: 0, lockedBy: null });
    await expect(storage.observationGenerationJobEvents.listByJobForScope({
      generationJobId: eventJob.id,
      projectId: project.id,
      teamId: project.teamId
    })).resolves.toEqual([]);
  });

  it('deduplicates sessions by deterministic identity when external session IDs are omitted', async () => {
    const { project } = await createFixtureScope(storage);

    const first = await storage.sessions.create({
      projectId: project.id,
      teamId: project.teamId,
      contentSessionId: 'content-session-1',
      agentId: 'agent-1',
      platformSource: 'claude-code',
      metadata: { first: true }
    });
    const second = await storage.sessions.create({
      projectId: project.id,
      teamId: project.teamId,
      contentSessionId: 'content-session-1',
      agentId: 'agent-1',
      platformSource: 'claude-code',
      metadata: { second: true }
    });

    expect(second.id).toBe(first.id);
    expect(second.idempotencyKey).toBe(first.idempotencyKey);
    expect(second.idempotencyKey).not.toBeNull();
  });

  it('scopes external session identity by normalized platform source when supplied', async () => {
    const { project } = await createFixtureScope(storage);
    const externalSessionId = 'shared-external-session-id';

    const cursor = await storage.sessions.create({
      projectId: project.id,
      teamId: project.teamId,
      externalSessionId,
      platformSource: 'Cursor',
    });
    const cursorAgain = await storage.sessions.create({
      projectId: project.id,
      teamId: project.teamId,
      externalSessionId,
      platformSource: 'cursor-cli',
    });
    const codex = await storage.sessions.create({
      projectId: project.id,
      teamId: project.teamId,
      externalSessionId,
      platformSource: 'Codex CLI',
    });
    const legacy = await storage.sessions.create({
      projectId: project.id,
      teamId: project.teamId,
      externalSessionId,
    });

    expect(cursorAgain.id).toBe(cursor.id);
    expect(cursor.platformSource).toBe('cursor');
    expect(codex.platformSource).toBe('codex');
    expect(legacy.platformSource).toBeNull();
    expect(codex.id).not.toBe(cursor.id);
    expect(legacy.id).not.toBe(cursor.id);
    expect(legacy.id).not.toBe(codex.id);
  });

  it('exposes scoped getters for auth-visible project resources', async () => {
    const { project, session, event, eventJob } = await createFixtureScopeWithEventJob(storage);
    const other = await createFixtureScope(storage);
    const observation = await storage.observations.create({
      projectId: project.id,
      teamId: project.teamId,
      serverSessionId: session.id,
      content: 'Scoped getter observation',
      createdByJobId: eventJob.id
    });

    await expect(storage.projects.getByIdForTeam(project.id, project.teamId)).resolves.toMatchObject({ id: project.id });
    await expect(storage.sessions.getByIdForScope({
      id: session.id,
      projectId: project.id,
      teamId: project.teamId
    })).resolves.toMatchObject({ id: session.id });
    await expect(storage.agentEvents.getByIdForScope({
      id: event.id,
      projectId: project.id,
      teamId: project.teamId
    })).resolves.toMatchObject({ id: event.id });
    await expect(storage.observationGenerationJobs.getByIdForScope({
      id: eventJob.id,
      projectId: project.id,
      teamId: project.teamId
    })).resolves.toMatchObject({ id: eventJob.id });
    await expect(storage.observations.getByIdForScope({
      id: observation.id,
      projectId: project.id,
      teamId: project.teamId
    })).resolves.toMatchObject({ id: observation.id });

    await expect(storage.projects.getByIdForTeam(project.id, other.project.teamId)).resolves.toBeNull();
    await expect(storage.sessions.getByIdForScope({
      id: session.id,
      projectId: other.project.id,
      teamId: other.project.teamId
    })).resolves.toBeNull();
    await expect(storage.agentEvents.getByIdForScope({
      id: event.id,
      projectId: other.project.id,
      teamId: other.project.teamId
    })).resolves.toBeNull();
    await expect(storage.observationGenerationJobs.getByIdForScope({
      id: eventJob.id,
      projectId: other.project.id,
      teamId: other.project.teamId
    })).resolves.toBeNull();
    await expect(storage.observations.getByIdForScope({
      id: observation.id,
      projectId: other.project.id,
      teamId: other.project.teamId
    })).resolves.toBeNull();
  });

  it('does not expose unscoped auth-visible getters on exported repositories', async () => {
    for (const repository of [
      storage.projects,
      storage.sessions,
      storage.agentEvents,
      storage.observationGenerationJobs,
      storage.observations,
      storage.observationSources
    ]) {
      const exposed = repository as unknown as Record<string, unknown>;
      expect(exposed.getById).toBeUndefined();
      expect(exposed[['getById', 'Internal'].join('')]).toBeUndefined();
      expect(exposed[['listBy', 'Status'].join('')]).toBeUndefined();
      expect(exposed[['listBy', 'Job'].join('')]).toBeUndefined();
      expect(exposed[['listBy', 'Observation'].join('')]).toBeUndefined();
    }
  });

  it('scopes team lookup by membership', async () => {
    const team = await storage.teams.create({ name: 'Scoped Team' });
    await storage.teams.addMember({ teamId: team.id, userId: 'member-1', role: 'viewer' });

    await expect(storage.teams.getByIdForUser({
      id: team.id,
      userId: 'member-1'
    })).resolves.toMatchObject({ id: team.id });
    await expect(storage.teams.getByIdForUser({
      id: team.id,
      userId: 'outsider'
    })).resolves.toBeNull();
  });

  it('re-pins payload.generation_job_id to the surviving row on idempotent re-create', async () => {
    const { project, event } = await createFixtureScopeWithEventJob(storage);

    const first = await storage.observationGenerationJobs.create({
      projectId: project.id,
      teamId: project.teamId,
      sourceType: 'agent_event',
      sourceId: event.id,
      agentEventId: event.id,
      jobType: 'payload_id_drift',
      payload: { generation_job_id: 'id-minted-for-the-first-insert' }
    });

    // The second create collides on idempotency_key. ON CONFLICT keeps the
    // existing row, so the id minted for this attempt is discarded -- but the
    // caller still put it in the payload it is handing over.
    const second = await storage.observationGenerationJobs.create({
      projectId: project.id,
      teamId: project.teamId,
      sourceType: 'agent_event',
      sourceId: event.id,
      agentEventId: event.id,
      jobType: 'payload_id_drift',
      payload: { generation_job_id: 'id-discarded-by-on-conflict' }
    });

    expect(second.id).toBe(first.id);
    // The worker resolves the job through payload.generation_job_id. If the
    // discarded id survived here, the row could never be locked and the job
    // would be dropped silently while reporting success to the queue.
    expect((second.payload as { generation_job_id?: string }).generation_job_id).toBe(first.id);
  });

  it('rejects illegal generation job lifecycle transitions and max-attempt retries', async () => {
    const { project, event } = await createFixtureScopeWithEventJob(storage);
    const job = await storage.observationGenerationJobs.create({
      projectId: project.id,
      teamId: project.teamId,
      sourceType: 'agent_event',
      sourceId: event.id,
      agentEventId: event.id,
      jobType: 'single_attempt_generate',
      maxAttempts: 1
    });

    const processing = await storage.observationGenerationJobs.transitionStatus({
      id: job.id,
      projectId: project.id,
      teamId: project.teamId,
      status: 'processing',
      lockedBy: 'worker-1'
    });
    await expect(storage.observationGenerationJobs.transitionStatus({
      id: job.id,
      projectId: project.id,
      teamId: project.teamId,
      status: 'queued',
      nextAttemptAt: new Date('2026-05-07T22:00:00.000Z')
    })).rejects.toThrow(/max_attempts/);
    const failed = await storage.observationGenerationJobs.transitionStatus({
      id: job.id,
      projectId: project.id,
      teamId: project.teamId,
      status: 'failed',
      lastError: { message: 'attempt failed' }
    });

    expect(processing?.attempts).toBe(1);
    expect(failed?.failedAtEpoch).not.toBeNull();
    expect(failed?.completedAtEpoch).toBeNull();
    expect(failed?.cancelledAtEpoch).toBeNull();
    await expect(storage.observationGenerationJobs.transitionStatus({
      id: job.id,
      projectId: project.id,
      teamId: project.teamId,
      status: 'processing',
      lockedBy: 'worker-2'
    })).rejects.toThrow(/terminal status failed/);
  });

  it('allows only one worker to transition a queued generation job to processing', async () => {
    const { eventJob } = await createFixtureScopeWithEventJob(storage);
    let workerA: PostgresPoolClient | null = null;
    let workerB: PostgresPoolClient | null = null;

    try {
      workerA = await pool.connect();
      workerB = await pool.connect();
      await workerA.query(`SET search_path TO ${quoteIdentifier(schemaName)}`);
      await workerB.query(`SET search_path TO ${quoteIdentifier(schemaName)}`);
      const workerAStorage = createPostgresStorageRepositories(workerA);
      const workerBStorage = createPostgresStorageRepositories(workerB);

      const results = await Promise.allSettled([
        workerAStorage.observationGenerationJobs.transitionStatus({
          id: eventJob.id,
          projectId: eventJob.projectId,
          teamId: eventJob.teamId,
          status: 'processing',
          lockedBy: 'worker-a'
        }),
        workerBStorage.observationGenerationJobs.transitionStatus({
          id: eventJob.id,
          projectId: eventJob.projectId,
          teamId: eventJob.teamId,
          status: 'processing',
          lockedBy: 'worker-b'
        })
      ]);
      const fulfilled = results.filter(result => result.status === 'fulfilled');
      const rejected = results.filter(result => result.status === 'rejected');
      const claimed = await storage.observationGenerationJobs.getByIdForScope({
        id: eventJob.id,
        projectId: eventJob.projectId,
        teamId: eventJob.teamId
      });

      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(claimed?.status).toBe('processing');
      expect(claimed?.attempts).toBe(1);
    } finally {
      workerA?.release();
      workerB?.release();
    }
  });

  it('validates server session ownership when creating event generation jobs', async () => {
    const scope = await createFixtureScopeWithEventJob(storage);
    const other = await createFixtureScope(storage);
    const siblingSession = await storage.sessions.create({
      projectId: scope.project.id,
      teamId: scope.team.id,
      externalSessionId: crypto.randomUUID()
    });

    await expect(storage.observationGenerationJobs.create({
      projectId: scope.project.id,
      teamId: scope.team.id,
      sourceType: 'agent_event',
      sourceId: scope.event.id,
      agentEventId: scope.event.id,
      serverSessionId: other.session.id,
      jobType: 'invalid_cross_scope_session'
    })).rejects.toThrow(/server_session_id must belong/);
    await expect(storage.observationGenerationJobs.create({
      projectId: scope.project.id,
      teamId: scope.team.id,
      sourceType: 'agent_event',
      sourceId: scope.event.id,
      agentEventId: scope.event.id,
      serverSessionId: siblingSession.id,
      jobType: 'invalid_event_session'
    })).rejects.toThrow(/server_session_id must match/);
  });

  it('requires linked generation jobs to match observation source models', async () => {
    const { project, event, eventJob } = await createFixtureScopeWithEventJob(storage);
    const secondEvent = await storage.agentEvents.create({
      projectId: project.id,
      teamId: project.teamId,
      sourceAdapter: 'claude-code',
      sourceEventId: crypto.randomUUID(),
      eventType: 'assistant_response',
      payload: { content: 'second response' },
      occurredAt: new Date('2026-05-07T21:30:00.000Z')
    });
    const secondJob = await storage.observationGenerationJobs.create({
      projectId: project.id,
      teamId: project.teamId,
      sourceType: 'agent_event',
      sourceId: secondEvent.id,
      agentEventId: secondEvent.id,
      jobType: 'generate_observations'
    });
    const observation = await storage.observations.create({
      projectId: project.id,
      teamId: project.teamId,
      content: 'Observation source model validation'
    });

    await expect(storage.observationSources.addSource({
      observationId: observation.id,
      projectId: project.id,
      teamId: project.teamId,
      sourceType: 'agent_event',
      sourceId: event.id,
      generationJobId: secondJob.id
    })).rejects.toThrow(/source model/);
    await expect(storage.observationSources.addSource({
      observationId: observation.id,
      projectId: project.id,
      teamId: project.teamId,
      sourceType: 'agent_event',
      sourceId: event.id,
      agentEventId: secondEvent.id,
      generationJobId: eventJob.id
    })).rejects.toThrow(/source_id must equal agent_event_id/);
  });

  it('validates non-agent observation sources that are not linked through generation jobs', async () => {
    const scope = await createFixtureScope(storage);
    const other = await createFixtureScope(storage);
    const targetObservation = await storage.observations.create({
      projectId: scope.project.id,
      teamId: scope.project.teamId,
      content: 'Target observation for non-agent source validation'
    });
    const sourceObservation = await storage.observations.create({
      projectId: scope.project.id,
      teamId: scope.project.teamId,
      content: 'Source observation for reindex validation'
    });
    const otherObservation = await storage.observations.create({
      projectId: other.project.id,
      teamId: other.project.teamId,
      content: 'Cross-scope source observation'
    });

    await expect(storage.observationSources.addSource({
      observationId: targetObservation.id,
      projectId: scope.project.id,
      teamId: scope.project.teamId,
      sourceType: 'session_summary',
      sourceId: scope.session.id
    })).resolves.toMatchObject({ sourceType: 'session_summary', sourceId: scope.session.id });
    await expect(storage.observationSources.addSource({
      observationId: targetObservation.id,
      projectId: scope.project.id,
      teamId: scope.project.teamId,
      sourceType: 'observation_reindex',
      sourceId: sourceObservation.id
    })).resolves.toMatchObject({ sourceType: 'observation_reindex', sourceId: sourceObservation.id });
    await expect(storage.observationSources.addSource({
      observationId: targetObservation.id,
      projectId: scope.project.id,
      teamId: scope.project.teamId,
      sourceType: 'session_summary',
      sourceId: other.session.id
    })).rejects.toThrow(/server_session_id must belong/);
    await expect(storage.observationSources.addSource({
      observationId: targetObservation.id,
      projectId: scope.project.id,
      teamId: scope.project.teamId,
      sourceType: 'observation_reindex',
      sourceId: otherObservation.id
    })).rejects.toThrow(/observation_reindex source_id must belong/);
  });

  it('scopes generation job source uniqueness to project and team', async () => {
    const firstScope = await createFixtureScope(storage);
    const secondScope = await createFixtureScope(storage);
    const sharedSourceId = 'shared-source-id';
    const jobType = 'shared_source_generate';

    await client.query(
      `
        INSERT INTO observation_generation_jobs (
          id, project_id, team_id, source_type, source_id, job_type, status, idempotency_key
        )
        VALUES ($1, $2, $3, 'observation_reindex', $4, $5, 'queued', $6)
      `,
      [
        crypto.randomUUID(),
        firstScope.project.id,
        firstScope.project.teamId,
        sharedSourceId,
        jobType,
        'first-scope-source-key'
      ]
    );
    await client.query(
      `
        INSERT INTO observation_generation_jobs (
          id, project_id, team_id, source_type, source_id, job_type, status, idempotency_key
        )
        VALUES ($1, $2, $3, 'observation_reindex', $4, $5, 'queued', $6)
      `,
      [
        crypto.randomUUID(),
        secondScope.project.id,
        secondScope.project.teamId,
        sharedSourceId,
        jobType,
        'second-scope-source-key'
      ]
    );
    await expect(client.query(
      `
        INSERT INTO observation_generation_jobs (
          id, project_id, team_id, source_type, source_id, job_type, status, idempotency_key
        )
        VALUES ($1, $2, $3, 'observation_reindex', $4, $5, 'queued', $6)
      `,
      [
        crypto.randomUUID(),
        firstScope.project.id,
        firstScope.project.teamId,
        sharedSourceId,
        jobType,
        'duplicate-first-scope-source-key'
      ]
    )).rejects.toThrow();
  });

  it('deduplicates generation jobs by source model and records lifecycle events', async () => {
    const { project, session, event, eventJob } = await createFixtureScopeWithEventJob(storage);
    const other = await createFixtureScope(storage);
    const duplicateEventJob = await storage.observationGenerationJobs.create({
      projectId: project.id,
      teamId: project.teamId,
      sourceType: 'agent_event',
      sourceId: event.id,
      agentEventId: event.id,
      jobType: 'generate_observations'
    });

    const summaryJob = await storage.observationGenerationJobs.create({
      projectId: project.id,
      teamId: project.teamId,
      sourceType: 'session_summary',
      sourceId: session.id,
      serverSessionId: session.id,
      jobType: 'generate_session_summary'
    });
    const observation = await storage.observations.create({
      projectId: project.id,
      teamId: project.teamId,
      content: 'Reindexable observation'
    });
    const reindexJob = await storage.observationGenerationJobs.create({
      projectId: project.id,
      teamId: project.teamId,
      sourceType: 'observation_reindex',
      sourceId: observation.id,
      jobType: 'reindex_observation'
    });
    const processing = await storage.observationGenerationJobs.transitionStatus({
      id: eventJob.id,
      projectId: project.id,
      teamId: project.teamId,
      status: 'processing',
      lockedBy: 'worker-1'
    });
    await storage.observationGenerationJobEvents.append({
      generationJobId: eventJob.id,
      projectId: project.id,
      teamId: project.teamId,
      eventType: 'queued',
      statusAfter: 'queued'
    });
    await storage.observationGenerationJobEvents.append({
      generationJobId: eventJob.id,
      projectId: project.id,
      teamId: project.teamId,
      eventType: 'processing',
      statusAfter: 'processing',
      attempt: processing?.attempts ?? 1
    });

    const scopedQueuedJobs = await storage.observationGenerationJobs.listByStatusForScope({
      status: 'queued',
      projectId: project.id,
      teamId: project.teamId
    });
    const wrongScopeQueuedJobs = await storage.observationGenerationJobs.listByStatusForScope({
      status: 'queued',
      projectId: other.project.id,
      teamId: other.project.teamId
    });
    const lifecycle = await storage.observationGenerationJobEvents.listByJobForScope({
      generationJobId: eventJob.id,
      projectId: project.id,
      teamId: project.teamId
    });
    const wrongScopeLifecycle = await storage.observationGenerationJobEvents.listByJobForScope({
      generationJobId: eventJob.id,
      projectId: other.project.id,
      teamId: other.project.teamId
    });

    expect(duplicateEventJob.id).toBe(eventJob.id);
    expect(summaryJob.sourceType).toBe('session_summary');
    expect(summaryJob.agentEventId).toBeNull();
    expect(summaryJob.serverSessionId).toBe(session.id);
    expect(reindexJob.sourceType).toBe('observation_reindex');
    expect(reindexJob.agentEventId).toBeNull();
    expect(processing?.attempts).toBe(1);
    expect(scopedQueuedJobs.map(job => job.id).sort()).toEqual([summaryJob.id, reindexJob.id].sort());
    expect(wrongScopeQueuedJobs).toEqual([]);
    expect(lifecycle.map(eventRecord => eventRecord.eventType)).toEqual(['queued', 'processing']);
    expect(wrongScopeLifecycle).toEqual([]);
  });
});

async function createFixtureScope(storage: PostgresStorageRepositories) {
  const team = await storage.teams.create({ name: 'Core' });
  const project = await storage.projects.create({ teamId: team.id, name: 'Claude Mem' });
  const session = await storage.sessions.create({
    projectId: project.id,
    teamId: team.id,
    externalSessionId: crypto.randomUUID(),
    platformSource: 'claude-code'
  });

  return { team, project, session };
}

async function createFixtureScopeWithEventJob(storage: PostgresStorageRepositories) {
  const scope = await createFixtureScope(storage);
  const event = await storage.agentEvents.create({
    projectId: scope.project.id,
    teamId: scope.team.id,
    serverSessionId: scope.session.id,
    sourceAdapter: 'claude-code',
    sourceEventId: crypto.randomUUID(),
    eventType: 'assistant_response',
    payload: { content: 'response' },
    occurredAt: new Date('2026-05-07T21:00:00.000Z')
  });
  const eventJob = await storage.observationGenerationJobs.create({
    projectId: scope.project.id,
    teamId: scope.team.id,
    sourceType: 'agent_event',
    sourceId: event.id,
    agentEventId: event.id,
    serverSessionId: scope.session.id,
    jobType: 'generate_observations'
  });

  return { ...scope, event, eventJob };
}
