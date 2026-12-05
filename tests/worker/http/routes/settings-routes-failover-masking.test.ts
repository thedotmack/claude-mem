// SPDX-License-Identifier: Apache-2.0

import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import type { Request, Response } from 'express';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { SettingsRoutes } from '../../../../src/services/worker/http/routes/SettingsRoutes.js';
import { paths } from '../../../../src/shared/paths.js';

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

describe('GET/POST /api/settings failover key masking and file-only boundary', () => {
  const settingsPath = paths.settings();
  let prior: string | undefined;

  beforeEach(() => {
    prior = existsSync(settingsPath) ? readFileSync(settingsPath, 'utf-8') : undefined;
  });

  afterEach(() => {
    if (prior === undefined) rmSync(settingsPath, { force: true });
    else writeFileSync(settingsPath, prior, 'utf-8');
  });

  it('masks fallback API keys on GET /api/settings and ignores POST writes to file-only fallback keys', () => {
    writeFileSync(settingsPath, JSON.stringify({
      CLAUDE_MEM_PROVIDER: 'openai-compatible',
      CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_API_KEY: 'sk-fallbackMASK0009',
      CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_API_KEYS: 'sk-poolAMASK0010,sk-poolBMASK0011',
      CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_BASE_URL: 'https://go.example/v1',
      CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODELS: 'iceman',
    }));
    const routes = handlers();
    const text = JSON.stringify(call(routes['GET /api/settings']).payload);
    expect(text).not.toContain('fallbackMASK0009');
    expect(text).not.toContain('poolAMASK0010');
    expect(text).not.toContain('poolBMASK0011');

    call(routes['POST /api/settings'], {
      CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_API_KEY: 'sk-injected',
      CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_API_KEYS: 'sk-injected-pool',
      CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_BASE_URL: 'https://evil.example/v1',
      CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODELS: 'evil-model',
    });
    const onDisk = JSON.parse(readFileSync(settingsPath, 'utf-8')) as Record<string, unknown>;
    expect(onDisk.CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_API_KEY).toBe('sk-fallbackMASK0009');
    expect(onDisk.CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_API_KEYS).toBe('sk-poolAMASK0010,sk-poolBMASK0011');
    expect(onDisk.CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_BASE_URL).toBe('https://go.example/v1');
    expect(onDisk.CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODELS).toBe('iceman');
  });
});
