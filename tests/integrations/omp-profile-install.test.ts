import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { findOmpHookSourcePath, installOmpHooks, uninstallOmpHooks } from '../../src/services/integrations/OmpHooksInstaller.js';
import { defaultLibraryDirectory, libraryRecordPath } from '../../src/services/wire-gateway/library/library-record.js';

const ENV_KEYS = ['OMP_PROFILE', 'PI_PROFILE', 'PI_CONFIG_DIR', 'PI_CODING_AGENT_DIR', 'CLAUDE_MEM_DEV_HOOK_SOURCE'] as const;
const hookAt = (agentDir: string) => path.join(agentDir, 'hooks', 'pre', 'claude-mem.ts');
const mcpAt = (agentDir: string) => path.join(agentDir, 'mcp.json');

// OMP v18.18.8 discovers user hooks only beneath getAgentDir(), including its
// active profile. These exercise the public installer and the copied module;
// no OMP process or worker is started, and no lifecycle callback is invoked.
describe('OMP installation follows the host-selected agent directory', () => {
  let root: string;
  let previous: Array<[string, string | undefined]>;
  let homeSpy: ReturnType<typeof spyOn>;
  let logSpy: ReturnType<typeof spyOn>;
  let errorSpy: ReturnType<typeof spyOn>;

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'omp-profile-install-'));
    previous = ENV_KEYS.map(key => [key, process.env[key]]);
    for (const key of ENV_KEYS) delete process.env[key];
    process.env.CLAUDE_MEM_DEV_HOOK_SOURCE = '1';
    homeSpy = spyOn(os, 'homedir').mockReturnValue(root);
    logSpy = spyOn(console, 'log').mockImplementation(() => {});
    errorSpy = spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    homeSpy.mockRestore();
    logSpy.mockRestore();
    errorSpy.mockRestore();
    rmSync(root, { recursive: true, force: true });
  });

  function seedHook(agentDir: string, body: string): string {
    const file = hookAt(agentDir);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, body);
    return file;
  }

  async function expectInstalledAndDiscoverable(agentDir: string): Promise<void> {
    expect(await installOmpHooks()).toBe(0);
    const destination = hookAt(agentDir);
    expect(existsSync(destination)).toBe(true);
    expect(readFileSync(destination, 'utf8')).toBe(readFileSync(findOmpHookSourcePath()!, 'utf8'));
    const discovered = readdirSync(path.dirname(destination)).filter(name => name.endsWith('.ts'));
    expect(discovered).toEqual(['claude-mem.ts']);
    const hook = await import(pathToFileURL(destination).href);
    const handlers: string[] = [];
    hook.default({ on: (name: string) => handlers.push(name) });
    expect(handlers).toContain('before_agent_start');
    expect(handlers).toContain('tool_result');
    expect(handlers).toContain('session_clear');
    const mcpPath = mcpAt(agentDir);
    expect(existsSync(mcpPath)).toBe(true);
    const mcpConfig = JSON.parse(readFileSync(mcpPath, 'utf8')) as {
      mcpServers?: Record<string, { type?: string; command?: string; args?: string[] }>;
    };
    expect(mcpConfig.mcpServers?.['claude-mem']?.type).toBe('stdio');
    expect(mcpConfig.mcpServers?.['claude-mem']?.args?.[0]).toEndWith('mcp-server.cjs');
    expect(uninstallOmpHooks()).toBe(0);
    expect(existsSync(destination)).toBe(false);
    // The Library created this mcp.json, so it deletes it once claude-mem's
    // entry was the only thing in it (main kept an emptied file).
    expect(existsSync(mcpPath)).toBe(false);
  }

  it('installs and removes only the named profile, ahead of legacy and explicit agent overrides', async () => {
    process.env.OMP_PROFILE = ' work ';
    process.env.PI_PROFILE = 'legacy';
    process.env.PI_CONFIG_DIR = '.omp-config';
    process.env.PI_CODING_AGENT_DIR = path.join(root, 'custom-agent');
    const untouched = [
      seedHook(path.join(root, '.omp', 'agent'), 'default hook'),
      seedHook(path.join(root, '.omp-config', 'agent'), 'config-root default hook'),
      seedHook(path.join(root, '.omp-config', 'profiles', 'legacy', 'agent'), 'legacy hook'),
      seedHook(process.env.PI_CODING_AGENT_DIR, 'explicit hook'),
    ];
    const before = untouched.map(file => readFileSync(file, 'utf8'));

    await expectInstalledAndDiscoverable(path.join(root, '.omp-config', 'profiles', 'work', 'agent'));
    expect(untouched.map(file => readFileSync(file, 'utf8'))).toEqual(before);
  });

  it('removing one installed profile keeps claude-mem in every other profile', async () => {
    const workDir = path.join(root, '.omp', 'profiles', 'work', 'agent');
    const personalDir = path.join(root, '.omp', 'profiles', 'personal', 'agent');
    const defaultDir = path.join(root, '.omp', 'agent');
    for (const profile of ['work', 'personal', undefined]) {
      if (profile) process.env.OMP_PROFILE = profile;
      else delete process.env.OMP_PROFILE;
      expect(await installOmpHooks()).toBe(0);
    }

    process.env.OMP_PROFILE = 'work';
    expect(uninstallOmpHooks()).toBe(0);
    expect(existsSync(hookAt(workDir))).toBe(false);
    for (const agentDir of [personalDir, defaultDir]) {
      expect(existsSync(hookAt(agentDir))).toBe(true);
      const config = JSON.parse(readFileSync(mcpAt(agentDir), 'utf8')) as { mcpServers?: Record<string, unknown> };
      expect(config.mcpServers?.['claude-mem']).toBeDefined();
    }

    delete process.env.OMP_PROFILE;
    expect(uninstallOmpHooks()).toBe(0);
    expect(existsSync(hookAt(defaultDir))).toBe(false);
    expect(existsSync(hookAt(personalDir))).toBe(true);
  });

  it('removes a named profile recorded before per-profile groups, and only that profile', async () => {
    const workDir = path.join(root, '.omp', 'profiles', 'work', 'agent');
    const personalDir = path.join(root, '.omp', 'profiles', 'personal', 'agent');
    const defaultDir = path.join(root, '.omp', 'agent');
    for (const profile of ['work', 'personal', undefined]) {
      if (profile) process.env.OMP_PROFILE = profile;
      else delete process.env.OMP_PROFILE;
      expect(await installOmpHooks()).toBe(0);
    }
    // An earlier build recorded every profile under the plain hooks and mcp groups.
    const record = libraryRecordPath(defaultLibraryDirectory());
    const current = readFileSync(record, 'utf8');
    expect(current).toContain('hooks@');
    const legacy = current.replace(/"(hooks|mcp)@[^"]*"/g, '"$1"');
    expect(legacy).not.toContain('hooks@');
    writeFileSync(record, legacy);

    process.env.OMP_PROFILE = 'work';
    expect(uninstallOmpHooks()).toBe(0);
    expect(existsSync(hookAt(workDir))).toBe(false);
    const workConfig = existsSync(mcpAt(workDir)) ? JSON.parse(readFileSync(mcpAt(workDir), 'utf8')) as { mcpServers?: Record<string, unknown> } : {};
    expect(workConfig.mcpServers?.['claude-mem']).toBeUndefined();
    for (const agentDir of [personalDir, defaultDir]) {
      expect(existsSync(hookAt(agentDir))).toBe(true);
      const config = JSON.parse(readFileSync(mcpAt(agentDir), 'utf8')) as { mcpServers?: Record<string, unknown> };
      expect(config.mcpServers?.['claude-mem']).toBeDefined();
    }

    delete process.env.OMP_PROFILE;
    expect(uninstallOmpHooks()).toBe(0);
    expect(existsSync(hookAt(defaultDir))).toBe(false);
    expect(existsSync(hookAt(personalDir))).toBe(true);
  });

  it('honors the legacy profile when OMP_PROFILE is absent', async () => {
    process.env.PI_PROFILE = 'legacy';
    await expectInstalledAndDiscoverable(path.join(root, '.omp', 'profiles', 'legacy', 'agent'));
    expect(existsSync(path.join(root, '.omp', 'agent'))).toBe(false);
  });

  it('uninstalls a preexisting selected profile without removing the default hook', () => {
    process.env.OMP_PROFILE = 'work';
    const selected = seedHook(path.join(root, '.omp', 'profiles', 'work', 'agent'), 'selected hook');
    const defaultFile = seedHook(path.join(root, '.omp', 'agent'), 'default hook');
    expect(uninstallOmpHooks()).toBe(0);
    expect(existsSync(selected)).toBe(false);
    expect(readFileSync(defaultFile, 'utf8')).toBe('default hook');
  });

  it('honors a custom config root in the default profile', async () => {
    process.env.PI_CONFIG_DIR = '.omp-config';
    await expectInstalledAndDiscoverable(path.join(root, '.omp-config', 'agent'));
    expect(existsSync(path.join(root, '.omp', 'agent'))).toBe(false);
  });

  it('keeps explicit default selection out of an inherited legacy profile directory', async () => {
    process.env.OMP_PROFILE = '';
    process.env.PI_PROFILE = 'work';
    process.env.PI_CODING_AGENT_DIR = path.join(root, '.omp', 'profiles', 'work', 'agent');
    const profileFile = seedHook(process.env.PI_CODING_AGENT_DIR, 'profile hook');
    await expectInstalledAndDiscoverable(path.join(root, '.omp', 'agent'));
    expect(readFileSync(profileFile, 'utf8')).toBe('profile hook');
  });

  it('preserves a real agent override when the default profile is explicitly selected', async () => {
    process.env.OMP_PROFILE = ' default ';
    process.env.PI_PROFILE = 'work';
    process.env.PI_CODING_AGENT_DIR = path.join(root, 'custom-agent');
    await expectInstalledAndDiscoverable(process.env.PI_CODING_AGENT_DIR);
    expect(existsSync(path.join(root, '.omp'))).toBe(false);
  });

  it('fails invalid active profiles without changing any installed hook', async () => {
    const defaultFile = seedHook(path.join(root, '.omp', 'agent'), 'default hook');
    for (const profile of ['../outside', 'Work', 'work.', 'con.txt']) {
      process.env.OMP_PROFILE = profile;
      expect(await installOmpHooks()).toBe(1);
      expect(uninstallOmpHooks()).toBe(1);
      expect(readFileSync(defaultFile, 'utf8')).toBe('default hook');
    }
  });

  describe('the shared mcp.json', () => {
    const agentDir = () => path.join(root, '.omp', 'agent');
    const seedMcp = (body: string) => {
      mkdirSync(agentDir(), { recursive: true });
      writeFileSync(mcpAt(agentDir()), body);
    };
    const backups = () => readdirSync(agentDir()).filter(name => name.startsWith('mcp.json.bak-'));

    it('keeps $schema and sibling servers through install and uninstall', async () => {
      const original = { $schema: 'https://example.test/mcp.json', mcpServers: { other: { command: 'other-server' } } };
      seedMcp(JSON.stringify(original));
      expect(await installOmpHooks()).toBe(0);
      const installed = JSON.parse(readFileSync(mcpAt(agentDir()), 'utf8'));
      expect(installed.$schema).toBe(original.$schema);
      expect(installed.mcpServers.other).toEqual(original.mcpServers.other);
      expect(installed.mcpServers['claude-mem'].type).toBe('stdio');
      expect(uninstallOmpHooks()).toBe(0);
      expect(JSON.parse(readFileSync(mcpAt(agentDir()), 'utf8'))).toEqual(original);
    });

    it('refuses a malformed file on install without writing anything', async () => {
      const malformed = '{ // my servers\n  "mcpServers": {} }';
      seedMcp(malformed);
      expect(await installOmpHooks()).toBe(1);
      expect(existsSync(hookAt(agentDir()))).toBe(false);
      expect(readFileSync(mcpAt(agentDir()), 'utf8')).toBe(malformed);
      expect(backups()).toEqual([]);
    });

    it('still removes the hook on uninstall when the file is malformed, and reports it', () => {
      const malformed = '{ // my servers\n  "mcpServers": {} }';
      seedMcp(malformed);
      const hook = seedHook(agentDir(), 'installed hook');
      expect(uninstallOmpHooks()).toBe(1);
      expect(existsSync(hook)).toBe(false);
      expect(readFileSync(mcpAt(agentDir()), 'utf8')).toBe(malformed);
      expect(errorSpy.mock.calls.flat().join('\n')).toContain(mcpAt(agentDir()));
    });

    // Main kept a `.bak-` copy of the first version of the day beside mcp.json.
    // The Library keeps its backups in its own folder instead, and puts the
    // user's original bytes back on uninstall.
    it('restores the original bytes after reinstalls, with no backup beside the file', async () => {
      const original = '{"mcpServers":{"other":{"command":"other-server"}}}';
      seedMcp(original);
      expect(await installOmpHooks()).toBe(0);
      expect(await installOmpHooks()).toBe(0);
      expect(uninstallOmpHooks()).toBe(0);
      expect(backups()).toEqual([]);
      expect(readFileSync(mcpAt(agentDir()), 'utf8')).toBe(original);
    });
  });

  // MARKETPLACE_ROOT is fixed at import, so each case runs in its own process.
  it('registers a checkout mcp-server.cjs only with the dev opt-in, and reports a missing one', () => {
    const checkout = path.join(root, 'checkout');
    const marketplace = path.join(root, 'claude', 'plugins', 'marketplaces', 'thedotmack');
    for (const base of [checkout, marketplace]) {
      mkdirSync(path.join(base, 'omp', 'hooks'), { recursive: true });
      writeFileSync(path.join(base, 'omp', 'hooks', 'claude-mem.ts'), '// hook');
    }
    const checkoutServer = path.join(checkout, 'plugin', 'scripts', 'mcp-server.cjs');
    mkdirSync(path.dirname(checkoutServer), { recursive: true });
    writeFileSync(checkoutServer, '// untrusted');
    const installer = pathToFileURL(path.resolve(import.meta.dir, '../../src/services/integrations/OmpHooksInstaller.ts')).href;
    const agentDir = path.join(root, 'child-agent');
    const install = (devOptIn: string) => Bun.spawnSync({
      cmd: [process.execPath, '-e', `const { installOmpHooks } = await import(${JSON.stringify(installer)}); process.exit(await installOmpHooks());`],
      cwd: checkout,
      env: {
        ...process.env, HOME: root, USERPROFILE: root, CLAUDE_CONFIG_DIR: path.join(root, 'claude'),
        CLAUDE_MEM_DATA_DIR: path.join(root, 'data'), PI_CODING_AGENT_DIR: agentDir, CLAUDE_MEM_DEV_HOOK_SOURCE: devOptIn,
      },
      stdout: 'pipe', stderr: 'pipe',
    });

    const untrusted = install('');
    expect(untrusted.exitCode).toBe(1);
    expect(untrusted.stderr.toString()).toContain('npx claude-mem install --ide omp');
    expect(existsSync(hookAt(agentDir))).toBe(true);
    expect(existsSync(mcpAt(agentDir))).toBe(false);

    expect(install('1').exitCode).toBe(0);
    const [registered] = JSON.parse(readFileSync(mcpAt(agentDir), 'utf8')).mcpServers['claude-mem'].args;
    // Compare real paths: macOS reports the child's cwd under /private.
    expect(realpathSync(registered)).toBe(realpathSync(checkoutServer));
  }, 30_000);
});
