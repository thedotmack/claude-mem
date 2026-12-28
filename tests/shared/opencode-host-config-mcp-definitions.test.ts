import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { basename, join } from 'path';
import { listOpenCodeMcpDefinitions } from '../../src/shared/opencode-host-config.js';

const ENV_KEYS = [
  'XDG_CONFIG_HOME', 'OPENCODE_CONFIG', 'OPENCODE_CONFIG_DIR', 'OPENCODE_DISABLE_PROJECT_CONFIG',
] as const;
type EnvKey = (typeof ENV_KEYS)[number];

/** Run `fn` with exactly the given OpenCode-related environment, restored in `finally`. */
function withEnv<T>(vars: Partial<Record<EnvKey, string>>, fn: () => T): T {
  const saved = Object.fromEntries(ENV_KEYS.map(key => [key, process.env[key]]));
  try {
    for (const key of ENV_KEYS) {
      const value = vars[key];
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    return fn();
  } finally {
    for (const key of ENV_KEYS) {
      const value = saved[key];
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
}

function writeConfig(directory: string, name: string, content: string): string {
  mkdirSync(directory, { recursive: true });
  const path = join(directory, name);
  writeFileSync(path, content);
  return path;
}

function json(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

describe('listOpenCodeMcpDefinitions', () => {
  const roots: string[] = [];

  function root(): string {
    const dir = mkdtempSync(join(tmpdir(), 'opencode-mcp-definitions-'));
    roots.push(dir);
    return dir;
  }

  afterEach(() => {
    for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it('lists V1 and V2 definitions per file without merging', () => {
    const dir = join(root(), 'global');
    writeConfig(dir, 'opencode.json', json({
      mcp: { 'claude-mem': { type: 'local', command: ['node', '/somewhere/mcp-server.cjs'] } },
    }));
    writeConfig(dir, 'opencode.jsonc', `{
      // a hand-written V2 definition
      "mcp": { "servers": { "claude-mem": { "type": "local", "command": ["node", "/somewhere/mcp-server.cjs"] } } },
    }`);

    const defs = withEnv({}, () =>
      listOpenCodeMcpDefinitions({ configDir: dir, systemConfigDirs: [], server: 'claude-mem' }));

    expect(defs.map(d => [d.form, basename(d.configPath)])).toEqual([
      ['v1', 'opencode.json'],
      ['v2', 'opencode.jsonc'],
    ]);
    expect(defs[0].command).toEqual(['node', '/somewhere/mcp-server.cjs']);
    expect(defs[0].source.kind).toBe('global');
    expect(defs[1].source.kind).toBe('global');
    expect(defs[0].entry).toEqual({ type: 'local', command: ['node', '/somewhere/mcp-server.cjs'] });
  });

  it('both forms in one file are both listed', () => {
    const dir = join(root(), 'global');
    writeConfig(dir, 'opencode.json', json({
      mcp: {
        'claude-mem': { type: 'local', command: ['node', '/x/mcp-server.cjs'] },
        servers: { 'claude-mem': { type: 'remote', url: 'https://example.invalid/mcp' } },
      },
    }));

    const defs = withEnv({}, () =>
      listOpenCodeMcpDefinitions({ configDir: dir, systemConfigDirs: [], server: 'claude-mem' }));

    expect(defs.map(d => d.form)).toEqual(['v1', 'v2']);
    expect(defs[0].configPath).toBe(defs[1].configPath);
    expect(defs[1].entry).toEqual({ type: 'remote', url: 'https://example.invalid/mcp' });
  });

  it('project .opencode overrides are listed with includeProject and cwd', () => {
    const base = root();
    const globalDir = join(base, 'global');
    mkdirSync(globalDir, { recursive: true });
    const project = join(base, 'project');
    writeConfig(project, 'opencode.json', json({
      mcp: { 'claude-mem': { type: 'local', command: ['node', '/direct/mcp-server.cjs'] } },
    }));
    writeConfig(join(project, '.opencode'), 'opencode.jsonc', json({
      mcp: { servers: { 'claude-mem': { type: 'local', command: ['node', '/nested/mcp-server.cjs'] } } },
    }));

    const defs = withEnv({}, () => listOpenCodeMcpDefinitions({
      configDir: globalDir,
      systemConfigDirs: [],
      includeProject: true,
      cwd: project,
      server: 'claude-mem',
    }));

    expect(defs.map(d => [d.form, d.source.kind, d.command?.[1]])).toEqual([
      ['v1', 'project', '/direct/mcp-server.cjs'],
      ['v2', 'project', '/nested/mcp-server.cjs'],
    ]);

    const withoutProject = withEnv({}, () =>
      listOpenCodeMcpDefinitions({ configDir: globalDir, systemConfigDirs: [], server: 'claude-mem' }));
    expect(withoutProject).toEqual([]);
  });

  it('system dirs are listed only when provided, explicit file via env', () => {
    const base = root();
    const home = join(base, 'home');
    mkdirSync(join(home, 'opencode'), { recursive: true });
    const sysDir = join(base, 'system');
    writeConfig(sysDir, 'opencode.json', json({
      mcp: { servers: { 'claude-mem': { type: 'local', command: ['node', '/sys/mcp-server.cjs'] } } },
    }));
    const explicitPath = writeConfig(join(base, 'explicit'), 'custom.json', json({
      mcp: { 'claude-mem': { type: 'local', command: ['node', '/exp/mcp-server.cjs'] } },
    }));

    const defs = withEnv({ XDG_CONFIG_HOME: home, OPENCODE_CONFIG: explicitPath }, () =>
      listOpenCodeMcpDefinitions({ systemConfigDirs: [sysDir], server: 'claude-mem' }));
    expect(defs.map(d => [d.form, d.source.kind])).toEqual([
      ['v2', 'system'],
      ['v1', 'explicit'],
    ]);

    // An explicit configDir skips system locations, as in the merged reader.
    const withConfigDir = withEnv({ OPENCODE_CONFIG: explicitPath }, () =>
      listOpenCodeMcpDefinitions({ configDir: join(base, 'home', 'opencode'), systemConfigDirs: [sysDir], server: 'claude-mem' }));
    expect(withConfigDir.map(d => d.source.kind)).toEqual(['explicit']);
  });

  it('includeSystems lists system dirs even when configDir is pinned', () => {
    const base = root();
    const globalDir = join(base, 'global');
    mkdirSync(globalDir, { recursive: true });
    const sysDir = join(base, 'system');
    writeConfig(sysDir, 'opencode.jsonc', json({
      mcp: { servers: { 'claude-mem': { type: 'local', command: ['node', '/sys/mcp-server.cjs'] } } },
    }));

    const defs = withEnv({}, () => listOpenCodeMcpDefinitions({
      configDir: globalDir,
      systemConfigDirs: [sysDir],
      includeSystems: true,
      server: 'claude-mem',
    }));
    expect(defs.map(d => [d.form, d.source.kind])).toEqual([['v2', 'system']]);

    const withoutFlag = withEnv({}, () => listOpenCodeMcpDefinitions({
      configDir: globalDir,
      systemConfigDirs: [sysDir],
      server: 'claude-mem',
    }));
    expect(withoutFlag).toEqual([]);
  });

  it('entry without a string-array command reports command null', () => {
    const dir = join(root(), 'global');
    writeConfig(dir, 'opencode.json', json({
      mcp: {
        'claude-mem': { type: 'remote', url: 'https://example.invalid/mcp' },
        servers: { other: { type: 'local', command: 'node /x/mcp-server.cjs' } },
      },
    }));

    const defs = withEnv({}, () =>
      listOpenCodeMcpDefinitions({ configDir: dir, systemConfigDirs: [] }));

    expect(defs).toHaveLength(2);
    expect(defs[0].server).toBe('claude-mem');
    expect(defs[0].command).toBeNull();
    expect(defs[0].entry).toEqual({ type: 'remote', url: 'https://example.invalid/mcp' });
    expect(defs[1].server).toBe('other');
    expect(defs[1].command).toBeNull();
    // The raw entry still transports the string command for classification.
    expect(defs[1].entry).toEqual({ type: 'local', command: 'node /x/mcp-server.cjs' });
  });

  it('malformed shapes are skipped without throwing', () => {
    const base = root();

    const arrayMcp = join(base, 'array');
    writeConfig(arrayMcp, 'opencode.json', json({ mcp: [{ 'claude-mem': {} }] }));
    expect(withEnv({}, () =>
      listOpenCodeMcpDefinitions({ configDir: arrayMcp, systemConfigDirs: [], server: 'claude-mem' }))).toEqual([]);

    const stringServers = join(base, 'string-servers');
    writeConfig(stringServers, 'opencode.json', json({
      mcp: { servers: 'not-an-object', 'claude-mem': { type: 'local', command: ['node', '/x/mcp-server.cjs'] } },
    }));
    const defs = withEnv({}, () =>
      listOpenCodeMcpDefinitions({ configDir: stringServers, systemConfigDirs: [], server: 'claude-mem' }));
    expect(defs.map(d => d.form)).toEqual(['v1']);

    const badEntries = join(base, 'bad-entries');
    writeConfig(badEntries, 'opencode.json', json({
      mcp: { 'claude-mem': 'a-string-entry', servers: { other: null } },
    }));
    expect(withEnv({}, () =>
      listOpenCodeMcpDefinitions({ configDir: badEntries, systemConfigDirs: [] }))).toEqual([]);
  });

  it('invalid jsonc is skipped, valid definitions still listed', () => {
    const dir = join(root(), 'global');
    writeConfig(dir, 'opencode.json', json({
      mcp: { 'claude-mem': { type: 'local', command: ['node', '/x/mcp-server.cjs'] } },
    }));
    writeConfig(dir, 'opencode.jsonc', '{ "mcp": { broken json,,,');

    const defs = withEnv({}, () =>
      listOpenCodeMcpDefinitions({ configDir: dir, systemConfigDirs: [], server: 'claude-mem' }));

    expect(defs.map(d => [d.form, basename(d.configPath)])).toEqual([['v1', 'opencode.json']]);
  });

  it('no server filter lists every MCP server in both forms', () => {
    const dir = join(root(), 'global');
    writeConfig(dir, 'opencode.json', json({
      mcp: {
        'claude-mem': { type: 'local', command: ['node', '/x/mcp-server.cjs'] },
        other: { type: 'local', command: ['node', '/y/other.cjs'] },
        servers: { third: { type: 'remote', url: 'https://example.invalid' } },
      },
    }));

    const defs = withEnv({}, () =>
      listOpenCodeMcpDefinitions({ configDir: dir, systemConfigDirs: [] }));

    expect(defs.map(d => [d.server, d.form])).toEqual([
      ['claude-mem', 'v1'],
      ['other', 'v1'],
      ['third', 'v2'],
    ]);
  });
});
