import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'bun:test';
import { codexStartupCard } from '../../src/npx-cli/commands/codex.js';

const root = path.resolve(import.meta.dir, '../..');

describe('Codex startup', () => {
  test('uses the compact Claude-Mem mark and stays uncolored on plain output', () => {
    const banner = codexStartupCard(80, 24, false);
    expect(banner).toContain('⣿');
    expect(banner).toEndWith('Codex-Mem');
    expect(banner).not.toContain('\x1b');
  });

  test('uses a word mark where a narrow or short terminal cannot fit the artwork', () => {
    expect(codexStartupCard(40, 24, true)).toBe('Codex-Mem');
    expect(codexStartupCard(120, 5, true)).toBe('Codex-Mem');
    expect(codexStartupCard(120, 30, true)).toContain('\x1b[38;2;216;100;65m');
  });
});

describe('Codex Desktop onboarding package', () => {
  for (const pluginRoot of [root, path.join(root, 'plugin')]) {
    test(`ships the onboarding skill and brand assets from ${path.relative(root, pluginRoot) || 'the repo root'}`, () => {
      const manifest = JSON.parse(readFileSync(path.join(pluginRoot, '.codex-plugin/plugin.json'), 'utf8'));
      expect(manifest.name).toBe('claude-mem');
      expect(manifest.interface.displayName).toBe('Codex-Mem');
      const onboardingSkill = manifest.extensions['com.openai'].onboardingSkill;
      expect(onboardingSkill).toEndWith('/codex-mem-setup/SKILL.md');
      const skill = readFileSync(path.resolve(pluginRoot, onboardingSkill), 'utf8');
      expect(skill).toContain('scripts/codex-capture.cjs');
      expect(existsSync(path.resolve(pluginRoot, path.dirname(onboardingSkill), '../../scripts/codex-capture.cjs'))).toBe(true);
      expect(skill).toContain('new local Codex chat');
      expect(manifest.interface.defaultPrompt[0]).toContain('Verify Codex-Mem capture and fresh-session recall');
      for (const asset of [manifest.interface.logo, manifest.interface.composerIcon]) {
        expect(asset).toStartWith('./');
        expect(existsSync(path.resolve(pluginRoot, asset))).toBe(true);
      }
    });
  }
});
