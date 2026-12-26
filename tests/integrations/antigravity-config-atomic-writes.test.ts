import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { hasInstalledAntigravityPlugin, removeContextTagBlock } from '../../src/services/integrations/AntigravityCliHooksInstaller.js';

// The context block lives inside GEMINI.md, a user-owned markdown file that
// agy and the user both edit. Removing the block rewrote the file in place, so
// an interrupted uninstall could leave a truncated GEMINI.md. A temp-file-plus-
// rename write yields a new file; an in-place truncate keeps the same one.
//
// Only removeContextTagBlock is driven here: the other Antigravity write sites
// resolve their paths from the real `~/.gemini` at module load, so a test
// cannot redirect them without patching os.homedir before import. They use the
// same two helpers as this one.
describe('Antigravity removes the context block atomically', () => {
  let tmp: string;
  let markdownPath: string;

  beforeEach(() => {
    tmp = mkdtempSync(path.join(tmpdir(), 'antigravity-atomic-'));
    markdownPath = path.join(tmp, 'GEMINI.md');
  });

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  it('replaces GEMINI.md instead of truncating it in place', () => {
    writeFileSync(
      markdownPath,
      ['# My rules', '', '<claude-mem-context>', 'injected', '</claude-mem-context>', '', 'tail section', ''].join('\n'),
    );
    const first = statSync(markdownPath);

    expect(removeContextTagBlock(markdownPath)).toBe(true);
    const second = statSync(markdownPath);

    // Either signal proves the file was replaced, not rewritten: a fresh inode
    // on POSIX, or a new creation time where the filesystem reports one.
    expect(second.ino !== first.ino || second.birthtimeMs !== first.birthtimeMs).toBe(true);
    const text = readFileSync(markdownPath, 'utf-8');
    expect(text).toContain('# My rules');
    expect(text).toContain('tail section');
    expect(text).not.toContain('injected');
  });

  it('leaves a file without the block untouched', () => {
    writeFileSync(markdownPath, '# My rules\n');
    const first = statSync(markdownPath);

    expect(removeContextTagBlock(markdownPath)).toBe(false);
    const second = statSync(markdownPath);

    expect(second.mtimeMs).toBe(first.mtimeMs);
    expect(readFileSync(markdownPath, 'utf-8')).toBe('# My rules\n');
  });
});

describe('hasInstalledAntigravityPlugin', () => {
  const ownedManifest = {
    name: 'claude-mem',
    description: 'Project memory, search and session capture for Antigravity.',
  };
  let tmp: string;
  let pluginDir: string;
  let manifestPath: string;

  beforeEach(() => {
    tmp = mkdtempSync(path.join(tmpdir(), 'antigravity-installed-plugin-'));
    pluginDir = path.join(tmp, 'claude-mem');
    manifestPath = path.join(pluginDir, 'plugin.json');
  });

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  for (const { name, content } of [
    { name: 'owned manifest with version', content: JSON.stringify({ ...ownedManifest, version: '17.20.0' }) },
    { name: 'owned manifest with UTF-8 BOM', content: `\uFEFF${JSON.stringify({ ...ownedManifest, version: '17.20.0' })}` },
    { name: 'owned manifest without version', content: JSON.stringify(ownedManifest) },
  ]) {
    it(`returns true for ${name}`, () => {
      mkdirSync(pluginDir, { recursive: true });
      writeFileSync(manifestPath, content);
      expect(hasInstalledAntigravityPlugin(manifestPath)).toBe(true);
    });
  }

  it('returns false when plugin directory or manifest is missing', () => {
    expect(hasInstalledAntigravityPlugin(manifestPath)).toBe(false);
    mkdirSync(pluginDir, { recursive: true });
    expect(hasInstalledAntigravityPlugin(manifestPath)).toBe(false);
  });

  for (const { name, content } of [
    { name: 'changed description', content: JSON.stringify({ ...ownedManifest, description: 'custom' }) },
    { name: 'extra key', content: JSON.stringify({ ...ownedManifest, extra: true }) },
    { name: 'corrupt JSON', content: '{broken' },
    { name: 'null JSON', content: 'null' },
    { name: 'array JSON', content: '[]' },
    { name: 'number JSON', content: '123' },
    { name: 'string JSON', content: '"claude-mem"' },
  ]) {
    it(`returns false for ${name}`, () => {
      mkdirSync(pluginDir, { recursive: true });
      writeFileSync(manifestPath, content);
      expect(hasInstalledAntigravityPlugin(manifestPath)).toBe(false);
    });
  }

  it.skipIf(process.platform === 'win32')('returns false for a symlinked plugin directory', () => {
    const realDir = path.join(tmp, 'real-plugin');
    mkdirSync(realDir, { recursive: true });
    writeFileSync(path.join(realDir, 'plugin.json'), JSON.stringify({ ...ownedManifest, version: '17.20.0' }));
    symlinkSync(realDir, pluginDir, 'dir');
    expect(hasInstalledAntigravityPlugin(manifestPath)).toBe(false);
  });

  for (const component of ['plugin.json', 'hooks.json', 'rules', 'rules/AGENTS.md', 'skills/mem-search/SKILL.md']) {
    it.skipIf(process.platform === 'win32')(`returns false when ${component} is a symlink`, () => {
      mkdirSync(pluginDir, { recursive: true });
      if (component !== 'plugin.json') {
        writeFileSync(manifestPath, JSON.stringify({ ...ownedManifest, version: '17.20.0' }));
      }
      const target = path.join(tmp, 'external-target');
      if (component === 'rules') {
        mkdirSync(target, { recursive: true });
      } else {
        writeFileSync(target, component === 'plugin.json' ? JSON.stringify({ ...ownedManifest, version: '17.20.0' }) : 'external');
      }
      const linkPath = path.join(pluginDir, component);
      mkdirSync(path.dirname(linkPath), { recursive: true });
      symlinkSync(target, linkPath, component === 'rules' ? 'dir' : 'file');
      expect(hasInstalledAntigravityPlugin(manifestPath)).toBe(false);
    });
  }

  it.skipIf(process.platform === 'win32')('returns false when hooks.json is a dangling symlink', () => {
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(manifestPath, JSON.stringify({ ...ownedManifest, version: '17.20.0' }));
    symlinkSync(path.join(tmp, 'does-not-exist'), path.join(pluginDir, 'hooks.json'), 'file');
    expect(hasInstalledAntigravityPlugin(manifestPath)).toBe(false);
  });
});
