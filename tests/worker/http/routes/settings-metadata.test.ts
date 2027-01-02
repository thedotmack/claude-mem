// SPDX-License-Identifier: Apache-2.0

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import express from 'express';
import { readFileSync, rmSync, writeFileSync } from 'fs';
import { SettingsRoutes } from '../../../../src/services/worker/http/routes/SettingsRoutes.js';
import { SettingsDefaultsManager } from '../../../../src/shared/SettingsDefaultsManager.js';
import { getDefaultWorkerPort } from '../../../../src/shared/install-port.js';
import { paths } from '../../../../src/shared/paths.js';

const settingsFile = paths.settings();
const credentialFile = `${settingsFile}.test-provider.env`;
const key = 'CLAUDE_MEM_SEARCH_RECENCY_DAYS';
const logLevel = 'CLAUDE_MEM_LOG_LEVEL';
const credential = 'test-provider-credential';
const geminiKey = 'CLAUDE_MEM_GEMINI_API_KEY';
const openRouterKey = 'CLAUDE_MEM_OPENROUTER_API_KEY';
const compatKey = 'CLAUDE_MEM_OPENAI_COMPAT_API_KEY';
const drexKey = 'CLAUDE_MEM_DREX_API_KEY';
const typesafeKey = 'CLAUDE_MEM_TYPESAFE_API_KEY';
const isolatedEnvironment = [
  key, logLevel, geminiKey, openRouterKey, compatKey, drexKey, typesafeKey, 'CLAUDE_MEM_ENV_FILE', 'CLAUDE_MEM_PUBLIC_URL',
  'CLAUDE_MEM_GEMINI_API_KEYS', 'CLAUDE_MEM_OPENROUTER_API_KEYS', 'CLAUDE_MEM_OPENAI_COMPAT_API_KEYS',
  'CLAUDE_MEM_OPENROUTER_BASE_URL', 'OPENROUTER_BASE_URL', 'CLAUDE_MEM_OPENAI_COMPAT_BASE_URL',
  'CLAUDE_MEM_OPENROUTER_MODEL', 'CLAUDE_MEM_BACKUP_RETAIN_COUNT', 'CLAUDE_MEM_OPENAI_COMPAT_DEFAULT_MODEL',
  'CLAUDE_MEM_OBSERVER_CONTEXT_WINDOW', 'CLAUDE_MEM_OBSERVER_MAX_OUTPUT_TOKENS',
];

function request(boot?: ReturnType<typeof SettingsDefaultsManager.getAllDefaults>, publicViewerUrl?: string) {
  const app = express();
  app.use(express.json());
  const routes = new SettingsRoutes({} as never, () => boot, publicViewerUrl);
  Object.assign(routes, { toggleMcp: () => { throw new Error('The fixture must not change MCP configuration'); } });
  routes.setupRoutes(app);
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
  let priorEnvironment: Array<readonly [string, string | undefined]>;
  beforeEach(() => {
    try { prior = readFileSync(settingsFile, 'utf-8'); }
    catch { prior = undefined; }
    priorEnvironment = isolatedEnvironment.map(key => [key, process.env[key]] as const);
    for (const key of isolatedEnvironment) delete process.env[key];
    process.env.CLAUDE_MEM_ENV_FILE = credentialFile;
  });
  afterEach(() => {
    if (prior === undefined) rmSync(settingsFile, { force: true });
    else writeFileSync(settingsFile, prior);
    rmSync(credentialFile, { force: true });
    for (const [key, value] of priorEnvironment) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('metadata exposes install defaults and locked key names only', async () => {
    process.env[key] = '';
    const openRouterCredential = 'test-openrouter-credential';
    const compatCredential = 'cm_pro_test_key';
    writeFileSync(settingsFile, JSON.stringify({
      [geminiKey]: credential,
      [openRouterKey]: openRouterCredential,
      [compatKey]: compatCredential,
      CLAUDE_MEM_OPENAI_COMPAT_BASE_URL: 'http://127.0.0.1:19999/v1',
    }));
    await request()(async url => {
      const result = await fetch(`${url}/metadata`);
      expect(result.status).toBe(200);
      expect(result.headers.get('cache-control')).toBe('no-store');
      const metadata = await result.json();
      expect(metadata.defaults.CLAUDE_MEM_WORKER_PORT).toBe(String(getDefaultWorkerPort(paths.dataDir())));
      for (const secretKey of [geminiKey, openRouterKey, compatKey]) expect(metadata.defaults[secretKey]).toBeUndefined();
      expect(metadata.envOverriddenKeys).toContain(key);
      expect(metadata.restartRequiredKeys).toContain('CLAUDE_MEM_BACKUP_ENABLED');
      expect(metadata.configuredSecretKeys).toContain('CLAUDE_MEM_GEMINI_API_KEY');
      expect(metadata.configuredSecretKeys).not.toContain('CLAUDE_MEM_OPENAI_COMPAT_API_KEY');
      const old = await (await fetch(url)).json();
      expect(old.env).toBeUndefined();
      for (const secret of [credential, openRouterCredential, compatCredential]) {
        expect(JSON.stringify(metadata)).not.toContain(secret);
        expect(JSON.stringify(old)).not.toContain(secret);
      }
      expect(old[key]).toBe('');
      expect((await fetch(`${url}/metadata`, { headers: { 'Sec-Fetch-Site': 'same-site' } })).status).toBe(403);
    });
  });

  it.each([geminiKey, compatKey])('keeps settings editable when %s is malformed on disk', async secretKey => {
    const malformed = { nested: 'fixture-non-string-credential' };
    writeFileSync(settingsFile, JSON.stringify({ [secretKey]: malformed, [openRouterKey]: credential }));
    await request()(async url => {
      const response = await fetch(`${url}/metadata`);
      expect(response.status).toBe(200);
      const metadata = await response.json();
      expect(metadata.configuredSecretKeys).toContain(openRouterKey);
      expect(metadata.configuredSecretKeys).not.toContain(secretKey);
      expect(JSON.stringify(metadata)).not.toContain(malformed.nested);
      expect((await post(url, { CLAUDE_MEM_CONTEXT_OBSERVATIONS: '37' })).status).toBe(200);
      expect(JSON.parse(readFileSync(settingsFile, 'utf-8'))[secretKey]).toEqual(malformed);
    });
  });

  it('serves metadata when an inactive OpenAI-compatible provider has a non-string model override', async () => {
    writeFileSync(settingsFile, JSON.stringify({
      CLAUDE_MEM_PROVIDER: 'claude',
      CLAUDE_MEM_OPENAI_COMPAT_DEFAULT_MODEL: 5,
    }));
    await request()(async url => {
      const response = await fetch(`${url}/metadata`);
      expect(response.status).toBe(200);
      expect((await response.json()).defaults.CLAUDE_MEM_PROVIDER).toBeDefined();
    });
  });

  it('distinguishes stored single keys from credentials that remain after clearing them', async () => {
    writeFileSync(credentialFile, 'GEMINI_API_KEY=fixture-env-key\n');
    const otherKeys = { CLAUDE_MEM_OPENROUTER_API_KEYS: ['fixture-pool-key'] };
    writeFileSync(settingsFile, JSON.stringify(otherKeys));
    await request()(async url => {
      const read = async () => (await fetch(`${url}/metadata`)).json();
      const keys = [geminiKey, openRouterKey];
      expect(await read()).toMatchObject({
        configuredSecretKeys: keys, clearableSecretKeys: [], remainingSecretKeys: keys,
      });
      writeFileSync(settingsFile, JSON.stringify({ ...otherKeys, [geminiKey]: credential, [openRouterKey]: credential }));
      expect(await read()).toMatchObject({
        configuredSecretKeys: keys, clearableSecretKeys: keys, remainingSecretKeys: keys,
      });
      expect((await post(url, { [geminiKey]: '', [openRouterKey]: '' })).status).toBe(200);
      expect(await read()).toMatchObject({
        configuredSecretKeys: keys, clearableSecretKeys: [], remainingSecretKeys: keys,
      });
    });
  });

  it.each([['Drex', drexKey], ['TypeSafe', typesafeKey]] as const)('reports a %s key from settings.json or the worker environment, and only the stored one as clearable', async (_name, secretKey) => {
    writeFileSync(settingsFile, JSON.stringify({ [secretKey]: credential }));
    await request()(async url => {
      const read = async () => (await fetch(`${url}/metadata`)).json();
      expect(await read()).toMatchObject({
        configuredSecretKeys: [secretKey], clearableSecretKeys: [secretKey], remainingSecretKeys: [],
      });
      expect((await post(url, { [secretKey]: '' })).status).toBe(200);
      expect(await read()).toMatchObject({
        configuredSecretKeys: [], clearableSecretKeys: [], remainingSecretKeys: [],
      });
      process.env[secretKey] = credential;
      expect(await read()).toMatchObject({
        configuredSecretKeys: [secretKey], clearableSecretKeys: [], remainingSecretKeys: [secretKey],
      });
    });
  });

  it('allows the LAN and published HTTPS viewer to read metadata while refusing unrelated browser origins', async () => {
    writeFileSync(settingsFile, '{}');
    await request(undefined, 'https://viewer.example.test/')(async url => {
      const metadata = (headers: Record<string, string>) => fetch(`${url}/metadata`, { headers });
      const lan = '192.0.2.10:43100';
      expect((await metadata({ Host: lan, Referer: `http://${lan}/viewer.html` })).status).toBe(200);
      expect((await metadata({ Referer: 'https://viewer.example.test/viewer.html', 'Sec-Fetch-Site': 'same-origin' })).status).toBe(200);
      expect((await metadata({ Host: lan, Referer: `http://${lan.replace('43100', '43101')}/viewer.html` })).status).toBe(403);
      expect((await metadata({ Referer: 'https://another.example.test/viewer.html', 'Sec-Fetch-Site': 'cross-site' })).status).toBe(403);
    });
  });

  it('refuses settings and MCP writes from LAN and forwarded browser origins', async () => {
    writeFileSync(settingsFile, '{}');
    await request(undefined, 'https://viewer.example.test')(async url => {
      for (const [target, body] of [
        [url, { [key]: '30' }],
        [new URL('/api/mcp/toggle', url).href, { enabled: false }],
      ] as const) {
        for (const headers of [
          { Host: '192.0.2.10:43100', Origin: 'http://192.0.2.10:43100' },
          { Origin: 'https://viewer.example.test' },
        ]) {
          const response = await fetch(target, {
            method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
          });
          expect(response.status).toBe(403);
        }
      }
      expect(readFileSync(settingsFile, 'utf-8')).toBe('{}');
    });
  });

  it('keeps accepting OpenRouter model arrays and rejects arrays containing non-model types', async () => {
    const modelKey = 'CLAUDE_MEM_OPENROUTER_MODEL';
    writeFileSync(settingsFile, JSON.stringify({ [modelKey]: ['vendor/old'] }));
    await request()(async url => {
      const models = ['vendor/first', 'vendor/fallback'];
      expect((await post(url, { [modelKey]: models })).status).toBe(200);
      expect(JSON.parse(readFileSync(settingsFile, 'utf-8'))[modelKey]).toEqual(models);
      expect((await post(url, { [modelKey]: [...models, 1] })).status).toBe(400);
      expect(JSON.parse(readFileSync(settingsFile, 'utf-8'))[modelKey]).toEqual(models);
    });
  });

  it('accepts automatic and explicit observer windows while preserving the required output cap bounds', async () => {
    const windowKey = 'CLAUDE_MEM_OBSERVER_CONTEXT_WINDOW';
    const capKey = 'CLAUDE_MEM_OBSERVER_MAX_OUTPUT_TOKENS';
    writeFileSync(settingsFile, JSON.stringify({ [windowKey]: '', [capKey]: '4096' }));
    await request()(async url => {
      const apply = async (values: Record<string, unknown>) => (await post(url, values)).status;
      expect(await apply({ [windowKey]: '16384', [capKey]: 8192 })).toBe(200);
      expect(JSON.parse(readFileSync(settingsFile, 'utf-8'))).toEqual({ [windowKey]: '16384', [capKey]: 8192 });
      for (const value of ['', '255', '1000001', '512.5']) expect(await apply({ [capKey]: value })).toBe(400);
      expect(await apply({ [windowKey]: '8191' })).toBe(400);
      expect(await apply({ [windowKey]: '' })).toBe(200);
      expect(JSON.parse(readFileSync(settingsFile, 'utf-8'))).toEqual({ [windowKey]: '', [capKey]: 8192 });
    });
  });

  it('rejects abbreviated backup counts atomically and persists an explicit decimal count', async () => {
    const retain = 'CLAUDE_MEM_BACKUP_RETAIN_COUNT';
    const stored = JSON.stringify({ [retain]: '21' });
    writeFileSync(settingsFile, stored);
    await request()(async url => {
      for (const value of ['1e2', '21.5', '21days']) {
        expect((await post(url, { [retain]: value })).status).toBe(400);
        expect(readFileSync(settingsFile, 'utf-8')).toBe(stored);
      }
      expect((await post(url, { [retain]: '100' })).status).toBe(200);
      expect(JSON.parse(readFileSync(settingsFile, 'utf-8'))[retain]).toBe('100');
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

  it.each([
    [key, '14', '90'],
    [logLevel, 'DEBUG', 'INFO'],
  ])('reports pending restart for %s from the running settings', async (setting, changed, original) => {
    writeFileSync(settingsFile, '{}');
    const read = () => SettingsDefaultsManager.loadFromFile(settingsFile, true, { readOnly: true });
    await request(read())(async url => {
      const pending = async () => (await (await fetch(`${url}/metadata`)).json()).restartPendingKeys;
      expect(await pending()).toEqual([]);
      expect((await post(url, { [setting]: changed })).status).toBe(200);
      expect(await pending()).toEqual([setting]);
      await request(read())(async fresh => {
        expect((await (await fetch(`${fresh}/metadata`)).json()).restartPendingKeys).toEqual([]);
      });
      expect((await post(url, { [setting]: original })).status).toBe(200);
      expect(await pending()).toEqual([]);
    });
  });

  it('compares the effective log level with the running level', async () => {
    const boot = { ...SettingsDefaultsManager.loadFromFile(settingsFile, true, { readOnly: true }), [logLevel]: 'INFO' };
    await request(boot)(async url => {
      for (const [value, pending] of [
        ['info', []], ['', []], ['unknown', []], ['warn', [logLevel]],
        ['0', []], ['1', []], ['2', []], ['3', []], ['4', []],
      ] as const) {
        writeFileSync(settingsFile, JSON.stringify({ [logLevel]: value }));
        const response = await fetch(`${url}/metadata`);
        expect(response.status).toBe(200);
        expect((await response.json()).restartPendingKeys).toEqual(pending);
      }
    });
  });

  it('changes only the intended new HTTP settings', async () => {
    const protectedValues = { CLAUDE_MEM_OPENAI_COMPAT_BASE_URL: 'https://example.org/v1', CLAUDE_CODE_PATH: '/existing/claude' };
    writeFileSync(settingsFile, JSON.stringify(protectedValues));
    const changes = {
      [key]: '0', CLAUDE_MEM_SEARCH_MAX_DISTANCE: 0, CLAUDE_MEM_REDACT_ENABLED: 'false',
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
