import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { Server, type ServerOptions } from '../../src/services/server/Server.js';
import { ServerV1Routes } from '../../src/server/routes/v1/ServerV1Routes.js';
import { createServerApiKey } from '../../src/server/auth/sqlite-api-key-service.js';
import { ProjectsRepository } from '../../src/storage/sqlite/projects.js';
import { logger } from '../../src/utils/logger.js';

/**
 * The SQLite server runtime authorizes every /v1 read and write with one control:
 * `ensureProjectAllowed`, which compares the key's `projectId` with the project
 * named by the request. An unscoped key reads this instance's projects. Both
 * halves are pinned here over real HTTP — the auth tests next door exercise the
 * middleware, never this scope check — so a future refactor that drops the
 * comparison, or widens it by accident, fails a test instead of a tenant.
 *
 * The Postgres runtime probes team ownership as well; this file covers the
 * SQLite runtime's contract only.
 */

let loggerSpies: Array<{ mockRestore: () => void }> = [];

interface ApiUnderTest {
  db: Database;
  server: Server;
  port: number;
}

async function startApi(): Promise<ApiUnderTest> {
  const db = new Database(':memory:');
  db.run('PRAGMA foreign_keys = ON');
  const options: ServerOptions = {
    getInitializationComplete: () => true,
    getMcpReady: () => true,
    onShutdown: mock(() => Promise.resolve()),
    onRestart: mock(() => Promise.resolve()),
    workerPath: '/test/worker-service.cjs',
    getAiStatus: () => ({ provider: 'claude', authMethod: 'cli', lastInteraction: null }),
  };
  const server = new Server(options);
  server.registerRoutes(new ServerV1Routes({ getDatabase: () => db, authMode: 'api-key', allowLocalDevBypass: false }));
  server.finalizeRoutes();
  await server.listen(0, '127.0.0.1');
  const address = server.getHttpServer()?.address();
  if (!address || typeof address === 'string') throw new Error('Expected the server to bind an ephemeral TCP port');
  return { db, server, port: address.port };
}

async function stopApi(app: ApiUnderTest): Promise<void> {
  try {
    await app.server.close();
  } catch (error: unknown) {
    const isNotRunning = error instanceof Error && 'code' in error && error.code === 'ERR_SERVER_NOT_RUNNING';
    if (!isNotRunning) throw error;
  }
  app.db.close();
}

function bearer(rawKey: string): Record<string, string> {
  return { Authorization: `Bearer ${rawKey}` };
}

describe('SQLite /v1 project scope', () => {
  beforeEach(() => {
    loggerSpies = [
      spyOn(logger, 'info').mockImplementation(() => {}),
      spyOn(logger, 'debug').mockImplementation(() => {}),
      spyOn(logger, 'warn').mockImplementation(() => {}),
      spyOn(logger, 'error').mockImplementation(() => {}),
    ];
  });

  afterEach(() => {
    loggerSpies.forEach(spy => spy.mockRestore());
    mock.restore();
  });

  it('serves a project-bound key its own project and refuses another one', async () => {
    const app = await startApi();
    try {
      const projects = new ProjectsRepository(app.db);
      const alpha = projects.create({ name: 'Alpha' });
      const beta = projects.create({ name: 'Beta' });
      const alphaKey = createServerApiKey(app.db, {
        name: 'alpha reader', scopes: ['memories:read'], projectId: alpha.id,
      });

      const own = await fetch(`http://127.0.0.1:${app.port}/v1/projects/${alpha.id}`, { headers: bearer(alphaKey.rawKey) });
      expect(own.status).toBe(200);
      expect((await own.json()).project.id).toBe(alpha.id);

      const other = await fetch(`http://127.0.0.1:${app.port}/v1/projects/${beta.id}`, { headers: bearer(alphaKey.rawKey) });
      expect(other.status).toBe(403);
      expect((await other.json()).message).toBe('API key is scoped to a different project');
    } finally {
      await stopApi(app);
    }
  });

  it('lists only the bound project for a project-bound key', async () => {
    const app = await startApi();
    try {
      const projects = new ProjectsRepository(app.db);
      const alpha = projects.create({ name: 'Alpha' });
      projects.create({ name: 'Beta' });
      const alphaKey = createServerApiKey(app.db, {
        name: 'alpha reader', scopes: ['memories:read'], projectId: alpha.id,
      });

      const response = await fetch(`http://127.0.0.1:${app.port}/v1/projects`, { headers: bearer(alphaKey.rawKey) });
      expect(response.status).toBe(200);
      expect((await response.json()).projects.map((project: { id: string }) => project.id)).toEqual([alpha.id]);
    } finally {
      await stopApi(app);
    }
  });

  it('refuses a project-bound key writing into another project', async () => {
    const app = await startApi();
    try {
      const projects = new ProjectsRepository(app.db);
      const alpha = projects.create({ name: 'Alpha' });
      const beta = projects.create({ name: 'Beta' });
      const alphaKey = createServerApiKey(app.db, {
        name: 'alpha writer', scopes: ['memories:write'], projectId: alpha.id,
      });
      const memory = (projectId: string) => ({
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...bearer(alphaKey.rawKey) },
        body: JSON.stringify({ projectId, kind: 'manual', type: 'note', title: 'Scoped write' }),
      });

      const refused = await fetch(`http://127.0.0.1:${app.port}/v1/memories`, memory(beta.id));
      expect(refused.status).toBe(403);

      const accepted = await fetch(`http://127.0.0.1:${app.port}/v1/memories`, memory(alpha.id));
      expect(accepted.status).toBe(201);
      expect((await accepted.json()).memory.projectId).toBe(alpha.id);
    } finally {
      await stopApi(app);
    }
  });
});
