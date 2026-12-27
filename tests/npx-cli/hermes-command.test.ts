import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const repo = join(import.meta.dir, '..', '..');
const originalConfig = '# Keep this profile\nmemory:\n  provider: honcho\nmodel:\n  default: account-model\n';
let root: string;
let home: string;
let project: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'hermes-command-'));
  home = join(root, 'profile');
  project = join(root, 'project with spaces');
  mkdirSync(home);
  mkdirSync(project);
  writeFileSync(join(home, 'config.yaml'), originalConfig);
  writeFileSync(join(home, 'MEMORY.md'), 'Keep native memories.');
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

function run(args: string[], executable = process.execPath, entry = join(repo, 'src/npx-cli/index.ts')) {
  return spawnSync(executable, [entry, 'hermes', ...args], {
    cwd: repo,
    env: {
      ...process.env,
      // Child CLIs use their own HTTP client, outside the test process's mock.
      DO_NOT_TRACK: '1',
      HERMES_HOME: home,
      CLAUDE_CONFIG_DIR: join(root, 'claude'),
      CLAUDE_PLUGIN_ROOT: repo,
      CLAUDE_MEM_DATA_DIR: join(root, 'worker'),
    },
    encoding: 'utf8',
    timeout: 30_000,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

describe('Hermes dedicated command', () => {
  const builtCli = join(repo, 'dist/npx-cli/index.js');
  it.skipIf(!existsSync(builtCli))('reads a profile through the packaged Node CLI', () => {
    const result = run(['status'], 'node', builtCli);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Selected memory provider: honcho');
    expect(existsSync(join(root, 'worker', 'telemetry.json'))).toBe(false);
  });

  it.each([
    ['install'],
    ['install', '--mcp-only'],
    ['install', '--project-cwd', 'relative'],
    ['install', '--mcp-only', '--project-cwd', 'relative'],
    ['install', '--mcp-only', '--project-cwd'],
    ['install', '--mcp-only', '--unknown'],
    ['uninstall', '--mcp-only'],
    ['status', '--mcp-only'],
    ['install', 'unexpected'],
    ['unsupported'],
  ])('rejects invalid arguments before touching the selected profile: %j', (...args) => {
    const result = run(args);
    expect(result.status).toBe(1);
    expect(readFileSync(join(home, 'config.yaml'), 'utf8')).toBe(originalConfig);
    expect(readdirSync(home).sort()).toEqual(['MEMORY.md', 'config.yaml']);
  });

  it('rejects missing directories and files as the project cwd without editing config', () => {
    for (const cwd of [join(root, 'missing'), join(home, 'config.yaml')]) {
      expect(run(['install', '--mcp-only', '--project-cwd', cwd]).status).toBe(1);
      expect(readFileSync(join(home, 'config.yaml'), 'utf8')).toBe(originalConfig);
      expect(existsSync(join(home, 'plugins'))).toBe(false);
    }
  });

  it('routes MCP-only setup and disconnect through the shared installer', () => {
    const args = ['install', '--mcp-only', '--project-cwd', project];
    const installed = run(args);
    expect(installed.status).toBe(0);
    const first = readFileSync(join(home, 'config.yaml'), 'utf8');
    const config = Bun.YAML.parse(first) as any;
    expect(config.memory.provider).toBe('honcho');
    expect(config.mcp_servers['claude-mem'].cwd).toBe(project);
    expect(existsSync(join(home, 'plugins/claude-mem/__init__.py'))).toBe(false);
    const status = run(['status']);
    expect(status.status).toBe(0);
    expect(status.stdout).toContain(`Hermes profile home: ${home}`);
    expect(status.stdout).toContain('Selected memory provider: honcho');
    expect(status.stdout).toContain('Claude-Mem MCP entry: configured');
    expect(status.stdout).toContain('native Claude-Mem provider is inactive');
    expect(readFileSync(join(home, 'config.yaml'), 'utf8')).toBe(first);
    expect(run(args).status).toBe(0);
    expect(readFileSync(join(home, 'config.yaml'), 'utf8')).toBe(first);
    expect(run(['uninstall']).status).toBe(0);
    expect(readFileSync(join(home, 'config.yaml'), 'utf8')).toBe(originalConfig);
    expect(readFileSync(join(home, 'MEMORY.md'), 'utf8')).toBe('Keep native memories.');
  });

  it('flags an incomplete native provider without changing the profile', () => {
    const config = 'memory:\n  provider: claude-mem\n';
    writeFileSync(join(home, 'config.yaml'), config);
    const status = run(['status']);
    expect(status.status).toBe(1);
    expect(status.stdout).toContain('Selected memory provider: claude-mem');
    expect(status.stderr).toContain('the provider files are incomplete');
    expect(readFileSync(join(home, 'config.yaml'), 'utf8')).toBe(config);
    expect(readdirSync(home).sort()).toEqual(['MEMORY.md', 'config.yaml']);
  });

  it('reads inline Hermes configuration and distinguishes a disabled MCP connection', () => {
    const config = 'memory: { provider: honcho }\nmcp_servers: { claude-mem: { enabled: false } }\n';
    writeFileSync(join(home, 'config.yaml'), config);
    const status = run(['status']);
    expect(status.status).toBe(0);
    expect(status.stdout).toContain('Selected memory provider: honcho');
    expect(status.stdout).toContain('Claude-Mem MCP entry: disabled');
    expect(readFileSync(join(home, 'config.yaml'), 'utf8')).toBe(config);
  });
});
