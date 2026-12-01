import { describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { settingsFileCheck } from '../../src/npx-cli/commands/doctor.js';
import { CANONICAL_CLOUD_SYNC_HUB_URL } from '../../src/shared/SettingsDefaultsManager.js';

function tempSettings(content: string | null): { directory: string; path: string } {
  const directory = mkdtempSync(join(tmpdir(), 'cmem-doctor-settings-'));
  const path = join(directory, 'settings.json');
  if (content !== null) writeFileSync(path, content);
  return { directory, path };
}

describe('settingsFileCheck', () => {
  it('reports a missing settings file as a non-required warning', () => {
    const { directory, path } = tempSettings(null);
    try {
      const check = settingsFileCheck(path, '');
      expect(check.status).toBe('warn');
      expect(check.required).toBe(false);
      expect(check.detail).toContain('not found');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('reports valid JSON and a canonical hub as ok', () => {
    const { directory, path } = tempSettings(JSON.stringify({ CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'x' }));
    try {
      const check = settingsFileCheck(path, CANONICAL_CLOUD_SYNC_HUB_URL);
      expect(check.status).toBe('ok');
      expect(check.required).toBe(false);
      expect(check.detail).toContain('canonical hub');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('warns on a UTF-8 BOM but still parses the file', () => {
    const { directory, path } = tempSettings('\uFEFF' + JSON.stringify({ CLAUDE_MEM_CLOUD_SYNC_HUB_URL: 'https://hub.example.test' }));
    try {
      const check = settingsFileCheck(path, 'https://hub.example.test');
      expect(check.status).toBe('warn');
      expect(check.detail).toContain('UTF-8 BOM');
      expect(check.detail).toContain('custom hub');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('fails on invalid JSON without changing the exit code', () => {
    const { directory, path } = tempSettings('{not json');
    try {
      const check = settingsFileCheck(path, '');
      expect(check.status).toBe('fail');
      expect(check.required).toBe(false);
      expect(check.detail).toContain('not valid JSON');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('fails on a non-object document without changing the exit code', () => {
    const { directory, path } = tempSettings('[]');
    try {
      const check = settingsFileCheck(path, '');
      expect(check.status).toBe('fail');
      expect(check.required).toBe(false);
      expect(check.detail).toContain('not a JSON object');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});