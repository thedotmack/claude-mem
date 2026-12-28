import { describe, expect, it } from 'bun:test';
import { spawn } from 'node:child_process';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  buildHostObserverSettings,
  HostObserverUnavailableError,
  hostObserverCandidatePorts,
  probeHostObserverPort,
  probeHostObserverPortSync,
  resolveHostObserverPort,
} from '../../src/npx-cli/cmem-memory-credentials.js';

function listen(server: http.Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address() as AddressInfo | null;
      if (!address) {
        reject(new Error('missing listen address'));
        return;
      }
      resolve(address.port);
    });
    server.once('error', reject);
  });
}

function close(server: http.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

describe('host observer port resolution', () => {
  it('moves candidates off the worker port, including a numeric worker port', () => {
    expect(hostObserverCandidatePorts('37777', {} as NodeJS.ProcessEnv)).toEqual([37778]);
    expect(hostObserverCandidatePorts(37777, {} as NodeJS.ProcessEnv)).toEqual([37778]);
    expect(hostObserverCandidatePorts('37742', {} as NodeJS.ProcessEnv)).toEqual([37777, 37778]);
    expect(hostObserverCandidatePorts('37777', { CLAUDE_MEM_HOST_OBSERVER_PORT: '39999' } as NodeJS.ProcessEnv)).toEqual([39999]);
  });

  it('persists a live OpenAI-compatible observer instead of a dead URL', () => {
    const probe = (port: number) => (port === 37778 ? 'observer' : 'free' as const);
    expect(resolveHostObserverPort('37777', {} as NodeJS.ProcessEnv, probe)).toBe('37778');
    expect(resolveHostObserverPort(37777, {} as NodeJS.ProcessEnv, probe)).toBe('37778');
  });

  it('uses the first live observer when both candidate ports respond', () => {
    expect(resolveHostObserverPort('37742', {} as NodeJS.ProcessEnv, () => 'observer')).toBe('37777');
  });

  it('fails install resolution when nothing OpenAI-compatible is listening', () => {
    expect(() => resolveHostObserverPort('37777', {} as NodeJS.ProcessEnv, () => 'free')).toThrow(
      /No OpenAI-compatible host observer is listening/,
    );
  });

  it('never persists an occupied non-observer port', () => {
    expect(() => resolveHostObserverPort('37777', {} as NodeJS.ProcessEnv, () => 'occupied')).toThrow(
      /No OpenAI-compatible host observer is listening/,
    );
  });

  it('fails when CLAUDE_MEM_HOST_OBSERVER_PORT is occupied by a non-observer', () => {
    expect(() =>
      resolveHostObserverPort('37777', { CLAUDE_MEM_HOST_OBSERVER_PORT: '39999' } as NodeJS.ProcessEnv, () => 'occupied'),
    ).toThrow(/CLAUDE_MEM_HOST_OBSERVER_PORT=39999 is occupied/);
  });

  it('fails when CLAUDE_MEM_HOST_OBSERVER_PORT has no listener', () => {
    expect(() =>
      resolveHostObserverPort('37777', { CLAUDE_MEM_HOST_OBSERVER_PORT: '39999' } as NodeJS.ProcessEnv, () => 'free'),
    ).toThrow(/CLAUDE_MEM_HOST_OBSERVER_PORT=39999 has nothing listening/);
  });

  it('uses an explicit override after confirming an observer is listening', () => {
    expect(
      resolveHostObserverPort(
        '37777',
        { CLAUDE_MEM_HOST_OBSERVER_PORT: '39999' } as NodeJS.ProcessEnv,
        () => 'observer',
      ),
    ).toBe('39999');
  });

  it('builds host settings only after a probe succeeds', () => {
    const updates = buildHostObserverSettings(
      'grok-bot',
      { CLAUDE_MEM_WORKER_PORT: '37777' },
      {} as NodeJS.ProcessEnv,
      (port) => (port === 37778 ? 'observer' : 'free'),
    );
    expect(updates).toEqual({
      CLAUDE_MEM_PROVIDER: 'openrouter',
      CLAUDE_MEM_OPENROUTER_BASE_URL: 'http://127.0.0.1:37778/v1',
      CLAUDE_MEM_OPENROUTER_MODEL: 'grok-bot',
      CLAUDE_MEM_OPENROUTER_API_KEY: 'host-observer-local',
    });
  });

  it('classifies a slow-but-valid observer the same way in both probes', async () => {
    // The async probe used to time out after 400 ms while the sync probe
    // waits 1 s (curl -m 1), so a server answering after ~600 ms was
    // "occupied" to one probe and "observer" to the other. Both probes share
    // HOST_OBSERVER_PROBE_TIMEOUT_MS now, so they must agree.
    // spawnSync(curl) blocks this process, so the slow listener must live
    // in a child. Otherwise the install-time probe never sees HTTP status.
    const child = spawn(process.execPath, ['-e', `
      const http = require('http');
      const server = http.createServer((_req, res) => {
        setTimeout(() => {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ object: 'list', data: [{ id: 'grok-bot', object: 'model' }] }));
        }, 600);
      });
      server.listen(0, '127.0.0.1', () => {
        process.stdout.write(String(server.address().port));
      });
    `], { stdio: ['ignore', 'pipe', 'pipe'] });

    try {
      const port = await new Promise<number>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('slow observer child did not start')), 5000);
        child.once('error', (error) => {
          clearTimeout(timer);
          reject(error);
        });
        child.stdout.once('data', (chunk) => {
          clearTimeout(timer);
          const parsed = Number(String(chunk).trim());
          if (!Number.isInteger(parsed) || parsed <= 0) {
            reject(new Error(`invalid child port: ${String(chunk)}`));
            return;
          }
          resolve(parsed);
        });
      });

      expect(await probeHostObserverPort(port)).toBe('observer');
      expect(probeHostObserverPortSync(port)).toBe('observer');
    } finally {
      child.kill('SIGTERM');
    }
  });

  it('classifies a real OpenAI-compatible listener as observer and an unrelated listener as occupied', async () => {
    const observer = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'grok-bot', object: 'model' }] }));
    });
    const occupied = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('occupied-loopback-port');
    });
    try {
      const observerPort = await listen(observer);
      const occupiedPort = await listen(occupied);
      expect(await probeHostObserverPort(observerPort)).toBe('observer');
      expect(await probeHostObserverPort(occupiedPort)).toBe('occupied');
    } finally {
      await close(observer);
      await close(occupied);
    }
  });

  it('finds an observer that only answers /v1/chat/completions', async () => {
    const requests: string[] = [];
    const completionsOnly = http.createServer((req, res) => {
      requests.push(`${req.method} ${req.url}`);
      if (req.url !== '/v1/chat/completions') {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'not found' } }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ object: 'chat.completion', choices: [{ message: { role: 'assistant', content: 'pong' } }] }));
    });
    try {
      expect(await probeHostObserverPort(await listen(completionsOnly))).toBe('observer');
      expect(requests).toEqual(['GET /v1/models', 'POST /v1/chat/completions']);
    } finally {
      await close(completionsOnly);
    }
  });

  it('reports a port nothing listens on as free', async () => {
    const released = http.createServer();
    const port = await listen(released);
    await close(released);
    expect(await probeHostObserverPort(port)).toBe('free');
  });

  it('treats HTTP 503 error-shaped payloads as occupied and never persists them', async () => {
    // spawnSync(curl) blocks this process, so the occupied listener must live
    // in a child. Otherwise the install-time probe never sees HTTP status.
    const child = spawn(process.execPath, ['-e', `
      const http = require('http');
      const server = http.createServer((_req, res) => {
        res.writeHead(503, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'unavailable' } }));
      });
      server.listen(0, '127.0.0.1', () => {
        process.stdout.write(String(server.address().port));
      });
    `], { stdio: ['ignore', 'pipe', 'pipe'] });

    try {
      const port = await new Promise<number>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('occupied child did not start')), 2000);
        child.once('error', (error) => {
          clearTimeout(timer);
          reject(error);
        });
        child.stdout.once('data', (chunk) => {
          clearTimeout(timer);
          const parsed = Number(String(chunk).trim());
          if (!Number.isInteger(parsed) || parsed <= 0) {
            reject(new Error(`invalid child port: ${String(chunk)}`));
            return;
          }
          resolve(parsed);
        });
      });

      expect(await probeHostObserverPort(port)).toBe('occupied');

      const env = { CLAUDE_MEM_HOST_OBSERVER_PORT: String(port) } as NodeJS.ProcessEnv;
      expect(() => resolveHostObserverPort('1', env)).toThrow(HostObserverUnavailableError);
      expect(() => resolveHostObserverPort('1', env)).toThrow(/is occupied/);

      let updates: Record<string, string> | undefined;
      try {
        updates = buildHostObserverSettings(
          'grok-bot',
          { CLAUDE_MEM_WORKER_PORT: '1' },
          env,
        );
      } catch (error) {
        expect(error).toBeInstanceOf(HostObserverUnavailableError);
      }
      expect(updates).toBeUndefined();
      expect(updates?.CLAUDE_MEM_OPENROUTER_BASE_URL).toBeUndefined();
    } finally {
      child.kill('SIGTERM');
    }
  });
});
