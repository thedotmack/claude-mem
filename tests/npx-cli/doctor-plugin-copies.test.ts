import { describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { agentPluginCopyChecks } from '../../src/npx-cli/commands/doctor.js';

function writeCodexCopy(home: string, marketplace: string, version: string): void {
  const copy = join(home, 'plugins', 'cache', marketplace, 'claude-mem', version, '.codex-plugin');
  mkdirSync(copy, { recursive: true });
  writeFileSync(join(copy, 'plugin.json'), JSON.stringify({ version }));
}

function codexHome(version: string): string {
  const home = mkdtempSync(join(tmpdir(), 'cmem-doctor-codex-'));
  writeFileSync(join(home, 'config.toml'), '[plugins."claude-mem@claude-mem-local"]\nenabled = true\n');
  writeCodexCopy(home, 'claude-mem-local', version);
  return home;
}

function antigravityManifest(version: string, description = 'Project memory, search and session capture for Antigravity.'): string {
  const dir = mkdtempSync(join(tmpdir(), 'cmem-doctor-agy-'));
  const manifest = join(dir, 'plugin.json');
  writeFileSync(manifest, JSON.stringify({ name: 'claude-mem', description, version }));
  return manifest;
}

describe('doctor agent plugin copy checks', () => {
  it('flags a Codex plugin copy older than the installed version', () => {
    const home = codexHome('17.19.0');
    try {
      const checks = agentPluginCopyChecks({ codexHome: home, installedVersion: '17.20.0', antigravityManifestPath: join(home, 'missing.json') });
      expect(checks).toHaveLength(1);
      expect(checks[0].name).toBe('Codex plugin');
      expect(checks[0].status).toBe('warn');
      expect(checks[0].detail).toContain('17.19.0');
      expect(checks[0].detail).toContain('`npx claude-mem install --ide codex-cli`');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('reads versions only from the enabled Codex marketplace', () => {
    const home = mkdtempSync(join(tmpdir(), 'cmem-doctor-codex-'));
    writeFileSync(join(home, 'config.toml'), [
      '[plugins."claude-mem@claude-mem-local"]',
      'enabled = true',
      '',
      '[plugins."claude-mem@thedotmack"]',
      'enabled = false',
      '',
    ].join('\n'));
    writeCodexCopy(home, 'claude-mem-local', '17.19.0');
    writeCodexCopy(home, 'thedotmack', '17.20.0');
    try {
      const checks = agentPluginCopyChecks({ codexHome: home, installedVersion: '17.20.0', antigravityManifestPath: join(home, 'missing.json') });
      expect(checks).toHaveLength(1);
      expect(checks[0].detail).toContain('17.19.0');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('does not flag a current Codex plugin copy', () => {
    const home = codexHome('17.20.0');
    try {
      expect(agentPluginCopyChecks({ codexHome: home, installedVersion: '17.20.0', antigravityManifestPath: join(home, 'missing.json') })).toEqual([]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('orders numeric prerelease identifiers for Codex copies in both directions', () => {
    const older = codexHome('18.0.0-beta.9');
    try {
      const checks = agentPluginCopyChecks({ codexHome: older, installedVersion: '18.0.0-beta.10', antigravityManifestPath: join(older, 'missing.json') });
      expect(checks).toHaveLength(1);
      expect(checks[0].detail).toContain('18.0.0-beta.9');
    } finally {
      rmSync(older, { recursive: true, force: true });
    }

    const newer = codexHome('18.0.0-beta.10');
    try {
      expect(agentPluginCopyChecks({ codexHome: newer, installedVersion: '18.0.0-beta.9', antigravityManifestPath: join(newer, 'missing.json') })).toEqual([]);
    } finally {
      rmSync(newer, { recursive: true, force: true });
    }
  });

  it('says nothing when no install resolves', () => {
    const home = codexHome('17.19.0');
    try {
      expect(agentPluginCopyChecks({ codexHome: home, installedVersion: null, antigravityManifestPath: antigravityManifest('17.11.0') })).toEqual([]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('flags an owned Antigravity plugin copy older than the installed version', () => {
    const home = mkdtempSync(join(tmpdir(), 'cmem-doctor-empty-'));
    const manifest = antigravityManifest('17.11.0');
    try {
      const checks = agentPluginCopyChecks({ codexHome: home, installedVersion: '17.20.0', antigravityManifestPath: manifest });
      expect(checks).toHaveLength(1);
      expect(checks[0].name).toBe('Antigravity plugin');
      expect(checks[0].status).toBe('warn');
      expect(checks[0].detail).toContain('17.11.0');
      expect(checks[0].detail).toContain('`npx claude-mem install --ide antigravity`');
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(manifest, { force: true });
    }
  });

  it('orders numeric prerelease identifiers for Antigravity copies in both directions', () => {
    const home = mkdtempSync(join(tmpdir(), 'cmem-doctor-empty-'));
    const older = antigravityManifest('18.0.0-beta.9');
    const newer = antigravityManifest('18.0.0-beta.10');
    try {
      const checks = agentPluginCopyChecks({ codexHome: home, installedVersion: '18.0.0-beta.10', antigravityManifestPath: older });
      expect(checks).toHaveLength(1);
      expect(checks[0].detail).toContain('18.0.0-beta.9');
      expect(agentPluginCopyChecks({ codexHome: home, installedVersion: '18.0.0-beta.9', antigravityManifestPath: newer })).toEqual([]);
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(older, { force: true });
      rmSync(newer, { force: true });
    }
  });

  it('does not claim a user-managed Antigravity plugin', () => {
    const home = mkdtempSync(join(tmpdir(), 'cmem-doctor-empty-'));
    const manifest = antigravityManifest('17.11.0', 'custom');
    try {
      expect(agentPluginCopyChecks({ codexHome: home, installedVersion: '17.20.0', antigravityManifestPath: manifest })).toEqual([]);
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(manifest, { force: true });
    }
  });

  it.skipIf(process.platform === 'win32')('ignores linked Antigravity plugin directories and manifests', () => {
    const home = mkdtempSync(join(tmpdir(), 'cmem-doctor-empty-'));
    const realDir = mkdtempSync(join(tmpdir(), 'cmem-doctor-agy-real-'));
    const realManifest = join(realDir, 'plugin.json');
    writeFileSync(realManifest, JSON.stringify({
      name: 'claude-mem',
      description: 'Project memory, search and session capture for Antigravity.',
      version: '17.11.0',
    }));
    const linkSpace = mkdtempSync(join(tmpdir(), 'cmem-doctor-agy-link-'));
    try {
      const linkedDir = join(linkSpace, 'plugins');
      symlinkSync(realDir, linkedDir, 'dir');
      expect(agentPluginCopyChecks({
        codexHome: home,
        installedVersion: '17.20.0',
        antigravityManifestPath: join(linkedDir, 'plugin.json'),
      })).toEqual([]);

      const linkedManifest = join(linkSpace, 'plugin.json');
      symlinkSync(realManifest, linkedManifest, 'file');
      expect(agentPluginCopyChecks({
        codexHome: home,
        installedVersion: '17.20.0',
        antigravityManifestPath: linkedManifest,
      })).toEqual([]);
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(realDir, { recursive: true, force: true });
      rmSync(linkSpace, { recursive: true, force: true });
    }
  });
});
