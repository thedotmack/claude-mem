// SPDX-License-Identifier: Apache-2.0

import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import type { Request, Response } from 'express';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { SettingsRoutes } from '../../../../src/services/worker/http/routes/SettingsRoutes.js';
import { SettingsDefaultsManager } from '../../../../src/shared/SettingsDefaultsManager.js';
import { SETTINGS_SCHEMA, SETTING_KEYS } from '../../../../src/shared/settings-schema.js';
import { paths } from '../../../../src/shared/paths.js';

// The GET mask allowlist at b27640dc2, before it was partly derived from the schema.
const LEGACY_MASKED_KEYS = [
  'CLAUDE_MEM_CLOUD_SYNC_MCP_TOKEN',
  'CLAUDE_MEM_CLOUD_SYNC_TOKEN',
  'CLAUDE_MEM_DECISION_API_KEY',
  'CLAUDE_MEM_DREX_API_KEY',
  'CLAUDE_MEM_GEMINI_API_KEY',
  'CLAUDE_MEM_GEMINI_API_KEYS',
  'CLAUDE_MEM_GROK_BOT_WEBHOOK_SECRET',
  'CLAUDE_MEM_GROK_BOT_WEBHOOK_URL',
  'CLAUDE_MEM_HINDSIGHT_API_KEY',
  'CLAUDE_MEM_LOCAL_API_TOKEN',
  'CLAUDE_MEM_NOTION_TOKEN',
  'CLAUDE_MEM_ONLINE_SIGNUP_EMAIL',
  'CLAUDE_MEM_ONLINE_SIGNUP_NOTE',
  'CLAUDE_MEM_OPENAI_COMPAT_API_KEY',
  'CLAUDE_MEM_OPENAI_COMPAT_API_KEYS',
  'CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_API_KEY',
  'CLAUDE_MEM_OPENROUTER_API_KEY',
  'CLAUDE_MEM_OPENROUTER_API_KEYS',
  'CLAUDE_MEM_PRO_MEMORY_KEY',
  'CLAUDE_MEM_PRO_TRIAL_EMAIL',
  'CLAUDE_MEM_REDIS_URL',
  'CLAUDE_MEM_SERVER_API_KEY',
  'CLAUDE_MEM_SERVER_BETA_API_KEY',
  'CLAUDE_MEM_TELEGRAM_BOT_TOKEN',
  'CLAUDE_MEM_TELEGRAM_WRAPUP_ROUTES',
  'CLAUDE_MEM_WORKER_INGEST_TOKEN',
] as const;

// Wave 3 gate R4-8: GET /api/settings is unauthenticated. A key pool written
// as a JSON array (api-key-pool accepts arrays) came back in cleartext. These
// tests drive the real handlers: every secret shape is masked on GET, and a
// viewer save that posts the GET body back unchanged keeps every stored value.

function handlers() {
  const routes: Record<string, (req: Request, res: Response) => void> = {};
  const app = {
    get: mock((path: string, ...hs: Array<(req: Request, res: Response) => void>) => { routes[`GET ${path}`] = hs[hs.length - 1]; }),
    post: mock((path: string, ...hs: Array<(req: Request, res: Response) => void>) => { routes[`POST ${path}`] = hs[hs.length - 1]; }),
  };
  new SettingsRoutes({} as never).setupRoutes(app as never);
  return routes;
}

function call(handler: (req: Request, res: Response) => void, body: Record<string, unknown> = {}) {
  const json = mock((_payload: unknown) => {});
  let statusCode = 200;
  const res = {
    json,
    status: mock((code: number) => { statusCode = code; return { json }; }),
    headersSent: false,
  } as unknown as Response;
  handler({ body, path: '/api/settings', params: {}, query: {}, headers: {} } as Request, res);
  return { payload: json.mock.calls[0]?.[0] as Record<string, unknown>, status: () => statusCode };
}

describe('GET /api/settings masks every secret shape', () => {
  const settingsPath = paths.settings();
  let prior: string | undefined;

  beforeEach(() => {
    prior = existsSync(settingsPath) ? readFileSync(settingsPath, 'utf-8') : undefined;
  });

  afterEach(() => {
    if (prior === undefined) rmSync(settingsPath, { force: true });
    else writeFileSync(settingsPath, prior, 'utf-8');
  });

  const STORED = {
    CLAUDE_MEM_PROVIDER: 'openrouter',
    CLAUDE_MEM_OPENROUTER_API_KEY: 'sk-or-v1-singleSECRET0001',
    CLAUDE_MEM_OPENROUTER_API_KEYS: ['sk-or-v1-arraySECRET0002', 'sk-or-v1-arraySECRET0003'],
    CLAUDE_MEM_GEMINI_API_KEYS: 'AIza-listSECRET0004,AIza-listSECRET0005',
    CLAUDE_MEM_OPENAI_COMPAT_API_KEYS: 'nvapi-lineSECRET0006\nnvapi-lineSECRET0007',
    CLAUDE_MEM_OPENAI_COMPAT_API_KEY: 'nvapi-singleSECRET0008',
  };

  it('masks exactly the pre-schema GET key set, including every known _TOKEN and _KEY setting', () => {
    const tokenAndKeyNames = Object.keys(SettingsDefaultsManager.getAllDefaults()).filter(key => /_(TOKEN|KEY)$/.test(key));
    const displayPrefs = ['CLAUDE_MEM_CONTEXT_SHOW_READ_TOKENS', 'CLAUDE_MEM_CONTEXT_SHOW_WORK_TOKENS'];
    const candidates = [...new Set([...LEGACY_MASKED_KEYS, ...SETTING_KEYS, ...tokenAndKeyNames])];
    const priorEnv = candidates.map(key => [key, process.env[key]] as const);
    const fixtures = Object.fromEntries(candidates.map((key, index) => [key, `fixture-credential-${index}-tail`]));
    fixtures.CLAUDE_MEM_CHROMA_API_KEY = 'fixture-credential-chroma-tail';
    Object.assign(fixtures, Object.fromEntries(displayPrefs.map(key => [key, 'true'])));
    try {
      for (const key of candidates) delete process.env[key];
      writeFileSync(settingsPath, JSON.stringify(fixtures));
      const shown = call(handlers()['GET /api/settings']).payload;
      const masked = candidates.filter(key => typeof shown[key] === 'string' && /^\*+tail$/.test(shown[key])).sort();
      expect(masked).toEqual([...LEGACY_MASKED_KEYS]);
      for (const key of tokenAndKeyNames) expect(masked).toContain(key);
      // A key left behind by the retired remote Chroma setup is never sent at all.
      expect(shown).not.toHaveProperty('CLAUDE_MEM_CHROMA_API_KEY');
      for (const key of displayPrefs) expect(shown[key]).toBe('true');
      for (const key of LEGACY_MASKED_KEYS) expect(shown[key]).toBe(`${'*'.repeat(fixtures[key].length - 4)}tail`);
      for (const key of SETTING_KEYS.filter(key => SETTINGS_SCHEMA[key].secret)) expect(masked).toContain(key);
    } finally {
      for (const [key, value] of priorEnv) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it('never returns a stored key in cleartext, whether a string, a comma or newline list, or an array', () => {
    writeFileSync(settingsPath, JSON.stringify(STORED));
    const text = JSON.stringify(call(handlers()['GET /api/settings']).payload);
    for (const secret of ['singleSECRET0001', 'arraySECRET0002', 'arraySECRET0003', 'listSECRET0004', 'listSECRET0005', 'lineSECRET0006', 'lineSECRET0007', 'singleSECRET0008']) {
      expect(text).not.toContain(secret);
    }
  });

  it('keeps every stored key when the viewer posts the GET body back unchanged', () => {
    writeFileSync(settingsPath, JSON.stringify(STORED));
    const routes = handlers();
    const got = call(routes['GET /api/settings']).payload;
    const posted = call(routes['POST /api/settings'], got);
    expect(posted.status()).toBe(200);

    const after = JSON.parse(readFileSync(settingsPath, 'utf-8'));
    expect(after.CLAUDE_MEM_OPENROUTER_API_KEY).toBe(STORED.CLAUDE_MEM_OPENROUTER_API_KEY);
    expect(after.CLAUDE_MEM_OPENROUTER_API_KEYS).toEqual(STORED.CLAUDE_MEM_OPENROUTER_API_KEYS);
    expect(after.CLAUDE_MEM_GEMINI_API_KEYS).toBe(STORED.CLAUDE_MEM_GEMINI_API_KEYS);
    expect(after.CLAUDE_MEM_OPENAI_COMPAT_API_KEYS).toBe(STORED.CLAUDE_MEM_OPENAI_COMPAT_API_KEYS);
    expect(after.CLAUDE_MEM_OPENAI_COMPAT_API_KEY).toBe(STORED.CLAUDE_MEM_OPENAI_COMPAT_API_KEY);
  });

  it('still takes a real replacement pool from the viewer', () => {
    writeFileSync(settingsPath, JSON.stringify(STORED));
    const routes = handlers();
    const got = call(routes['GET /api/settings']).payload;
    call(routes['POST /api/settings'], { ...got, CLAUDE_MEM_OPENROUTER_API_KEYS: 'sk-or-v1-new1,sk-or-v1-new2' });

    const after = JSON.parse(readFileSync(settingsPath, 'utf-8'));
    expect(after.CLAUDE_MEM_OPENROUTER_API_KEYS).toBe('sk-or-v1-new1,sk-or-v1-new2');
  });
});
