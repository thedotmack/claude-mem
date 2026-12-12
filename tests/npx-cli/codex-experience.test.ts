import { readFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, test } from 'bun:test';
import { codexStartupCard, runCodexCommand } from '../../src/npx-cli/commands/codex.js';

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

test.skipIf(process.platform === 'win32')('launches terminal and desktop arguments and reports child failures', () => {
  const folder = mkdtempSync(path.join(tmpdir(), 'codex-launch-'));
  const launcher = path.join(folder, 'codex');
  try {
    writeFileSync(launcher, '#!/bin/sh\ncase "$*" in "app project folder") exit 7;; "exec check") exit 9;; interrupt) kill -INT $$;; esac\nexit 42\n', { mode: 0o755 });
    expect(runCodexCommand(['desktop', 'project folder'], () => launcher)).toBe(7);
    expect(runCodexCommand(['exec', 'check'], () => launcher)).toBe(9);
    expect(runCodexCommand(['interrupt'], () => launcher)).toBe(130);
    expect(runCodexCommand([], () => path.join(folder, 'missing'))).toBe(1);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
