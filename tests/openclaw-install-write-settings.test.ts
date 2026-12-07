import { afterEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { SettingsDefaultsManager } from '../src/shared/SettingsDefaultsManager.js';

const INSTALL_SH = path.join(import.meta.dir, '..', 'openclaw', 'install.sh');

/** Runs install.sh's write_settings function alone, against a throwaway HOME. */
function runWriteSettings(home: string, provider: string, apiKey = ''): void {
  const script = readFileSync(INSTALL_SH, 'utf8');
  const match = script.match(/^write_settings\(\) \{\n[\s\S]*?\n\}\n/m);
  if (!match) throw new Error('write_settings() not found in openclaw/install.sh');
  const result = spawnSync('bash', ['-c', `set -euo pipefail\nsuccess() { :; }\n${match[0]}\nwrite_settings`], {
    env: { ...process.env, HOME: home, AI_PROVIDER: provider, AI_PROVIDER_API_KEY: apiKey },
    encoding: 'utf8',
  });
  if (result.status !== 0) throw new Error(`write_settings failed: ${result.stderr}`);
}

describe('openclaw install.sh write_settings', () => {
  const temps: string[] = [];
  afterEach(() => { for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true }); });

  // A reinstall that dropped the local API token but kept a non-loopback bind would leave the worker open (#5141).
  it('keeps every existing key on reinstall, including ones the installer has no default for', () => {
    const home = mkdtempSync(path.join(tmpdir(), 'openclaw-settings-'));
    temps.push(home);
    mkdirSync(path.join(home, '.claude-mem'));
    const settingsPath = path.join(home, '.claude-mem', 'settings.json');
    writeFileSync(settingsPath, JSON.stringify({
      CLAUDE_MEM_LOCAL_API_TOKEN: 'keep-me',
      CLAUDE_MEM_WORKER_HOST: '0.0.0.0',
      CLAUDE_MEM_PROVIDER: 'gemini',
    }));

    runWriteSettings(home, 'claude');

    const settings = JSON.parse(readFileSync(settingsPath, 'utf8'));
    expect(settings.CLAUDE_MEM_LOCAL_API_TOKEN).toBe('keep-me');
    expect(settings.CLAUDE_MEM_WORKER_HOST).toBe('0.0.0.0');
    expect(settings.CLAUDE_MEM_PROVIDER).toBe('claude');
  });

  it('writes the canonical openrouter slot keys, never the legacy names, to a fresh file', () => {
    const home = mkdtempSync(path.join(tmpdir(), 'openclaw-settings-'));
    temps.push(home);

    runWriteSettings(home, 'openrouter', 'sk-or-installed');

    const settings = JSON.parse(readFileSync(path.join(home, '.claude-mem', 'settings.json'), 'utf8'));
    expect(settings).toMatchObject({
      CLAUDE_MEM_PROVIDER: 'openrouter',
      CLAUDE_MEM_OPENROUTER_SLOT_API_KEY: 'sk-or-installed',
      CLAUDE_MEM_OPENROUTER_SLOT_MODEL: 'cohere/north-mini-code:free',
      CLAUDE_MEM_OPENROUTER_SLOT_SITE_URL: '',
      CLAUDE_MEM_OPENROUTER_SLOT_APP_NAME: 'claude-mem',
    });
    for (const legacy of [
      'CLAUDE_MEM_OPENROUTER_API_KEY',
      'CLAUDE_MEM_OPENROUTER_MODEL',
      'CLAUDE_MEM_OPENROUTER_SITE_URL',
      'CLAUDE_MEM_OPENROUTER_APP_NAME',
    ]) {
      expect(settings).not.toHaveProperty(legacy);
    }
  });

  // The installer now writes canonical defaults. Without inheriting a legacy file's values, the canonical default
  // would win and a reinstall would silently reset the user's OpenRouter key, model and attribution.
  it("inherits an existing file's legacy OpenRouter values into the canonical slot keys on reinstall", () => {
    const home = mkdtempSync(path.join(tmpdir(), 'openclaw-settings-'));
    temps.push(home);
    mkdirSync(path.join(home, '.claude-mem'));
    const settingsPath = path.join(home, '.claude-mem', 'settings.json');
    writeFileSync(settingsPath, JSON.stringify({
      CLAUDE_MEM_PROVIDER: 'claude',
      CLAUDE_MEM_OPENROUTER_API_KEY: 'sk-or-user-key',
      CLAUDE_MEM_OPENROUTER_API_KEYS: 'sk-or-key-one\nsk-or-key-two',
      CLAUDE_MEM_OPENROUTER_MODEL: 'user/custom-model',
      CLAUDE_MEM_OPENROUTER_BASE_URL: 'https://user.example/v1',
      CLAUDE_MEM_OPENROUTER_TEMPERATURE: '0.2',
      CLAUDE_MEM_OPENROUTER_SITE_URL: 'https://user.example',
      CLAUDE_MEM_OPENROUTER_APP_NAME: 'user-app',
      CLAUDE_MEM_OPENROUTER_EXTRA_BODY: '{"chat_template_kwargs":{"enable_thinking":false}}',
      CLAUDE_MEM_OPENROUTER_REASONING_EFFORT: 'low',
    }));

    runWriteSettings(home, 'claude');

    const settings = JSON.parse(readFileSync(settingsPath, 'utf8'));
    expect(settings).toMatchObject({
      // The legacy keys are preserved...
      CLAUDE_MEM_OPENROUTER_API_KEY: 'sk-or-user-key',
      CLAUDE_MEM_OPENROUTER_API_KEYS: 'sk-or-key-one\nsk-or-key-two',
      CLAUDE_MEM_OPENROUTER_MODEL: 'user/custom-model',
      CLAUDE_MEM_OPENROUTER_BASE_URL: 'https://user.example/v1',
      CLAUDE_MEM_OPENROUTER_TEMPERATURE: '0.2',
      CLAUDE_MEM_OPENROUTER_SITE_URL: 'https://user.example',
      CLAUDE_MEM_OPENROUTER_APP_NAME: 'user-app',
      CLAUDE_MEM_OPENROUTER_EXTRA_BODY: '{"chat_template_kwargs":{"enable_thinking":false}}',
      CLAUDE_MEM_OPENROUTER_REASONING_EFFORT: 'low',
      // ...and their values are the canonical keys the worker reads.
      CLAUDE_MEM_OPENROUTER_SLOT_API_KEY: 'sk-or-user-key',
      CLAUDE_MEM_OPENROUTER_SLOT_API_KEYS: 'sk-or-key-one\nsk-or-key-two',
      CLAUDE_MEM_OPENROUTER_SLOT_MODEL: 'user/custom-model',
      CLAUDE_MEM_OPENROUTER_SLOT_BASE_URL: 'https://user.example/v1',
      CLAUDE_MEM_OPENROUTER_SLOT_TEMPERATURE: '0.2',
      CLAUDE_MEM_OPENROUTER_SLOT_SITE_URL: 'https://user.example',
      CLAUDE_MEM_OPENROUTER_SLOT_APP_NAME: 'user-app',
      CLAUDE_MEM_OPENROUTER_SLOT_EXTRA_BODY: '{"chat_template_kwargs":{"enable_thinking":false}}',
      CLAUDE_MEM_OPENROUTER_SLOT_REASONING_EFFORT: 'low',
    });

    const effective = SettingsDefaultsManager.loadFromFile(settingsPath, false, { readOnly: true });
    expect(effective.CLAUDE_MEM_OPENROUTER_SLOT_API_KEY).toBe('sk-or-user-key');
    expect(effective.CLAUDE_MEM_OPENROUTER_SLOT_API_KEYS).toBe('sk-or-key-one\nsk-or-key-two');
    expect(effective.CLAUDE_MEM_OPENROUTER_SLOT_MODEL).toBe('user/custom-model');
    expect(effective.CLAUDE_MEM_OPENROUTER_SLOT_BASE_URL).toBe('https://user.example/v1');
    expect(effective.CLAUDE_MEM_OPENROUTER_SLOT_TEMPERATURE).toBe('0.2');
    expect(effective.CLAUDE_MEM_OPENROUTER_SLOT_SITE_URL).toBe('https://user.example');
    expect(effective.CLAUDE_MEM_OPENROUTER_SLOT_APP_NAME).toBe('user-app');
    expect(effective.CLAUDE_MEM_OPENROUTER_SLOT_EXTRA_BODY).toBe('{"chat_template_kwargs":{"enable_thinking":false}}');
    expect(effective.CLAUDE_MEM_OPENROUTER_SLOT_REASONING_EFFORT).toBe('low');
  });

  it('keeps the explicit openrouter provider override while inheriting the other legacy values', () => {
    const home = mkdtempSync(path.join(tmpdir(), 'openclaw-settings-'));
    temps.push(home);
    mkdirSync(path.join(home, '.claude-mem'));
    const settingsPath = path.join(home, '.claude-mem', 'settings.json');
    writeFileSync(settingsPath, JSON.stringify({
      CLAUDE_MEM_PROVIDER: 'openrouter',
      CLAUDE_MEM_OPENROUTER_API_KEY: 'sk-or-user-key',
      CLAUDE_MEM_OPENROUTER_MODEL: 'user/custom-model',
      CLAUDE_MEM_OPENROUTER_APP_NAME: 'user-app',
    }));

    runWriteSettings(home, 'openrouter', 'sk-or-installed');

    const settings = JSON.parse(readFileSync(settingsPath, 'utf8'));
    expect(settings).toMatchObject({
      // The provider override is this run's explicit purpose, so the key and model are the installer's.
      CLAUDE_MEM_OPENROUTER_SLOT_API_KEY: 'sk-or-installed',
      CLAUDE_MEM_OPENROUTER_SLOT_MODEL: 'cohere/north-mini-code:free',
      // Every other alias pair inherits the file's legacy value.
      CLAUDE_MEM_OPENROUTER_SLOT_APP_NAME: 'user-app',
      CLAUDE_MEM_OPENROUTER_APP_NAME: 'user-app',
      CLAUDE_MEM_OPENROUTER_API_KEY: 'sk-or-user-key',
      CLAUDE_MEM_OPENROUTER_MODEL: 'user/custom-model',
    });

    const effective = SettingsDefaultsManager.loadFromFile(settingsPath, false, { readOnly: true });
    expect(effective.CLAUDE_MEM_OPENROUTER_SLOT_API_KEY).toBe('sk-or-installed');
    expect(effective.CLAUDE_MEM_OPENROUTER_SLOT_MODEL).toBe('cohere/north-mini-code:free');
    expect(effective.CLAUDE_MEM_OPENROUTER_SLOT_APP_NAME).toBe('user-app');
  });
});
