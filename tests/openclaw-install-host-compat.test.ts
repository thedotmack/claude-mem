import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';

const INSTALL_SH = readFileSync(path.join(import.meta.dir, '..', 'openclaw', 'install.sh'), 'utf8');

function installerFunction(name: string): string {
  const match = INSTALL_SH.match(new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?\\n\\}\\n`, 'm'));
  if (!match) throw new Error(`${name}() not found in openclaw/install.sh`);
  return match[0];
}

/** Runs one installer function against a stand-in `openclaw` that prints the given host output. */
function runAgainstHost(functionName: string, hostOutput: string, hostExitCode: number) {
  const script = [
    'set -euo pipefail',
    'success() { echo "success: $*"; }',
    'info() { echo "info: $*"; }',
    'error() { echo "error: $*" >&2; }',
    'OPENCLAW_PATH=openclaw',
    // fd 9 records each call outside the function's own output capture.
    'exec 9>&2',
    'run_openclaw() { echo "ran: $*" >&9; printf "%s\\n" "$HOST_OUTPUT"; return "$HOST_EXIT_CODE"; }',
    installerFunction(functionName),
    functionName,
  ].join('\n');
  return spawnSync('bash', ['-c', script], {
    env: { ...process.env, HOST_OUTPUT: hostOutput, HOST_EXIT_CODE: String(hostExitCode) },
    encoding: 'utf8',
  });
}

// Option lists as `openclaw plugins install --help` prints them.
const OPENCLAW_2026_2_9_INSTALL_HELP = `Options:
  -h, --help    display help for command
  -l, --link    Link a local path instead of copying (default: false)`;
const OPENCLAW_2026_11_2_INSTALL_HELP = `Options:
  --accept-capabilities                 Accept the plugin's declared
  --dangerously-force-unsafe-install    Deprecated no-op; security.installPolicy
  --force                               Confirm non-ClawHub sources and
  -h, --help                            Display help for command`;

describe('openclaw install.sh across OpenClaw versions', () => {
  it('confirms the source and capabilities on hosts that ask for them (#5838)', () => {
    const result = runAgainstHost('openclaw_install_confirmation_flags', OPENCLAW_2026_11_2_INSTALL_HELP, 0);
    expect(result.status).toBe(0);
    expect(result.stdout.trim().split('\n')).toEqual(['--force', '--accept-capabilities']);
  });

  it('passes no confirmation flags to hosts that would reject them', () => {
    const result = runAgainstHost('openclaw_install_confirmation_flags', OPENCLAW_2026_2_9_INSTALL_HELP, 0);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('');
  });

  it('does not read --dangerously-force-unsafe-install as --force', () => {
    const helpWithoutForce = '  --dangerously-force-unsafe-install    Deprecated no-op';
    const result = runAgainstHost('openclaw_install_confirmation_flags', helpWithoutForce, 0);
    expect(result.stdout).toBe('');
  });

  it('allows conversation hooks through OpenClaw config validation', () => {
    const result = runAgainstHost('allow_conversation_hooks', 'Updated plugins.entries.claude-mem.hooks.allowConversationAccess.', 0);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('ran: config set plugins.entries.claude-mem.hooks.allowConversationAccess true');
    expect(result.stdout).toContain('success: Allowed');
  });

  it('accepts hosts that have no conversation-hook gate', () => {
    const oldHostRefusal = 'Error: Config validation failed: plugins.entries.claude-mem: Unrecognized key: "hooks"';
    const result = runAgainstHost('allow_conversation_hooks', oldHostRefusal, 1);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('does not gate conversation hooks');
  });

  it('stops the install when the grant fails for any other reason', () => {
    const result = runAgainstHost('allow_conversation_hooks', 'Error: config is locked', 1);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Error: config is locked');
    expect(result.stderr).toContain('config set plugins.entries.claude-mem.hooks.allowConversationAccess true');
  });
});

// The stand-in `openclaw` is a shell script.
describe.skipIf(process.platform === 'win32')('npx OpenClaw installer across OpenClaw versions', () => {
  const grantCall = 'config set plugins.entries.claude-mem.hooks.allowConversationAccess true';
  let home: string;

  beforeEach(() => {
    home = mkdtempSync(path.join(tmpdir(), 'openclaw-npx-host-'));
    const dist = path.join(home, '.claude', 'plugins', 'marketplaces', 'thedotmack', 'openclaw', 'dist');
    mkdirSync(dist, { recursive: true });
    writeFileSync(path.join(dist, 'index.js'), '');
    mkdirSync(path.join(home, 'bin'));
  });

  afterEach(() => rmSync(home, { recursive: true, force: true }));

  /** Puts an `openclaw` on PATH that records its arguments and the config it was run against. */
  function addHost(output: string, exitCode: number): void {
    const bin = path.join(home, 'bin', 'openclaw');
    writeFileSync(bin, [
      '#!/bin/sh',
      `printf '%s\\n' "$*" >> "$HOME/ran"`,
      '/bin/cp "$HOME/.openclaw/openclaw.json" "$HOME/config-the-host-saw"',
      `printf '%s\\n' '${output}' >&2`,
      `exit ${exitCode}`,
      '',
    ].join('\n'));
    chmodSync(bin, 0o755);
  }

  // A child process, so the install sees only this HOME and PATH and can never
  // reach an OpenClaw installed on the machine running the tests.
  function install() {
    const installer = path.join(import.meta.dir, '..', 'src', 'services', 'integrations', 'OpenClawInstaller.ts');
    return spawnSync(process.execPath, [
      '-e',
      `const { installOpenClawIntegration } = await import(${JSON.stringify(installer)}); process.exit(await installOpenClawIntegration());`,
    ], {
      cwd: home,
      env: {
        HOME: home,
        PATH: path.join(home, 'bin'),
        CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
        CLAUDE_MEM_DATA_DIR: path.join(home, 'data'),
      },
      encoding: 'utf8',
    });
  }

  const pluginEntry = (file: string) => JSON.parse(readFileSync(path.join(home, file), 'utf8')).plugins.entries['claude-mem'];

  it('allows conversation hooks through OpenClaw once the plugin is registered', () => {
    addHost('', 0);
    const result = install();
    expect(result.status).toBe(0);
    expect(readFileSync(path.join(home, 'ran'), 'utf8')).toBe(`${grantCall}\n`);
    expect(pluginEntry('config-the-host-saw').enabled).toBe(true);
  });

  it('accepts hosts that have no conversation-hook gate, without writing the key itself', () => {
    addHost('Error: Config validation failed: plugins.entries.claude-mem: Unrecognized key: "hooks"', 1);
    const result = install();
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Installation complete!');
    expect(pluginEntry('.openclaw/openclaw.json').hooks).toBeUndefined();
  });

  it('fails the install when the grant is refused for any other reason', () => {
    addHost('Error: Config validation failed: plugins.entries.my-tools: Unrecognized key: "hooks"', 1);
    const result = install();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('plugins.entries.my-tools');
    expect(result.stderr).toContain(`Run: openclaw ${grantCall}`);
    expect(result.stdout).not.toContain('Installation complete!');
  });

  it('fails the install when no openclaw command is on PATH', () => {
    const result = install();
    expect(result.status).toBe(1);
    // Why it could not run: Bun and Node word a missing command differently.
    expect(result.stderr).toMatch(/not found|ENOENT/);
    expect(result.stderr).toContain(`Run: openclaw ${grantCall}`);
    expect(result.stdout).not.toContain('Installation complete!');
  });
});
