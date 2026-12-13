// SPDX-License-Identifier: Apache-2.0

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { USER_SETTINGS_PATH } from '../../src/shared/paths.js';
import { promptProvider, type InstallOptions } from '../../src/npx-cli/commands/install.js';

// The browser funnel's At Home pick with existing billing (#7058) on a machine
// that already bills claude: the stored auth method and the ~/.claude-mem/.env
// credentials survive, the way a persisted provider survives `npx claude-mem
// update`. These tests drive promptProvider the way applyChoice does
// (providerSource: 'browser') against a real settings.json and .env.

const PRO_SETTINGS = {
  CLAUDE_MEM_PROVIDER: 'openrouter',
  CLAUDE_MEM_OPENROUTER_BASE_URL: 'https://cmem.ai/api/inference/v1',
  CLAUDE_MEM_OPENROUTER_API_KEY: 'cm_pro_0123456789abcdef01234567',
  CLAUDE_MEM_OPENROUTER_MODEL: 'cmem-observer',
  CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'sync-token',
  CLAUDE_MEM_CLOUD_SYNC_USER_ID: 'user-1',
  CLAUDE_MEM_CLOUD_SYNC_HUB_URL: 'https://hub.example.test',
  CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID: 'device-1',
  CLAUDE_MEM_CLOUD_SYNC_DEVICE_NAME: 'laptop',
  CLAUDE_MEM_PRO_MEMORY_KEY: 'cm_pro_0123456789abcdef01234567',
};

/** The options applyChoice builds for the At Home branch. */
function browserHomeOptions(memoryBilling: 'existing' | 'hosted' = 'existing'): InstallOptions {
  return { provider: 'claude', providerSource: 'browser', memoryBilling };
}

function writeSettings(settings: Record<string, unknown>): string {
  mkdirSync(dirname(USER_SETTINGS_PATH), { recursive: true });
  const text = JSON.stringify(settings, null, 2);
  writeFileSync(USER_SETTINGS_PATH, text);
  return text;
}

function writeEnvFile(content: string): void {
  writeFileSync(process.env.CLAUDE_MEM_ENV_FILE!, content);
}

function readEnvFile(): string {
  return readFileSync(process.env.CLAUDE_MEM_ENV_FILE!, 'utf-8');
}

describe('browser At Home with existing billing keeps configured claude credentials (#7058)', () => {
  let priorSettings: string | undefined;
  let savedEnv: Record<string, string | undefined>;
  let envDir: string;

  beforeEach(() => {
    priorSettings = existsSync(USER_SETTINGS_PATH) ? readFileSync(USER_SETTINGS_PATH, 'utf-8') : undefined;
    savedEnv = {};
    for (const key of ['CLAUDE_MEM_ENV_FILE', 'ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN']) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    envDir = mkdtempSync(join(tmpdir(), 'claude-mem-browser-home-'));
    process.env.CLAUDE_MEM_ENV_FILE = join(envDir, '.env');
  });

  afterEach(() => {
    if (priorSettings === undefined) rmSync(USER_SETTINGS_PATH, { force: true });
    else writeFileSync(USER_SETTINGS_PATH, priorSettings, 'utf-8');
    for (const key of Object.keys(savedEnv)) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    rmSync(envDir, { recursive: true, force: true });
  });

  it('keeps a stored claude api-key setup untouched', async () => {
    const before = writeSettings({ CLAUDE_MEM_PROVIDER: 'claude', CLAUDE_MEM_CLAUDE_AUTH_METHOD: 'api-key' });
    writeEnvFile('ANTHROPIC_API_KEY=sk-ant-existing\n');

    const provider = await promptProvider(browserHomeOptions(), null, '0.0.0-test');

    expect(provider).toBe('claude');
    expect(readFileSync(USER_SETTINGS_PATH, 'utf-8')).toBe(before);
    expect(readEnvFile()).toBe('ANTHROPIC_API_KEY=sk-ant-existing\n');
  });

  it('migrating off CMEM Pro keeps the stored auth method and the .env credentials', async () => {
    writeSettings({ ...PRO_SETTINGS, CLAUDE_MEM_CLAUDE_AUTH_METHOD: 'api-key' });
    writeEnvFile('ANTHROPIC_API_KEY=sk-ant-existing\n');

    const provider = await promptProvider(browserHomeOptions(), null, '0.0.0-test');

    expect(provider).toBe('claude');
    const settings = JSON.parse(readFileSync(USER_SETTINGS_PATH, 'utf-8'));
    expect(settings).toMatchObject({
      CLAUDE_MEM_PROVIDER: 'claude',
      CLAUDE_MEM_CLAUDE_AUTH_METHOD: 'api-key',
      CLAUDE_MEM_OPENROUTER_API_KEY: '',
      CLAUDE_MEM_CLOUD_SYNC_TOKEN: '',
      CLAUDE_MEM_PRO_MEMORY_KEY: '',
    });
    expect(readEnvFile()).toBe('ANTHROPIC_API_KEY=sk-ant-existing\n');
  });

  it('migrating off CMEM Pro without a stored auth method leaves detection to the kept credentials', async () => {
    writeSettings(PRO_SETTINGS);
    writeEnvFile('ANTHROPIC_BASE_URL=https://gateway.example.test\nANTHROPIC_AUTH_TOKEN=tok-existing\n');

    const provider = await promptProvider(browserHomeOptions(), null, '0.0.0-test');

    expect(provider).toBe('claude');
    const settings = JSON.parse(readFileSync(USER_SETTINGS_PATH, 'utf-8'));
    expect(settings.CLAUDE_MEM_PROVIDER).toBe('claude');
    expect(settings.CLAUDE_MEM_CLAUDE_AUTH_METHOD).toBeUndefined();
    expect(readEnvFile()).toContain('ANTHROPIC_BASE_URL=https://gateway.example.test');
    expect(readEnvFile()).toContain('ANTHROPIC_AUTH_TOKEN=tok-existing\n');
  });

  it('without existing billing the subscription reset still runs (legacy hosted pick)', async () => {
    const before = writeSettings({ CLAUDE_MEM_PROVIDER: 'claude', CLAUDE_MEM_CLAUDE_AUTH_METHOD: 'api-key' });
    writeEnvFile('ANTHROPIC_API_KEY=sk-ant-existing\n');

    const provider = await promptProvider(browserHomeOptions('hosted'), null, '0.0.0-test');

    expect(provider).toBe('claude');
    expect(readFileSync(USER_SETTINGS_PATH, 'utf-8')).not.toBe(before);
    expect(JSON.parse(readFileSync(USER_SETTINGS_PATH, 'utf-8')).CLAUDE_MEM_CLAUDE_AUTH_METHOD).toBe('subscription');
    expect(readEnvFile()).not.toContain('sk-ant-existing');
  });

  it('a fresh machine with existing billing still configures the subscription account', async () => {
    writeSettings({});
    expect(existsSync(process.env.CLAUDE_MEM_ENV_FILE!)).toBe(false);

    const provider = await promptProvider(browserHomeOptions(), null, '0.0.0-test');

    expect(provider).toBe('claude');
    expect(JSON.parse(readFileSync(USER_SETTINGS_PATH, 'utf-8'))).toMatchObject({
      CLAUDE_MEM_PROVIDER: 'claude',
      CLAUDE_MEM_CLAUDE_AUTH_METHOD: 'subscription',
    });
    expect(readFileSync(process.env.CLAUDE_MEM_ENV_FILE!, 'utf-8')).not.toContain('sk-ant');
  });
});
