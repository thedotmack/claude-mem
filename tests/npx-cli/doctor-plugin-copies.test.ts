import { describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { agentPluginCopyChecks } from '../../src/npx-cli/commands/doctor.js';

function codexHome(version: string): string {
  const home = mkdtempSync(join(tmpdir(), 'cmem-doctor-codex-'));
  const copy = join(home, 'plugins', 'cache', 'claude-mem-local', 'claude-mem', version, '.codex-plugin');
  mkdirSync(copy, { recursive: true });
  writeFileSync(join(home, 'config.toml'), '[plugins."claude-mem@claude-mem-local"]\nenabled = true\n');
  writeFileSync(join(copy, 'plugin.json'), JSON.stringify({ version }));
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

  it('does not flag a current Codex plugin copy', () => {
    const home = codexHome('17.20.0');
    try {
      expect(agentPluginCopyChecks({ codexHome: home, installedVersion: '17.20.0', antigravityManifestPath: join(home, 'missing.json') })).toEqual([]);
    } finally {
      rmSync(home, { recursive: true, force: true });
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
});
