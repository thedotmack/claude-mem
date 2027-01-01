import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import {
  addOpenCodeMcpReference,
  addOpenCodeMcpReferenceWithStatus,
  addOpenCodePluginReference,
  classifyOpenCodeMcpEntry,
  deregisterOpenCodePluginFromConfig,
  detectOpenCodeVersion,
  getInstalledPluginPath,
  getOpenCodeAgentsMdPath,
  getOpenCodeConfigPath,
  installOpenCodeIntegration,
  installOpenCodePlugin,
  OPENCODE_OLD_CONTEXT_BLOCK_LEFT,
  parseOpenCodeVersion,
  OPENCODE_MCP_REGISTRATION_INCOMPLETE,
  registerOpenCodePluginInConfig,
  removeOpenCodeMcpReference,
  removeOpenCodePluginReference,
} from '../../src/services/integrations/OpenCodeInstaller.js';
import { getMcpServerAbsolutePath } from '../../src/services/integrations/install-paths.js';
import { logger } from '../../src/utils/logger.js';

describe('OpenCode installer config registration', () => {
  let tempDir: string;
  let previousConfigDir: string | undefined;

  beforeEach(() => {
    tempDir = join(tmpdir(), `opencode-installer-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(tempDir, { recursive: true });
    previousConfigDir = process.env.OPENCODE_CONFIG_DIR;
    process.env.OPENCODE_CONFIG_DIR = tempDir;
  });

  afterEach(() => {
    if (previousConfigDir === undefined) {
      delete process.env.OPENCODE_CONFIG_DIR;
    } else {
      process.env.OPENCODE_CONFIG_DIR = previousConfigDir;
    }
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('adds claude-mem to an existing plugin array', () => {
    const config = addOpenCodePluginReference({
      plugin: ['context-mode'],
      mcp: { context7: { enabled: true } },
    });

    expect(config.plugin).toEqual(['context-mode', './plugins/claude-mem.js']);
    expect(config.mcp).toEqual({ context7: { enabled: true } });
  });

  it('does not duplicate an existing claude-mem plugin reference', () => {
    const config = addOpenCodePluginReference({
      plugin: ['context-mode', './plugins/claude-mem.js'],
    });

    expect(config.plugin).toEqual(['context-mode', './plugins/claude-mem.js']);
  });

  it('preserves an existing single-string plugin entry', () => {
    const config = addOpenCodePluginReference({
      plugin: 'context-mode',
    });

    expect(config.plugin).toEqual(['context-mode', './plugins/claude-mem.js']);
  });

  it('removes only claude-mem from plugin entries', () => {
    const config = removeOpenCodePluginReference({
      plugin: ['context-mode', './plugins/claude-mem.js'],
      provider: { openai: { models: {} } },
    });

    expect(config.plugin).toEqual(['context-mode']);
    expect(config.provider).toEqual({ openai: { models: {} } });
  });

  it('creates opencode.json when missing', () => {
    const result = registerOpenCodePluginInConfig();

    expect(result).toBe(0);
    expect(existsSync(getOpenCodeConfigPath())).toBe(true);

    const config = JSON.parse(readFileSync(getOpenCodeConfigPath(), 'utf-8'));
    expect(config.$schema).toBe('https://opencode.ai/config.json');
    expect(config.plugin).toEqual(['./plugins/claude-mem.js']);
    expect(config.mcp?.['claude-mem']).toMatchObject({ type: 'local' });
    const mcpCommand = config.mcp['claude-mem'].command as string[];
    expect(mcpCommand[0]).toBe(process.execPath);
    expect(mcpCommand[1]).toBe(getMcpServerAbsolutePath());
  });

  it('preserves existing config fields when registering the plugin', () => {
    writeFileSync(getOpenCodeConfigPath(), JSON.stringify({
      $schema: 'https://opencode.ai/config.json',
      plugin: ['context-mode'],
      provider: { openai: { models: {} } },
    }), 'utf-8');

    const result = registerOpenCodePluginInConfig();

    expect(result).toBe(0);
    const config = JSON.parse(readFileSync(getOpenCodeConfigPath(), 'utf-8'));
    expect(config.plugin).toEqual(['context-mode', './plugins/claude-mem.js']);
    expect(config.provider).toEqual({ openai: { models: {} } });
    expect(config.mcp?.['claude-mem']).toMatchObject({ type: 'local' });
  });

  it('removes the plugin reference from opencode.json during deregistration', () => {
    writeFileSync(getOpenCodeConfigPath(), JSON.stringify({
      $schema: 'https://opencode.ai/config.json',
      plugin: ['context-mode', './plugins/claude-mem.js'],
      mcp: { 'claude-mem': { type: 'local', command: [process.execPath, getMcpServerAbsolutePath()!] } },
    }), 'utf-8');

    const result = deregisterOpenCodePluginFromConfig();

    expect(result).toBe(0);
    const config = JSON.parse(readFileSync(getOpenCodeConfigPath(), 'utf-8'));
    expect(config.plugin).toEqual(['context-mode']);
    expect('mcp' in config).toBe(false);
  });

  it('adds the claude-mem MCP entry while preserving other MCP servers', () => {
    const config = addOpenCodeMcpReference({
      $schema: 'https://opencode.ai/config.json',
      plugin: ['./plugins/claude-mem.js'],
      mcp: { context7: { enabled: true } },
    });

    expect(config.mcp).toMatchObject({ context7: { enabled: true } });
    expect(config.mcp?.['claude-mem']).toEqual({
      type: 'local',
      command: [process.execPath, getMcpServerAbsolutePath()],
    });
  });

  it('is idempotent for an already-registered claude-mem MCP entry', () => {
    const config: { $schema: string; plugin: string[]; mcp: Record<string, unknown> } = {
      $schema: 'https://opencode.ai/config.json',
      plugin: ['./plugins/claude-mem.js'],
      mcp: {
        'claude-mem': { type: 'local', command: [process.execPath, getMcpServerAbsolutePath()!] },
        context7: { enabled: true },
      },
    };

    expect(addOpenCodeMcpReference(config)).toBe(config);
  });

  it('removes only the claude-mem MCP entry, preserving other servers', () => {
    const config = removeOpenCodeMcpReference({
      plugin: ['./plugins/claude-mem.js'],
      mcp: {
        'claude-mem': { type: 'local', command: [process.execPath, getMcpServerAbsolutePath()!] },
        context7: { enabled: true },
      },
    });

    expect(config.mcp).toEqual({ context7: { enabled: true } });
  });

  it('drops the mcp block when it becomes empty', () => {
    const config = removeOpenCodeMcpReference({
      plugin: ['./plugins/claude-mem.js'],
      mcp: { 'claude-mem': { type: 'local', command: [process.execPath, getMcpServerAbsolutePath()!] } },
    });

    expect('mcp' in config).toBe(false);
  });

  const pluginEntry = { type: 'local', command: [process.execPath, getMcpServerAbsolutePath()!] };
  const customEntry = { type: 'local', command: ['node', '/custom/my-mcp-server.js'] };
  const keepEntry = { enabled: true };

  it('api 2 writes mcp.servers and removes the V1 form pointing at the plugin script', () => {
    const config = { mcp: { 'claude-mem': pluginEntry, other: keepEntry } };
    const next = addOpenCodeMcpReference(config, 2) as typeof config & { mcp: Record<string, any> };

    expect(next.mcp.servers['claude-mem']).toEqual(pluginEntry);
    expect(next.mcp['claude-mem']).toBeUndefined();
    expect(next.mcp.other).toBe(keepEntry);
  });

  it('api 1 writes mcp and removes the V2 form pointing at the plugin script', () => {
    const config = { mcp: { servers: { 'claude-mem': pluginEntry, other: keepEntry } } };
    const next = addOpenCodeMcpReference(config, 1) as typeof config & { mcp: Record<string, any> };

    expect(next.mcp['claude-mem']).toEqual(pluginEntry);
    expect(next.mcp.servers).toEqual({ other: keepEntry });
  });

  // OpenCode 1 disables with `enabled: false`; OpenCode 2 with `disabled: true`.
  it('api 2 migration carries extra settings from the V1 entry and keeps a disabled server disabled', () => {
    const disabled = { ...pluginEntry, enabled: false, env: { A: '1' } };
    const next = addOpenCodeMcpReference({ mcp: { 'claude-mem': disabled } }, 2) as
      { mcp: Record<string, any> };

    const entry = next.mcp.servers['claude-mem'];
    expect(entry.type).toBe('local');
    expect(entry.command).toEqual(pluginEntry.command);
    expect(entry.disabled).toBe(true);
    expect('enabled' in entry).toBe(false);
    expect(entry.env).toEqual({ A: '1' });
    expect(next.mcp['claude-mem']).toBeUndefined();
  });

  it('api 1 migration carries extra settings from the V2 entry and keeps a disabled server disabled', () => {
    const disabled = { ...pluginEntry, disabled: true, env: { A: '1' } };
    const next = addOpenCodeMcpReference({ mcp: { servers: { 'claude-mem': disabled } } }, 1) as
      { mcp: Record<string, any> };

    const entry = next.mcp['claude-mem'];
    expect(entry.type).toBe('local');
    expect(entry.command).toEqual(pluginEntry.command);
    expect(entry.enabled).toBe(false);
    expect('disabled' in entry).toBe(false);
    expect(entry.env).toEqual({ A: '1' });
    expect(next.mcp.servers).toBeUndefined();
  });

  it('a version switch drops the other form\'s enable flag when the server was on', () => {
    const toV2 = addOpenCodeMcpReference({ mcp: { 'claude-mem': { ...pluginEntry, enabled: true } } }, 2) as
      { mcp: Record<string, any> };
    expect(toV2.mcp.servers['claude-mem']).toEqual(pluginEntry);
    const toV1 = addOpenCodeMcpReference({ mcp: { servers: { 'claude-mem': { ...pluginEntry, disabled: false } } } }, 1) as
      { mcp: Record<string, any> };
    expect(toV1.mcp['claude-mem']).toEqual(pluginEntry);
  });

  it('a stale-root plugin entry is refreshed with its extra fields preserved', () => {
    const stale = { type: 'local', command: ['node', '/old/root/plugins/mcp-server.cjs'], enabled: false, env: { A: '1' } };
    const { config: next, mcpServerResolved } = addOpenCodeMcpReferenceWithStatus(
      { mcp: { servers: { 'claude-mem': stale } } }, 2);

    expect(mcpServerResolved).toBe(true);
    const entry = (next.mcp as Record<string, any>).servers['claude-mem'];
    expect(entry.command).toEqual([process.execPath, getMcpServerAbsolutePath()]);
    expect(entry.enabled).toBe(false);
    expect(entry.env).toEqual({ A: '1' });
  });

  it('a divergent canonical entry is preserved untouched and reports unresolved', () => {
    const config = { mcp: { servers: { 'claude-mem': customEntry } } };
    const { config: next, mcpServerResolved, preservedDivergent } =
      addOpenCodeMcpReferenceWithStatus(config, 2);

    expect(next).toBe(config);
    expect(mcpServerResolved).toBe(false);
    expect(preservedDivergent).toEqual(['v2']);
  });

  it('a divergent canonical entry still lets the other ours form be removed', () => {
    const { config: next, mcpServerResolved, preservedDivergent } = addOpenCodeMcpReferenceWithStatus({
      mcp: { 'claude-mem': pluginEntry, servers: { 'claude-mem': customEntry } },
    }, 2);

    expect(mcpServerResolved).toBe(false);
    expect(preservedDivergent).toEqual(['v2']);
    const mcp = next.mcp as Record<string, any>;
    expect(mcp['claude-mem']).toBeUndefined();
    expect(mcp.servers['claude-mem']).toBe(customEntry);
  });

  it('a divergent other-form entry is preserved while the canonical form is written', () => {
    const next = addOpenCodeMcpReference({ mcp: { 'claude-mem': customEntry } }, 2) as
      { mcp: Record<string, any> };

    expect(next.mcp.servers['claude-mem']).toEqual(pluginEntry);
    expect(next.mcp['claude-mem']).toBe(customEntry);
  });

  it('classifies relative commands against the config directory', () => {
    const configDir = join(tempDir, 'cfg');
    const scriptPath = getMcpServerAbsolutePath()!;

    expect(classifyOpenCodeMcpEntry(
      { type: 'local', command: ['node', 'plugins/mcp-server.cjs'] }, scriptPath, configDir)).toBe('ours');
    expect(classifyOpenCodeMcpEntry(
      { type: 'local', command: ['node', './other.js'] }, scriptPath, configDir)).toBe('divergent');
    expect(classifyOpenCodeMcpEntry(pluginEntry, scriptPath, configDir)).toBe('current');
    expect(classifyOpenCodeMcpEntry(pluginEntry, null, configDir)).toBe('ours');
    expect(classifyOpenCodeMcpEntry({ enabled: true }, scriptPath, configDir)).toBe('ours');
    expect(classifyOpenCodeMcpEntry({ type: 'remote', url: 'https://x' }, scriptPath, configDir)).toBe('divergent');
    expect(classifyOpenCodeMcpEntry({ type: 'local', command: 'node x' }, scriptPath, configDir)).toBe('divergent');
    expect(classifyOpenCodeMcpEntry('a-string', scriptPath, configDir)).toBe('divergent');
    expect(classifyOpenCodeMcpEntry(null, scriptPath, configDir)).toBe('divergent');
  });

  it('second application is a no-op, deep equal then by reference', () => {
    const base = { mcp: { 'claude-mem': pluginEntry, other: keepEntry } };
    const once = addOpenCodeMcpReference(base, 2);

    expect(addOpenCodeMcpReference(once, 2)).toEqual(once);
    expect(addOpenCodeMcpReference(once, 2)).toBe(once);
  });

  it('removeOpenCodeMcpReference removes both ours forms, drops empty containers, preserves divergent/remote/string', () => {
    const next = removeOpenCodeMcpReference({
      mcp: {
        'claude-mem': pluginEntry,
        servers: { 'claude-mem': { type: 'remote', url: 'https://x' }, other: keepEntry },
      },
    });
    expect(next.mcp).toEqual({ servers: { 'claude-mem': { type: 'remote', url: 'https://x' }, other: keepEntry } });

    const bothOurs = removeOpenCodeMcpReference({
      mcp: { 'claude-mem': pluginEntry, servers: { 'claude-mem': pluginEntry } },
    });
    expect('mcp' in bothOurs).toBe(false);

    const stringEntry = { mcp: { 'claude-mem': 'a-string-entry' } };
    expect(removeOpenCodeMcpReference(stringEntry)).toBe(stringEntry);
  });

  it('a null script path leaves add untouched and still removes basename-ours entries', () => {
    const config = { mcp: { servers: { 'claude-mem': customEntry } } };
    const added = addOpenCodeMcpReferenceWithStatus(config, 2, { scriptPath: null });
    expect(added.config).toBe(config);
    expect(added.mcpServerResolved).toBe(false);
    expect(added.preservedDivergent).toEqual([]);

    const removed = removeOpenCodeMcpReference({
      mcp: {
        'claude-mem': { type: 'local', command: ['node', '/old/mcp-server.cjs'] },
        servers: { 'claude-mem': customEntry, other: keepEntry },
      },
    }, { scriptPath: null });
    expect(removed.mcp).toEqual({ servers: { 'claude-mem': customEntry, other: keepEntry } });
  });

  it('malformed shapes never throw and never corrupt', () => {
    for (const bad of [
      { mcp: [] }, { mcp: 'x' }, { mcp: { servers: 'x' } },
      { mcp: { 'claude-mem': 'str' } }, { mcp: { 'claude-mem': null } },
    ]) {
      expect(() => addOpenCodeMcpReference(bad as any, 2)).not.toThrow();
      expect(() => removeOpenCodeMcpReference(bad as any)).not.toThrow();
      expect(removeOpenCodeMcpReference(bad as any)).toEqual(bad);
    }
  });
});

describe('OpenCode installer config directory', () => {
  const saved = { dir: process.env.OPENCODE_CONFIG_DIR, xdg: process.env.XDG_CONFIG_HOME };
  let root: string;

  beforeEach(() => {
    root = join(tmpdir(), `opencode-xdg-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    delete process.env.OPENCODE_CONFIG_DIR;
    process.env.XDG_CONFIG_HOME = join(root, 'xdg');
  });

  afterEach(() => {
    if (saved.dir === undefined) delete process.env.OPENCODE_CONFIG_DIR;
    else process.env.OPENCODE_CONFIG_DIR = saved.dir;
    if (saved.xdg === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = saved.xdg;
    rmSync(root, { recursive: true, force: true });
  });

  it('uses XDG_CONFIG_HOME, where OpenCode itself looks', () => {
    expect(getOpenCodeConfigPath()).toBe(join(root, 'xdg', 'opencode', 'opencode.json'));
    expect(getInstalledPluginPath()).toBe(join(root, 'xdg', 'opencode', 'plugins', 'claude-mem.js'));
  });

  it('still prefers OPENCODE_CONFIG_DIR', () => {
    process.env.OPENCODE_CONFIG_DIR = join(root, 'own');
    expect(getOpenCodeConfigPath()).toBe(join(root, 'own', 'opencode.json'));
  });
});

describe('OpenCode installer MCP definition warnings', () => {
  let tempDir: string;
  let previousConfigDir: string | undefined;
  let previousExplicitConfig: string | undefined;
  let warnSpy: ReturnType<typeof spyOn>;
  const pluginEntry = { type: 'local', command: [process.execPath, getMcpServerAbsolutePath()!] };
  const customEntry = { type: 'local', command: ['node', '/custom/my-mcp-server.js'] };

  const jsonPath = () => getOpenCodeConfigPath();
  const jsoncPath = () => join(tempDir, 'opencode.jsonc');
  const warned = () => warnSpy.mock.calls.map(c => String(c[0])).join('\n');
  const writeJson = (value: unknown) => writeFileSync(jsonPath(), JSON.stringify(value), 'utf-8');
  const readJson = () => JSON.parse(readFileSync(jsonPath(), 'utf-8'));

  beforeEach(() => {
    tempDir = join(tmpdir(), `opencode-installer-warnings-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(tempDir, { recursive: true });
    previousConfigDir = process.env.OPENCODE_CONFIG_DIR;
    previousExplicitConfig = process.env.OPENCODE_CONFIG;
    process.env.OPENCODE_CONFIG_DIR = tempDir;
    delete process.env.OPENCODE_CONFIG;
    warnSpy = spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    warnSpy.mockRestore();
    if (previousConfigDir === undefined) delete process.env.OPENCODE_CONFIG_DIR;
    else process.env.OPENCODE_CONFIG_DIR = previousConfigDir;
    if (previousExplicitConfig === undefined) delete process.env.OPENCODE_CONFIG;
    else process.env.OPENCODE_CONFIG = previousExplicitConfig;
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('register api 2 with a V2 definition in opencode.jsonc warns and leaves jsonc byte-identical', () => {
    writeFileSync(jsoncPath(), `{
      // hand-written definition the installer must never rewrite
      "mcp": { "servers": { "claude-mem": ${JSON.stringify(pluginEntry)} } },
    }`, 'utf-8');
    const jsoncBefore = readFileSync(jsoncPath(), 'utf-8');

    expect(registerOpenCodePluginInConfig(2)).toBe(0);
    expect(readFileSync(jsoncPath(), 'utf-8')).toBe(jsoncBefore);
    expect(warned()).toContain('mcp.servers.claude-mem');
    expect(warned()).toContain(jsoncPath());
    expect(readJson().mcp.servers['claude-mem']).toEqual(pluginEntry);
  });

  it('register api 2 removes the duplicate V1 form from opencode.json', () => {
    writeJson({ mcp: { 'claude-mem': pluginEntry, other: { enabled: true } } });

    expect(registerOpenCodePluginInConfig(2)).toBe(0);
    const written = readJson();
    expect(written.mcp.servers['claude-mem']).toBeDefined();
    expect(written.mcp['claude-mem']).toBeUndefined();
    expect(written.mcp.other).toEqual({ enabled: true });
  });

  it('register with a divergent canonical entry returns partial (2) and warns with the key', () => {
    writeJson({ mcp: { servers: { 'claude-mem': customEntry } } });

    expect(registerOpenCodePluginInConfig(2)).toBe(OPENCODE_MCP_REGISTRATION_INCOMPLETE);
    expect(warned()).toContain('mcp.servers.claude-mem');
    expect(warned()).not.toContain('MCP server script not found');
    expect(readJson().mcp.servers['claude-mem']).toEqual(customEntry);
  });

  it('register api 2 warns about a divergent V1 entry preserved in the same file', () => {
    writeJson({ mcp: { 'claude-mem': customEntry } });

    expect(registerOpenCodePluginInConfig(2)).toBe(0);
    const written = readJson();
    expect(written.mcp.servers['claude-mem']).toBeDefined();
    expect(written.mcp['claude-mem']).toEqual(customEntry);
    expect(warned()).toContain('mcp.claude-mem');
  });

  it('invalid opencode.json still returns 1 at register, without detection warnings', () => {
    writeFileSync(jsonPath(), '{broken json', 'utf-8');
    writeFileSync(jsoncPath(), JSON.stringify({ mcp: { servers: { 'claude-mem': pluginEntry } } }), 'utf-8');

    expect(registerOpenCodePluginInConfig(2)).toBe(1);
    expect(warned()).not.toContain('Duplicate MCP server definition');
  });

  it('deregister warns about a jsonc-only definition even when opencode.json is absent', () => {
    writeFileSync(jsoncPath(), JSON.stringify({ mcp: { servers: { 'claude-mem': pluginEntry } } }), 'utf-8');

    expect(deregisterOpenCodePluginFromConfig()).toBe(0);
    expect(warned()).toContain('mcp.servers.claude-mem');
    expect(warned()).toContain(jsoncPath());
    // The definition stays active after uninstall: the warning must say so,
    // not call the sole remaining definition a duplicate to remove.
    expect(warned()).toContain('remains after uninstall');
    expect(warned()).not.toContain('Duplicate MCP server definition');
    expect(existsSync(jsonPath())).toBe(false);
  });

  it('deregister warns that a divergent definition outside opencode.json remains after uninstall', () => {
    const seed = JSON.stringify({ mcp: { servers: { 'claude-mem': customEntry } } });
    writeFileSync(jsoncPath(), seed, 'utf-8');

    expect(deregisterOpenCodePluginFromConfig()).toBe(0);
    expect(warned()).toContain('preserved (divergent command)');
    expect(warned()).toContain('remains active after uninstall');
    expect(warned()).toContain(jsoncPath());
    expect(readFileSync(jsoncPath(), 'utf-8')).toBe(seed);
  });

  it('deregister removes both ours forms from opencode.json, preserves divergent, warns same-file', () => {
    writeJson({
      plugin: ['./plugins/claude-mem.js'],
      mcp: {
        'claude-mem': pluginEntry,
        other: { enabled: true },
        servers: { 'claude-mem': customEntry },
      },
    });

    expect(deregisterOpenCodePluginFromConfig()).toBe(0);
    const written = readJson();
    expect(written.mcp['claude-mem']).toBeUndefined();
    expect(written.mcp.servers['claude-mem']).toEqual(customEntry);
    expect(written.mcp.other).toEqual({ enabled: true });
    expect(warned()).toContain('mcp.servers.claude-mem');
  });

  it('leaves a config without claude-mem exactly as it was on deregister', () => {
    const configPath = getOpenCodeConfigPath();
    const content = '{\n    "plugin": "context-mode",\n    "mcp": { "other": { "type": "local" } }\n}';
    writeFileSync(configPath, content);

    expect(deregisterOpenCodePluginFromConfig()).toBe(0);
    expect(readFileSync(configPath, 'utf-8')).toBe(content);
  });

  it('deregister still warns about outside definitions when opencode.json is invalid', () => {
    writeFileSync(jsonPath(), '{broken json', 'utf-8');
    writeFileSync(jsoncPath(), JSON.stringify({ mcp: { servers: { 'claude-mem': pluginEntry } } }), 'utf-8');

    expect(deregisterOpenCodePluginFromConfig()).toBe(1);
    expect(warned()).toContain(jsoncPath());
  });
});

// R5-9: OpenCode loads ~/.config/opencode/AGENTS.md for every project, so a
// memory block there is one stale block in all of them (it was read from the
// `opencode` key, which nothing has written since #3803). The plugin injects
// each project's own context into the system prompt instead.
describe('OpenCode installer leaves the global AGENTS.md to the user', () => {
  let tempDir: string;
  let previousConfigDir: string | undefined;
  let previousClaudeConfigDir: string | undefined;
  let previousPath: string | undefined;
  let previousFetch: typeof globalThis.fetch;
  let previousInfo: typeof logger.info;
  let requestedUrls: string[];

  beforeEach(() => {
    tempDir = join(tmpdir(), `opencode-context-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    const marketplacePluginPath = join(tempDir, 'plugins', 'marketplaces', 'thedotmack', 'dist', 'opencode-plugin', 'index.js');
    mkdirSync(join(marketplacePluginPath, '..'), { recursive: true });
    writeFileSync(marketplacePluginPath, 'export default {}\n', 'utf-8');

    previousConfigDir = process.env.OPENCODE_CONFIG_DIR;
    previousClaudeConfigDir = process.env.CLAUDE_CONFIG_DIR;
    previousPath = process.env.PATH;
    previousFetch = globalThis.fetch;
    previousInfo = logger.info;
    process.env.OPENCODE_CONFIG_DIR = tempDir;
    process.env.CLAUDE_CONFIG_DIR = tempDir;
    const emptyBin = join(tempDir, 'empty-bin');
    mkdirSync(emptyBin);
    process.env.PATH = emptyBin;
    logger.info = () => {};
    requestedUrls = [];
    globalThis.fetch = (async (input: string | URL | Request) => {
      requestedUrls.push(String(input));
      return new Response('# memory from the opencode key', { status: 200 });
    }) as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = previousFetch;
    logger.info = previousInfo;
    if (previousConfigDir === undefined) delete process.env.OPENCODE_CONFIG_DIR;
    else process.env.OPENCODE_CONFIG_DIR = previousConfigDir;
    if (previousClaudeConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = previousClaudeConfigDir;
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('writes no memory into the global AGENTS.md and never calls the worker', async () => {
    expect(await installOpenCodeIntegration()).toBe(0);

    expect(existsSync(getOpenCodeAgentsMdPath())).toBe(false);
    expect(requestedUrls).toEqual([]);
  });

  it('reports an old block it could not remove instead of a clean success', async () => {
    // A path that cannot be read as a file stands in for an unreadable AGENTS.md.
    mkdirSync(getOpenCodeAgentsMdPath());

    expect(await installOpenCodeIntegration()).toBe(OPENCODE_OLD_CONTEXT_BLOCK_LEFT);
  });

  it('strips only the old block when the user text mentions a closing tag before it', async () => {
    writeFileSync(
      getOpenCodeAgentsMdPath(),
      '# My rules\n\nNever edit the </claude-mem-context> tag by hand.\n\n<claude-mem-context>\nstale memory\n</claude-mem-context>\n',
      'utf-8',
    );

    expect(await installOpenCodeIntegration()).toBe(0);

    expect(readFileSync(getOpenCodeAgentsMdPath(), 'utf-8'))
      .toBe('# My rules\n\nNever edit the </claude-mem-context> tag by hand.\n');
  });

  it('removes the file when the old block was all it held', async () => {
    writeFileSync(
      getOpenCodeAgentsMdPath(),
      '# Claude-Mem Memory Context\n\n<claude-mem-context>\n*No context yet. Complete your first session and context will appear here.*\n</claude-mem-context>\n',
      'utf-8',
    );

    expect(await installOpenCodeIntegration()).toBe(0);

    expect(existsSync(getOpenCodeAgentsMdPath())).toBe(false);
  });
});

// OpenCode 2 loads plugins/claude-mem.js from its plugin directory itself and
// drops a configured plugin path that is a file, warning "configured plugin
// path must be a directory" on every start (#4578). OpenCode 1 keeps the
// `plugin` entry every install has written.
describe('OpenCode installer per OpenCode version', () => {
  let tempDir: string;
  let previous: Record<string, string | undefined>;

  beforeEach(() => {
    tempDir = join(tmpdir(), `opencode-version-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    const bundle = join(tempDir, 'claude', 'plugins', 'marketplaces', 'thedotmack', 'dist', 'opencode-plugin', 'index.js');
    mkdirSync(join(bundle, '..'), { recursive: true });
    writeFileSync(bundle, 'export default { id: "claude-mem" };\n', 'utf-8');
    mkdirSync(join(tempDir, 'opencode'), { recursive: true });
    previous = {
      OPENCODE_CONFIG_DIR: process.env.OPENCODE_CONFIG_DIR,
      CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
      PATH: process.env.PATH,
    };
    process.env.OPENCODE_CONFIG_DIR = join(tempDir, 'opencode');
    process.env.CLAUDE_CONFIG_DIR = join(tempDir, 'claude');
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(tempDir, { recursive: true, force: true });
  });

  const readConfig = () => JSON.parse(readFileSync(getOpenCodeConfigPath(), 'utf-8'));

  it('reads the version lines OpenCode prints', () => {
    expect(parseOpenCodeVersion('1.18.35\n')).toEqual([1, 18, 35]);
    expect(parseOpenCodeVersion('2.0.22\n')).toEqual([2, 0, 22]);
    // 2.0.23 prefixes the version (seen on a live host in #4519).
    expect(parseOpenCodeVersion('opencode v2.0.23\n')).toEqual([2, 0, 23]);
    expect(parseOpenCodeVersion('An update is available\nopencode2 2.0.25\n')).toEqual([2, 0, 25]);
    expect(parseOpenCodeVersion('command not found')).toBeNull();
  });

  it('installs for OpenCode 2 without a plugin entry and removes the one an earlier install wrote', () => {
    writeFileSync(getOpenCodeConfigPath(), JSON.stringify({
      $schema: 'https://opencode.ai/config.json',
      plugin: ['context-mode', './plugins/claude-mem.js'],
      plugins: ['./plugins/claude-mem.js', 'another-v2-plugin'],
    }), 'utf-8');

    expect(installOpenCodePlugin([2, 0, 23])).not.toBe(1);

    expect(readFileSync(getInstalledPluginPath(), 'utf-8')).toContain('claude-mem');
    const config = readConfig();
    expect(config.plugin).toEqual(['context-mode']);
    expect(config.plugins).toEqual(['another-v2-plugin']);
  });

  it('writes no plugin keys into a new OpenCode 2 config', () => {
    expect(registerOpenCodePluginInConfig(2)).not.toBe(1);

    const config = readConfig();
    expect(config.plugin).toBeUndefined();
    expect(config.plugins).toBeUndefined();
  });

  it('keeps the plugin entry for OpenCode 1, and when no OpenCode CLI answers', () => {
    expect(installOpenCodePlugin([1, 18, 35])).not.toBe(1);
    expect(readConfig().plugin).toEqual(['./plugins/claude-mem.js']);

    rmSync(getOpenCodeConfigPath());
    expect(installOpenCodePlugin(null)).not.toBe(1);
    expect(readConfig().plugin).toEqual(['./plugins/claude-mem.js']);
  });

  it('warns that OpenCode older than 1.3.4 cannot load the plugin', () => {
    const originalWarn = console.warn;
    const warnings: string[] = [];
    console.warn = (...args: unknown[]) => { warnings.push(args.join(' ')); };
    try {
      expect(installOpenCodePlugin([1, 3, 3])).not.toBe(1);
      expect(installOpenCodePlugin([1, 3, 4])).not.toBe(1);
    } finally {
      console.warn = originalWarn;
    }
    const floorWarnings = warnings.filter((warning) => warning.includes('needs OpenCode 1.3.4 or later'));
    expect(floorWarnings).toHaveLength(1);
    expect(floorWarnings[0]).toContain('OpenCode 1.3.3');
  });

  it.skipIf(process.platform === 'win32')('detects the newest OpenCode CLI on PATH', () => {
    const bin = join(tempDir, 'bin');
    mkdirSync(bin);
    const fakeCli = (name: string, output: string) => {
      writeFileSync(join(bin, name), `#!/bin/sh\necho "${output}"\n`, 'utf-8');
      chmodSync(join(bin, name), 0o755);
    };
    process.env.PATH = bin;

    expect(detectOpenCodeVersion()).toBeNull();

    fakeCli('opencode', 'opencode v2.0.23');
    expect(detectOpenCodeVersion()).toEqual([2, 0, 23]);

    // OpenCode 2 installs `opencode2` beside it; the newer CLI decides.
    fakeCli('opencode', '1.18.35');
    fakeCli('opencode2', '2.0.22');
    expect(detectOpenCodeVersion()).toEqual([2, 0, 22]);
  });
});
