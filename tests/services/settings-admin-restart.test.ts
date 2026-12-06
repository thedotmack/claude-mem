import { expect, it, mock, spyOn } from 'bun:test';
import { Server } from '../../src/services/server/Server.js';
import { LOCAL_API_TOKEN_HEADER } from '../../src/shared/local-api-token.js';
import { buildWorkerOriginPolicy } from '../../src/services/worker/http/origin-policy.js';
import { listenOnEphemeralPort } from '../helpers/ephemeral-port.js';

for (const tokenRequired of [false, true]) {
  it(`rejects foreign browser restart and preserves CLI and same-origin confirmation (token required: ${tokenRequired})`, async () => {
    const onRestart = mock(async () => {});
    const token = 'fixture-restart-token';
    const server = new Server({
      getInitializationComplete: () => true,
      getMcpReady: () => true,
      onShutdown: async () => {},
      onRestart,
      workerPath: '/test/worker-service.cjs',
      getAiStatus: () => ({ provider: 'disabled', authMethod: 'api-key', lastInteraction: null }),
      ...(tokenRequired ? { localApiToken: { getToken: () => token } } : {}),
    });
    const port = await listenOnEphemeralPort(server);
    const origin = `http://127.0.0.1:${port}`;
    const headers = tokenRequired ? { [LOCAL_API_TOKEN_HEADER]: token } : {};
    const post = (browser: Record<string, string> = {}, auth = headers) =>
      fetch(`${origin}/api/admin/restart`, { method: 'POST', headers: { ...auth, ...browser } });
    const exit = spyOn(process, 'exit').mockImplementation(() => undefined as never);
    try {
      for (const browser of [
        { Origin: 'http://127.0.0.1:1' },
        { Origin: origin.replace('127.0.0.1', 'localhost') },
        { Origin: origin.replace('http:', 'https:') },
        { Origin: 'null' },
        { 'Sec-Fetch-Site': 'same-site' },
        { Referer: 'http://127.0.0.1:1/other' },
      ]) {
        expect((await post(browser)).status).toBe(403);
      }
      // Server runtime has no worker Host policy. A browser at a proxy's
      // address must still be refused even when the upstream socket is local.
      const untrustedHost = `unapproved.example.test:${port}`;
      expect((await post({ Host: untrustedHost, Origin: `http://${untrustedHost}` })).status).toBe(403);
      expect((await post({ Origin: origin, 'X-Forwarded-For': '192.0.2.10' })).status).toBe(403);
      expect(onRestart).toHaveBeenCalledTimes(0);
      if (tokenRequired) expect((await post({ Origin: origin }, {})).status).toBe(401);
      expect((await post()).status).toBe(200);
      expect((await post({ Origin: origin, Referer: `${origin}/restart`, 'Sec-Fetch-Site': 'same-origin' })).status).toBe(200);
      expect(onRestart).toHaveBeenCalledTimes(2);
    } finally {
      exit.mockRestore();
      await server.close();
    }
  });
}

it('refuses restart from the published worker origin even when the upstream socket is local', async () => {
  const onRestart = mock(async () => {});
  const publicUrl = 'https://viewer.example.test';
  const server = new Server({
    getInitializationComplete: () => true,
    getMcpReady: () => true,
    onShutdown: async () => {},
    onRestart,
    workerPath: '/test/worker-service.cjs',
    getAiStatus: () => ({ provider: 'disabled', authMethod: 'api-key', lastInteraction: null }),
    originPolicy: buildWorkerOriginPolicy({ CLAUDE_MEM_PUBLIC_URL: publicUrl }),
  });
  const port = await listenOnEphemeralPort(server);
  try {
    for (const headers of [
      { Host: 'viewer.example.test' },
      { Host: 'viewer.example.test', Origin: publicUrl, 'Sec-Fetch-Site': 'same-origin' },
      { Origin: publicUrl, 'Sec-Fetch-Site': 'same-origin' },
      { Forwarded: 'for=192.0.2.10' },
    ]) {
      expect((await fetch(`http://127.0.0.1:${port}/api/admin/restart`, { method: 'POST', headers })).status).toBe(403);
    }
    expect(onRestart).not.toHaveBeenCalled();
  } finally {
    await server.close();
  }
});
