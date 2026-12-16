import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { spawnSync } from 'child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { buildSync } from 'esbuild';

const repoRoot = join(__dirname, '..', '..');

// printHelp() reads the package version relative to dist/npx-cli/, so run a
// bundle laid out like the published package instead of the TypeScript source.
const packageRoot = mkdtempSync(join(tmpdir(), 'claude-mem-help-pkg-'));
const cliEntry = join(packageRoot, 'dist', 'npx-cli', 'index.js');
const cliBundleEntry = join(packageRoot, 'dist', 'npx-cli', 'cli.js');
const prodGuardDir = join(packageRoot, 'prod-guard');
const prodGuardEntry = join(prodGuardDir, 'index.js');

beforeAll(() => {
  mkdirSync(join(packageRoot, 'dist', 'npx-cli'), { recursive: true });
  copyFileSync(join(repoRoot, 'package.json'), join(packageRoot, 'package.json'));
  const pluginScripts = join(packageRoot, 'plugin', 'scripts');
  mkdirSync(pluginScripts, { recursive: true });
  writeFileSync(join(pluginScripts, 'mcp-server.cjs'), "console.log('MCP fixture started');\n");
  const cliBuild = spawnSync(
    process.execPath,
    ['build', join(repoRoot, 'src', 'npx-cli', 'index.ts'), '--target', 'node', '--outfile', cliBundleEntry],
    { encoding: 'utf-8', cwd: repoRoot, timeout: 120_000 },
  );
  if (cliBuild.status !== 0) {
    const detail = cliBuild.stderr;
    throw new Error(`bundling the CLI failed: ${detail}`);
  }
  const guardBuild = spawnSync(
    process.execPath,
    ['build', join(repoRoot, 'src', 'npx-cli', 'guard-entry.ts'), '--target', 'node', '--outfile', cliEntry, '--external', './cli.js'],
    { encoding: 'utf-8', cwd: repoRoot, timeout: 120_000 },
  );
  if (guardBuild.status !== 0) {
    const detail = guardBuild.stderr;
    throw new Error(`bundling the CLI guard failed: ${detail}`);
  }
  // Guard built with the production esbuild settings (same target, minification and banner).
  mkdirSync(prodGuardDir, { recursive: true });
  buildSync({
    entryPoints: [join(repoRoot, 'src', 'npx-cli', 'guard-entry.ts')],
    bundle: true,
    platform: 'node',
    target: 'node18',
    format: 'esm',
    outfile: prodGuardEntry,
    minify: true,
    logLevel: 'error',
    banner: { js: '#!/usr/bin/env node\n' },
    external: ['./cli.js'],
  });
  writeFileSync(join(prodGuardDir, 'cli.js'),
    "import { writeFileSync } from 'node:fs';\n"
    + "writeFileSync(process.env.CLAUDE_MEM_GUARD_CLI_MARKER ?? 'cli-loaded.marker', 'loaded');\n");
});

afterAll(() => {
  rmSync(packageRoot, { recursive: true, force: true });
});

function runCli(args: string[]) {
  // Isolated HOME so a regression that runs the real command cannot touch a real install.
  const home = mkdtempSync(join(tmpdir(), 'claude-mem-help-'));
  // Drop inherited pointers at a real install so every path resolves inside the temp home.
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    // Devin keeps its config under %APPDATA% on Windows.
    APPDATA: join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(home, 'AppData', 'Local'),
    CLAUDE_CONFIG_DIR: join(home, '.claude'),
    CODEX_HOME: join(home, '.codex'),
    CLAUDE_MEM_DATA_DIR: join(home, '.claude-mem'),
    // A regression that runs a command cannot reach a configured worker.
    CLAUDE_MEM_WORKER_PORT: '1',
    CLAUDE_MEM_WORKER_URL: 'http://127.0.0.1:1',
    // Bun's transpiler cache lands in ~/Library/Caches/bun on macOS; it is not CLI output.
    BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0',
  };
  delete env.CLAUDE_MEM_WORKER_SCRIPT_PATH;
  delete env.CLAUDE_PLUGIN_ROOT;
  delete env.KIMI_CODE_HOME;
  delete env.PI_CODING_AGENT_DIR;
  delete env.CLAUDE_MEM_T3CODE_SETTINGS_PATH;
  delete env.T3CODE_HOME;
  try {
    const result = spawnSync(process.execPath, [cliEntry, ...args], {
      encoding: 'utf-8',
      timeout: 30_000,
      stdin: 'ignore',
      cwd: home,
      env,
    });
    // Bun itself creates ~/.bun for its runtime cache; that is not CLI output.
    return { ...result, homeEntries: readdirSync(home).filter((entry) => entry !== '.bun') };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

describe('npx CLI subcommand --help', () => {
  it('keeps the guard entry minimal and loadable before Node 20 APIs', () => {
    const guard = readFileSync(cliEntry, 'utf-8');
    // The production guard is ~1 KB; 8 KB leaves headroom for message changes
    // while failing if the CLI bundle (~2.6 MB) is ever inlined into the entry.
    expect(statSync(cliEntry).size).toBeLessThan(8 * 1024);
    expect(guard).toContain('./cli.js');
    expect(guard).toMatch(/import\(/);
    expect(guard).not.toMatch(/import\s*\{[^}]*\}\s*from\s*["'](?:node:)?[a-z_/]+/);
  });

  it('refuses an unsupported runtime with exit 78 before loading the CLI bundle', () => {
    const dir = mkdtempSync(join(tmpdir(), 'claude-mem-guard-'));
    const home = join(dir, 'home');
    mkdirSync(home, { recursive: true });
    const marker = join(dir, 'cli-loaded.marker');
    const preload = join(dir, 'preload.mjs');
    // Node 18 has no util.styleText, which is what makes the CLI bundle fail to link.
    writeFileSync(preload,
      "import { createRequire, syncBuiltinESMExports } from 'node:module';\n"
      + "createRequire(import.meta.url)('node:util').styleText = undefined; syncBuiltinESMExports();\n"
      + "Object.defineProperty(process, 'versions', { value: { ...process.versions, node: '18.19.1' }, configurable: true });\n");
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      CLAUDE_MEM_DATA_DIR: join(home, '.claude-mem'),
      CLAUDE_MEM_WORKER_PORT: '1',
      CLAUDE_MEM_WORKER_URL: 'http://127.0.0.1:1',
      BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0',
      CLAUDE_MEM_GUARD_CLI_MARKER: marker,
    };
    try {
      const result = spawnSync('node', ['--import', pathToFileURL(preload).href, prodGuardEntry, '--version'], {
        encoding: 'utf-8',
        timeout: 30_000,
        stdin: 'ignore',
        cwd: home,
        env,
      });
      expect(result.status).toBe(78);
      expect(result.stdout).toBe('');
      expect(result.stderr).toContain('^20.19.0 || >=22.12.0');
      expect(result.stderr).toContain('18.19.1');
      expect(existsSync(marker)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('loads the CLI under Bun even when Bun reports a Node-compat version outside the Node range', () => {
    // Bun 1.2.16 and 1.2.17 report process.versions.node 22.6.0; the browser setup
    // resume runs this CLI under Bun (src/services/setup/resume-installer.ts).
    const dir = mkdtempSync(join(tmpdir(), 'claude-mem-guard-bun-'));
    const marker = join(dir, 'cli-loaded.marker');
    const preload = join(dir, 'preload.mjs');
    writeFileSync(preload,
      "Object.defineProperty(process, 'versions', { value: { ...process.versions, node: '22.6.0' }, configurable: true });\n");
    try {
      const result = spawnSync(process.execPath, ['--preload', preload, prodGuardEntry, '--version'], {
        encoding: 'utf-8',
        timeout: 30_000,
        stdin: 'ignore',
        cwd: dir,
        env: { ...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0', CLAUDE_MEM_GUARD_CLI_MARKER: marker },
      });
      expect(result.stderr).not.toContain('22.6.0');
      expect(result.status).toBe(0);
      expect(existsSync(marker)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  for (const [index, sub] of ['install', 'update', 'upgrade', 'uninstall', 'remove', 'repair', 'prune', 'start', 'stop', 'restart', 'adopt', 'cleanup'].entries()) {
    const flag = index % 2 === 0 ? '--help' : '-h';
    it(`${sub} ${flag} prints help and does not run the command`, () => {
      const r = runCli([sub, flag]);
      expect(r.status).toBe(0);
      expect(r.stdout).toContain('Install Commands');
      expect(r.stdout).not.toContain('Stopped running worker');
      expect(r.stdout).not.toContain('Uninstall');
      expect(r.stdout).not.toContain('Cache root:');
      expect(r.homeEntries).toEqual([]);
      if (sub === 'prune') {
        expect(r.stdout).toContain('prune [--dry-run] [--keep <n>] [--npx]');
      }
      if (sub === 'install') {
        expect(r.stdout).toContain('prints the docker compose command');
        expect(r.stdout).toContain('only when CLAUDE_MEM_SERVER_DATABASE_URL is set');
        expect(r.stdout).toContain('set CLAUDE_MEM_SERVER_DATABASE_URL before running npx claude-mem server keys rotate');
        expect(r.stdout).not.toContain('brings up Docker');
        expect(r.stdout).not.toContain('generates an API key');
        expect(r.stdout).not.toContain('injects the IDE MCP config');
      }
    });
  }

  // The flag can also follow a verb, e.g. `kimi uninstall --help`.
  for (const [index, command] of [
    ['memory', 'ingest'],
    ['telemetry', 'disable'],
    ['kimi', 'uninstall'],
    ['hermes', 'uninstall'],
    ['devin', 'uninstall'],
    ['zcode', 'uninstall'],
    ['kiro', 'uninstall'],
    ['mcode', 'uninstall'],
    ['muse-code'],
    ['muse-code', 'uninstall'],
    ['atomcode'],
    ['atomcode', 'uninstall'],
    ['antigravity-cli', 'uninstall'],
    ['pi', 'uninstall'],
    ['project', 'merge', 'a', 'b'],
    ['backup', 'run'],
    ['restore', 'snap.db'],
    ['server', 'start'],
    ['worker', 'start'],
    ['transcript', 'watch'],
    ['status'],
    ['doctor'],
    ['hook', 'cursor'],
    ['t3code', 'uninstall'],
    ['t3-code', 'status'],
    ['t3', 'uninstall'],
  ].entries()) {
    const flag = index % 2 === 0 ? '--help' : '-h';
    it(`${command.join(' ')} ${flag} prints help and does not run the command`, () => {
      const r = runCli([...command, flag]);
      expect(r.status).toBe(0);
      expect(r.stdout).toContain('Install Commands');
      expect(r.homeEntries).toEqual([]);
    });
  }

  it('mcp --help prints help without launching the packaged stdio server', () => {
    const r = runCli(['mcp', '--help']);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('Install Commands');
    expect(r.stdout).not.toContain('MCP fixture started');
    expect(r.homeEntries).toEqual([]);
  });

  it('mcp without a help flag still launches the packaged stdio server', () => {
    const r = runCli(['mcp']);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('MCP fixture started');
  });
});
