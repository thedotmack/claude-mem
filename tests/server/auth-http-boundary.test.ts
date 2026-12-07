import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { Server, type ServerOptions } from '../../src/services/server/Server.js';
import { ServerV1Routes } from '../../src/server/routes/v1/ServerV1Routes.js';
import { createServerApiKey } from '../../src/server/auth/sqlite-api-key-service.js';
import { logger } from '../../src/utils/logger.js';

let loggerSpies: ReturnType<typeof spyOn>[] = [];

async function startApi(authMode: string, allowLocalDevBypass: boolean) {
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
  server.registerRoutes(new ServerV1Routes({ getDatabase: () => db, authMode, allowLocalDevBypass }));
  server.finalizeRoutes();
  await server.listen(0, '127.0.0.1');
  const address = server.getHttpServer()?.address();
  if (!address || typeof address === 'string') throw new Error('Expected the server to bind an ephemeral TCP port');
  return { db, server, port: address.port };
}

async function stopApi(app: Awaited<ReturnType<typeof startApi>>): Promise<void> {
  try {
    await app.server.close();
  } catch (error: any) {
    if (error?.code !== 'ERR_SERVER_NOT_RUNNING') throw error;
  }
  app.db.close();
}

describe('server auth HTTP boundary', () => {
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

  it('returns 401 without a key in api-key mode even on loopback', async () => {
    const app = await startApi('api-key', false);
    try {
      const response = await fetch(`http://127.0.0.1:${app.port}/v1/projects`);
      expect(response.status).toBe(401);
      expect((await response.json()).error).toBe('Unauthorized');
    } finally {
      await stopApi(app);
    }
  });

  it('accepts a valid read key in api-key mode', async () => {
    const app = await startApi('api-key', false);
    try {
      const key = createServerApiKey(app.db, { name: 'reader', scopes: ['memories:read'] });
      const response = await fetch(`http://127.0.0.1:${app.port}/v1/projects`, {
        headers: { Authorization: `Bearer ${key.rawKey}` },
      });
      expect(response.status).toBe(200);
    } finally {
      await stopApi(app);
    }
  });

  it('allows the local-dev bypass only for a plain loopback request', async () => {
    const app = await startApi('local-dev', true);
    try {
      const plain = await fetch(`http://127.0.0.1:${app.port}/v1/projects`);
      expect(plain.status).toBe(200);

      const forwarded = await fetch(`http://127.0.0.1:${app.port}/v1/projects`, {
        headers: { 'x-forwarded-for': '203.0.113.9' },
      });
      expect(forwarded.status).toBe(401);
    } finally {
      await stopApi(app);
    }
  });

  it('does not report the auth mode on the unauthenticated /v1/info', async () => {
    const app = await startApi('local-dev', true);
    try {
      const response = await fetch(`http://127.0.0.1:${app.port}/v1/info`);
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.name).toBe('claude-mem-server');
      expect(body.authMode).toBeUndefined();
    } finally {
      await stopApi(app);
    }
  });

  it('does not grant the local-dev bypass in api-key mode', async () => {
    const app = await startApi('api-key', true);
    try {
      const response = await fetch(`http://127.0.0.1:${app.port}/v1/projects`);
      expect(response.status).toBe(401);
    } finally {
      await stopApi(app);
    }
  });
});