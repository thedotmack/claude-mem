import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';

// Roo Code's config lives in the project the installer runs in. The path is
// resolved when the module loads, so each call runs in a child process there.
const integrations = path.resolve(import.meta.dir, '../../src/services/integrations/McpIntegrations.ts');

describe('Roo Code MCP config', () => {
  let tmp: string;
  let project: string;
  let plugin: string;

  beforeEach(() => {
    tmp = mkdtempSync(path.join(tmpdir(), 'roo-code-mcp-'));
    project = path.join(tmp, 'project');
    plugin = path.join(tmp, 'plugin');
    mkdirSync(path.join(project, '.roo'), { recursive: true });
    mkdirSync(path.join(plugin, 'scripts'), { recursive: true });
    writeFileSync(path.join(plugin, 'scripts', 'mcp-server.cjs'), '');
  });

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  /** Calls `call` on McpIntegrations in a child process and returns its exit code. */
  function run(call: string): number | null {
    return Bun.spawnSync(
      [process.execPath, '-e', `const integrations = await import(${JSON.stringify(integrations)}); process.exit(await integrations.${call});`],
      { cwd: project, env: { ...process.env, HOME: tmp, USERPROFILE: tmp, CLAUDE_PLUGIN_ROOT: plugin } },
    ).exitCode;
  }

  it('uninstall removes claude-mem from .roo and leaves the other servers as they were', () => {
    const configPath = path.join(project, '.roo', 'mcp.json');
    const contextPath = path.join(project, '.roo', 'rules', 'claude-mem-context.md');
    const original = JSON.stringify({ mcpServers: { other: { command: 'npx', args: ['-y', 'other-server'] } } }, null, 2) + '\n';
    writeFileSync(configPath, original);
    expect(run(`MCP_IDE_INSTALLERS['roo-code']()`)).toBe(0);
    expect(JSON.parse(readFileSync(configPath, 'utf-8')).mcpServers['claude-mem']).toBeDefined();
    expect(existsSync(contextPath)).toBe(true);

    expect(run('uninstallRooCodeMcpIntegration()')).toBe(0);
    expect(readFileSync(configPath, 'utf-8')).toBe(original);
    expect(existsSync(contextPath)).toBe(false);

    // Rules the user added to the same file stay.
    expect(run(`MCP_IDE_INSTALLERS['roo-code']()`)).toBe(0);
    writeFileSync(contextPath, 'Use pnpm.\n\n' + readFileSync(contextPath, 'utf-8'));
    expect(run('uninstallRooCodeMcpIntegration()')).toBe(0);
    expect(readFileSync(contextPath, 'utf-8')).toBe('Use pnpm.\n');

    // Nothing left to remove.
    expect(run('uninstallRooCodeMcpIntegration()')).toBe(1);
  });
});
