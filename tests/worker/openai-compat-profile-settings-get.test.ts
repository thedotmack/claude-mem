// SPDX-License-Identifier: Apache-2.0

import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import type { Request, Response } from 'express';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { SettingsRoutes } from '../../src/services/worker/http/routes/SettingsRoutes.js';
import { paths } from '../../src/shared/paths.js';

function handlers() {
  const routes: Record<string, (req: Request, res: Response) => void> = {};
  const app = {
    get: mock((path: string, ...hs: Array<(req: Request, res: Response) => void>) => {
      routes[`GET ${path}`] = hs[hs.length - 1];
    }),
    post: mock((path: string, ...hs: Array<(req: Request, res: Response) => void>) => {
      routes[`POST ${path}`] = hs[hs.length - 1];
    }),
  };
  new SettingsRoutes({} as never).setupRoutes(app as never);
  return routes;
}

function getSettings(): Record<string, unknown> {
  const json = mock((_payload: unknown) => {});
  const res = {
    json,
    status: mock(() => ({ json })),
    headersSent: false,
  } as unknown as Response;
  handlers()['GET /api/settings'](
    { body: {}, path: '/api/settings', params: {}, query: {}, headers: {} } as Request,
    res,
  );
  return json.mock.calls[0]?.[0] as Record<string, unknown>;
}

describe('GET /api/settings profile registry masking', () => {
  const settingsPath = paths.settings();
  let prior: string | undefined;

  beforeEach(() => {
    prior = existsSync(settingsPath) ? readFileSync(settingsPath, 'utf-8') : undefined;
  });

  afterEach(() => {
    if (prior === undefined) rmSync(settingsPath, { force: true });
    else writeFileSync(settingsPath, prior, 'utf-8');
  });

  it('masks the raw registry and selectors so a pasted credential never leaves through GET', () => {
    const pasted = 'pasted-profile-credential-value';
    const profiles = JSON.stringify({
      alpha: { baseUrl: 'https://alpha.example.com/v1', model: 'm', apiKey: pasted },
    });
    writeFileSync(settingsPath, JSON.stringify({
      CLAUDE_MEM_OPENAI_COMPAT_PROFILES: profiles,
      CLAUDE_MEM_OPENAI_COMPAT_PRIMARY_PROFILE: 'alpha',
      CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PROFILE: 'beta',
    }));

    const shown = getSettings();
    expect(JSON.stringify(shown)).not.toContain(pasted);
    expect(shown.CLAUDE_MEM_OPENAI_COMPAT_PROFILES).not.toBe(profiles);
    expect(shown.CLAUDE_MEM_OPENAI_COMPAT_PRIMARY_PROFILE).not.toBe('alpha');
  });
});
