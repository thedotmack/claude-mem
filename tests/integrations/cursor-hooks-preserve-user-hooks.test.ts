import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';

// install/uninstall must treat ~/.cursor/hooks.json as shared with the user:
// only entries running `worker-service ... hook cursor` are claude-mem's.
describe('Cursor hooks.json install/uninstall preserves user hooks', () => {
  let tmp: string;
  let home: string;
  let hooksJsonPath: string;
  let mcpJsonPath: string;
  let originalCwd: string;
  const saved: Record<string, string | undefined> = {};

  const userHook = { command: './my-audit.sh' };

  beforeEach(() => {
    tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'cursor-hooks-')));
    home = path.join(tmp, 'workspace');
    const pluginRoot = path.join(tmp, 'plugin');
    mkdirSync(path.join(home, '.cursor'), { recursive: true });
    mkdirSync(path.join(pluginRoot, 'scripts'), { recursive: true });
    writeFileSync(path.join(pluginRoot, 'scripts', 'worker-service.cjs'), '');
    writeFileSync(path.join(pluginRoot, 'scripts', 'mcp-server.cjs'), '');
    hooksJsonPath = path.join(home, '.cursor', 'hooks.json');
    mcpJsonPath = path.join(home, '.cursor', 'mcp.json');
    for (const key of ['CLAUDE_PLUGIN_ROOT', 'CLAUDE_MEM_DATA_DIR', 'CLAUDE_MEM_WORKER_HOST', 'CLAUDE_MEM_WORKER_PORT']) {
      saved[key] = process.env[key];
    }
    process.env.CLAUDE_PLUGIN_ROOT = pluginRoot;
    process.env.CLAUDE_MEM_DATA_DIR = path.join(tmp, 'worker');
    process.env.CLAUDE_MEM_WORKER_HOST = '127.0.0.1';
    process.env.CLAUDE_MEM_WORKER_PORT = '1';
    // Use the 'project' target (.cursor under cwd): never touches the real ~/.cursor.
    originalCwd = process.cwd();
    process.chdir(home);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(tmp, { recursive: true, force: true });
  });

  async function installer() {
    const mod = await import('../../src/services/integrations/CursorHooksInstaller.js');
    // Safety: the hooks.json under test must live in the temp workspace.
    expect(path.dirname(hooksJsonPath)).toBe(mod.getTargetDir('project')!);
    return mod;
  }

  const read = () => JSON.parse(readFileSync(hooksJsonPath, 'utf-8'));
  const isOurs = (h: { command: string }) => h.command.includes('worker-service') && h.command.includes('hook cursor');

  it('install keeps the user\'s hooks and is idempotent', async () => {
    writeFileSync(hooksJsonPath, JSON.stringify({
      version: 1,
      hooks: { stop: [userHook], beforeShellExecution: [{ command: './guard.sh' }] },
    }));
    const { installCursorHooks } = await installer();

    expect(await installCursorHooks('project')).toBe(0);
    expect(await installCursorHooks('project')).toBe(0);

    const config = read();
    expect(config.hooks.stop.filter(isOurs)).toHaveLength(1);
    expect(config.hooks.stop).toContainEqual(userHook);
    expect(config.hooks.beforeShellExecution).toEqual([{ command: './guard.sh' }]);
    expect(config.hooks.beforeSubmitPrompt.filter(isOurs)).toHaveLength(1);
    expect(config.hooks.sessionStart.filter(isOurs)).toHaveLength(1);
  });

  it('install wires the postToolUse events that record reads, searches and failures', async () => {
    const { installCursorHooks } = await installer();
    expect(await installCursorHooks('project')).toBe(0);

    const config = read();
    const postToolUse = config.hooks.postToolUse.filter(isOurs);
    expect(postToolUse).toHaveLength(1);
    expect(postToolUse[0].matcher).toBe('Read|Grep|Task');
    expect(postToolUse[0].command).toContain('hook cursor observation');
    const postToolUseFailure = config.hooks.postToolUseFailure.filter(isOurs);
    expect(postToolUseFailure).toHaveLength(1);
    expect(postToolUseFailure[0].matcher).toBe('Read|Grep|Task|Write');
    expect(postToolUseFailure[0].command).toContain('hook cursor observation');
  });

  it('install refuses to overwrite an unparseable hooks.json', async () => {
    writeFileSync(hooksJsonPath, '{ not json');
    const { installCursorHooks } = await installer();

    expect(await installCursorHooks('project')).toBe(1);
    expect(readFileSync(hooksJsonPath, 'utf-8')).toBe('{ not json');
  });

  it('uninstall removes only claude-mem entries and keeps the user\'s', async () => {
    writeFileSync(hooksJsonPath, JSON.stringify({ version: 1, hooks: { stop: [userHook] } }));
    const { installCursorHooks, uninstallCursorHooks } = await installer();
    expect(await installCursorHooks('project')).toBe(0);

    expect(uninstallCursorHooks('project')).toBe(0);

    expect(existsSync(hooksJsonPath)).toBe(true);
    expect(read()).toEqual({ version: 1, hooks: { stop: [userHook] } });
  });

  it('uninstall deletes hooks.json when claude-mem was its only author', async () => {
    const { installCursorHooks, uninstallCursorHooks } = await installer();
    expect(await installCursorHooks('project')).toBe(0);

    expect(uninstallCursorHooks('project')).toBe(0);

    expect(existsSync(hooksJsonPath)).toBe(false);
  });

  // The Library never writes a file it cannot read, and says so (exit 1)
  // rather than report a clean uninstall while claude-mem's hooks may remain.
  it('uninstall leaves an unparseable hooks.json untouched and reports the failure', async () => {
    writeFileSync(hooksJsonPath, '{ not json');
    const { uninstallCursorHooks } = await installer();

    expect(uninstallCursorHooks('project')).toBe(1);
    expect(readFileSync(hooksJsonPath, 'utf-8')).toBe('{ not json');
  });

  // `npx claude-mem install --ide cursor` also registers claude-mem's MCP server
  // in mcp.json, next to hooks.json.
  const userMcpServers = { github: { command: 'gh-mcp' } };

  it('uninstall removes the MCP server claude-mem added to mcp.json and keeps the user\'s', async () => {
    writeFileSync(mcpJsonPath, JSON.stringify({ mcpServers: userMcpServers }));
    const { installCursorHooks, configureCursorMcp, uninstallCursorHooks } = await installer();
    expect(await installCursorHooks('project')).toBe(0);
    expect(configureCursorMcp('project')).toBe(0);

    expect(uninstallCursorHooks('project')).toBe(0);

    expect(JSON.parse(readFileSync(mcpJsonPath, 'utf-8'))).toEqual({ mcpServers: userMcpServers });
  });

  it('uninstall leaves an mcp.json without claude-mem untouched', async () => {
    const original = JSON.stringify({ mcpServers: userMcpServers });
    writeFileSync(mcpJsonPath, original);
    const { uninstallCursorHooks } = await installer();

    expect(uninstallCursorHooks('project')).toBe(0);
    expect(readFileSync(mcpJsonPath, 'utf-8')).toBe(original);
  });

  it('uninstall still removes the hooks when mcp.json is unparseable, and fails without touching it', async () => {
    writeFileSync(mcpJsonPath, '{ not json');
    const { installCursorHooks, uninstallCursorHooks } = await installer();
    expect(await installCursorHooks('project')).toBe(0);

    expect(uninstallCursorHooks('project')).toBe(1);

    expect(readFileSync(mcpJsonPath, 'utf-8')).toBe('{ not json');
    expect(existsSync(hooksJsonPath)).toBe(false);
    expect(existsSync(path.join(home, '.cursor', 'rules', 'claude-mem-context.mdc'))).toBe(false);
  });

  // Older installers pointed hooks.json at scripts copied into .cursor/hooks/.
  const legacyEntry = { command: './.cursor/hooks/session-init.sh' };
  const legacyPowerShellEntry = { command: 'powershell.exe -ExecutionPolicy Bypass -File "C:\\Users\\me\\.cursor\\hooks/session-summary.ps1"' };
  const lookalikeUserHook = { command: './my-session-init.sh' };

  it('install replaces legacy script entries instead of running both', async () => {
    writeFileSync(hooksJsonPath, JSON.stringify({
      version: 1,
      hooks: { beforeSubmitPrompt: [legacyEntry, lookalikeUserHook], stop: [legacyPowerShellEntry] },
    }));
    const { installCursorHooks } = await installer();

    expect(await installCursorHooks('project')).toBe(0);

    const config = read();
    expect(config.hooks.beforeSubmitPrompt).not.toContainEqual(legacyEntry);
    expect(config.hooks.beforeSubmitPrompt).toContainEqual(lookalikeUserHook);
    expect(config.hooks.beforeSubmitPrompt.filter(isOurs)).toHaveLength(1);
    expect(config.hooks.sessionStart.filter(isOurs)).toHaveLength(1);
    expect(config.hooks.stop).not.toContainEqual(legacyPowerShellEntry);
    expect(config.hooks.stop.filter(isOurs)).toHaveLength(1);
  });

  it('uninstall removes legacy script entries along with their scripts', async () => {
    const legacyScript = path.join(home, '.cursor', 'hooks', 'session-init.sh');
    mkdirSync(path.dirname(legacyScript), { recursive: true });
    writeFileSync(legacyScript, '#!/bin/sh\n');
    writeFileSync(hooksJsonPath, JSON.stringify({
      version: 1,
      hooks: { beforeSubmitPrompt: [legacyEntry, lookalikeUserHook] },
    }));
    const { uninstallCursorHooks } = await installer();

    expect(uninstallCursorHooks('project')).toBe(0);

    expect(read()).toEqual({ version: 1, hooks: { beforeSubmitPrompt: [lookalikeUserHook] } });
    expect(existsSync(legacyScript)).toBe(false);
  });

  for (const [label, malformed, uninstallExitCode] of [
    // Uninstall refuses (1) where a list claude-mem writes to is not a list; it has nothing to take out (0) where `hooks` holds no events at all.
    ['an event value that is not an array', { version: 1, hooks: { stop: { command: 'x' } } }, 1],
    ['a hooks value that is not an object', { version: 1, hooks: ['x'] }, 0],
  ] as const) {
    it(`install and uninstall leave hooks.json untouched when it has ${label}`, async () => {
      const original = JSON.stringify(malformed);
      writeFileSync(hooksJsonPath, original);
      const { installCursorHooks, uninstallCursorHooks } = await installer();

      expect(await installCursorHooks('project')).toBe(1);
      expect(readFileSync(hooksJsonPath, 'utf-8')).toBe(original);

      expect(uninstallCursorHooks('project')).toBe(uninstallExitCode);
      expect(readFileSync(hooksJsonPath, 'utf-8')).toBe(original);
    });
  }

  async function projectStatusLines(): Promise<string[]> {
    const { checkCursorHooksStatus } = await installer();
    const lines: string[] = [];
    const originalLog = console.log;
    console.log = (...args: unknown[]) => { lines.push(args.join(' ')); };
    try {
      expect(checkCursorHooksStatus()).toBe(0);
    } finally {
      console.log = originalLog;
    }
    const start = lines.findIndex((line) => line.startsWith('Project:'));
    const end = lines.indexOf('', start);
    return lines.slice(start, end);
  }

  it('status reports not installed when only the user\'s hooks remain after uninstall', async () => {
    writeFileSync(hooksJsonPath, JSON.stringify({ version: 1, hooks: { stop: [userHook] } }));
    const { installCursorHooks, uninstallCursorHooks } = await installer();
    expect(await installCursorHooks('project')).toBe(0);
    expect(uninstallCursorHooks('project')).toBe(0);

    expect((await projectStatusLines())[0]).toBe('Project: Not installed (hooks.json has 1 user hook)');
  });

  it('status reports unified mode even when a user hook comes first', async () => {
    const { installCursorHooks } = await installer();
    expect(await installCursorHooks('project')).toBe(0);
    const config = read();
    config.hooks.beforeSubmitPrompt.unshift(userHook);
    writeFileSync(hooksJsonPath, JSON.stringify(config));

    const status = await projectStatusLines();
    expect(status[0]).toBe('Project: Installed');
    expect(status).toContain('   Mode: Unified CLI (bun worker-service.cjs)');
    expect(status).toContain('   Other hooks: 1 (preserved)');
  });

  it('status recognises a legacy script install', async () => {
    writeFileSync(hooksJsonPath, JSON.stringify({ version: 1, hooks: { beforeSubmitPrompt: [legacyEntry] } }));

    const status = await projectStatusLines();
    expect(status[0]).toBe('Project: Installed');
    expect(status).toContain('   Mode: Legacy shell scripts (consider reinstalling for unified CLI)');
    expect(status).toContain('   Platform: Unix (bash)');
  });
});
