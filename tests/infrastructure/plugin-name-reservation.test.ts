import { describe, it, expect } from 'bun:test';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';

const projectRoot = join(import.meta.dir, '..', '..');
const claudePluginPaths = ['.claude-plugin/plugin.json', 'plugin/.claude-plugin/plugin.json'];
const marketplacePath = '.claude-plugin/marketplace.json';

function readJson(root: string, relativePath: string): any {
  return JSON.parse(readFileSync(join(root, relativePath), 'utf8'));
}

/**
 * Claude Code's plugin-name reservation rules (plugin manifest reference):
 * case-insensitive, with any run of separators treated as one. Returns the
 * error reason for a reserved name, or null.
 */
function pluginNameReservationError(name: string): string | null {
  const normalized = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (
    /^(?:claude|anthropic|anthropics|cc-plugin)-/.test(normalized)
    || ['claude', 'anthropic', 'anthropics', 'claude-code', 'claude-mods'].includes(normalized)
  ) {
    return `Plugin name "${name}" is reserved: it passes as one of Anthropic's own`;
  }
  const words = new Set(normalized.split('-').filter(Boolean));
  if ((words.has('claude') || words.has('anthropic')) && words.has('official')) {
    return `Plugin name "${name}" is reserved: it passes as one of Anthropic's own`;
  }
  return null;
}

describe('Claude Code plugin manifest name', () => {
  it('is not a name Claude Code reserves as Anthropic\'s own', () => {
    for (const relativePath of claudePluginPaths) {
      const manifest = readJson(projectRoot, relativePath);
      expect(pluginNameReservationError(manifest.name), `${relativePath}: ${manifest.name}`).toBeNull();
    }
  });

  it('keeps the marketplace entry name equal to the manifest name and records the rename', () => {
    const marketplace = readJson(projectRoot, marketplacePath);
    for (const relativePath of claudePluginPaths) {
      const manifest = readJson(projectRoot, relativePath);
      expect(manifest.name).toBe('cmem');
      expect(manifest.displayName).toBe('claude-mem');
    }
    const entry = marketplace.plugins.find((plugin: { name: string }) => plugin.name === 'cmem');
    expect(entry).toBeDefined();
    expect(entry.name).toBe(readJson(projectRoot, claudePluginPaths[1]).name);
    expect(entry.displayName).toBe('claude-mem');
    expect(marketplace.renames['claude-mem']).toBe('cmem');
  });

  it('keeps the renamed Claude plugin name and version through sync-plugin-manifests', () => {
    const fixtureRoot = mkdtempSync(join(tmpdir(), 'cmem-plugin-name-sync-'));
    try {
      const packageJson = readJson(projectRoot, 'package.json');
      packageJson.version = '9.9.9';
      writeFileSync(join(fixtureRoot, 'package.json'), `${JSON.stringify(packageJson, null, 2)}\n`);
      for (const relativePath of [
        ...claudePluginPaths,
        marketplacePath,
        '.codex-plugin/plugin.json',
        'plugin/.codex-plugin/plugin.json',
        '.qoder-plugin/plugin.json',
        'plugin/.qoder-plugin/plugin.json',
        'plugin/.devin-plugin/plugin.json',
        '.grok-plugin/plugin.json',
        'dsh/package.json',
        'openclaw/openclaw.plugin.json',
        'claude-mem-cursor/.cursor-plugin/plugin.json',
        'claude-mem-cloud/.cursor-plugin/plugin.json',
        'claude-mem-grok-bot/.cursor-plugin/plugin.json',
      ]) {
        const destination = join(fixtureRoot, relativePath);
        mkdirSync(dirname(destination), { recursive: true });
        cpSync(join(projectRoot, relativePath), destination);
      }
      const scripts = join(fixtureRoot, 'scripts');
      mkdirSync(scripts, { recursive: true });
      cpSync(join(projectRoot, 'scripts', 'sync-plugin-manifests.js'), join(scripts, 'sync-plugin-manifests.js'));

      const result = Bun.spawnSync([process.execPath, join(scripts, 'sync-plugin-manifests.js')], {
        cwd: fixtureRoot,
        stdout: 'pipe',
        stderr: 'pipe',
      });
      expect(result.exitCode, result.stderr.toString()).toBe(0);
      for (const relativePath of claudePluginPaths) {
        expect(readJson(fixtureRoot, relativePath).name).toBe('cmem');
      }
      const marketplace = readJson(fixtureRoot, marketplacePath);
      const entry = marketplace.plugins.find((plugin: { name: string }) => plugin.name === 'cmem');
      expect(entry?.version).toBe('9.9.9');
    } finally {
      rmSync(fixtureRoot, { recursive: true, force: true });
    }
  });
});
