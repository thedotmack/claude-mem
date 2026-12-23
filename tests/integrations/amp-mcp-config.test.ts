import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { parseJsonc } from '../../src/shared/atomic-json.js';

// Amp reads user settings from ~/.config/amp/settings.json or
// ~/.config/amp/settings.jsonc (%USERPROFILE%\.config\amp on Windows) and
// local MCP servers from the dotted top-level key `amp.mcpServers`
// (ampcode.com/docs/cli/settings, ampcode.com/docs/customize/mcp). The
// installer resolves the home directory when it runs, so each call runs in a
// child process with HOME/USERPROFILE set.
const integrations = path.resolve(import.meta.dir, '../../src/services/integrations/McpIntegrations.ts');
const fixturesDir = path.resolve(import.meta.dir, '../fixtures/amp');
const { XDG_CONFIG_HOME: _inheritedXdgConfigHome, ...inheritedEnv } = process.env;

describe('Amp MCP config', () => {
  let tmp: string;
  let home: string;
  let plugin: string;
  let serverPath: string;
  let configPath: string;

  beforeEach(() => {
    tmp = mkdtempSync(path.join(tmpdir(), 'amp-mcp-'));
    home = path.join(tmp, 'home');
    plugin = path.join(tmp, 'plugin');
    serverPath = path.join(plugin, 'scripts', 'mcp-server.cjs');
    configPath = path.join(home, '.config', 'amp', 'settings.json');
    mkdirSync(home);
    mkdirSync(path.join(tmp, 'project'));
    mkdirSync(path.dirname(serverPath), { recursive: true });
    writeFileSync(serverPath, '');
  });

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  /** Env for spawned children: the temp HOME/USERPROFILE/CLAUDE_PLUGIN_ROOT, plus overrides. */
  function childEnv(extra: Record<string, string> = {}): Record<string, string> {
    return { ...inheritedEnv, HOME: home, USERPROFILE: home, CLAUDE_PLUGIN_ROOT: plugin, ...extra };
  }

  /** Calls `call` on McpIntegrations in a child process and returns its exit code and stderr. */
  function run(call: string, env: Record<string, string> = {}): { exitCode: number | null; stderr: string } {
    const child = Bun.spawnSync(
      [process.execPath, '-e', `const integrations = await import(${JSON.stringify(integrations)}); process.exit(await integrations.${call});`],
      { cwd: path.join(tmp, 'project'), env: childEnv(env) },
    );
    return { exitCode: child.exitCode, stderr: child.stderr.toString() };
  }
  const install = (env?: Record<string, string>) => run(`MCP_IDE_INSTALLERS['amp']()`, env);
  const uninstall = () => run('uninstallAmpMcpIntegration()');
  const readConfig = (file: string) => JSON.parse(readFileSync(file, 'utf-8'));
  const backupName = () => `settings.json.bak-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}`;

  // The user's own server, shaped like Amp's local-server example.
  const filesystem = { command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '/home/alex/notes'] };

  it('registers claude-mem under amp.mcpServers, never under mcpServers', () => {
    expect(install().exitCode).toBe(0);

    const config = readConfig(configPath);
    expect(config['amp.mcpServers']['claude-mem'].args).toEqual([serverPath]);
    expect(config['amp.mcpServers']['claude-mem'].command).toBe(process.execPath);
    expect(config).not.toHaveProperty('mcpServers');
  });

  it('defaults to settings.json and creates no settings.jsonc', () => {
    expect(install().exitCode).toBe(0);

    expect(readConfig(configPath)['amp.mcpServers']['claude-mem'].args).toEqual([serverPath]);
    expect(existsSync(path.join(home, '.config', 'amp', 'settings.jsonc'))).toBe(false);
  });

  it('preserves other MCP servers and unrelated settings, and re-install is a no-op', () => {
    const original = JSON.stringify({
      '$schema': 'https://ampcode.com/cli-settings.schema.json',
      'amp.notifications.enabled': false,
      'amp.mcpServers': { filesystem },
    }, null, 2) + '\n';
    mkdirSync(path.dirname(configPath), { recursive: true });
    writeFileSync(configPath, original);

    expect(install().exitCode).toBe(0);
    const afterFirst = readFileSync(configPath, 'utf-8');
    const config = JSON.parse(afterFirst);
    expect(config['amp.mcpServers']).toEqual({ filesystem, 'claude-mem': { command: process.execPath, args: [serverPath] } });
    expect(config['$schema']).toBe('https://ampcode.com/cli-settings.schema.json');
    expect(config['amp.notifications.enabled']).toBe(false);

    expect(install().exitCode).toBe(0);
    expect(readFileSync(configPath, 'utf-8')).toBe(afterFirst);
    expect(afterFirst.match(/"claude-mem":/g)).toHaveLength(1);
  });

  it('re-install replaces its own entry when the server path moved', () => {
    expect(install().exitCode).toBe(0);
    const movedServer = path.join(tmp, 'moved plugin', 'scripts', 'mcp-server.cjs');
    mkdirSync(path.dirname(movedServer), { recursive: true });
    writeFileSync(movedServer, '');
    // CLAUDE_PLUGIN_ROOT is read when the module loads; point the child at the moved plugin.
    const moved = run(`MCP_IDE_INSTALLERS['amp']()`, { CLAUDE_PLUGIN_ROOT: path.join(tmp, 'moved plugin') });
    expect(moved.exitCode).toBe(0);

    const config = readConfig(configPath);
    expect(config['amp.mcpServers']['claude-mem'].args).toEqual([movedServer]);
    expect(readFileSync(configPath, 'utf-8').match(/"claude-mem":/g)).toHaveLength(1);
  });

  it('edits an existing settings.jsonc, preserving comments and unrelated settings', () => {
    const jsoncPath = path.join(home, '.config', 'amp', 'settings.jsonc');
    const original = readFileSync(path.join(fixturesDir, 'amp-settings-comments.jsonc'), 'utf-8');
    mkdirSync(path.dirname(jsoncPath), { recursive: true });
    writeFileSync(jsoncPath, original);

    expect(install().exitCode).toBe(0);

    const afterInstall = readFileSync(jsoncPath, 'utf-8');
    expect(afterInstall).toContain('// Amp settings are JSONC');
    expect(afterInstall).toContain('// My notes server.');
    expect(existsSync(configPath)).toBe(false);
    const config = parseJsonc(afterInstall) as Record<string, any>;
    expect(config['amp.mcpServers'].filesystem).toEqual(filesystem);
    expect(config['amp.mcpServers']['claude-mem'].args).toEqual([serverPath]);
    expect(config['amp.notifications.enabled']).toBe(false);

    expect(uninstall().exitCode).toBe(0);
    expect(readFileSync(jsoncPath, 'utf-8')).toBe(original);
  });

  it('edits an existing settings.json rather than a sibling settings.jsonc', () => {
    const jsoncPath = path.join(home, '.config', 'amp', 'settings.jsonc');
    const json = JSON.stringify({ 'amp.tools.disable': ['web_search'] }, null, 2) + '\n';
    const jsonc = '{\n  // keep me\n  "amp.mcpServers": {}\n}\n';
    mkdirSync(path.dirname(configPath), { recursive: true });
    writeFileSync(configPath, json);
    writeFileSync(jsoncPath, jsonc);

    expect(install().exitCode).toBe(0);

    expect(readConfig(configPath)['amp.mcpServers']['claude-mem'].args).toEqual([serverPath]);
    expect(readFileSync(jsoncPath, 'utf-8')).toBe(jsonc);
  });

  it('backs up a pre-existing settings file once, owner-only, before writing', () => {
    const original = JSON.stringify({ 'amp.mcpServers': { filesystem } }, null, 2) + '\n';
    mkdirSync(path.dirname(configPath), { recursive: true });
    writeFileSync(configPath, original);
    const backupPath = path.join(path.dirname(configPath), backupName());

    expect(install().exitCode).toBe(0);
    expect(readFileSync(backupPath, 'utf-8')).toBe(original);
    // Windows has no POSIX permission bits: stat reports 0o666 for a writable file.
    if (process.platform !== 'win32') expect(statSync(backupPath).mode & 0o777).toBe(0o600);

    // A second install the same day does not overwrite the backup.
    writeFileSync(configPath, JSON.stringify({ 'amp.mcpServers': {} }, null, 2) + '\n');
    expect(install().exitCode).toBe(0);
    expect(readFileSync(backupPath, 'utf-8')).toBe(original);
  });

  it('creates no backup when there was no settings file to back up', () => {
    expect(install().exitCode).toBe(0);
    expect(readdirSync(path.dirname(configPath))).toEqual(['settings.json']);
  });

  it('uninstall removes claude-mem and leaves the rest of the file byte for byte', () => {
    const original = JSON.stringify({ 'amp.mcpServers': { filesystem }, 'amp.tools.disable': ['web_search'] }, null, 2) + '\n';
    mkdirSync(path.dirname(configPath), { recursive: true });
    writeFileSync(configPath, original);
    expect(install().exitCode).toBe(0);

    expect(uninstall().exitCode).toBe(0);
    expect(readFileSync(configPath, 'utf-8')).toBe(original);

    // Nothing left to remove: a second run says so and leaves the file alone.
    expect(uninstall().exitCode).toBe(1);
    expect(readFileSync(configPath, 'utf-8')).toBe(original);
  });

  it('uninstall leaves an empty amp.mcpServers object when claude-mem was the only server', () => {
    expect(install().exitCode).toBe(0);
    expect(uninstall().exitCode).toBe(0);

    expect(readConfig(configPath)).toEqual({ 'amp.mcpServers': {} });
  });

  it('uninstall of an only claude-mem entry in JSONC preserves a trailing multiline block comment', () => {
    const jsoncPath = path.join(path.dirname(configPath), 'settings.jsonc');
    mkdirSync(path.dirname(jsoncPath), { recursive: true });
    const entry = JSON.stringify({ command: process.execPath, args: [serverPath] });
    const original = `{\n  "amp.mcpServers": {\n    "claude-mem": ${entry} /* disabled:\n    "other": {}\n    */\n  }\n}\n`;
    writeFileSync(jsoncPath, original);

    expect(uninstall().exitCode).toBe(0);
    const after = readFileSync(jsoncPath, 'utf-8');
    expect(after).toContain('/* disabled:\n    "other": {}\n    */');
    expect(parseJsonc(after)).toEqual({ 'amp.mcpServers': {} });
  });

  it('uninstall leaves a claude-mem entry it did not write alone', () => {
    // A user-owned server that happens to share the name: its args do not
    // end in mcp-server.cjs, so it is not ours to remove.
    const original = JSON.stringify({
      'amp.mcpServers': { 'claude-mem': { command: 'npx', args: ['-y', 'someone-elses-claude-mem'] } },
    }, null, 2) + '\n';
    mkdirSync(path.dirname(configPath), { recursive: true });
    writeFileSync(configPath, original);

    expect(uninstall().exitCode).toBe(1);
    expect(readFileSync(configPath, 'utf-8')).toBe(original);
  });

  it('uninstall creates no settings file when there is none', () => {
    expect(uninstall().exitCode).toBe(1);
    expect(existsSync(configPath)).toBe(false);
  });

  it('uninstall leaves a settings file that does not parse as it is', () => {
    mkdirSync(path.dirname(configPath), { recursive: true });
    writeFileSync(configPath, '{ not json');

    const result = uninstall();
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain('Corrupt JSON file, refusing to overwrite');
    expect(readFileSync(configPath, 'utf-8')).toBe('{ not json');
  });

  it('install refuses a settings file that does not parse and leaves it untouched', () => {
    mkdirSync(path.dirname(configPath), { recursive: true });
    writeFileSync(configPath, '{ not json');

    const result = install();
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('Corrupt JSON file, refusing to overwrite');
    expect(readFileSync(configPath, 'utf-8')).toBe('{ not json');
    // The backup still holds the user's bytes even though the merge refused.
    expect(readFileSync(path.join(path.dirname(configPath), backupName()), 'utf-8')).toBe('{ not json');
  });

  it('install refuses a non-object amp.mcpServers value and leaves it untouched', () => {
    const original = JSON.stringify({ 'amp.notifications.enabled': false, 'amp.mcpServers': 'oops' }, null, 2) + '\n';
    mkdirSync(path.dirname(configPath), { recursive: true });
    writeFileSync(configPath, original);

    expect(install().exitCode).toBe(1);
    expect(readFileSync(configPath, 'utf-8')).toBe(original);
  });

  it('merges into a settings file saved with a byte order mark', () => {
    mkdirSync(path.dirname(configPath), { recursive: true });
    writeFileSync(configPath, '\uFEFF' + JSON.stringify({ 'amp.mcpServers': { filesystem } }, null, 2) + '\n');

    expect(install().exitCode).toBe(0);

    const config = readConfig(configPath);
    expect(config['amp.mcpServers']).toEqual({ filesystem, 'claude-mem': { command: process.execPath, args: [serverPath] } });
  });

  it('handles paths with spaces in the home and plugin directories', () => {
    const spacedTmp = mkdtempSync(path.join(tmpdir(), 'amp mcp config '));
    const spacedHome = path.join(spacedTmp, 'my home');
    const spacedPlugin = path.join(spacedTmp, 'my plugin');
    const spacedServer = path.join(spacedPlugin, 'scripts', 'mcp-server.cjs');
    mkdirSync(spacedHome);
    mkdirSync(path.dirname(spacedServer), { recursive: true });
    writeFileSync(spacedServer, '');
    try {
      const result = run(`MCP_IDE_INSTALLERS['amp']()`, { HOME: spacedHome, USERPROFILE: spacedHome, CLAUDE_PLUGIN_ROOT: spacedPlugin });
      expect(result.exitCode).toBe(0);
      const spacedConfig = path.join(spacedHome, '.config', 'amp', 'settings.json');
      expect(readConfig(spacedConfig)['amp.mcpServers']['claude-mem'].args).toEqual([spacedServer]);
    } finally {
      rmSync(spacedTmp, { recursive: true, force: true });
    }
  });
});

describe('getAmpSettingsPath', () => {
  /** Calls getAmpSettingsPath(`args`) in a child so the new export never breaks the suite import on older code. */
  function resolvePath(args: string): string {
    const child = Bun.spawnSync([
      process.execPath,
      '-e',
      `const integrations = await import(${JSON.stringify(integrations)}); console.log(integrations.getAmpSettingsPath(${args}));`,
    ], { env: { ...inheritedEnv, HOME: '/home/alex', USERPROFILE: 'C:\\Users\\alex' } });
    expect(child.exitCode).toBe(0);
    return child.stdout.toString().trim();
  }

  it('uses ~/.config/amp/settings.json on macOS and Linux', () => {
    expect(resolvePath(`'darwin', {}`)).toBe(path.join('/home/alex', '.config', 'amp', 'settings.json'));
    expect(resolvePath(`'linux', {}`)).toBe(path.join('/home/alex', '.config', 'amp', 'settings.json'));
  });

  it('honours XDG_CONFIG_HOME on macOS and Linux', () => {
    expect(resolvePath(`'linux', { XDG_CONFIG_HOME: '/home/alex/config-custom' }`))
      .toBe(path.join('/home/alex/config-custom', 'amp', 'settings.json'));
  });

  it('uses %USERPROFILE%\\.config\\amp on Windows', () => {
    expect(resolvePath(`'win32', { USERPROFILE: 'C:\\\\Users\\\\alex smith' }`))
      .toBe(path.win32.join('C:\\Users\\alex smith', '.config', 'amp', 'settings.json'));
  });
});

// The installer wiring: `npx claude-mem install --ide amp` must dispatch to
// the Amp MCP task, and detection must see an Amp settings directory. Both
// run in a child process so the installer import chain (telemetry, prompts)
// never touches this test process.
describe('Amp installer wiring', () => {
  it('detects Amp from its settings directory and dispatches install --ide amp', () => {
    const tmpHome = mkdtempSync(path.join(tmpdir(), 'amp-wiring-'));
    try {
      mkdirSync(path.join(tmpHome, '.config', 'amp'), { recursive: true });
      const detectionTs = path.resolve(import.meta.dir, '../../src/npx-cli/commands/ide-detection.ts');
      const installTs = path.resolve(import.meta.dir, '../../src/npx-cli/commands/install.ts');
      const reporterTs = path.resolve(import.meta.dir, '../../src/npx-cli/install/error-reporter.ts');
      const script = [
        `const { detectInstalledIDEs } = await import(${JSON.stringify(detectionTs)});`,
        `const { makeIDETask } = await import(${JSON.stringify(installTs)});`,
        `const { createInstallSummary } = await import(${JSON.stringify(reporterTs)});`,
        `const amp = detectInstalledIDEs().find(ide => ide.id === 'amp');`,
        `if (!amp || !amp.detected) { console.error('amp not detected'); process.exit(2); }`,
        `const task = makeIDETask('amp', createInstallSummary());`,
        `if (!task) { console.error('no install task for amp'); process.exit(3); }`,
        `console.log(task.title);`,
      ].join('\n');
      const child = Bun.spawnSync([process.execPath, '-e', script], {
        env: { ...inheritedEnv, HOME: tmpHome, USERPROFILE: tmpHome },
      });
      expect(child.exitCode).toBe(0);
      expect(child.stdout.toString()).toContain('Amp');
    } finally {
      rmSync(tmpHome, { recursive: true, force: true });
    }
  }, 60_000);
});
