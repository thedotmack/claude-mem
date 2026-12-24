import { describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { hasInstalledCodexPlugin } from '../../src/services/integrations/CodexCliInstaller.js';
import { hasInstalledAntigravityPlugin } from '../../src/services/integrations/AntigravityCliHooksInstaller.js';

describe('existing plugin detection for updates', () => {
  it('finds the claude-mem plugin in a Codex home', () => {
    const home = mkdtempSync(join(tmpdir(), 'cmem-codex-detect-'));
    try {
      expect(hasInstalledCodexPlugin(home)).toBe(false);
      writeFileSync(join(home, 'config.toml'), '[plugins."claude-mem@claude-mem-local"]\nenabled = true\n');
      expect(hasInstalledCodexPlugin(home)).toBe(true);
      writeFileSync(join(home, 'config.toml'), '[plugins."claude-mem@claude-mem-local"]\nenabled = false\n');
      expect(hasInstalledCodexPlugin(home)).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('does not claim an Antigravity plugin the user owns', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cmem-agy-detect-'));
    const manifest = join(dir, 'plugin.json');
    try {
      expect(hasInstalledAntigravityPlugin(manifest)).toBe(false);
      writeFileSync(manifest, JSON.stringify({
        name: 'claude-mem',
        description: 'Project memory, search and session capture for Antigravity.',
        version: '1.2.3',
      }));
      expect(hasInstalledAntigravityPlugin(manifest)).toBe(true);
      writeFileSync(manifest, JSON.stringify({ name: 'claude-mem', description: 'custom', version: '1.2.3' }));
      expect(hasInstalledAntigravityPlugin(manifest)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
