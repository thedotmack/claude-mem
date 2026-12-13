import { describe, expect, test } from 'bun:test';
import marketplace from '../../scripts/sync-marketplace.cjs';

describe('marketplace sync install flags', () => {
  test('installs with lifecycle scripts off, like every other install path', () => {
    expect(marketplace.BUN_INSTALL_ARGS).toEqual(['install', '--ignore-scripts']);
    expect(marketplace.bunInstallCommand()).toBe('bun install --ignore-scripts');
  });

  test('both install sites use the shared command', () => {
    const source = require('fs').readFileSync(new URL('../../scripts/sync-marketplace.cjs', import.meta.url), 'utf-8');
    expect(source).not.toContain("execSync('bun install'");
    expect(source).not.toContain('execSync(`bun install`');
    expect(source.match(/bunInstallCommand\(\)/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
  });
});
