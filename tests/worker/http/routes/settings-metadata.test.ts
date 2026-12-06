// SPDX-License-Identifier: Apache-2.0

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import express from 'express';
import { readFileSync, rmSync, writeFileSync } from 'fs';
import { SettingsRoutes } from '../../../../src/services/worker/http/routes/SettingsRoutes.js';
import { SettingsDefaultsManager } from '../../../../src/shared/SettingsDefaultsManager.js';
import { getDefaultWorkerPort } from '../../../../src/shared/install-port.js';
import { paths } from '../../../../src/shared/paths.js';

const settingsFile = paths.settings();
const key = 'CLAUDE_MEM_SEARCH_RECENCY_DAYS';
const credential = 'test-provider-credential';

function request(boot?: ReturnType<typeof SettingsDefaultsManager.getAllDefaults>) {
  const app = express();
  app.use(express.json());
  new SettingsRoutes({} as never, () => boot).setupRoutes(app);
  return async (run: (url: string) => Promise<void>) => {
    const server = app.listen(0, '127.0.0.1');
    try {
      await new Promise<void>(resolve => server.once('listening', resolve));
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing fixture address');
      await run(`http://127.0.0.1:${address.port}/api/settings`);
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  };
}

function post(url: string, body: Record<string, unknown>) {
  return fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}

describe('settings metadata and changes', () => {
  let prior: string | undefined;
  let priorOverride: string | undefined;
  beforeEach(() => {
    try { prior = readFileSync(settingsFile, 'utf-8'); }
    catch { prior = undefined; }
    priorOverride = process.env[key];
    delete process.env[key];
  });
  afterEach(() => {
    if (prior === undefined) rmSync(settingsFile, { force: true });
    else writeFileSync(settingsFile, prior);
    if (priorOverride === undefined) delete process.env[key];
    else process.env[key] = priorOverride;
  });

  it('metadata exposes install defaults and locked key names only', async () => {
    process.env[key] = '';
    writeFileSync(settingsFile, JSON.stringify({
      CLAUDE_MEM_GEMINI_API_KEY: credential,
      CLAUDE_MEM_OPENAI_COMPAT_API_KEY: 'cm_pro_test_key',
      CLAUDE_MEM_OPENAI_COMPAT_BASE_URL: 'http://127.0.0.1:19999/v1',
    }));
    await request()(async url => {
      const result = await fetch(`${url}/metadata`);
      expect(result.status).toBe(200);
      expect(result.headers.get('cache-control')).toBe('no-store');
      const metadata = await result.json();
      expect(metadata.defaults.CLAUDE_MEM_WORKER_PORT).toBe(String(getDefaultWorkerPort(paths.dataDir())));
      expect(metadata.defaults.CLAUDE_MEM_GEMINI_API_KEY).toBeUndefined();
      expect(metadata.envOverriddenKeys).toContain(key);
      expect(metadata.restartRequiredKeys).toContain('CLAUDE_MEM_BACKUP_ENABLED');
      expect(metadata.configuredSecretKeys).toContain('CLAUDE_MEM_GEMINI_API_KEY');
      expect(metadata.configuredSecretKeys).not.toContain('CLAUDE_MEM_OPENAI_COMPAT_API_KEY');
      expect(JSON.stringify(metadata)).not.toContain(credential);
      const old = await (await fetch(url)).json();
      expect(old.env).toBeUndefined();
      expect(old.CLAUDE_MEM_GEMINI_API_KEY).not.toBe(credential);
      expect(old[key]).toBe('');
      expect((await fetch(`${url}/metadata`, { headers: { 'Sec-Fetch-Site': 'same-site' } })).status).toBe(403);
    });
  });

  it('rejects changed overrides atomically but accepts full-body echoes', async () => {
    process.env[key] = '14';
    const file = JSON.stringify({ env: { [key]: '7' }, theme: 'dark' });
    writeFileSync(settingsFile, file);
    await request()(async url => {
      const refused = await post(url, { [key]: '30', CLAUDE_MEM_CONTEXT_OBSERVATIONS: '37' });
      expect(refused.status).toBe(400);
      expect((await refused.json()).issues).toEqual([{ key, code: 'env-overridden', params: {} }]);
      expect(readFileSync(settingsFile, 'utf-8')).toBe(file);
      const shown = await (await fetch(url)).json();
      expect((await post(url, { ...shown, CLAUDE_MEM_CONTEXT_OBSERVATIONS: '37' })).status).toBe(200);
      expect(JSON.parse(readFileSync(settingsFile, 'utf-8'))).toEqual({
        env: { [key]: '7', CLAUDE_MEM_CONTEXT_OBSERVATIONS: '37' }, theme: 'dark',
      });
    });
  });

  it('reports ranged settings with legacy and structured errors', async () => {
    writeFileSync(settingsFile, '{}');
    await request()(async url => {
      const refused = await post(url, { CLAUDE_MEM_CONTEXT_OBSERVATIONS: 201 });
      expect(refused.status).toBe(400);
      expect(await refused.json()).toEqual({
        success: false,
        error: 'CLAUDE_MEM_CONTEXT_OBSERVATIONS must be between 0 and 200',
        issues: [{ key: 'CLAUDE_MEM_CONTEXT_OBSERVATIONS', code: 'range', params: { min: 0, max: 200 } }],
      });
    });
  });

  it('reports pending restart from the running settings', async () => {
    writeFileSync(settingsFile, '{}');
    const read = () => SettingsDefaultsManager.loadFromFile(settingsFile, true, { readOnly: true });
    await request(read())(async url => {
      const pending = async () => (await (await fetch(`${url}/metadata`)).json()).restartPendingKeys;
      expect(await pending()).toEqual([]);
      expect((await post(url, { [key]: '14' })).status).toBe(200);
      expect(await pending()).toEqual([key]);
      await request(read())(async fresh => {
        expect((await (await fetch(`${fresh}/metadata`)).json()).restartPendingKeys).toEqual([]);
      });
      expect((await post(url, { [key]: '90' })).status).toBe(200);
      expect(await pending()).toEqual([]);
    });
  });

  it('changes only the intended new HTTP settings', async () => {
    const protectedValues = { CLAUDE_MEM_OPENAI_COMPAT_BASE_URL: 'https://example.org/v1', CLAUDE_CODE_PATH: '/existing/claude' };
    writeFileSync(settingsFile, JSON.stringify(protectedValues));
    const changes = {
      [key]: '0', CLAUDE_MEM_SEARCH_MAX_DISTANCE: 0, CLAUDE_MEM_REDACT_ENABLED: 'true',
      CLAUDE_MEM_REDACT_GENERIC_ENABLED: 'true', CLAUDE_MEM_EXCLUDED_PROJECTS: 'private,local',
    };
    await request()(async url => {
      expect((await post(url, { ...changes, CLAUDE_MEM_OPENAI_COMPAT_BASE_URL: '', CLAUDE_CODE_PATH: '/other/claude' })).status).toBe(200);
      expect(JSON.parse(readFileSync(settingsFile, 'utf-8'))).toEqual({ ...protectedValues, ...changes });
      expect((await post(url, { [key]: '2.5', CLAUDE_MEM_REDACT_ENABLED: false })).status).toBe(400);
      expect((await post(url, { CLAUDE_MEM_REDACT_GENERIC_ENABLED: 'yes' })).status).toBe(400);
    });
  });
});
