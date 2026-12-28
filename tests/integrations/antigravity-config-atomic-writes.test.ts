import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import {
  buildAntigravityHooksConfig,
  hasInstalledAntigravityPlugin,
  removeContextTagBlock,
} from '../../src/services/integrations/AntigravityCliHooksInstaller.js';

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

  function writeManagedHooks(dir: string): void {
    const hooks = buildAntigravityHooksConfig('/usr/local/bin/bun', '/path/to/hook-service.cjs');
    writeFileSync(path.join(dir, 'hooks.json'), JSON.stringify(hooks, null, 2));
  }

  function writeManagedMcp(dir: string): void {
    const entry = {
      command: '/usr/local/bin/node',
      args: ['/path/to/mcp-server.cjs'],
      env: { CLAUDE_MEM_PLATFORM_SOURCE: 'antigravity-cli' },
    };
    writeFileSync(path.join(dir, 'mcp_config.json'), JSON.stringify({ mcpServers: { 'claude-mem': entry } }, null, 2));
    writeFileSync(path.join(dir, '.claude-mem-mcp.json'), JSON.stringify(entry, null, 2));
  }

  for (const { name, content } of [
    { name: 'owned manifest with version', content: JSON.stringify({ ...ownedManifest, version: '17.20.0' }) },
    { name: 'owned manifest with UTF-8 BOM', content: `\uFEFF${JSON.stringify({ ...ownedManifest, version: '17.20.0' })}` },
    { name: 'owned manifest without version', content: JSON.stringify(ownedManifest) },
  ]) {
    it(`returns true for ${name} with managed hooks`, () => {
      mkdirSync(pluginDir, { recursive: true });
      writeFileSync(manifestPath, content);
      writeManagedHooks(pluginDir);
      expect(hasInstalledAntigravityPlugin(manifestPath)).toBe(true);
    });
  }

  it('returns true for owned manifest with managed MCP and receipt (no hooks.json)', () => {
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(manifestPath, JSON.stringify({ ...ownedManifest, version: '17.20.0' }));
    writeManagedMcp(pluginDir);
    expect(hasInstalledAntigravityPlugin(manifestPath)).toBe(true);
  });

  it('returns false for manifest-only remnant with custom user file', () => {
    mkdirSync(path.join(pluginDir, 'rules'), { recursive: true });
    writeFileSync(manifestPath, JSON.stringify({ ...ownedManifest, version: '17.20.0' }));
    writeFileSync(path.join(pluginDir, 'rules', 'custom.md'), '# user rule\n');
    expect(hasInstalledAntigravityPlugin(manifestPath)).toBe(false);
  });

  it('returns false for owned manifest with user-only custom hooks', () => {
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(manifestPath, JSON.stringify({ ...ownedManifest, version: '17.20.0' }));
    writeFileSync(path.join(pluginDir, 'hooks.json'), JSON.stringify({
      'other-tool': { SessionStart: [{ type: 'command', command: 'echo custom', timeout: 5 }] },
    }));
    expect(hasInstalledAntigravityPlugin(manifestPath)).toBe(false);
  });

  it('returns false for owned manifest with non-managed MCP config', () => {
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(manifestPath, JSON.stringify({ ...ownedManifest, version: '17.20.0' }));
    writeFileSync(path.join(pluginDir, 'mcp_config.json'), JSON.stringify({
      mcpServers: { 'claude-mem': { command: 'custom-node', args: ['/custom/server.js'] } },
    }));
    expect(hasInstalledAntigravityPlugin(manifestPath)).toBe(false);
  });

  it('returns false for owned manifest with user-only custom hooks and non-managed MCP', () => {
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(manifestPath, JSON.stringify({ ...ownedManifest, version: '17.20.0' }));
    writeFileSync(path.join(pluginDir, 'hooks.json'), JSON.stringify({
      'other-tool': { SessionStart: [{ type: 'command', command: 'echo custom', timeout: 5 }] },
    }));
    writeFileSync(path.join(pluginDir, 'mcp_config.json'), JSON.stringify({
      mcpServers: { other: { command: 'other-mcp', args: [] } },
    }));
    expect(hasInstalledAntigravityPlugin(manifestPath)).toBe(false);
  });

  it('returns false when hooks.json is corrupt even if managed MCP is valid', () => {
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(manifestPath, JSON.stringify({ ...ownedManifest, version: '17.20.0' }));
    writeFileSync(path.join(pluginDir, 'hooks.json'), '{broken');
    writeManagedMcp(pluginDir);
    expect(hasInstalledAntigravityPlugin(manifestPath)).toBe(false);
  });

  it('returns false when mcp_config.json is corrupt even if managed hooks are valid', () => {
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(manifestPath, JSON.stringify({ ...ownedManifest, version: '17.20.0' }));
    writeManagedHooks(pluginDir);
    writeFileSync(path.join(pluginDir, 'mcp_config.json'), '{broken');
    expect(hasInstalledAntigravityPlugin(manifestPath)).toBe(false);
  });

  it('returns false after uninstall leaves plugin.json and a custom user file', () => {
    const home = path.join(tmp, 'home');
    const fakePluginRoot = path.join(tmp, 'package-plugin');
    mkdirSync(path.join(fakePluginRoot, 'scripts'), { recursive: true });
    writeFileSync(path.join(fakePluginRoot, 'scripts', 'worker-service.cjs'), '// stub\n');
    writeFileSync(path.join(fakePluginRoot, 'scripts', 'hook-service.cjs'), '// stub\n');
    writeFileSync(path.join(fakePluginRoot, 'scripts', 'mcp-server.cjs'), '// stub\n');
    const installer = new URL('../../src/services/integrations/AntigravityCliHooksInstaller.ts', import.meta.url).href;
    const script = [
      `import { existsSync, mkdirSync, writeFileSync } from 'fs';`,
      `import path from 'path';`,
      `const m = await import(${JSON.stringify(installer)});`,
      `const dir = path.join(process.env.HOME!, '.gemini', 'config', 'plugins', 'claude-mem');`,
      `const manifest = path.join(dir, 'plugin.json');`,
      `const custom = path.join(dir, 'rules', 'custom.md');`,
      `const installCode = await m.installAntigravityCliHooks();`,
      `const installedBefore = m.hasInstalledAntigravityPlugin(manifest);`,
      `mkdirSync(path.dirname(custom), { recursive: true });`,
      `writeFileSync(custom, '# keep me\\n');`,
      `const uninstallCode = m.uninstallAntigravityCliHooks();`,
      `const installedAfter = m.hasInstalledAntigravityPlugin(manifest);`,
      `console.log(JSON.stringify({ installCode, installedBefore, uninstallCode, installedAfter, manifestExists: existsSync(manifest), customExists: existsSync(custom) }));`,
    ].join('\n');
    const run = Bun.spawnSync([process.execPath, '-e', script], {
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
        CLAUDE_MEM_DATA_DIR: path.join(home, '.claude-mem'),
        CLAUDE_PLUGIN_ROOT: fakePluginRoot,
        PLUGIN_ROOT: fakePluginRoot,
      },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const stdout = new TextDecoder().decode(run.stdout).trim();
    const stderr = new TextDecoder().decode(run.stderr).trim();
    expect(run.exitCode, stderr).toBe(0);
    const result = JSON.parse(stdout.split('\n').at(-1) ?? '{}');
    expect(result).toEqual({
      installCode: 0,
      installedBefore: true,
      uninstallCode: 0,
      installedAfter: false,
      manifestExists: true,
      customExists: true,
    });
  }, 30_000);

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
      writeManagedHooks(pluginDir);
      expect(hasInstalledAntigravityPlugin(manifestPath)).toBe(false);
    });
  }

  it.skipIf(process.platform === 'win32')('returns false for a symlinked plugin directory', () => {
    const realDir = path.join(tmp, 'real-plugin');
    mkdirSync(realDir, { recursive: true });
    writeFileSync(path.join(realDir, 'plugin.json'), JSON.stringify({ ...ownedManifest, version: '17.20.0' }));
    writeManagedHooks(realDir);
    symlinkSync(realDir, pluginDir, 'dir');
    expect(hasInstalledAntigravityPlugin(manifestPath)).toBe(false);
  });

  for (const component of ['plugin.json', 'hooks.json', 'rules', 'rules/AGENTS.md', 'skills/mem-search/SKILL.md']) {
    it.skipIf(process.platform === 'win32')(`returns false when ${component} is a symlink`, () => {
      mkdirSync(pluginDir, { recursive: true });
      if (component !== 'plugin.json') {
        writeFileSync(manifestPath, JSON.stringify({ ...ownedManifest, version: '17.20.0' }));
      }
      if (component !== 'hooks.json') {
        writeManagedHooks(pluginDir);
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
