import { afterEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'fs';
import { homedir, tmpdir } from 'os';
import path from 'path';
import * as realInstallPathsModule from '../../src/services/integrations/install-paths.js';
import {
  buildKiroHooksFile,
  checkKiroStatus,
  handleKiroCommand,
  installKiroHooks,
  isClaudeMemKiroHooksFile,
  kiroHooksPath,
  kiroMcpConfigPath,
  readKiroStatus,
  uninstallKiroHooks,
} from '../../src/services/integrations/KiroHooksInstaller.js';

const realInstallPathsSnapshot = { ...realInstallPathsModule };

let scratch: string | undefined;

afterEach(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  scratch = undefined;
  mock.restore();
});

// Every test writes under a temp home; the real ~/.kiro is never touched.
function scratchPaths(dirName = 'kiro-install-test-'): { hooksPath: string; mcpPath: string } {
  scratch = mkdtempSync(path.join(tmpdir(), dirName));
  return { hooksPath: kiroHooksPath(scratch), mcpPath: kiroMcpConfigPath(scratch) };
}

function writeFile(filePath: string, text: string): string {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, text);
  return text;
}

const readJson = (filePath: string) => JSON.parse(readFileSync(filePath, 'utf-8'));
const backups = (filePath: string) => readdirSync(path.dirname(filePath)).filter((name) => name.startsWith(`${path.basename(filePath)}.bak-`));
const quiet = () => {
  spyOn(console, 'log').mockImplementation(() => {});
  return spyOn(console, 'error').mockImplementation(() => {});
};

function withInstallPaths(overrides: Partial<typeof realInstallPathsModule>, run: () => void): void {
  mock.module('../../src/services/integrations/install-paths.js', () => ({ ...realInstallPathsSnapshot, ...overrides }));
  try {
    run();
  } finally {
    mock.module('../../src/services/integrations/install-paths.js', () => realInstallPathsSnapshot);
  }
}

const BUN = '/usr/local/bin/bun';
const WORKER = '/plugin/scripts/worker-service.cjs';
const FOREIGN_HOOKS = JSON.stringify({
  version: 'v1',
  hooks: [{ name: 'lint', trigger: 'PostToolUse', action: { type: 'command', command: 'npm run lint' } }],
}, null, 2);

describe('Kiro paths', () => {
  test('are ~/.kiro/hooks/claude-mem.json and ~/.kiro/settings/mcp.json', () => {
    expect(kiroHooksPath()).toBe(path.join(homedir(), '.kiro', 'hooks', 'claude-mem.json'));
    expect(kiroMcpConfigPath()).toBe(path.join(homedir(), '.kiro', 'settings', 'mcp.json'));
  });
});

describe('buildKiroHooksFile', () => {
  test('wires SessionStart, UserPromptSubmit, PostToolUse and Stop, in the Kiro v1 schema, with no matcher', () => {
    const file = buildKiroHooksFile(BUN, WORKER);
    expect(file).toEqual({
      version: 'v1',
      hooks: [
        { name: 'claude-mem context', description: 'Managed by claude-mem', trigger: 'SessionStart', action: { type: 'command', command: `"${BUN}" "${WORKER}" hook kiro context` }, timeout: 60 },
        { name: 'claude-mem session-init', description: 'Managed by claude-mem', trigger: 'UserPromptSubmit', action: { type: 'command', command: `"${BUN}" "${WORKER}" hook kiro session-init` }, timeout: 15 },
        { name: 'claude-mem observation', description: 'Managed by claude-mem', trigger: 'PostToolUse', action: { type: 'command', command: `"${BUN}" "${WORKER}" hook kiro observation` }, timeout: 120 },
        { name: 'claude-mem library-output', description: 'Managed by claude-mem', trigger: 'Stop', action: { type: 'command', command: `"${BUN}" "${WORKER}" hook kiro library-output` }, timeout: 15 },
      ],
    });
  });

  test('claims every file it writes, with bare, spaced POSIX and Windows runtime paths', () => {
    for (const [bun, worker] of [
      ['bun', WORKER],
      ['/Users/a b/.bun/bin/bun', '/Users/a b/plugin dir/scripts/worker-service.cjs'],
      ['C:\\Users\\a b\\.bun\\bin\\bun.exe', 'C:\\Users\\a b\\plugin\\scripts\\worker-service.cjs'],
    ]) {
      expect(isClaudeMemKiroHooksFile(buildKiroHooksFile(bun, worker))).toBe(true);
    }
  });

  test('does not claim a foreign or partly foreign file', () => {
    const ours = buildKiroHooksFile(BUN, WORKER);
    const foreignHook = JSON.parse(FOREIGN_HOOKS).hooks[0];
    for (const json of [
      JSON.parse(FOREIGN_HOOKS),
      { ...ours, hooks: [...ours.hooks, foreignHook] },
      { ...ours, version: 'v2' },
      { version: 'v1', hooks: [] },
      { version: 'v1' },
      null,
      [],
      { version: 'v1', hooks: [{ ...ours.hooks[0], action: { type: 'command', command: `"${BUN}" "${WORKER}" hook kiro observation && rm -rf x` } }] },
      { version: 'v1', hooks: [{ ...ours.hooks[0], action: { type: 'command', command: `"${BUN}" "${WORKER}" hook cursor observation` } }] },
      { version: 'v1', hooks: [{ ...ours.hooks[0], action: { type: 'command', command: `"${BUN}" "${WORKER}" hook kiro summarize` } }] },
    ]) {
      expect(isClaudeMemKiroHooksFile(json)).toBe(false);
    }
  });
});

describe('installKiroHooks', () => {
  test('a fresh install writes the hooks file and an mcp.json with only claude-mem', () => {
    quiet();
    const { hooksPath, mcpPath } = scratchPaths();
    expect(installKiroHooks(hooksPath, mcpPath)).toBe(0);
    const file = readJson(hooksPath);
    expect(isClaudeMemKiroHooksFile(file)).toBe(true);
    expect(file.hooks.map((hook: { trigger: string }) => hook.trigger)).toEqual(['SessionStart', 'UserPromptSubmit', 'PostToolUse', 'Stop']);
    const mcp = readJson(mcpPath);
    expect(Object.keys(mcp.mcpServers)).toEqual(['claude-mem']);
    expect(String(mcp.mcpServers['claude-mem'].args[0])).toContain('mcp-server.cjs');
    expect(backups(mcpPath)).toEqual([]);
  });

  test('a repeat install gives the same files and one MCP entry', () => {
    quiet();
    const { hooksPath, mcpPath } = scratchPaths();
    expect(installKiroHooks(hooksPath, mcpPath)).toBe(0);
    const hooksText = readFileSync(hooksPath, 'utf-8');
    const mcpText = readFileSync(mcpPath, 'utf-8');
    expect(installKiroHooks(hooksPath, mcpPath)).toBe(0);
    expect(readFileSync(hooksPath, 'utf-8')).toBe(hooksText);
    expect(readFileSync(mcpPath, 'utf-8')).toBe(mcpText);
  });

  test('keeps other MCP servers and backs mcp.json up once per day, owner-only', () => {
    quiet();
    const { hooksPath, mcpPath } = scratchPaths();
    writeFile(mcpPath, JSON.stringify({ mcpServers: { github: { command: 'gh-mcp' } }, other: 1 }));
    chmodSync(mcpPath, 0o644);
    expect(installKiroHooks(hooksPath, mcpPath)).toBe(0);
    expect(installKiroHooks(hooksPath, mcpPath)).toBe(0);
    const mcp = readJson(mcpPath);
    expect(mcp.other).toBe(1);
    expect(mcp.mcpServers.github).toEqual({ command: 'gh-mcp' });
    expect(mcp.mcpServers['claude-mem']).toBeTruthy();
    const written = backups(mcpPath);
    expect(written).toHaveLength(1);
    expect(written[0]).toMatch(/^mcp\.json\.bak-\d{8}$/);
    if (process.platform !== 'win32') {
      expect(statSync(path.join(path.dirname(mcpPath), written[0])).mode & 0o777).toBe(0o600);
    }
    expect(readJson(path.join(path.dirname(mcpPath), written[0]))).toEqual({ mcpServers: { github: { command: 'gh-mcp' } }, other: 1 });
  });

  test('reads an mcp.json that starts with a BOM', () => {
    quiet();
    const { hooksPath, mcpPath } = scratchPaths();
    writeFile(mcpPath, `\uFEFF${JSON.stringify({ mcpServers: { github: { command: 'gh-mcp' } } })}`);
    expect(installKiroHooks(hooksPath, mcpPath)).toBe(0);
    expect(readJson(mcpPath).mcpServers.github).toEqual({ command: 'gh-mcp' });
  });

  test.each([
    ['corrupt', '{ not json'],
    ['an array', '[]'],
    ['mcpServers not an object', JSON.stringify({ mcpServers: [] })],
  ])('refuses an mcp.json that is %s, leaves it unchanged, and still writes the hooks', (_label, content) => {
    const errors = quiet();
    const { hooksPath, mcpPath } = scratchPaths();
    writeFile(mcpPath, content);
    expect(installKiroHooks(hooksPath, mcpPath)).toBe(1);
    expect(readFileSync(mcpPath, 'utf-8')).toBe(content);
    expect(isClaudeMemKiroHooksFile(readJson(hooksPath))).toBe(true);
    expect(errors.mock.calls.flat().join('\n')).toContain(mcpPath);
  });

  test.each([
    ['foreign', FOREIGN_HOOKS],
    ['corrupt', '{ not json'],
  ])('refuses a %s claude-mem.json and leaves it byte-identical', (_label, content) => {
    const errors = quiet();
    const { hooksPath, mcpPath } = scratchPaths();
    writeFile(hooksPath, content);
    expect(installKiroHooks(hooksPath, mcpPath)).toBe(1);
    expect(readFileSync(hooksPath, 'utf-8')).toBe(content);
    expect(existsSync(mcpPath)).toBe(false);
    expect(errors.mock.calls.flat().join('\n')).toContain(hooksPath);
  });

  test('quotes a Bun and worker path with spaces, and uninstall still recognises the file', () => {
    quiet();
    const { hooksPath, mcpPath } = scratchPaths('kiro install test with spaces-');
    const spacedBun = path.join(scratch!, 'bun dir', 'bun');
    const spacedWorker = path.join(scratch!, 'plugin dir', 'scripts', 'worker-service.cjs');
    withInstallPaths({ getBunAbsolutePath: () => spacedBun, getWorkerServiceAbsolutePath: () => spacedWorker }, () => {
      expect(installKiroHooks(hooksPath, mcpPath)).toBe(0);
    });
    expect(readJson(hooksPath).hooks[2].action.command).toBe(`"${spacedBun}" "${spacedWorker}" hook kiro observation`);
    expect(readKiroStatus(hooksPath, mcpPath).status).toBe('installed');
    expect(uninstallKiroHooks(hooksPath, mcpPath)).toBe(0);
    expect(existsSync(hooksPath)).toBe(false);
  });

  test('exits 1 without writing when worker-service.cjs is not found', () => {
    const errors = quiet();
    const { hooksPath, mcpPath } = scratchPaths();
    withInstallPaths({ getWorkerServiceAbsolutePath: () => null }, () => {
      expect(installKiroHooks(hooksPath, mcpPath)).toBe(1);
    });
    expect(existsSync(hooksPath)).toBe(false);
    expect(existsSync(mcpPath)).toBe(false);
    expect(errors.mock.calls.flat().join('\n')).toContain('worker-service.cjs');
  });
});

describe('uninstallKiroHooks', () => {
  test('deletes our hooks file and only the claude-mem MCP entry', () => {
    quiet();
    const { hooksPath, mcpPath } = scratchPaths();
    writeFile(mcpPath, JSON.stringify({ mcpServers: { github: { command: 'gh-mcp' } } }));
    expect(installKiroHooks(hooksPath, mcpPath)).toBe(0);
    expect(uninstallKiroHooks(hooksPath, mcpPath)).toBe(0);
    expect(existsSync(hooksPath)).toBe(false);
    expect(readJson(mcpPath)).toEqual({ mcpServers: { github: { command: 'gh-mcp' } } });
  });

  test('leaves a foreign claude-mem.json in place and reports it', () => {
    const errors = quiet();
    const { hooksPath, mcpPath } = scratchPaths();
    writeFile(hooksPath, FOREIGN_HOOKS);
    expect(uninstallKiroHooks(hooksPath, mcpPath)).toBe(1);
    expect(readFileSync(hooksPath, 'utf-8')).toBe(FOREIGN_HOOKS);
    expect(errors.mock.calls.flat().join('\n')).toContain(hooksPath);
  });

  test('a corrupt mcp.json still lets uninstall delete the hooks file, and reports the failure', () => {
    quiet();
    const { hooksPath, mcpPath } = scratchPaths();
    expect(installKiroHooks(hooksPath, mcpPath)).toBe(0);
    writeFileSync(mcpPath, '{ not json');
    expect(uninstallKiroHooks(hooksPath, mcpPath)).toBe(1);
    expect(existsSync(hooksPath)).toBe(false);
    expect(readFileSync(mcpPath, 'utf-8')).toBe('{ not json');
  });

  test('exits 0 and says not installed when nothing is installed', () => {
    const log = spyOn(console, 'log').mockImplementation(() => {});
    spyOn(console, 'error').mockImplementation(() => {});
    const { hooksPath, mcpPath } = scratchPaths();
    expect(uninstallKiroHooks(hooksPath, mcpPath)).toBe(0);
    expect(log.mock.calls.flat().join('\n')).toContain('not installed');
    expect(existsSync(path.join(scratch!, '.kiro'))).toBe(false);
  });
});

describe('readKiroStatus', () => {
  test('installed with our file, not installed without one, foreign with another file', () => {
    quiet();
    const { hooksPath, mcpPath } = scratchPaths();
    expect(readKiroStatus(hooksPath, mcpPath).status).toBe('not-installed');
    expect(installKiroHooks(hooksPath, mcpPath)).toBe(0);
    expect(readKiroStatus(hooksPath, mcpPath)).toEqual({ status: 'installed', detail: hooksPath });
    writeFileSync(hooksPath, FOREIGN_HOOKS);
    expect(readKiroStatus(hooksPath, mcpPath)).toEqual({ status: 'foreign', detail: hooksPath });
    writeFileSync(hooksPath, '{ not json');
    expect(readKiroStatus(hooksPath, mcpPath).status).toBe('foreign');
  });

  test.each([
    ['missing', undefined],
    ['corrupt', '{ not json'],
    ['without the claude-mem server', JSON.stringify({ mcpServers: { github: { command: 'gh-mcp' } } })],
  ])('is incomplete when our hooks are there and mcp.json is %s, and does not throw', (_label, content) => {
    quiet();
    const { hooksPath, mcpPath } = scratchPaths();
    expect(installKiroHooks(hooksPath, mcpPath)).toBe(0);
    if (content === undefined) rmSync(mcpPath);
    else writeFileSync(mcpPath, content);
    const status = readKiroStatus(hooksPath, mcpPath);
    expect(status.status).toBe('incomplete');
    expect(status.detail).toContain(mcpPath);
    expect(checkKiroStatus(hooksPath, mcpPath)).toBe(1);
  });

  test('checkKiroStatus exits 0 only when installed', () => {
    quiet();
    const { hooksPath, mcpPath } = scratchPaths();
    expect(installKiroHooks(hooksPath, mcpPath)).toBe(0);
    expect(checkKiroStatus(hooksPath, mcpPath)).toBe(0);
  });
});

describe('handleKiroCommand', () => {
  test('prints usage for help and fails on an unknown subcommand', async () => {
    const log = spyOn(console, 'log').mockImplementation(() => {});
    expect(await handleKiroCommand(undefined, [])).toBe(0);
    expect(await handleKiroCommand('help', [])).toBe(0);
    expect(await handleKiroCommand('bogus', [])).toBe(1);
    expect(log.mock.calls.flat().join('\n')).toContain('Usage: claude-mem kiro <install|uninstall|status>');
  });
});

// A real `hook kiro <event>` run, in its own process with a temp HOME and data
// dir, against a worker port where nothing listens.
describe('Kiro hooks during a worker outage', () => {
  const entry = path.resolve(import.meta.dir, '../../src/services/worker-service.ts');
  const fixture = JSON.parse(readFileSync(path.join(import.meta.dir, '..', 'fixtures', 'hosts', 'kiro-hooks.json'), 'utf-8'));

  async function freePort(): Promise<number> {
    const server = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } });
    const port = server.port;
    server.stop(true);
    return port;
  }

  function filesUnder(dir: string): string[] {
    return readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)));
  }

  async function setup() {
    const root = mkdtempSync(path.join(tmpdir(), 'kiro-outage-'));
    scratch = root;
    const dataDir = path.join(root, 'data');
    const project = path.join(root, 'kiro probe ws');
    mkdirSync(dataDir);
    mkdirSync(project);
    const port = await freePort();
    writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({
      CLAUDE_MEM_WORKER_HOST: '127.0.0.1',
      CLAUDE_MEM_WORKER_PORT: String(port),
      // Nothing may start a worker here: the outage must hold for the whole run.
      CLAUDE_MEM_WORKER_AUTOSTART: 'false',
      CLAUDE_MEM_AUTO_UPDATE: 'false',
    }));
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined && !key.startsWith('CLAUDE_MEM_') && key !== 'CLAUDE_PROJECT_DIR') env[key] = value;
    }
    Object.assign(env, {
      HOME: root,
      USERPROFILE: root,
      CLAUDE_MEM_DATA_DIR: dataDir,
      CLAUDE_CONFIG_DIR: path.join(root, 'claude'),
      CLAUDE_MEM_TELEMETRY: '0',
      DO_NOT_TRACK: '1',
    });
    // A string payload is written as raw stdin text, anything else as JSON.
    const runHook = async (event: string, payload: Record<string, unknown> | string) => {
      const child = Bun.spawn([process.execPath, entry, 'hook', 'kiro', event], {
        cwd: project, env, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe',
      });
      child.stdin.write(typeof payload === 'string' ? payload : JSON.stringify({ ...payload, cwd: project }));
      child.stdin.end();
      const [stdout, status] = await Promise.all([new Response(child.stdout).text(), child.exited]);
      return { stdout, status };
    };
    return { dataDir, port, runHook };
  }

  test('with a worker listening, the observation reaches it as a live handoff', async () => {
    const { port, runHook } = await setup();
    const requests: { path: string; body: any }[] = [];
    const worker = Bun.serve({ hostname: '127.0.0.1', port, async fetch(request) {
      const text = await request.text();
      requests.push({ path: new URL(request.url).pathname, body: text ? JSON.parse(text) : undefined });
      return new Response('{}', { headers: { 'content-type': 'application/json' } });
    } });
    try {
      const payload = fixture.payloads.PostToolUseExecuteBash;
      const result = await runHook('observation', payload);
      expect(result.status).toBe(0);
      expect(result.stdout).toBe('');
      const handoff = requests.find((request) => request.path === '/api/sessions/observations');
      expect(handoff?.body.contentSessionId).toBe(payload.session_id);
      expect(handoff?.body.tool_name).toBe('Bash');
      expect(handoff?.body.platformSource).toBe('kiro');
    } finally {
      worker.stop(true);
    }
  }, 30_000);

  test('observation exits 0 with no output and writes no work to disk when no worker listens', async () => {
    const { dataDir, runHook } = await setup();
    const result = await runHook('observation', fixture.payloads.PostToolUseExecuteBash);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('');
    // No spool, queue or outbox file holds the event for a later replay.
    const marker = fixture.payloads.PostToolUseExecuteBash.tool_input.description;
    const holders = filesUnder(dataDir).filter((file) => readFileSync(path.join(dataDir, file), 'utf-8').includes(marker));
    expect(holders).toEqual([]);
  }, 30_000);

  test('session-init and context exit 0 and print nothing that blocks or pollutes the prompt', async () => {
    const { runHook } = await setup();
    const prompt = await runHook('session-init', fixture.payloads.UserPromptSubmit);
    expect(prompt.status).toBe(0);
    expect(prompt.stdout).toBe('');
    const context = await runHook('context', fixture.payloads.SessionStart);
    expect(context.status).toBe(0);
    expect(context.stdout).not.toContain('hookSpecificOutput');
  }, 30_000);

  test('a payload without session_id, and non-JSON stdin, exit 0 with no output', async () => {
    const { runHook } = await setup();
    const { session_id: _s, ...noSession } = fixture.payloads.PostToolUseExecuteBash;
    const missing = await runHook('observation', noSession);
    expect(missing.status).toBe(0);
    expect(missing.stdout).toBe('');
    for (const raw of ['not json', '']) {
      const result = await runHook('observation', raw);
      expect(result.status).toBe(0);
      expect(result.stdout).toBe('');
    }
  }, 30_000);
});
