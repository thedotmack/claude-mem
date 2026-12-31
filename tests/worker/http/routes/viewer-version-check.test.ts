import { afterEach, describe, expect, it } from 'bun:test';
import express from 'express';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  checkForPromotedUpdate,
  createCachedUpdateChecker,
  type ManualUpdateCheckOutcome,
} from '../../../../src/services/auto-update/manual-update-check.js';
import { DEFAULT_PROMOTED_RELEASE_URL } from '../../../../src/services/auto-update/auto-update-check.js';
import { ViewerRoutes } from '../../../../src/services/worker/http/routes/ViewerRoutes.js';
import {
  CLAUDE_MEM_RELEASES_URL,
  CLAUDE_MEM_UPDATE_COMMAND,
} from '../../../../src/ui/update-check-contract.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeSettingsFile(content: Record<string, unknown>): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'cmem-update-check-'));
  tempDirs.push(dir);
  const file = path.join(dir, 'settings.json');
  writeFileSync(file, JSON.stringify(content), 'utf-8');
  return file;
}

describe('checkForPromotedUpdate', () => {
  it('reports update-available when promoted version is newer than current version', async () => {
    const settingsPath = makeSettingsFile({});
    const requestedUrls: string[] = [];
    const outcome = await checkForPromotedUpdate({
      currentVersion: '18.4.0',
      settingsPath,
      env: {},
      now: () => Date.UTC(2027, 0, 1, 0, 0, 0),
      fetchJson: async (url) => {
        requestedUrls.push(url);
        return { ok: true, status: 200, body: { schemaVersion: 1, promotedVersion: '18.5.0' } };
      },
    });

    expect(requestedUrls).toEqual([DEFAULT_PROMOTED_RELEASE_URL]);
    expect(outcome).toEqual({
      ok: true,
      result: {
        status: 'update-available',
        currentVersion: '18.4.0',
        latestVersion: '18.5.0',
        updateAvailable: true,
        checkedAt: '2027-01-01T00:00:00.000Z',
        releaseUrl: `${CLAUDE_MEM_RELEASES_URL}/tag/v18.5.0`,
        updateCommand: CLAUDE_MEM_UPDATE_COMMAND,
      },
    });
  });

  it('reports up-to-date when installed version equals or exceeds promoted version', async () => {
    const settingsPath = makeSettingsFile({});
    for (const currentVersion of ['18.4.0', '18.6.0']) {
      const outcome = await checkForPromotedUpdate({
        currentVersion,
        settingsPath,
        env: {},
        fetchJson: async () => ({
          ok: true,
          status: 200,
          body: { schemaVersion: 1, promotedVersion: '18.4.0' },
        }),
      });
      expect(outcome.ok).toBe(true);
      if (outcome.ok) {
        expect(outcome.result.status).toBe('up-to-date');
        expect(outcome.result.updateAvailable).toBe(false);
        expect(outcome.result.latestVersion).toBe('18.4.0');
      }
    }
  });

  it('reads CLAUDE_MEM_AUTO_UPDATE_PROMOTED_RELEASE_URL from settings.json only, never env', async () => {
    const settingsPath = makeSettingsFile({
      CLAUDE_MEM_AUTO_UPDATE_PROMOTED_RELEASE_URL: 'https://example.test/from-file.json',
    });
    const requestedUrls: string[] = [];
    const outcome = await checkForPromotedUpdate({
      currentVersion: '18.4.0',
      settingsPath,
      env: { CLAUDE_MEM_AUTO_UPDATE_PROMOTED_RELEASE_URL: 'https://evil.test/from-env.json' },
      fetchJson: async (url) => {
        requestedUrls.push(url);
        return { ok: true, status: 200, body: { schemaVersion: 1, promotedVersion: '18.4.0' } };
      },
    });

    expect(outcome.ok).toBe(true);
    expect(requestedUrls).toEqual(['https://example.test/from-file.json']);
  });

  it('fails clearly on HTTP error, unknown schemaVersion, or invalid version', async () => {
    const settingsPath = makeSettingsFile({});

    const httpFail = await checkForPromotedUpdate({
      currentVersion: '18.4.0',
      settingsPath,
      env: {},
      fetchJson: async () => ({ ok: false, status: 503, body: null }),
    });
    expect(httpFail.ok).toBe(false);
    if (!httpFail.ok) {
      expect(httpFail.currentVersion).toBe('18.4.0');
      expect(httpFail.error).toContain('HTTP 503');
    }

    const schemaFail = await checkForPromotedUpdate({
      currentVersion: '18.4.0',
      settingsPath,
      env: {},
      fetchJson: async () => ({ ok: true, status: 200, body: { schemaVersion: 2, promotedVersion: '19.0.0' } }),
    });
    expect(schemaFail.ok).toBe(false);
    if (!schemaFail.ok) {
      expect(schemaFail.error).toContain('schemaVersion');
    }
  });
});

describe('createCachedUpdateChecker', () => {
  it('caches successful results within TTL, honors force cooldown, coalesces concurrency, and never caches errors', async () => {
    let clock = 1_000_000;
    let calls = 0;
    let shouldFail = false;

    const checker = createCachedUpdateChecker(
      async (): Promise<ManualUpdateCheckOutcome> => {
        calls++;
        if (shouldFail) return { ok: false, currentVersion: '18.4.0', error: 'network down' };
        return {
          ok: true,
          result: {
            status: 'up-to-date',
            currentVersion: '18.4.0',
            latestVersion: '18.4.0',
            updateAvailable: false,
            checkedAt: new Date(clock).toISOString(),
            releaseUrl: `${CLAUDE_MEM_RELEASES_URL}/tag/v18.4.0`,
            updateCommand: CLAUDE_MEM_UPDATE_COMMAND,
          },
        };
      },
      { cacheTtlMs: 60_000, forceCooldownMs: 10_000, now: () => clock },
    );

    // Concurrent calls coalesce into 1 underlying fetch
    const [a, b] = await Promise.all([checker(false), checker(false)]);
    expect(calls).toBe(1);
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);

    // Within TTL (60s): cached
    clock += 5_000;
    await checker(false);
    expect(calls).toBe(1);

    // Force within cooldown (10s): still cached
    await checker(true);
    expect(calls).toBe(1);

    // Force past cooldown (10s) but within normal TTL: triggers fresh check
    clock += 6_000;
    await checker(true);
    expect(calls).toBe(2);

    // Failures are never cached
    clock += 65_000;
    shouldFail = true;
    const failed = await checker(false);
    expect(failed.ok).toBe(false);
    expect(calls).toBe(3);

    shouldFail = false;
    const recovered = await checker(false);
    expect(recovered.ok).toBe(true);
    expect(calls).toBe(4);
  });
});

describe('GET /api/version/check route and origin guard', () => {
  async function withVersionRoute(
    checker: (force?: boolean) => Promise<ManualUpdateCheckOutcome>,
    run: (baseUrl: string) => Promise<void>,
  ): Promise<void> {
    const app = express();
    const routes = new ViewerRoutes(
      {} as never,
      {} as never,
      {} as never,
      undefined,
      '',
      checker,
    );
    routes.setupRoutes(app);
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const { port } = server.address() as { port: number };
    try {
      await run(`http://127.0.0.1:${port}`);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    }
  }

  it('serves same-origin viewer and non-browser callers, and refuses foreign browser reads with 403', async () => {
    const forceFlags: boolean[] = [];
    await withVersionRoute(
      async (force) => {
        forceFlags.push(Boolean(force));
        return {
          ok: true,
          result: {
            status: 'update-available',
            currentVersion: '18.4.0',
            latestVersion: '18.5.0',
            updateAvailable: true,
            checkedAt: '2027-01-01T00:00:00.000Z',
            releaseUrl: `${CLAUDE_MEM_RELEASES_URL}/tag/v18.5.0`,
            updateCommand: CLAUDE_MEM_UPDATE_COMMAND,
          },
        };
      },
      async (baseUrl) => {
        // Non-browser caller (MCP server / CLI)
        const okRes = await fetch(`${baseUrl}/api/version/check?force=true`);
        expect(okRes.status).toBe(200);
        expect(okRes.headers.get('cache-control')).toBe('no-store');
        expect(await okRes.json()).toMatchObject({
          status: 'update-available',
          currentVersion: '18.4.0',
          latestVersion: '18.5.0',
          updateAvailable: true,
        });
        expect(forceFlags).toEqual([true]);

        // Same-origin viewer request
        const sameOrigin = await fetch(`${baseUrl}/api/version/check`, {
          headers: { Origin: baseUrl, Referer: `${baseUrl}/viewer`, 'Sec-Fetch-Site': 'same-origin' },
        });
        expect(sameOrigin.status).toBe(200);

        // Foreign browser requests must be blocked with 403
        for (const headers of [
          { Origin: 'http://localhost:3000' },
          { 'Sec-Fetch-Site': 'cross-site' },
          { Referer: 'http://localhost:3000/' },
        ]) {
          const blocked = await fetch(`${baseUrl}/api/version/check`, { headers });
          expect(blocked.status).toBe(403);
        }
      },
    );
  });

  it('returns 502 with error and currentVersion when upstream check fails', async () => {
    await withVersionRoute(
      async () => ({ ok: false, currentVersion: '18.4.0', error: 'timeout reached' }),
      async (baseUrl) => {
        const res = await fetch(`${baseUrl}/api/version/check`);
        expect(res.status).toBe(502);
        expect(await res.json()).toEqual({ error: 'timeout reached', currentVersion: '18.4.0' });
      },
    );
  });
});
