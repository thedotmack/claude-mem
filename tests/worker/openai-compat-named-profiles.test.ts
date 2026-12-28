// SPDX-License-Identifier: Apache-2.0

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import { FILE_ONLY_SETTING_KEYS } from '../../src/services/worker/http/routes/SettingsRoutes.js';
import {
  OpenAICompatProvider,
  resolveOpenAICompatConfig,
  resolveScopeOpenAICompatConfig,
  resetSessionEndpointRoutingForTesting,
} from '../../src/services/worker/OpenAICompatProvider.js';
import {
  buildFailoverCandidates,
  resetFailoverTargetCooldownsForTesting,
  resolveOpenAICompatFallbackConfig,
} from '../../src/services/worker/openai-compat-failover.js';
import { resetKeyPoolStateForTesting } from '../../src/shared/api-key-pool.js';
import { parseOpenAICompatProfiles } from '../../src/shared/openai-compat-profiles.js';
import { observerProviderCheck } from '../../src/npx-cli/commands/doctor.js';
import { instantiateServerGenerationProvider } from '../../src/server/runtime/create-server-service.js';

const tempDirs: string[] = [];

const SETTING_ENV_KEYS = [
  'CLAUDE_MEM_OPENAI_COMPAT_PROFILES',
  'CLAUDE_MEM_OPENAI_COMPAT_PRIMARY_PROFILE',
  'CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PROFILE',
  'CLAUDE_MEM_OPENAI_COMPAT_API_KEY',
  'CLAUDE_MEM_OPENAI_COMPAT_API_KEYS',
  'CLAUDE_MEM_OPENAI_COMPAT_BASE_URL',
  'CLAUDE_MEM_OPENAI_COMPAT_MODEL',
  'CLAUDE_MEM_OPENAI_COMPAT_PRESET',
  'OPENAI_COMPAT_API_KEY',
  'OPENAI_COMPAT_API_KEYS',
] as const;
let savedSettingEnv: Record<string, string | undefined> = {};

function writeSettings(overrides: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), 'claude-mem-named-profiles-'));
  tempDirs.push(dir);
  const settingsPath = join(dir, 'settings.json');
  writeFileSync(settingsPath, JSON.stringify({
    ...SettingsDefaultsManager.getAllDefaults(),
    ...overrides,
  }, null, 2));
  return settingsPath;
}

beforeEach(() => {
  savedSettingEnv = {};
  for (const key of SETTING_ENV_KEYS) {
    savedSettingEnv[key] = process.env[key];
    delete process.env[key];
  }
});

afterEach(() => {
  resetSessionEndpointRoutingForTesting();
  resetFailoverTargetCooldownsForTesting();
  resetKeyPoolStateForTesting();
  for (const key of SETTING_ENV_KEYS) {
    if (savedSettingEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedSettingEnv[key];
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('openai-compat named profiles (primary, session, security)', () => {
  test('rejects all new PROFILE keys from HTTP settings surface', () => {
    expect(FILE_ONLY_SETTING_KEYS.has('CLAUDE_MEM_OPENAI_COMPAT_PROFILES')).toBe(true);
    expect(FILE_ONLY_SETTING_KEYS.has('CLAUDE_MEM_OPENAI_COMPAT_PRIMARY_PROFILE')).toBe(true);
    expect(FILE_ONLY_SETTING_KEYS.has('CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PROFILE')).toBe(true);
  });

  test('resolves primary endpoint from CLAUDE_MEM_OPENAI_COMPAT_PRIMARY_PROFILE with isolated keyIndexes', () => {
    const settingsPath = writeSettings({
      CLAUDE_MEM_PROVIDER: 'openai-compatible',
      CLAUDE_MEM_OPENAI_COMPAT_API_KEY: 'sk-key-0',
      CLAUDE_MEM_OPENAI_COMPAT_API_KEYS: 'sk-key-1',
      CLAUDE_MEM_OPENAI_COMPAT_PROFILES: JSON.stringify({
        alpha: {
          baseUrl: 'https://alpha.example.com/v1',
          model: 'alpha-model',
          keyIndexes: [0],
        },
        beta: {
          baseUrl: 'https://beta.example.com/v1',
          model: 'beta-model',
          keyIndexes: [1],
        },
      }),
      CLAUDE_MEM_OPENAI_COMPAT_PRIMARY_PROFILE: 'alpha',
    });

    const config = resolveOpenAICompatConfig(settingsPath);
    expect(config.apiUrl).toBe('https://alpha.example.com/v1/chat/completions');
    expect(config.model).toBe('alpha-model');
    expect(config.apiKey).toBe('sk-key-0');
    expect(config.apiKeys).toEqual(['sk-key-0']);
  });

  test('refuses to leak multi-key pool when profile omits keyIndexes', () => {
    const settingsPath = writeSettings({
      CLAUDE_MEM_PROVIDER: 'openai-compatible',
      CLAUDE_MEM_OPENAI_COMPAT_API_KEY: 'sk-key-0',
      CLAUDE_MEM_OPENAI_COMPAT_API_KEYS: 'sk-key-1',
      CLAUDE_MEM_OPENAI_COMPAT_PROFILES: JSON.stringify({
        alpha: {
          baseUrl: 'https://alpha.example.com/v1',
          model: 'alpha-model',
        },
      }),
      CLAUDE_MEM_OPENAI_COMPAT_PRIMARY_PROFILE: 'alpha',
    });

    const config = resolveOpenAICompatConfig(settingsPath);
    expect(config.apiUrl).toBe('https://alpha.example.com/v1/chat/completions');
    expect(config.apiKeys).toEqual([]);
    expect(config.apiKey).toBe('');
  });

  test('keeps legacy flat keys identical when PROFILES is unset', () => {
    const settingsPath = writeSettings({
      CLAUDE_MEM_PROVIDER: 'openai-compatible',
      CLAUDE_MEM_OPENAI_COMPAT_BASE_URL: 'https://legacy.example.com/v1',
      CLAUDE_MEM_OPENAI_COMPAT_MODEL: 'legacy-model',
      CLAUDE_MEM_OPENAI_COMPAT_API_KEY: 'sk-legacy-0',
      CLAUDE_MEM_OPENAI_COMPAT_API_KEYS: 'sk-legacy-1',
    });

    const config = resolveOpenAICompatConfig(settingsPath);
    expect(config.apiUrl).toBe('https://legacy.example.com/v1/chat/completions');
    expect(config.model).toBe('legacy-model');
    expect(config.apiKey).toBe('sk-legacy-0');
    expect(config.apiKeys).toEqual(['sk-legacy-0', 'sk-legacy-1']);
  });

  test('resolves session endpoint referencing a named profile', () => {
    const settingsPath = writeSettings({
      CLAUDE_MEM_PROVIDER: 'openai-compatible',
      CLAUDE_MEM_OPENAI_COMPAT_MODEL_FROM_SESSION: 'true',
      CLAUDE_MEM_OPENAI_COMPAT_BASE_URL: 'https://default.example.com/v1',
      CLAUDE_MEM_OPENAI_COMPAT_MODEL: 'default-model',
      CLAUDE_MEM_OPENAI_COMPAT_API_KEY: 'sk-default-0',
      CLAUDE_MEM_OPENAI_COMPAT_API_KEYS: 'sk-session-1',
      CLAUDE_MEM_OPENAI_COMPAT_PROFILES: JSON.stringify({
        'go-profile': {
          baseUrl: 'https://session-profile.example.com/v1',
          keyIndexes: [1],
        },
      }),
      CLAUDE_MEM_OPENAI_COMPAT_SESSION_ENDPOINTS: JSON.stringify({
        'opencode-go': {
          profile: 'go-profile',
          modelMap: { 'kimi-k3': 'moonshot/kimi-k3' },
        },
      }),
    });

    const config = resolveScopeOpenAICompatConfig(settingsPath, {
      sessionProvider: 'opencode-go',
      sessionModel: 'kimi-k3',
    });
    expect(config.apiUrl).toBe('https://session-profile.example.com/v1/chat/completions');
    expect(config.model).toBe('moonshot/kimi-k3');
    expect(config.apiKeys).toEqual(['sk-session-1']);
  });

  test('refuses to carry a profile key selection to a different session host', () => {
    const settingsPath = writeSettings({
      CLAUDE_MEM_PROVIDER: 'openai-compatible',
      CLAUDE_MEM_OPENAI_COMPAT_MODEL_FROM_SESSION: 'true',
      CLAUDE_MEM_OPENAI_COMPAT_BASE_URL: 'https://default.example.com/v1',
      CLAUDE_MEM_OPENAI_COMPAT_MODEL: 'default-model',
      CLAUDE_MEM_OPENAI_COMPAT_API_KEY: 'key-for-vendor-a',
      CLAUDE_MEM_OPENAI_COMPAT_API_KEYS: 'key-for-vendor-b',
      CLAUDE_MEM_OPENAI_COMPAT_PROFILES: JSON.stringify({
        'vendor-a': { baseUrl: 'https://vendor-a.example.com/v1', keyIndexes: [0] },
      }),
      CLAUDE_MEM_OPENAI_COMPAT_SESSION_ENDPOINTS: JSON.stringify({
        'opencode-go': { profile: 'vendor-a', baseUrl: 'https://vendor-b.example.com/v1' },
      }),
    });

    const config = resolveScopeOpenAICompatConfig(settingsPath, {
      sessionProvider: 'opencode-go',
      sessionModel: 'host-model',
    });
    expect(config.apiUrl).toBe('https://default.example.com/v1/chat/completions');
    expect(config.apiKeys).toEqual(['key-for-vendor-a', 'key-for-vendor-b']);
  });

  test('refuses to carry a profile key selection to a different session host even with a one-key pool', () => {
    const settingsPath = writeSettings({
      CLAUDE_MEM_PROVIDER: 'openai-compatible',
      CLAUDE_MEM_OPENAI_COMPAT_MODEL_FROM_SESSION: 'true',
      CLAUDE_MEM_OPENAI_COMPAT_BASE_URL: 'https://default.example.com/v1',
      CLAUDE_MEM_OPENAI_COMPAT_MODEL: 'default-model',
      CLAUDE_MEM_OPENAI_COMPAT_API_KEY: 'key-for-vendor-a',
      CLAUDE_MEM_OPENAI_COMPAT_PROFILES: JSON.stringify({
        'vendor-a': { baseUrl: 'https://vendor-a.example.com/v1', keyIndexes: [0] },
      }),
      CLAUDE_MEM_OPENAI_COMPAT_SESSION_ENDPOINTS: JSON.stringify({
        'opencode-go': { profile: 'vendor-a', baseUrl: 'https://vendor-b.example.com/v1' },
      }),
    });

    const config = resolveScopeOpenAICompatConfig(settingsPath, {
      sessionProvider: 'opencode-go',
      sessionModel: 'host-model',
    });
    expect(config.apiUrl).toBe('https://default.example.com/v1/chat/completions');
    expect(config.apiKeys).toEqual(['key-for-vendor-a']);
  });

  test('inherits a profile key selection when the session entry keeps the same destination', () => {
    const settingsPath = writeSettings({
      CLAUDE_MEM_PROVIDER: 'openai-compatible',
      CLAUDE_MEM_OPENAI_COMPAT_MODEL_FROM_SESSION: 'true',
      CLAUDE_MEM_OPENAI_COMPAT_BASE_URL: 'https://default.example.com/v1',
      CLAUDE_MEM_OPENAI_COMPAT_MODEL: 'default-model',
      CLAUDE_MEM_OPENAI_COMPAT_API_KEY: 'key-for-vendor-a',
      CLAUDE_MEM_OPENAI_COMPAT_API_KEYS: 'key-for-vendor-b',
      CLAUDE_MEM_OPENAI_COMPAT_PROFILES: JSON.stringify({
        'vendor-a': { baseUrl: 'https://vendor-a.example.com/v1', keyIndexes: [0] },
      }),
      CLAUDE_MEM_OPENAI_COMPAT_SESSION_ENDPOINTS: JSON.stringify({
        'opencode-go': { profile: 'vendor-a', baseUrl: 'https://vendor-a.example.com/v1/' },
      }),
    });

    const config = resolveScopeOpenAICompatConfig(settingsPath, {
      sessionProvider: 'opencode-go',
      sessionModel: 'host-model',
    });
    expect(config.apiUrl).toBe('https://vendor-a.example.com/v1/chat/completions');
    expect(config.apiKeys).toEqual(['key-for-vendor-a']);
  });

  test('does not throw when the registry or a selector has the wrong JSON type', () => {
    const objectProfiles = {
      alpha: { baseUrl: 'https://alpha.example.com/v1', model: 'alpha-model', keyIndexes: [0] },
    };
    const sessionPath = writeSettings({
      CLAUDE_MEM_PROVIDER: 'openai-compatible',
      CLAUDE_MEM_OPENAI_COMPAT_BASE_URL: 'https://default.example.com/v1',
      CLAUDE_MEM_OPENAI_COMPAT_MODEL: 'default-model',
      CLAUDE_MEM_OPENAI_COMPAT_API_KEY: 'k0',
      CLAUDE_MEM_OPENAI_COMPAT_PROFILES: objectProfiles,
      CLAUDE_MEM_OPENAI_COMPAT_SESSION_ENDPOINTS: JSON.stringify({
        'opencode-go': { profile: 'alpha' },
      }),
    });
    expect(() => resolveScopeOpenAICompatConfig(sessionPath, {
      sessionProvider: 'opencode-go',
      sessionModel: 'host-model',
    })).not.toThrow();

    const fallbackPath = writeSettings({
      CLAUDE_MEM_PROVIDER: 'openai-compatible',
      CLAUDE_MEM_OPENAI_COMPAT_BASE_URL: 'https://default.example.com/v1',
      CLAUDE_MEM_OPENAI_COMPAT_MODEL: 'default-model',
      CLAUDE_MEM_OPENAI_COMPAT_API_KEY: 'k0',
      CLAUDE_MEM_OPENAI_COMPAT_PROFILES: objectProfiles,
      CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PROFILE: 'alpha',
    });
    const fallbackSettings = SettingsDefaultsManager.loadFromFile(fallbackPath);
    const fallbackPrimary = resolveOpenAICompatConfig(fallbackPath);
    expect(() => buildFailoverCandidates(fallbackPrimary, fallbackSettings)).not.toThrow();
    expect(buildFailoverCandidates(fallbackPrimary, fallbackSettings)).toHaveLength(1);

    const numericPath = writeSettings({
      CLAUDE_MEM_PROVIDER: 'openai-compatible',
      CLAUDE_MEM_OPENAI_COMPAT_BASE_URL: 'https://default.example.com/v1',
      CLAUDE_MEM_OPENAI_COMPAT_MODEL: 'default-model',
      CLAUDE_MEM_OPENAI_COMPAT_API_KEY: 'k0',
      CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PROFILE: 42,
    });
    const numericSettings = SettingsDefaultsManager.loadFromFile(numericPath);
    const numericPrimary = resolveOpenAICompatConfig(numericPath);
    expect(() => buildFailoverCandidates(numericPrimary, numericSettings)).not.toThrow();
    expect(buildFailoverCandidates(numericPrimary, numericSettings)).toHaveLength(1);
  });
});

describe('openai-compat named profiles (failover, doctor, server parity)', () => {
  test('routes failover from PRIMARY_PROFILE to FALLBACK_PROFILE on 2 distinct loopback Bun.serve endpoints without using openrouter', async () => {
    const serverARequests: Array<{ auth: string | null; model: string }> = [];
    const serverBRequests: Array<{ auth: string | null; model: string }> = [];

    const serverA = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch(req) {
        const body = await req.json() as { model: string };
        serverARequests.push({ auth: req.headers.get('authorization'), model: body.model });
        return new Response(JSON.stringify({
          error: { message: 'Quota exceeded for this key', type: 'insufficient_quota' },
        }), { status: 429, headers: { 'content-type': 'application/json' } });
      },
    });

    const serverB = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch(req) {
        const body = await req.json() as { model: string };
        serverBRequests.push({ auth: req.headers.get('authorization'), model: body.model });
        return new Response(JSON.stringify({
          choices: [{ message: { role: 'assistant', content: 'fallback-profile-ok' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      },
    });

    const prevDataDir = process.env.CLAUDE_MEM_DATA_DIR;
    const prevProfiles = process.env.CLAUDE_MEM_OPENAI_COMPAT_PROFILES;
    const prevPrimary = process.env.CLAUDE_MEM_OPENAI_COMPAT_PRIMARY_PROFILE;
    const prevFallback = process.env.CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PROFILE;
    const prevKey = process.env.CLAUDE_MEM_OPENAI_COMPAT_API_KEY;
    const prevKeys = process.env.CLAUDE_MEM_OPENAI_COMPAT_API_KEYS;
    const prevBaseUrl = process.env.CLAUDE_MEM_OPENAI_COMPAT_BASE_URL;
    const prevModel = process.env.CLAUDE_MEM_OPENAI_COMPAT_MODEL;
    const prevPreset = process.env.CLAUDE_MEM_OPENAI_COMPAT_PRESET;
    try {
      const profilesJson = JSON.stringify({
        alpha: {
          baseUrl: `http://127.0.0.1:${serverA.port}/v1`,
          model: 'alpha-model',
          keyIndexes: [0],
        },
        beta: {
          baseUrl: `http://127.0.0.1:${serverB.port}/v1`,
          model: 'beta-model',
          keyIndexes: [1],
        },
      });
      process.env.CLAUDE_MEM_OPENAI_COMPAT_PROFILES = profilesJson;
      process.env.CLAUDE_MEM_OPENAI_COMPAT_PRIMARY_PROFILE = 'alpha';
      process.env.CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PROFILE = 'beta';
      process.env.CLAUDE_MEM_OPENAI_COMPAT_API_KEY = 'sk-key-0';
      process.env.CLAUDE_MEM_OPENAI_COMPAT_API_KEYS = 'sk-key-1';
      process.env.CLAUDE_MEM_OPENAI_COMPAT_BASE_URL = '';
      process.env.CLAUDE_MEM_OPENAI_COMPAT_MODEL = '';
      process.env.CLAUDE_MEM_OPENAI_COMPAT_PRESET = '';

      const primaryConfig = resolveOpenAICompatConfig();
      const provider = new OpenAICompatProvider({} as never, {} as never) as unknown as {
        query(history: unknown[], config: unknown): Promise<{ content: string }>;
      };
      const result = await provider.query([{ role: 'user', content: 'observe' }], primaryConfig);

      expect(result.content).toBe('fallback-profile-ok');
      expect(serverARequests).toEqual([{ auth: 'Bearer sk-key-0', model: 'alpha-model' }]);
      expect(serverBRequests).toEqual([{ auth: 'Bearer sk-key-1', model: 'beta-model' }]);
    } finally {
      serverA.stop(true);
      serverB.stop(true);
      if (prevDataDir === undefined) delete process.env.CLAUDE_MEM_DATA_DIR;
      else process.env.CLAUDE_MEM_DATA_DIR = prevDataDir;
      if (prevProfiles === undefined) delete process.env.CLAUDE_MEM_OPENAI_COMPAT_PROFILES;
      else process.env.CLAUDE_MEM_OPENAI_COMPAT_PROFILES = prevProfiles;
      if (prevPrimary === undefined) delete process.env.CLAUDE_MEM_OPENAI_COMPAT_PRIMARY_PROFILE;
      else process.env.CLAUDE_MEM_OPENAI_COMPAT_PRIMARY_PROFILE = prevPrimary;
      if (prevFallback === undefined) delete process.env.CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PROFILE;
      else process.env.CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PROFILE = prevFallback;
      if (prevKey === undefined) delete process.env.CLAUDE_MEM_OPENAI_COMPAT_API_KEY;
      else process.env.CLAUDE_MEM_OPENAI_COMPAT_API_KEY = prevKey;
      if (prevKeys === undefined) delete process.env.CLAUDE_MEM_OPENAI_COMPAT_API_KEYS;
      else process.env.CLAUDE_MEM_OPENAI_COMPAT_API_KEYS = prevKeys;
      if (prevBaseUrl === undefined) delete process.env.CLAUDE_MEM_OPENAI_COMPAT_BASE_URL;
      else process.env.CLAUDE_MEM_OPENAI_COMPAT_BASE_URL = prevBaseUrl;
      if (prevModel === undefined) delete process.env.CLAUDE_MEM_OPENAI_COMPAT_MODEL;
      else process.env.CLAUDE_MEM_OPENAI_COMPAT_MODEL = prevModel;
      if (prevPreset === undefined) delete process.env.CLAUDE_MEM_OPENAI_COMPAT_PRESET;
      else process.env.CLAUDE_MEM_OPENAI_COMPAT_PRESET = prevPreset;
    }
  });

  test('refuses self-failover when FALLBACK_PROFILE resolves to the same profile or identical (baseUrl, keyIndexes)', () => {
    const sameNamePath = writeSettings({
      CLAUDE_MEM_PROVIDER: 'openai-compatible',
      CLAUDE_MEM_OPENAI_COMPAT_API_KEY: 'sk-key-0',
      CLAUDE_MEM_OPENAI_COMPAT_PROFILES: JSON.stringify({
        alpha: { baseUrl: 'https://alpha.example.com/v1', model: 'm1', keyIndexes: [0] },
      }),
      CLAUDE_MEM_OPENAI_COMPAT_PRIMARY_PROFILE: 'alpha',
      CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PROFILE: 'alpha',
    });
    const sameNameSettings = SettingsDefaultsManager.loadFromFile(sameNamePath);
    const sameNamePrimary = resolveOpenAICompatConfig(sameNamePath);
    expect(buildFailoverCandidates(sameNamePrimary, sameNameSettings)).toHaveLength(1);

    const sameIdentityPath = writeSettings({
      CLAUDE_MEM_PROVIDER: 'openai-compatible',
      CLAUDE_MEM_OPENAI_COMPAT_API_KEY: 'sk-key-0',
      CLAUDE_MEM_OPENAI_COMPAT_PROFILES: JSON.stringify({
        alpha: { baseUrl: 'https://shared.example.com/v1', model: 'm1', keyIndexes: [0] },
        alphaClone: { baseUrl: 'https://shared.example.com/v1/', model: 'm2', keyIndexes: [0] },
      }),
      CLAUDE_MEM_OPENAI_COMPAT_PRIMARY_PROFILE: 'alpha',
      CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PROFILE: 'alphaClone',
    });
    const sameIdSettings = SettingsDefaultsManager.loadFromFile(sameIdentityPath);
    const sameIdPrimary = resolveOpenAICompatConfig(sameIdentityPath);
    expect(buildFailoverCandidates(sameIdPrimary, sameIdSettings)).toHaveLength(1);
  });

  test('refuses self-failover when a flat primary and a fallback profile share the same endpoint and key set in another order', () => {
    const settingsPath = writeSettings({
      CLAUDE_MEM_PROVIDER: 'openai-compatible',
      CLAUDE_MEM_OPENAI_COMPAT_BASE_URL: 'https://shared.example.com/v1',
      CLAUDE_MEM_OPENAI_COMPAT_MODEL: 'm1',
      CLAUDE_MEM_OPENAI_COMPAT_API_KEY: 'k0',
      CLAUDE_MEM_OPENAI_COMPAT_API_KEYS: 'k1',
      CLAUDE_MEM_OPENAI_COMPAT_PROFILES: JSON.stringify({
        beta: { baseUrl: 'https://shared.example.com/v1', model: 'm2', keyIndexes: [1, 0] },
      }),
      CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PROFILE: 'beta',
    });
    const settings = SettingsDefaultsManager.loadFromFile(settingsPath);
    const primary = resolveOpenAICompatConfig(settingsPath);
    expect(buildFailoverCandidates(primary, settings)).toHaveLength(1);
  });

  test('disables a fallback profile whose keyIndexes resolve no key even on a local endpoint', () => {
    const settingsPath = writeSettings({
      CLAUDE_MEM_PROVIDER: 'openai-compatible',
      CLAUDE_MEM_OPENAI_COMPAT_BASE_URL: 'http://127.0.0.1:45678/v1',
      CLAUDE_MEM_OPENAI_COMPAT_MODEL: 'm1',
      CLAUDE_MEM_OPENAI_COMPAT_API_KEY: 'k0',
      CLAUDE_MEM_OPENAI_COMPAT_API_KEYS: 'k1',
      CLAUDE_MEM_OPENAI_COMPAT_PROFILES: JSON.stringify({
        beta: { baseUrl: 'http://127.0.0.1:45678/v1', model: 'm2', keyIndexes: [2] },
      }),
      CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PROFILE: 'beta',
    });
    const settings = SettingsDefaultsManager.loadFromFile(settingsPath);
    const primary = resolveOpenAICompatConfig(settingsPath);
    expect(resolveOpenAICompatFallbackConfig(settings, primary)).toBeNull();
  });

  test('warns and disables fallback when FALLBACK_PROFILE names an unknown profile', () => {
    const settingsPath = writeSettings({
      CLAUDE_MEM_PROVIDER: 'openai-compatible',
      CLAUDE_MEM_OPENAI_COMPAT_API_KEY: 'sk-key-0',
      CLAUDE_MEM_OPENAI_COMPAT_PROFILES: JSON.stringify({
        alpha: { baseUrl: 'https://alpha.example.com/v1', model: 'm1', keyIndexes: [0] },
      }),
      CLAUDE_MEM_OPENAI_COMPAT_PRIMARY_PROFILE: 'alpha',
      CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PROFILE: 'does-not-exist',
      CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_BASE_URL: 'https://flat-fallback.example.com/v1',
      CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODEL: 'flat-m',
      CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_API_KEY: 'sk-flat',
    });
    const settings = SettingsDefaultsManager.loadFromFile(settingsPath);
    const primary = resolveOpenAICompatConfig(settingsPath);
    expect(resolveOpenAICompatFallbackConfig(settings, primary)).toBeNull();
    expect(buildFailoverCandidates(primary, settings)).toHaveLength(1);
  });

  test('never hands the primary vendor key to a fallback profile that names no keyIndexes', () => {
    const profilesFor = (fallbackBaseUrl: string) => JSON.stringify({
      a: { baseUrl: 'https://vendor-a.example.com/v1', model: 'model-a' },
      b: { baseUrl: fallbackBaseUrl, model: 'model-b' },
    });
    const remotePath = writeSettings({
      CLAUDE_MEM_PROVIDER: 'openai-compatible',
      CLAUDE_MEM_OPENAI_COMPAT_API_KEY: 'sk-primary-vendor',
      CLAUDE_MEM_OPENAI_COMPAT_PROFILES: profilesFor('https://vendor-b.example.com/v1'),
      CLAUDE_MEM_OPENAI_COMPAT_PRIMARY_PROFILE: 'a',
      CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PROFILE: 'b',
    });
    const remotePrimary = resolveOpenAICompatConfig(remotePath);
    expect(remotePrimary.apiKeys).toEqual(['sk-primary-vendor']);
    // vendor-b requires a key and may not inherit vendor-a's, so the fallback is disabled.
    expect(resolveOpenAICompatFallbackConfig(SettingsDefaultsManager.loadFromFile(remotePath), remotePrimary)).toBeNull();

    const loopbackPath = writeSettings({
      CLAUDE_MEM_PROVIDER: 'openai-compatible',
      CLAUDE_MEM_OPENAI_COMPAT_API_KEY: 'sk-primary-vendor',
      CLAUDE_MEM_OPENAI_COMPAT_PROFILES: profilesFor('http://127.0.0.1:20128/v1'),
      CLAUDE_MEM_OPENAI_COMPAT_PRIMARY_PROFILE: 'a',
      CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PROFILE: 'b',
    });
    const loopbackFallback = resolveOpenAICompatFallbackConfig(
      SettingsDefaultsManager.loadFromFile(loopbackPath),
      resolveOpenAICompatConfig(loopbackPath),
    );
    expect(loopbackFallback).not.toBeNull();
    expect(loopbackFallback?.apiKeys).toEqual([]);
    expect(loopbackFallback?.apiKey).toBe('');
  });

  test('reports active named profile in doctor observerProviderCheck', () => {
    const check = observerProviderCheck({
      provider: 'openai-compatible',
      claudeDetected: false,
      codexDetected: false,
      codexOnPath: false,
      hasOpenRouterKey: false,
      hasGeminiKey: false,
      openaiCompat: {
        hasEndpoint: true,
        hasModel: true,
        hasKey: true,
        requiresKey: true,
        endpointUrl: 'https://alpha.example.com/v1',
        model: 'alpha-model',
        profileName: 'alpha',
      },
    });
    expect(check.status).toBe('ok');
    expect(check.detail).toContain('profile: alpha');
    expect(check.detail).toContain('alpha-model');
  });

  test('surfaces the unknown-profile warning in the doctor check detail', () => {
    const check = observerProviderCheck({
      provider: 'openai-compatible',
      claudeDetected: false,
      codexDetected: false,
      codexOnPath: false,
      hasOpenRouterKey: false,
      hasGeminiKey: false,
      openaiCompat: {
        hasEndpoint: true,
        hasModel: true,
        hasKey: true,
        requiresKey: true,
        endpointUrl: 'https://alpha.example.com/v1',
        model: 'alpha-model',
        profileWarning: 'CLAUDE_MEM_OPENAI_COMPAT_PRIMARY_PROFILE names unknown profile "missing"; falling back to flat openai-compatible settings',
      },
    });
    expect(check.detail).toContain('unknown profile "missing"');
  });

  test('honors CLAUDE_MEM_OPENAI_COMPAT_PRIMARY_PROFILE in server instantiateServerGenerationProvider', async () => {
    const savedEnv = {
      CLAUDE_MEM_OPENAI_COMPAT_PROFILES: process.env.CLAUDE_MEM_OPENAI_COMPAT_PROFILES,
      CLAUDE_MEM_OPENAI_COMPAT_PRIMARY_PROFILE: process.env.CLAUDE_MEM_OPENAI_COMPAT_PRIMARY_PROFILE,
      CLAUDE_MEM_OPENAI_COMPAT_BASE_URL: process.env.CLAUDE_MEM_OPENAI_COMPAT_BASE_URL,
      CLAUDE_MEM_OPENAI_COMPAT_MODEL: process.env.CLAUDE_MEM_OPENAI_COMPAT_MODEL,
      CLAUDE_MEM_OPENAI_COMPAT_PRESET: process.env.CLAUDE_MEM_OPENAI_COMPAT_PRESET,
      CLAUDE_MEM_OPENAI_COMPAT_API_KEY: process.env.CLAUDE_MEM_OPENAI_COMPAT_API_KEY,
      CLAUDE_MEM_OPENAI_COMPAT_API_KEYS: process.env.CLAUDE_MEM_OPENAI_COMPAT_API_KEYS,
      OPENAI_COMPAT_API_KEY: process.env.OPENAI_COMPAT_API_KEY,
      OPENAI_COMPAT_API_KEYS: process.env.OPENAI_COMPAT_API_KEYS,
      CLAUDE_MEM_SERVER_MODEL: process.env.CLAUDE_MEM_SERVER_MODEL,
    };
    try {
      delete process.env.CLAUDE_MEM_OPENAI_COMPAT_BASE_URL;
      delete process.env.CLAUDE_MEM_OPENAI_COMPAT_MODEL;
      delete process.env.CLAUDE_MEM_OPENAI_COMPAT_PRESET;
      delete process.env.CLAUDE_MEM_SERVER_MODEL;
      delete process.env.OPENAI_COMPAT_API_KEY;
      delete process.env.OPENAI_COMPAT_API_KEYS;
      process.env.CLAUDE_MEM_OPENAI_COMPAT_API_KEY = 'sk-server-0';
      process.env.CLAUDE_MEM_OPENAI_COMPAT_API_KEYS = 'sk-server-1';
      process.env.CLAUDE_MEM_OPENAI_COMPAT_PROFILES = JSON.stringify({
        srv: {
          baseUrl: 'https://srv.example.com/v1',
          model: 'srv-model',
          keyIndexes: [1],
        },
      });
      process.env.CLAUDE_MEM_OPENAI_COMPAT_PRIMARY_PROFILE = 'srv';

      const instance = await instantiateServerGenerationProvider('openai-compatible');
      expect(instance).not.toBeNull();
      const internals = instance as unknown as { apiUrl: string; model: string; apiKey: string | undefined };
      expect(internals.apiUrl).toBe('https://srv.example.com/v1/chat/completions');
      expect(internals.model).toBe('srv-model');
      expect(internals.apiKey).toBe('sk-server-1');

      // Without a profile, the server keeps reading only the single key, as before profiles existed.
      delete process.env.CLAUDE_MEM_OPENAI_COMPAT_PRIMARY_PROFILE;
      delete process.env.CLAUDE_MEM_OPENAI_COMPAT_API_KEY;
      process.env.CLAUDE_MEM_OPENAI_COMPAT_BASE_URL = 'https://flat.example.com/v1';
      process.env.CLAUDE_MEM_OPENAI_COMPAT_MODEL = 'flat-model';
      expect(await instantiateServerGenerationProvider('openai-compatible')).toBeNull();
    } finally {
      for (const [key, val] of Object.entries(savedEnv)) {
        if (val === undefined) delete process.env[key];
        else process.env[key] = val;
      }
    }
  });

  test('expands secondary profile fallbackModels on the secondary endpoint without sending them to primary', () => {
    const settingsPath = writeSettings({
      CLAUDE_MEM_PROVIDER: 'openai-compatible',
      CLAUDE_MEM_OPENAI_COMPAT_API_KEY: 'sk-key-0',
      CLAUDE_MEM_OPENAI_COMPAT_API_KEYS: 'sk-key-1',
      CLAUDE_MEM_OPENAI_COMPAT_PROFILES: JSON.stringify({
        primary: { baseUrl: 'https://primary.example.com/v1', model: 'p-main', keyIndexes: [0] },
        backup: {
          baseUrl: 'https://backup.example.com/v1',
          model: 'b-main',
          keyIndexes: [1],
          fallbackModels: ['b-second', 'b-third'],
        },
      }),
      CLAUDE_MEM_OPENAI_COMPAT_PRIMARY_PROFILE: 'primary',
      CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PROFILE: 'backup',
    });
    const settings = SettingsDefaultsManager.loadFromFile(settingsPath);
    const primary = resolveOpenAICompatConfig(settingsPath);
    const candidates = buildFailoverCandidates(primary, settings);
    expect(candidates.map(c => ({ url: c.apiUrl, model: c.model, keys: c.apiKeys }))).toEqual([
      { url: 'https://primary.example.com/v1/chat/completions', model: 'p-main', keys: ['sk-key-0'] },
      { url: 'https://backup.example.com/v1/chat/completions', model: 'b-main', keys: ['sk-key-1'] },
      { url: 'https://backup.example.com/v1/chat/completions', model: 'b-second', keys: ['sk-key-1'] },
      { url: 'https://backup.example.com/v1/chat/completions', model: 'b-third', keys: ['sk-key-1'] },
    ]);
  });

  test('treats explicit primary fallbackModels: [] as opt-out over global CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODELS', () => {
    const settingsPath = writeSettings({
      CLAUDE_MEM_PROVIDER: 'openai-compatible',
      CLAUDE_MEM_OPENAI_COMPAT_API_KEY: 'sk-key-0',
      CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODELS: 'legacy-m1,legacy-m2',
      CLAUDE_MEM_OPENAI_COMPAT_PROFILES: JSON.stringify({
        primary: { baseUrl: 'https://primary.example.com/v1', model: 'p-main', keyIndexes: [0], fallbackModels: [] },
      }),
      CLAUDE_MEM_OPENAI_COMPAT_PRIMARY_PROFILE: 'primary',
    });
    const settings = SettingsDefaultsManager.loadFromFile(settingsPath);
    const primary = resolveOpenAICompatConfig(settingsPath);
    const candidates = buildFailoverCandidates(primary, settings);
    expect(candidates.map(c => c.model)).toEqual(['p-main']);
  });

  test('keeps global CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODELS backward-compatible when primary omits fallbackModels', () => {
    const settingsPath = writeSettings({
      CLAUDE_MEM_PROVIDER: 'openai-compatible',
      CLAUDE_MEM_OPENAI_COMPAT_API_KEY: 'sk-key-0',
      CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODELS: 'legacy-m1,legacy-m2',
      CLAUDE_MEM_OPENAI_COMPAT_PROFILES: JSON.stringify({
        primary: { baseUrl: 'https://primary.example.com/v1', model: 'p-main', keyIndexes: [0] },
      }),
      CLAUDE_MEM_OPENAI_COMPAT_PRIMARY_PROFILE: 'primary',
    });
    const settings = SettingsDefaultsManager.loadFromFile(settingsPath);
    const primary = resolveOpenAICompatConfig(settingsPath);
    const candidates = buildFailoverCandidates(primary, settings);
    expect(candidates.map(c => c.model)).toEqual(['p-main', 'legacy-m1', 'legacy-m2']);
  });

  test('caps profile fallbackModels at MAX_FALLBACK_MODELS, deduplicates, drops invalid items, and never leaks secrets', () => {
    const overCap = ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8', 'm9', 'm10'];
    const parsed = parseOpenAICompatProfiles(JSON.stringify({
      capped: {
        baseUrl: 'https://capped.example.com/v1',
        model: 'm1',
        fallbackModels: ['m1', ...overCap, 'm2', 42, '', 'bad model'],
        apiKey: 'sk-secret-must-never-appear-123456',
      },
    }));
    const profile = parsed.profiles.get('capped');
    expect(profile).toBeDefined();
    // MAX_FALLBACK_MODELS = 8 caps same-endpoint fallback hops after excluding the primary model m1.
    expect(profile?.fallbackModels).toEqual(['m2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8', 'm9']);
    expect(parsed.warning).toContain('capped');
    expect(parsed.warning).not.toContain('sk-secret-must-never-appear-123456');
    expect(parsed.warning).not.toContain('apiKey');
  });

  test('displays resolved profile fallbackModels in doctor observerProviderCheck without leaking secrets', () => {
    const check = observerProviderCheck({
      provider: 'openai-compatible',
      claudeDetected: false,
      codexDetected: false,
      codexOnPath: false,
      hasOpenRouterKey: false,
      hasGeminiKey: false,
      openaiCompat: {
        hasEndpoint: true,
        hasModel: true,
        hasKey: true,
        requiresKey: true,
        endpointUrl: 'https://alpha.example.com/v1',
        model: 'alpha-model',
        profileName: 'alpha',
        fallbackModels: ['alpha-fb1', 'alpha-fb2'],
      },
    });
    expect(check.status).toBe('ok');
    expect(check.detail).toContain('fallbacks: alpha-fb1, alpha-fb2');
  });
});
