import { describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { isEnrichAllToolsEnabled } from '../../src/shared/enrich-all-tools-setting.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';

describe('CLAUDE_MEM_ENRICH_ALL_TOOLS', () => {
  it('turns third-party enrichment on only for the exact string true', () => {
    expect(isEnrichAllToolsEnabled('true')).toBe(true);
    expect(isEnrichAllToolsEnabled(undefined)).toBe(false);
    expect(isEnrichAllToolsEnabled('false')).toBe(false);
    expect(isEnrichAllToolsEnabled('TRUE')).toBe(false);
    expect(isEnrichAllToolsEnabled('1')).toBe(false);
    expect(isEnrichAllToolsEnabled('')).toBe(false);
    expect(isEnrichAllToolsEnabled(' true')).toBe(false);
  });

  it('ships off by default', () => {
    expect(SettingsDefaultsManager.getAllDefaults().CLAUDE_MEM_ENRICH_ALL_TOOLS).toBe('false');
  });

  it('reads absent and corrupt settings files without writing them', () => {
    const dir = mkdtempSync(join(tmpdir(), 'claude-mem-enrich-'));
    const settingsPath = join(dir, 'settings.json');
    try {
      expect(existsSync(settingsPath)).toBe(false);
      expect(SettingsDefaultsManager.loadFromFile(settingsPath, false, { readOnly: true }).CLAUDE_MEM_ENRICH_ALL_TOOLS).toBe('false');
      expect(existsSync(settingsPath)).toBe(false);

      writeFileSync(settingsPath, '{not json');
      expect(SettingsDefaultsManager.loadFromFile(settingsPath, false, { readOnly: true, warn: () => {} }).CLAUDE_MEM_ENRICH_ALL_TOOLS).toBe('false');
      expect(readFileSync(settingsPath, 'utf8')).toBe('{not json');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
