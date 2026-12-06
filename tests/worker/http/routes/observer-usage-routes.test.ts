import { expect, it } from 'bun:test';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { insertObserverCallUsage } from '../../../../src/services/sqlite/observer-usage-store.js';
import type { DatabaseManager } from '../../../../src/services/worker/DatabaseManager.js';

it('serves only aggregated counts through the guarded local endpoint', async () => {
  const { ObserverUsageRoutes } = await import('../../../../src/services/worker/http/routes/ObserverUsageRoutes.js');
  const { createLocalApiTokenGuard } = await import('../../../../src/services/worker/http/middleware.js');
  const store = new SessionStore(':memory:');
  const app = express();
  const now = Date.now();
  const token = 'owned-fixture-token';
  app.use(createLocalApiTokenGuard({ getToken: () => token }));
  new ObserverUsageRoutes({ getSessionStore: () => store } as unknown as DatabaseManager, () => now).setupRoutes(app);
  insertObserverCallUsage(store.db, {
    callId: 'private-receipt', sessionDbId: 1234567, endedAtMs: now, provider: 'gemini',
    model: 'custom-private-model', billing: 'api', hasReportedUsage: true,
    tokens: { inputTokens: 12, cacheCreationTokens: 0, cacheReadTokens: 2, outputTokens: 3 },
  });

  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const url = origin + '/api/observer/usage';
    const headers = { 'X-Claude-Mem-Token': token };
    expect((await fetch(url)).status).toBe(401);
    expect((await fetch(url, { headers: { ...headers, Origin: 'http://127.0.0.1:1' } })).status).toBe(403);
    const response = await fetch(url, { headers: { ...headers, Origin: origin } });
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const summary = await response.json();
    for (const day of [7, 30]) {
      expect(summary.windows[day]).toEqual({
        days: day, calls: 1, incompleteCalls: 0, unpricedCalls: 1, subscriptionCalls: 0, estimatedUsd: null,
        tokens: { inputTokens: 12, cacheCreationTokens: 0, cacheReadTokens: 2, outputTokens: 3 },
        legacy: { discoveryTokens: 0, unpricedTokens: 0, estimatedUsd: null },
      });
    }
    expect(Object.keys(summary).sort()).toEqual(['asOfMs', 'currency', 'trackedSinceMs', 'windows']);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    store.close();
  }
});
