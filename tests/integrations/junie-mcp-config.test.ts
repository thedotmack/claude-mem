import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const integrations = pathToFileURL(path.resolve(import.meta.dir, '../../src/services/integrations/McpIntegrations.ts')).href;

for (const [host, folder, installer, uninstall] of [
  ['Junie', '.junie', 'junie', 'uninstallJunieMcpIntegration'],
  ['JetBrains Air', '.jetbrains', 'jetbrains-air', 'uninstallJetBrainsAirMcpIntegration'],
] as const) describe(`${host} MCP configuration`, () => {
  let workspace: string;
  let home: string;
  let plugin: string;
  let configPath: string;
  let serverPath: string;

  beforeEach(() => {
    workspace = mkdtempSync(path.join(tmpdir(), 'jetbrains mcp '));
    home = path.join(workspace, 'home');
    plugin = path.join(workspace, 'plugin');
    configPath = path.join(home, folder, 'mcp', 'mcp.json');
    serverPath = path.join(plugin, 'scripts', 'mcp-server.cjs');
    mkdirSync(path.dirname(serverPath), { recursive: true });
    mkdirSync(home);
    writeFileSync(serverPath, '');
  });

  afterEach(() => {
    rmSync(workspace, { recursive: true, force: true });
  });

  function run(action: 'install' | 'uninstall', expectedExit = 0): void {
    const call = action === 'install' ? `MCP_IDE_INSTALLERS['${installer}']()` : `${uninstall}()`;
    const source = `const integrations = await import(${JSON.stringify(integrations)}); process.exit(await integrations.${call});`;
    const result = Bun.spawnSync([process.execPath, '-e', source], {
      cwd: workspace,
      env: { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_PLUGIN_ROOT: plugin },
    });
    expect(result.exitCode, result.stderr.toString()).toBe(expectedExit);
  }

  it('writes the user-level stdio configuration without a project config', () => {
    run('install');
    expect(JSON.parse(readFileSync(configPath, 'utf8'))).toEqual({
      mcpServers: { 'claude-mem': { command: process.execPath, args: [serverPath] } },
    });
    expect(existsSync(path.join(workspace, folder))).toBe(false);
  });

  it('keeps other servers during reinstall and uninstall', () => {
    const original = { mcpServers: { other: { command: 'other-server' } } };
    mkdirSync(path.dirname(configPath), { recursive: true });
    writeFileSync(configPath, JSON.stringify(original));

    run('install');
    const installed = readFileSync(configPath, 'utf8');
    expect(JSON.parse(installed).mcpServers.other).toEqual(original.mcpServers.other);
    run('install');
    expect(readFileSync(configPath, 'utf8')).toBe(installed);

    run('uninstall');
    expect(JSON.parse(readFileSync(configPath, 'utf8'))).toEqual(original);
    run('uninstall', 1);
  });

  if (installer === 'jetbrains-air') {
    it('leaves custom entries and malformed server maps untouched', () => {
      mkdirSync(path.dirname(configPath), { recursive: true });
      for (const mcpServers of [[], null, { 'claude-mem': { command: 'custom' } }]) {
        const original = JSON.stringify({ mcpServers });
        writeFileSync(configPath, original);
        run('install', 1);
        run('uninstall', 1);
        expect(readFileSync(configPath, 'utf8')).toBe(original);
      }
    });
  }

  it('refuses to overwrite an invalid configuration', () => {
    mkdirSync(path.dirname(configPath), { recursive: true });
    writeFileSync(configPath, '{ invalid');
    run('install', 1);
    expect(readFileSync(configPath, 'utf8')).toBe('{ invalid');
  });
});
