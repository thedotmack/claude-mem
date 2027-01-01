import { afterEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { deregisterOpenCodePluginFromConfig, registerOpenCodePluginInConfig } from '../../src/services/integrations/OpenCodeInstaller.js';
import { configureKimiMcp, uninstallKimiHooks } from '../../src/services/integrations/KimiHooksInstaller.js';

// Host configs saved by Windows editors (PowerShell 5.1 "UTF8", Notepad) start
// with a UTF-8 BOM. Like the Cursor, Windsurf and Devin installers, these must
// read them instead of failing with "Unrecognized token".
const BOM = '﻿';
const env = { OPENCODE_CONFIG_DIR: process.env.OPENCODE_CONFIG_DIR, KIMI_CODE_HOME: process.env.KIMI_CODE_HOME };
const roots: string[] = [];
afterEach(() => {
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const scratch = () => { const root = realpathSync(mkdtempSync(join(tmpdir(), 'cmem-bom-'))); roots.push(root); return root; };

const ANTIGRAVITY_MCP_ENV = { CLAUDE_MEM_PLATFORM_SOURCE: 'antigravity-cli' };

describe('Antigravity installer paths', () => {
  function fixture() {
    const home = scratch();
    const plugin = join(home, 'plugin');
    const scripts = join(plugin, 'scripts');
    const global = join(home, '.gemini', 'config');
    const native = join(global, 'plugins', 'claude-mem');
    mkdirSync(scripts, { recursive: true });
    mkdirSync(global, { recursive: true });
    writeFileSync(join(scripts, 'worker-service.cjs'), '');
    writeFileSync(join(scripts, 'mcp-server.cjs'), '');
    const installer = new URL('../../src/services/integrations/AntigravityCliHooksInstaller.ts', import.meta.url).href;
    function run(command = 'install', code = 0, failRenameTo?: string, pluginRoot = plugin) {
      const injectFailure = failRenameTo ? `
        import { mock } from 'bun:test';
        import fs from 'node:fs';
        const rename = fs.renameSync;
        let failed = false;
        mock.module('fs', () => ({ ...fs, default: fs, renameSync(src, dest) {
          if (!failed && dest === ${JSON.stringify(failRenameTo)}) {
            failed = true;
            throw new Error('injected rename failure');
          }
          return rename(src, dest);
        } }));
      ` : '';
      const script = `${injectFailure} const m = await import(${JSON.stringify(installer)}); process.exitCode = await m.handleAntigravityCliCommand('${command}', []);`;
      const child = Bun.spawnSync([process.execPath, '-e', script], {
        cwd: home,
        env: { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: join(home, '.claude'), CLAUDE_MEM_DATA_DIR: join(home, '.claude-mem'), CLAUDE_PLUGIN_ROOT: pluginRoot },
        stdout: 'pipe', stderr: 'pipe',
      });
      expect(child.exitCode, child.stderr.toString()).toBe(code);
      if (failRenameTo) expect(child.stderr.toString()).toContain('injected rename failure');
      return child.stdout.toString();
    }
    return { home, global, native, scripts, run };
  }
  const read = (dir: string, name: string) => JSON.parse(readFileSync(join(dir, name), 'utf8'));

  it('uninstalls when Gemini CLI keeps its hook switches in the shared settings', () => {
    const { home, global, run } = fixture();
    const switches = { enabled: true, disabled: ['audit'], notifications: false };
    const own = { matcher: '*', hooks: [{ name: 'claude-mem', type: 'command', command: '"/opt/bun" "/opt/plugin/scripts/worker-service.cjs" hook antigravity-cli observation' }] };
    writeFileSync(join(home, '.gemini', 'settings.json'), JSON.stringify({ hooks: { ...switches, AfterTool: [own] } }));
    writeFileSync(join(global, 'mcp_config.json'), JSON.stringify({ mcpServers: { other: { command: 'keep' } } }));
    run();
    run('uninstall');
    expect(read(join(home, '.gemini'), 'settings.json')).toEqual({ hooks: switches });
  });

  it('installs the native plugin once, migrating legacy hooks and owned MCP servers', () => {
    const { global, native, scripts, run } = fixture();
    writeFileSync(join(scripts, 'hook-service.cjs'), '');
    const lint = { Stop: [{ command: 'lint' }] };
    writeFileSync(join(global, 'hooks.json'), BOM + JSON.stringify({ lint, 'claude-mem': { PreToolUse: [{ matcher: '*', hooks: [{ command: 'bun worker-service.cjs hook antigravity-cli observation' }] }] } }));
    const server = { command: process.execPath, args: [join(scripts, 'mcp-server.cjs')] };
    writeFileSync(join(global, 'mcp_config.json'), BOM + JSON.stringify({ mcpServers: { 'claude-mem': server, other: { command: 'keep' } } }));
    run();
    const before = readFileSync(join(native, 'hooks.json'), 'utf8');
    run();
    expect(readFileSync(join(native, 'hooks.json'), 'utf8')).toBe(before);
    expect(read(native, 'plugin.json')).toMatchObject({ name: 'claude-mem', version: expect.any(String) });
    expect(read(global, 'hooks.json')).toEqual({ lint });
    expect(read(global, 'mcp_config.json')).toEqual({ mcpServers: { other: { command: 'keep' } } });
    const hook = read(native, 'hooks.json')['claude-mem'];
    expect(Object.keys(hook)).toEqual(['SessionStart', 'PreInvocation', 'PostToolUse', 'PostInvocation', 'Stop']);
    expect(hook.SessionStart).toHaveLength(1);
    expect(hook.SessionStart[0].command).toContain('hook-service.cjs hook antigravity-cli context');
    // agy passes `env` to the server, so save_memory notes are stored as Antigravity's.
    expect(read(native, 'mcp_config.json').mcpServers['claude-mem']).toEqual({ ...server, env: ANTIGRAVITY_MCP_ENV });
    for (const file of ['rules/AGENTS.md', 'skills/mem-search/SKILL.md']) {
      expect(readFileSync(join(native, file), 'utf8')).toMatch(/search.*timeline.*get_observations.*save_memory/s);
    }
    expect(run('status')).toContain('5 of 5');
    run('uninstall');
    expect(existsSync(native)).toBe(false);
    expect(read(global, 'hooks.json')).toEqual({ lint });
    expect(read(global, 'mcp_config.json').mcpServers.other.command).toBe('keep');
  });

  it('respects disabled hooks and custom servers across reinstall and uninstall, falling back to the worker on older bundles', () => {
    const { global, native, scripts, run } = fixture();
    const custom = { command: process.execPath, args: [join(scripts, 'mcp-server.cjs')], env: { MY_OPTION: 'custom' } };
    writeFileSync(join(global, 'mcp_config.json'), JSON.stringify({ mcpServers: { 'claude-mem': custom } }));
    writeFileSync(join(global, 'hooks.json'), JSON.stringify({ 'claude-mem': { enabled: false } }));
    run();
    expect(read(native, 'hooks.json')['claude-mem'].Stop[0].command).toContain('worker-service.cjs hook antigravity-cli summarize');
    expect(read(native, 'mcp_config.json').mcpServers).toEqual({});
    const extra = { mcpServers: { 'claude-mem': { command: 'custom' }, other: { command: 'keep' } } };
    writeFileSync(join(native, 'mcp_config.json'), JSON.stringify(extra));
    run();
    expect(run('status')).toContain('Disabled');
    expect(read(native, 'mcp_config.json')).toEqual(extra);
    run('uninstall');
    expect(read(native, 'mcp_config.json')).toEqual(extra);
    expect(read(global, 'mcp_config.json').mcpServers['claude-mem']).toEqual(custom);
  });

  const generated = (route: string) => ({ command: `bun worker-service.cjs hook antigravity-cli ${route}` });

  it.each(['hooks', 'mcp', 'promotion'])('rolls back a failed %s migration before publishing the plugin', failure => {
    const { global, native, scripts, run } = fixture();
    const hooks = join(global, 'hooks.json');
    const mcp = join(global, 'mcp_config.json');
    const before = BOM + JSON.stringify({ 'claude-mem': { Stop: [generated('summarize')] } });
    const server = { command: process.execPath, args: [join(scripts, 'mcp-server.cjs')] };
    const beforeMcp = BOM + JSON.stringify({ mcpServers: { 'claude-mem': server } });
    writeFileSync(hooks, before);
    writeFileSync(mcp, beforeMcp);
    run('install', 1, failure === 'hooks' ? hooks : failure === 'mcp' ? mcp : native);
    expect(existsSync(native)).toBe(false);
    expect(readFileSync(hooks, 'utf8')).toBe(before);
    expect(readFileSync(mcp, 'utf8')).toBe(beforeMcp);
    run();
    expect(run('status')).toContain('5 of 5');
  });

  it('restores the prior plugin on failed promotion and reports only active overlaps', () => {
    const { global, native, scripts, run } = fixture();
    run();
    const original = readFileSync(join(native, 'hooks.json'), 'utf8');
    const duplicate = { 'claude-mem': { Stop: [generated('summarize')], SessionStart: [{ ...generated('context'), enabled: false }] } };
    writeFileSync(join(global, 'hooks.json'), JSON.stringify(duplicate));
    expect(run('status')).toMatch(/Duplicate active.*: Stop\n/);
    writeFileSync(join(native, 'rules', 'AGENTS.md'), 'custom');
    writeFileSync(join(scripts, 'hook-service.cjs'), '');
    run('install', 1, native);
    expect(readFileSync(join(native, 'hooks.json'), 'utf8')).toBe(original);
    expect(read(global, 'hooks.json')).toEqual(duplicate);
    run();
    expect(readFileSync(join(native, 'rules', 'AGENTS.md'), 'utf8')).toBe('custom');
    expect(run('status')).not.toContain('Duplicate active');
    expect(run('status')).toContain('4 of 5');
  });

  it.each(['agy', 'antigravity-ide'])('detects and migrates executable %s aliases', alias => {
    const { global, native, run } = fixture();
    const hooks = join(global, 'hooks.json');
    const custom = { command: 'other-service hook agy summarize' };
    const standalone = { 'claude-mem': {
      Stop: [custom, { command: `bun worker-service.cjs hook ${alias} summarize` }],
      PostToolUse: [{ matcher: '*', hooks: [{ command: `bun hook-service.cjs hook ${alias} observation` }] }],
    } };
    run();
    writeFileSync(hooks, JSON.stringify(standalone));
    expect(run('status')).toContain('Duplicate active hooks in plugin and standalone config: PostToolUse, Stop');
    run();
    expect(read(global, 'hooks.json')).toEqual({ 'claude-mem': { Stop: [custom] } });
    expect(read(native, 'hooks.json')['claude-mem'].Stop).toHaveLength(1);
    expect(run('status')).not.toContain('Duplicate active');
  });

  it('reports and preserves an executable user-managed alias before enabling a duplicate', () => {
    const { global, native, run } = fixture();
    const custom = { mine: { Stop: [{ command: 'claude-mem hook agy summarize' }] } };
    const hooks = join(global, 'hooks.json');
    writeFileSync(hooks, JSON.stringify(custom));
    run('install', 1);
    expect(existsSync(native)).toBe(false);
    expect(read(global, 'hooks.json')).toEqual(custom);
    writeFileSync(hooks, '{}');
    run();
    writeFileSync(hooks, JSON.stringify(custom));
    expect(run('status')).toContain('Duplicate active hooks in plugin and standalone config: Stop');
    run('uninstall');
    expect(read(global, 'hooks.json')).toEqual(custom);
  });

  it('keeps custom handlers in both locations and respects disabled groups and handlers', () => {
    const { global, native, run } = fixture();
    const custom = { command: './my-stop' };
    const customGroup = { matcher: '*', enabled: false, hooks: [{ command: 'custom' }] };
    const user = { Stop: [custom], PostToolUse: [customGroup], OtherEvent: [custom] };
    const standalone = { ...user, Stop: [generated('summarize'), custom],
      PostToolUse: [{ ...customGroup, hooks: [...customGroup.hooks, generated('observation')] }],
      PostInvocation: [{ ...generated('observation'), enabled: false }] };
    writeFileSync(join(global, 'hooks.json'), JSON.stringify({ 'claude-mem': standalone }));
    run();
    const hooks = read(native, 'hooks.json');
    hooks['claude-mem'].Stop.push(custom);
    writeFileSync(join(native, 'hooks.json'), JSON.stringify(hooks));
    run();
    expect(read(global, 'hooks.json')).toEqual({ 'claude-mem': user });
    const named = read(native, 'hooks.json')['claude-mem'];
    expect(named.Stop).toContainEqual(custom);
    expect(named.Stop).toHaveLength(2);
    expect(named.PostToolUse[0].enabled).toBe(false);
    expect(named.PostInvocation[0].enabled).toBe(false);
    expect(run('status')).toContain('3 of 5');
    run('uninstall');
    expect(read(global, 'hooks.json')).toEqual({ 'claude-mem': user });
    expect(read(native, 'hooks.json')).toEqual({ 'claude-mem': { Stop: [custom] } });
  });

  it('adds the platform source to a native entry installed before it existed', () => {
    const { native, scripts, run } = fixture();
    run();
    const withoutSource = { command: process.execPath, args: [join(scripts, 'mcp-server.cjs')] };
    writeFileSync(join(native, 'mcp_config.json'), JSON.stringify({ mcpServers: { 'claude-mem': withoutSource } }));
    writeFileSync(join(native, '.claude-mem-mcp.json'), JSON.stringify(withoutSource));
    run();
    expect(read(native, 'mcp_config.json').mcpServers['claude-mem']).toEqual({ ...withoutSource, env: ANTIGRAVITY_MCP_ENV });
    run('uninstall');
    expect(existsSync(native)).toBe(false);
  });

  it('updates owned servers after relocation and removes them after marketplace deletion', () => {
    const { home, native, scripts, run } = fixture();
    run();
    const moved = join(home, 'moved');
    renameSync(join(scripts, '..'), moved);
    run('install', 0, undefined, moved);
    expect(read(native, 'mcp_config.json').mcpServers['claude-mem'].args).toEqual([join(moved, 'scripts', 'mcp-server.cjs')]);
    rmSync(moved, { recursive: true });
    run('uninstall');
    expect(existsSync(native)).toBe(false);
  });

  it('relinquishes ownership of edited native MCP entries even after the script disappears', () => {
    const { native, scripts, run } = fixture();
    run();
    const mcp = read(native, 'mcp_config.json');
    mcp.mcpServers['claude-mem'].args.push('--custom');
    writeFileSync(join(native, 'mcp_config.json'), JSON.stringify(mcp));
    run();
    rmSync(scripts, { recursive: true });
    run('uninstall');
    expect(read(native, 'mcp_config.json')).toEqual(mcp);
  });

  it('refuses to widen a customized matcher and leaves the standalone file intact', () => {
    const { global, native, run } = fixture();
    const before = JSON.stringify({ 'claude-mem': {
      PostToolUse: [{ matcher: 'read_file', hooks: [generated('observation')] }],
    } });
    writeFileSync(join(global, 'hooks.json'), before);
    run('install', 1);
    expect(readFileSync(join(global, 'hooks.json'), 'utf8')).toBe(before);
    expect(existsSync(native)).toBe(false);
  });

  it('migrates the exact legacy marketplace entry after a Node upgrade and cleans it on direct uninstall', () => {
    const { home, global, native, scripts, run } = fixture();
    const server = join(home, '.claude', 'plugins', 'marketplaces', 'thedotmack', 'plugin', 'scripts', 'mcp-server.cjs');
    const old = { command: join(home, 'removed', 'bin', 'node'), args: [server] };
    const writeOld = () => writeFileSync(join(global, 'mcp_config.json'), JSON.stringify({ mcpServers: { 'claude-mem': old, other: old } }));
    writeOld();
    run();
    expect(read(global, 'mcp_config.json')).toEqual({ mcpServers: { other: old } });
    expect(read(native, 'mcp_config.json').mcpServers['claude-mem']).toEqual({ command: process.execPath, args: [join(scripts, 'mcp-server.cjs')], env: ANTIGRAVITY_MCP_ENV });
    writeOld();
    run('uninstall');
    expect(read(global, 'mcp_config.json')).toEqual({ mcpServers: { other: old } });
  });

  it('preserves customized legacy MCP entries with a missing Node runtime and reports the conflict', () => {
    const { home, global, native, run } = fixture();
    const server = join(home, '.claude', 'plugins', 'marketplaces', 'thedotmack', 'plugin', 'scripts', 'mcp-server.cjs');
    const command = join(home, 'removed', 'bin', 'node');
    for (const entry of [{ command, args: [server], env: { keep: 'yes' } }, { command, args: [server, '--custom'] },
      { command, args: [join(home, 'custom', 'mcp-server.cjs')] }]) {
      writeFileSync(join(global, 'mcp_config.json'), JSON.stringify({ mcpServers: { 'claude-mem': entry } }));
      run('install', 1);
      expect(existsSync(native)).toBe(false);
      run('uninstall');
      expect(read(global, 'mcp_config.json').mcpServers['claude-mem']).toEqual(entry);
    }
  });

  it('recognizes an exact legacy marketplace server after removal and leaves other servers intact', () => {
    const { home, global, run } = fixture();
    const server = join(home, '.claude', 'plugins', 'marketplaces', 'thedotmack', 'plugin', 'scripts', 'mcp-server.cjs');
    const entry = { command: process.execPath, args: [server] };
    writeFileSync(join(global, 'mcp_config.json'), JSON.stringify({ mcpServers: { 'claude-mem': entry, other: entry } }));
    run('uninstall');
    expect(read(global, 'mcp_config.json')).toEqual({ mcpServers: { other: entry } });
  });

  it('refuses malformed configs or a user-owned native plugin before changing standalone hooks', () => {
    const { global, native, run } = fixture();
    const before = JSON.stringify({ 'claude-mem': { enabled: false } });
    writeFileSync(join(global, 'hooks.json'), before);
    writeFileSync(join(global, 'mcp_config.json'), '{');
    run('install', 1);
    expect(existsSync(native)).toBe(false);
    writeFileSync(join(global, 'mcp_config.json'), '');
    mkdirSync(native, { recursive: true });
    writeFileSync(join(native, 'plugin.json'), '{"name":"custom"}');
    run('install', 1);
    expect(read(native, 'plugin.json')).toEqual({ name: 'custom' });
    expect(readFileSync(join(global, 'hooks.json'), 'utf8')).toBe(before);
  });

  it.each(['antigravity', 'antigravity-cli', 'antigravity-ide'])('detects .gemini/%s without agy on PATH', dir => {
    const { home } = fixture();
    mkdirSync(join(home, '.gemini', dir));
    const detection = new URL('../../src/npx-cli/commands/ide-detection.ts', import.meta.url).href;
    const child = Bun.spawnSync([process.execPath, '-e', `const m = await import(${JSON.stringify(detection)}); process.exitCode = m.detectInstalledIDEs().find(x => x.id === 'antigravity')?.detected ? 0 : 1;`], {
      cwd: home, env: { ...process.env, HOME: home, USERPROFILE: home, PATH: home },
    });
    expect(child.exitCode, child.stderr.toString()).toBe(0);
  });
});

describe('installers read BOM-prefixed host configs', () => {
  it('OpenCode: registers and deregisters in a BOM-prefixed opencode.json, keeping other servers', () => {
    const dir = scratch();
    process.env.OPENCODE_CONFIG_DIR = dir;
    writeFileSync(join(dir, 'opencode.json'), BOM + JSON.stringify({ mcp: { context7: { enabled: true } } }));
    expect(registerOpenCodePluginInConfig()).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, 'opencode.json'), 'utf-8')).mcp.context7).toEqual({ enabled: true });

    writeFileSync(join(dir, 'opencode.json'), BOM + readFileSync(join(dir, 'opencode.json'), 'utf-8'));
    expect(deregisterOpenCodePluginFromConfig()).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, 'opencode.json'), 'utf-8')).mcp).toEqual({ context7: { enabled: true } });
  });

  it('Kimi: configures and removes mcp-search in a BOM-prefixed mcp.json', () => {
    const home = scratch();
    process.env.KIMI_CODE_HOME = home;
    writeFileSync(join(home, 'mcp.json'), BOM + JSON.stringify({ mcpServers: { context7: { url: 'https://mcp.context7.com/mcp' } } }));
    expect(configureKimiMcp()).toBe(0);
    expect(JSON.parse(readFileSync(join(home, 'mcp.json'), 'utf-8')).mcpServers['mcp-search']).toBeDefined();

    writeFileSync(join(home, 'mcp.json'), BOM + readFileSync(join(home, 'mcp.json'), 'utf-8'));
    expect(uninstallKimiHooks()).toBe(0);
    const mcp = JSON.parse(readFileSync(join(home, 'mcp.json'), 'utf-8'));
    expect(mcp.mcpServers['mcp-search']).toBeUndefined();
    expect(mcp.mcpServers.context7).toBeDefined();
  });

  it('Antigravity: cleans claude-mem out of BOM-prefixed shared Gemini settings.json and hooks.json', () => {
    // GEMINI_* paths are fixed at import from homedir(), so this runs with an owned HOME.
    const home = scratch();
    mkdirSync(join(home, '.gemini', 'config'), { recursive: true });
    const ours = { name: 'claude-mem', type: 'command', command: 'bun worker-service.cjs hook antigravity-cli context' };
    const gemini = { name: 'claude-mem', type: 'command', command: 'bun worker-service.cjs hook gemini context' };
    writeFileSync(join(home, '.gemini', 'settings.json'), BOM + JSON.stringify({ theme: 'dark', hooks: { SessionStart: [{ hooks: [ours, gemini] }] } }));
    writeFileSync(join(home, '.gemini', 'config', 'hooks.json'), BOM + JSON.stringify({ 'other-tool': { event: 'x' } }));
    const installer = new URL('../../src/services/integrations/AntigravityCliHooksInstaller.ts', import.meta.url).href;
    const run = Bun.spawnSync([process.execPath, '-e', `const m = await import(${JSON.stringify(installer)}); process.exitCode = m.uninstallAntigravityCliHooks();`], {
      env: { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_MEM_DATA_DIR: join(home, '.claude-mem') }, stdout: 'pipe', stderr: 'pipe',
    });
    const output = new TextDecoder().decode(run.stdout) + new TextDecoder().decode(run.stderr);
    expect(output).not.toContain('Corrupt JSON');
    expect(run.exitCode).toBe(0);
    const settings = JSON.parse(readFileSync(join(home, '.gemini', 'settings.json'), 'utf-8'));
    expect(settings.theme).toBe('dark');
    expect(settings.hooks?.SessionStart).toEqual([{ hooks: [gemini] }]);
    expect(readFileSync(join(home, '.gemini', 'config', 'hooks.json'), 'utf-8')).toBe(BOM + JSON.stringify({ 'other-tool': { event: 'x' } }));
  }, 30_000);
});
