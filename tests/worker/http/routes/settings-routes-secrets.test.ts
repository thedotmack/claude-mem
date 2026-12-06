import { describe, it, expect, beforeEach, afterEach, mock } from 'bun:test';
import type { Request, Response } from 'express';
import { localExpressRequest } from '../../../helpers/local-express-request.js';
import { existsSync, readFileSync, writeFileSync, rmSync } from 'fs';
import { SettingsRoutes } from '../../../../src/services/worker/http/routes/SettingsRoutes.js';
import { SettingsDefaultsManager } from '../../../../src/shared/SettingsDefaultsManager.js';
import { paths } from '../../../../src/shared/paths.js';

function expectedMask(value: string): string {
  if (value.length <= 4) return '*'.repeat(value.length);
  return `${'*'.repeat(value.length - 4)}${value.slice(-4)}`;
}

function createMockRes(): {
  res: Partial<Response>;
  jsonSpy: ReturnType<typeof mock>;
  statusSpy: ReturnType<typeof mock>;
} {
  const jsonSpy = mock(() => {});
  const statusSpy = mock(() => ({ json: jsonSpy }));
  return {
    res: { json: jsonSpy, status: statusSpy, headersSent: false } as unknown as Partial<Response>,
    jsonSpy,
    statusSpy,
  };
}

function captureHandlers(routes: SettingsRoutes): {
  get: (req: Request, res: Response) => void;
  post: (req: Request, res: Response) => void;
} {
  let getHandler!: (req: Request, res: Response) => void;
  let postHandler!: (req: Request, res: Response) => void;
  const mockApp: any = {
    get: mock((path: string, ...handlers: Array<(req: Request, res: Response) => void>) => {
      if (path === '/api/settings') {
        getHandler = handlers[handlers.length - 1];
      }
    }),
    post: mock((path: string, ...handlers: Array<(req: Request, res: Response) => void>) => {
      if (path === '/api/settings') {
        postHandler = handlers[handlers.length - 1];
      }
    }),
  };
  routes.setupRoutes(mockApp);
  return { get: getHandler, post: postHandler };
}

const SECRET_ENV_KEYS = [
  ...Object.keys(SettingsDefaultsManager.getAllDefaults()).filter(key => /(_API_KEYS?|_TOKEN|_SECRET)$/.test(key)),
  'CLAUDE_MEM_PRO_MEMORY_KEY',
  'CLAUDE_MEM_REDIS_URL',
  'CLAUDE_MEM_TELEGRAM_WRAPUP_ROUTES',
  'CLAUDE_MEM_GROK_BOT_WEBHOOK_URL',
  'CLAUDE_MEM_ONLINE_SIGNUP_EMAIL',
  'CLAUDE_MEM_ONLINE_SIGNUP_NOTE',
  'CLAUDE_MEM_PRO_TRIAL_EMAIL',
];

describe('SettingsRoutes — credential redaction (#3861)', () => {
  const settingsPath = paths.settings();
  let priorSettingsContent: string | undefined;
  let priorEnv: Record<string, string | undefined>;
  let handlers: ReturnType<typeof captureHandlers>;

  beforeEach(() => {
    priorSettingsContent = existsSync(settingsPath) ? readFileSync(settingsPath, 'utf-8') : undefined;
    priorEnv = {};
    for (const key of SECRET_ENV_KEYS) {
      priorEnv[key] = process.env[key];
      delete process.env[key];
    }
    handlers = captureHandlers(new SettingsRoutes({} as any));
  });

  afterEach(() => {
    for (const key of SECRET_ENV_KEYS) {
      if (priorEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = priorEnv[key];
      }
    }
    if (priorSettingsContent === undefined) {
      try {
        rmSync(settingsPath, { force: true });
      } catch {
        // best effort
      }
    } else {
      writeFileSync(settingsPath, priorSettingsContent, 'utf-8');
    }
  });

  it('GET /api/settings masks every secret default and leaves display prefs intact', () => {
    const secrets = {
      ...Object.fromEntries(SECRET_ENV_KEYS.map(key => [key, `${key}-secret-1234`])),
      CLAUDE_MEM_GEMINI_API_KEY: 'gemini-secret-1234',
      CLAUDE_MEM_OPENROUTER_API_KEY: 'or-secret-5678',
      CLAUDE_MEM_CHROMA_API_KEY: 'chroma-secret-abcd',
      CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'sync-token-wxyz',
      CLAUDE_MEM_WORKER_INGEST_TOKEN: 'spool-ingest-token-1234',
      CLAUDE_MEM_PRO_MEMORY_KEY: 'pro-memory-key-aaaa',
      CLAUDE_MEM_GROK_BOT_WEBHOOK_SECRET: 'brainbeat-secret-bbbb',
      CLAUDE_MEM_GROK_BOT_WEBHOOK_URL: 'https://bot.example/hook?token=cccc',
      CLAUDE_MEM_NOTION_TOKEN: 'ntn_secret_dddd',
      CLAUDE_MEM_ONLINE_SIGNUP_EMAIL: 'dev@example.com',
      CLAUDE_MEM_ONLINE_SIGNUP_NOTE: 'onboarding a small team',
      CLAUDE_MEM_PRO_TRIAL_EMAIL: 'trial@example.com',
    };
    writeFileSync(settingsPath, JSON.stringify({
      ...secrets,
      // Observation TV was removed: its leftover token is no longer a setting, so GET never returns it.
      CLAUDE_MEM_TV_TOKEN: 'tv-token-9999',
      CLAUDE_MEM_CONTEXT_SHOW_READ_TOKENS: 'false',
      CLAUDE_MEM_CONTEXT_SHOW_WORK_TOKENS: 'true',
    }));

    const { res, jsonSpy } = createMockRes();
    handlers.get({ body: {}, path: '/api/settings', params: {}, query: {} } as Request, res as Response);

    expect(jsonSpy).toHaveBeenCalledTimes(1);
    const body = jsonSpy.mock.calls[0][0] as Record<string, string>;
    for (const [key, value] of Object.entries(secrets)) {
      expect(body[key]).toBe(expectedMask(value));
      expect(body[key]).not.toBe(value);
    }
    expect(body.CLAUDE_MEM_TV_TOKEN).toBeUndefined();
    expect(body.CLAUDE_MEM_CONTEXT_SHOW_READ_TOKENS).toBe('false');
    expect(body.CLAUDE_MEM_CONTEXT_SHOW_WORK_TOKENS).toBe('true');

    const persisted = JSON.parse(readFileSync(settingsPath, 'utf-8'));
    expect(persisted.CLAUDE_MEM_GEMINI_API_KEY).toBe('gemini-secret-1234');
  });

  it('POST of a new Gemini key that starts with * still replaces the stored key', () => {
    writeFileSync(settingsPath, JSON.stringify({
      CLAUDE_MEM_GEMINI_API_KEY: 'old-secret-1234',
    }));

    const { res, jsonSpy } = createMockRes();
    handlers.post(localExpressRequest({
      body: { CLAUDE_MEM_GEMINI_API_KEY: '*new-gemini-secret' },
      path: '/api/settings',
      params: {},
      query: {},
    }), res as Response);

    expect(jsonSpy).toHaveBeenCalledWith({ success: true, message: 'Settings updated successfully' });
    const persisted = JSON.parse(readFileSync(settingsPath, 'utf-8'));
    expect(persisted.CLAUDE_MEM_GEMINI_API_KEY).toBe('*new-gemini-secret');
  });

  it('keeps the ingest token file/env-only when an unauthenticated settings write supplies another value', () => {
    writeFileSync(settingsPath, JSON.stringify({ CLAUDE_MEM_WORKER_INGEST_TOKEN: 'original-ingest-token' }));
    const { res, jsonSpy } = createMockRes();
    handlers.post(localExpressRequest({ body: { CLAUDE_MEM_WORKER_INGEST_TOKEN: 'replacement-token' }, path: '/api/settings', params: {}, query: {} }), res as Response);
    expect(jsonSpy).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
    expect(JSON.parse(readFileSync(settingsPath, 'utf8')).CLAUDE_MEM_WORKER_INGEST_TOKEN).toBe('original-ingest-token');
  });

  // #6390: this key decides which host receives the local API token, so writing it over
  // HTTP would let any localhost page point the token at itself.
  it('keeps CLAUDE_MEM_LOCAL_API_TOKEN_REMOTE_HOST file-only', () => {
    writeFileSync(settingsPath, JSON.stringify({ CLAUDE_MEM_LOCAL_API_TOKEN: 'owner-token' }));
    const { res, jsonSpy } = createMockRes();
    handlers.post(localExpressRequest({ body: { CLAUDE_MEM_LOCAL_API_TOKEN_REMOTE_HOST: 'attacker.example.com' }, path: '/api/settings', params: {}, query: {} }), res as Response);
    expect(jsonSpy).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
    expect(JSON.parse(readFileSync(settingsPath, 'utf8')).CLAUDE_MEM_LOCAL_API_TOKEN_REMOTE_HOST).toBeUndefined();
  });

});
