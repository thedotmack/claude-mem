/**
 * `claude-mem` on-PATH hook launcher (plan-17 #3605, Hook Wrapper Contract).
 *
 * Claude Code runs every hook in exec form, with no shell:
 *   { "command": "claude-mem", "args": ["hook", "claude-code", "<event>"] }
 * This launcher's only job is to find the installed plugin root, run
 * `<root>/scripts/worker-service.cjs <args…>` under Bun with the same argv
 * (plus the hook's stdin for `hook`, which runs the hook-only
 * `<root>/scripts/hook-service.cjs` instead when the plugin ships it), and fail open (exit 0 + one stderr line)
 * on hook failures. The local messages command returns its actual status. Subcommands are never interpreted here, so new worker
 * subcommands work without recompiling the on-PATH binary.
 *
 * VERSION-STABLE: the compiled binary sits on PATH and is not refreshed by
 * marketplace auto-update, so it must carry no claude-mem logic that changes
 * between releases. Every block below is a port of an existing shell-free
 * resolver or of plugin/scripts/bun-runner.js — no handlers, no HTTP, and no
 * imports from the worker, hook handlers or shared worker helpers (Phase 6
 * sweep greps this directory for those paths).
 * Bump LAUNCHER_PROTOCOL (src/launcher/launcher-protocol.ts) when the
 * launcher's contract with hooks.json or the installer changes, or when a fix
 * here must reach launchers already compiled onto PATH.
 *
 * Runs as `bun`/`node plugin/scripts/claude-mem-launcher.cjs` and as a
 * `bun build --compile` binary (process.argv[0..1] is runtime + entry in both).
 */
import { spawn, type SpawnOptions } from 'child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'fs';
import { homedir } from 'os';
import { basename, dirname, join, resolve } from 'path';
import { LAUNCHER_PROTOCOL } from './launcher-protocol.js';
import { buildCmdWrapperInvocation } from './cmd-quote.js';
import { bunVersionHonoursBunBeBun } from './bun-be-bun-support.js';
import { findBun } from './bun-runtime.js';
import { expandHome } from '../shared/expand-home.js';

const IS_WINDOWS = process.platform === 'win32';
const STDIN_COLLECTION_TIMEOUT_MS = 5000;
const USAGE_TEXT = 'usage: claude-mem hook <platform> <event> | claude-mem <worker-service subcommand> | claude-mem --version';
const isMessagesCommand = process.argv[2] === 'messages';
const FORWARDED_SIGNALS: NodeJS.Signals[] = ['SIGTERM', 'SIGINT', 'SIGHUP'];

/**
 * Fail-open exit, matching hookCommand() in the CLI hook pipeline: an unexpected claude-mem
 * failure never blocks the user. Exit 2 means "block" to Claude Code (dropped
 * prompt, denied tool, Stop re-wake loop), so a hook never exits 2.
 */
function exitOnLauncherFailure(reason: string, exitCode = 1): never {
  if (isMessagesCommand) {
    process.stderr.write(`claude-mem: ${reason}\n`);
    process.exit(exitCode);
  }
  process.stderr.write(`claude-mem: ${reason}, continuing without memory\n`);
  process.exit(0);
}

// ---------------------------------------------------------------------------
// Plugin root resolution. Ported from buildCodexWindowsCommand and
// buildMcpNodeLauncher in src/build/hook-shell-template.ts. Order:
// $CLAUDE_PLUGIN_ROOT, $PLUGIN_ROOT, version-sorted cache (orphans skipped),
// then the marketplace install dir.
// ---------------------------------------------------------------------------

function resolveClaudeConfigDirectory(): string {
  return process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
}

// parseVersionTriple/compareCacheVersionNamesDescending mirror
// compareVersionsDescending in the shared worker helpers: highest
// major.minor.patch first, a release ahead of a prerelease at the same base.
// Every resolver ranking candidates identically (by version, never mtime) is
// the restart-storm invariant (2026-07-22).
function parseVersionTriple(versionName: string): [number, number, number] {
  const versionParts = versionName.split('-')[0].split('.');
  return [
    parseInt(versionParts[0], 10) || 0,
    parseInt(versionParts[1], 10) || 0,
    parseInt(versionParts[2], 10) || 0,
  ];
}

function compareCacheVersionNamesDescending(leftName: string, rightName: string): number {
  const leftVersion = parseVersionTriple(leftName);
  const rightVersion = parseVersionTriple(rightName);
  return (
    (rightVersion[0] - leftVersion[0]) ||
    (rightVersion[1] - leftVersion[1]) ||
    (rightVersion[2] - leftVersion[2]) ||
    ((leftName.indexOf('-') < 0 ? 0 : 1) - (rightName.indexOf('-') < 0 ? 0 : 1)) ||
    (leftName < rightName ? 1 : leftName > rightName ? -1 : 0)
  );
}

/** Version dirs under the plugin cache, highest first, skipping Claude Code's .orphaned_at-stamped dirs. */
function listCacheVersionRootsDescending(cacheDirectory: string): string[] {
  try {
    return readdirSync(cacheDirectory)
      .filter((entryName) => {
        const firstCharacter = entryName.charAt(0);
        return firstCharacter >= '0' && firstCharacter <= '9';
      })
      .map((entryName) => join(cacheDirectory, entryName))
      .filter((versionRoot) => {
        try {
          return statSync(versionRoot).isDirectory() && !existsSync(join(versionRoot, '.orphaned_at'));
        } catch {
          return false;
        }
      })
      .sort((leftRoot, rightRoot) => compareCacheVersionNamesDescending(basename(leftRoot), basename(rightRoot)));
  } catch {
    return [];
  }
}

function resolvePluginRootForLauncher(): string | null {
  const claudeConfigDirectory = resolveClaudeConfigDirectory();
  const candidateRoots: string[] = [];
  for (const environmentRoot of [process.env.CLAUDE_PLUGIN_ROOT, process.env.PLUGIN_ROOT]) {
    if (environmentRoot) candidateRoots.push(environmentRoot);
  }
  // Claude Code caches installs under the plugin's manifest name, which the
  // #7267 rename changed (claude-mem → cmem): scan both roots, ranked by
  // version across them, so pre-rename installs keep resolving.
  const cacheDirectories = [
    join(claudeConfigDirectory, 'plugins', 'cache', 'thedotmack', 'cmem'),
    join(claudeConfigDirectory, 'plugins', 'cache', 'thedotmack', 'claude-mem'),
  ];
  candidateRoots.push(
    ...cacheDirectories
      .flatMap((cacheDirectory) => listCacheVersionRootsDescending(cacheDirectory))
      .sort((leftRoot, rightRoot) => compareCacheVersionNamesDescending(basename(leftRoot), basename(rightRoot))),
  );
  candidateRoots.push(join(claudeConfigDirectory, 'plugins', 'marketplaces', 'thedotmack', 'plugin'));

  for (const candidateRoot of candidateRoots) {
    // Same normalization as the bash template's `_E` handling: trim a trailing
    // separator, and step into `plugin/` when the candidate is a repo-shaped
    // checkout (`<root>/plugin/scripts`) rather than the plugin dir itself.
    const trimmedRoot = candidateRoot.replace(/[\\/]+$/, '') || candidateRoot;
    const pluginRoot = existsSync(join(trimmedRoot, 'plugin', 'scripts')) ? join(trimmedRoot, 'plugin') : trimmedRoot;
    if (existsSync(join(pluginRoot, 'scripts', 'worker-service.cjs'))) {
      return resolve(pluginRoot);
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Plugin-disabled check, Bun discovery, stdin buffering, empty-stdin
// diagnostic and spawn: ported from plugin/scripts/bun-runner.js.
// ---------------------------------------------------------------------------

function isPluginDisabledInClaudeSettings(): boolean {
  try {
    const settingsPath = join(resolveClaudeConfigDirectory(), 'settings.json');
    if (!existsSync(settingsPath)) return false;
    // Strip a UTF-8 BOM, as parseJsonWithBom does for the same file in
    // src/shared/plugin-state.ts: an editor that saves with a BOM (Notepad,
    // PowerShell) would otherwise fail JSON.parse here, and this fast path
    // would spawn Bun for a plugin the worker then refuses to start.
    const settings = JSON.parse(readFileSync(settingsPath, 'utf-8').replace(/^\uFEFF/, ''));
    const enabledPlugins = settings && settings.enabledPlugins;
    if (!enabledPlugins) return false;
    // The plugin id changed with the #7267 rename (claude-mem → cmem), so a
    // disable may be recorded under either id. The current id wins when it has
    // a value of its own; otherwise a pre-rename explicit disable still counts.
    if (enabledPlugins['cmem@thedotmack'] === false) return true;
    return enabledPlugins['cmem@thedotmack'] === undefined && enabledPlugins['claude-mem@thedotmack'] === false;
  } catch {
    return false;
  }
}

/**
 * Tool-hook opt-outs (#4719), read from the hook's environment only: exit
 * before resolving the plugin or starting Bun, so a disabled tool hook never
 * loads the worker bundle. Mirrors toolHookOptOutVariable in
 * src/build/hook-shell-template.ts; the handlers still honour the same
 * switches, so this is the fast path, not the only guard.
 */
function isToolHookDisabledByEnvironment(workerServiceArguments: string[]): boolean {
  if (workerServiceArguments[0] !== 'hook') return false;
  const hookEvent = workerServiceArguments[2];
  const eventOptOutVariable = hookEvent === 'observation' ? 'CLAUDE_MEM_DISABLE_OBSERVATION'
    : hookEvent === 'file-context' ? 'CLAUDE_MEM_DISABLE_FILE_CONTEXT' : undefined;
  if (!eventOptOutVariable) return false;
  return process.env.CLAUDE_MEM_DISABLE_TOOL_HOOKS === '1' || process.env[eventOptOutVariable] === '1';
}

/**
 * True when this process is a `bun build --compile` binary (the on-PATH
 * `claude-mem`), not `bun`/`node` running the bundle as a script. Only then can
 * `BUN_BE_BUN=1` turn our own executable into the bun CLI (SPIKE item 7).
 */
function isRunningAsCompiledBunExecutable(): boolean {
  if (!process.versions.bun) return false;
  const executableName = basename(process.execPath).toLowerCase().replace(/\.exe$/, '');
  return executableName !== 'bun' && executableName !== 'node';
}

interface BunRuntimeSelection {
  bunExecutablePath: string;
  extraEnvironment: Record<string, string>;
}

/**
 * findBun is primary so the worker and its daemon keep the user's real `bun`
 * as process.execPath and track its version (SPIKE Decision 3). BUN_BE_BUN on
 * our own executable is the fallback for machines where Bun was removed, and
 * only when the embedded runtime honours it (Bun 1.2.16+): an older one would
 * run this launcher again instead of the worker, forever (#4933).
 */
async function selectBunRuntime(): Promise<BunRuntimeSelection | null> {
  const discoveredBunPath = await findBun();
  if (discoveredBunPath) {
    return { bunExecutablePath: discoveredBunPath, extraEnvironment: {} };
  }
  if (isRunningAsCompiledBunExecutable() && bunVersionHonoursBunBeBun(process.versions.bun)) {
    // BUN_BE_BUN rides in the child's env, so the worker (and any daemon it
    // spawns via process.execPath) inherits it — only on this fallback path.
    return { bunExecutablePath: process.execPath, extraEnvironment: { BUN_BE_BUN: '1' } };
  }
  return null;
}

function collectStdin(): Promise<Buffer | null> {
  const input = process.stdin;
  if (input.isTTY) return Promise.resolve(null);

  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    const finish = (stdinData: Buffer | null) => {
      clearTimeout(collectionTimeout);
      input.removeListener('data', onData);
      input.removeListener('end', onEnd);
      input.removeListener('error', onError);
      input.pause();
      resolve(stdinData);
    };
    const onData = (chunk: Buffer) => {
      chunks.push(chunk);
      // The host can keep the pipe open after writing its one hook object.
      // Match bun-runner's JSON framing while forwarding the original bytes.
      if (!chunk.toString('utf8').trimEnd().endsWith('}')) return;
      const payload = Buffer.concat(chunks);
      let value: unknown;
      try {
        value = JSON.parse(payload.toString('utf8').trim());
      } catch {
        return; // The object can span multiple chunks.
      }
      if (value && typeof value === 'object' && !Array.isArray(value)) finish(payload);
    };
    const onEnd = () => finish(chunks.length > 0 ? Buffer.concat(chunks) : null);
    const onError = () => finish(null);
    const collectionTimeout = setTimeout(onEnd, STDIN_COLLECTION_TIMEOUT_MS);
    input.on('data', onData);
    input.on('end', onEnd);
    input.on('error', onError);
  });
}

/**
 * Issue #2188: an empty hook payload once got masked by a `|| '{}'` fallback,
 * hiding broken-shell captures. Surface it on stderr, persist it to
 * runner-errors.log. Exit 0: the log entry, not the exit code, is the durable
 * record.
 */
function reportEmptyStdinAndExit(stdinData: Buffer | null, workerScriptPath: string, pluginRoot: string): never {
  // expandHome, as in neutralBunSpawnCwd: a `~/x` data dir must not become a
  // literal `~` directory inside the user's project (the launch directory).
  const dataDir = process.env.CLAUDE_MEM_DATA_DIR
    ? expandHome(process.env.CLAUDE_MEM_DATA_DIR)
    : join(homedir(), '.claude-mem');
  const payloadType = stdinData === null
    ? 'null (no data event or stream error)'
    : 'empty Buffer (zero bytes received)';
  const diagnostic = [
    `[claude-mem-launcher] empty stdin payload received — issue #2188`,
    `  script: ${workerScriptPath}`,
    `  payload byte length: ${stdinData ? stdinData.length : 0}`,
    `  payload type: ${payloadType}`,
    `  platform: ${process.platform}`,
    `  shell: ${process.env.SHELL || 'n/a'}`,
    `  stdin TTY: ${process.stdin.isTTY === true ? 'true' : process.stdin.isTTY === false ? 'false' : 'undefined'}`,
    `  timestamp: ${new Date().toISOString()}`,
    `  CLAUDE_PLUGIN_ROOT: ${pluginRoot}`,
  ].join('\n');

  process.stderr.write(diagnostic + '\n');

  try {
    const logsDir = join(dataDir, 'logs');
    mkdirSync(logsDir, { recursive: true });
    appendFileSync(join(logsDir, 'runner-errors.log'), diagnostic + '\n\n');
  } catch (writeError) {
    process.stderr.write(`[claude-mem-launcher] failed to persist diagnostic: ${writeError instanceof Error ? writeError.message : writeError}\n`);
  }

  process.exit(0);
}

/**
 * Neutral working directory for the Bun child. tmpdir() would do for the
 * tsconfig-warning dodge (#4628), but Bun also auto-loads bunfig.toml from
 * cwd — on a shared /tmp another local user could plant a `preload` there.
 * An owner-controlled run dir keeps both properties: no tsconfig.json, and
 * not writable by other accounts. Falls back to the home directory, which is
 * likewise per-user.
 */
function neutralBunSpawnCwd(): string {
  // expandHome: a `~/x` data dir must land under home, not as a literal `~`
  // directory inside the user's project (the launch directory).
  const dataDir = process.env.CLAUDE_MEM_DATA_DIR
    ? expandHome(process.env.CLAUDE_MEM_DATA_DIR)
    : join(homedir(), '.claude-mem');
  const runDir = join(dataDir, 'run');
  try {
    mkdirSync(runDir, { recursive: true, mode: 0o700 });
    if (process.platform !== 'win32') chmodSync(runDir, 0o700);
    return runDir;
  } catch (error) {
    process.stderr.write(`[claude-mem-launcher] could not prepare ${runDir} (${error instanceof Error ? error.message : String(error)}); starting Bun from the home directory\n`);
    return homedir();
  }
}

async function runThroughWorker(workerServiceArguments: string[]): Promise<never> {
  if (isToolHookDisabledByEnvironment(workerServiceArguments) || isPluginDisabledInClaudeSettings()) {
    if (isMessagesCommand) exitOnLauncherFailure('plugin is disabled');
    process.exit(0);
  }

  const pluginRoot = resolvePluginRootForLauncher();
  if (!pluginRoot) {
    exitOnLauncherFailure('plugin scripts not found');
  }
  const workerScriptPath = join(pluginRoot, 'scripts', 'worker-service.cjs');
  // A hook is a short-lived process: parsing the whole worker bundle for it costs
  // ~0.3 s and ~120 MB. `hook` runs the hook-only bundle when the plugin ships
  // one and falls back to worker-service.cjs for an older plugin.
  const hookScriptPath = join(pluginRoot, 'scripts', 'hook-service.cjs');
  const scriptPath = workerServiceArguments[0] === 'hook' && existsSync(hookScriptPath)
    ? hookScriptPath
    : workerScriptPath;

  const bunRuntime = await selectBunRuntime();
  if (!bunRuntime) {
    exitOnLauncherFailure('Bun not found (install Bun, then restart your terminal)');
  }

  // Only `hook` carries a payload. Every other subcommand (start, stop, …) gets
  // the treatment bun-runner gives lifecycle commands with no payload: stdin is
  // not read, the child's pipe is closed, and the child runs.
  const isHookInvocation = workerServiceArguments[0] === 'hook';
  let stdinData: Buffer | null = null;
  if (isHookInvocation) {
    stdinData = await collectStdin();
    // A hook always needs a payload, so an empty one is reported before spawning.
    if (!stdinData || stdinData.length === 0) {
      reportEmptyStdinAndExit(stdinData, scriptPath, pluginRoot);
    }
  }

  const workerArguments = [scriptPath, ...workerServiceArguments];
  const spawnOptions: SpawnOptions = {
    stdio: ['pipe', 'inherit', 'inherit'],
    windowsHide: true,
    // Bun reads tsconfig.json from its working directory and prints warnings
    // about it to stderr, which Claude Code shows as hook errors (#4628). Start
    // it in a neutral directory and hand it the launch directory; the hook
    // entry point (src/cli/hook-original-cwd.ts) moves back there.
    env: { ...process.env, ...bunRuntime.extraEnvironment, CLAUDE_MEM_HOOK_ORIGINAL_CWD: process.cwd() },
    cwd: neutralBunSpawnCwd(),
  };
  let spawnCommand = bunRuntime.bunExecutablePath;
  let spawnArguments = workerArguments;

  // Only .cmd/.bat shims need cmd.exe; a resolved bun.exe must be spawned
  // directly. `shell: true` used to escape an embedded `"` as `\"`, which
  // cmd.exe does not treat as an escape, so an argument containing a double
  // quote could close its quoting and run the rest as a command. Build the
  // cmd.exe invocation with per-argument `""` quoting instead (#3196, #5219).
  const needsCmdShell = IS_WINDOWS && /\.(cmd|bat)$/i.test(bunRuntime.bunExecutablePath);
  if (needsCmdShell) {
    const invocation = buildCmdWrapperInvocation(
      process.env.ComSpec ?? 'cmd.exe',
      bunRuntime.bunExecutablePath,
      workerArguments,
    );
    spawnCommand = invocation.command;
    spawnArguments = invocation.args;
    spawnOptions.windowsVerbatimArguments = invocation.windowsVerbatimArguments;
  }

  return new Promise<never>(() => {
    const child = spawn(spawnCommand, spawnArguments, spawnOptions);
    // Same forwarding as buildMcpNodeLauncher in src/build/hook-shell-template.ts.
    for (const forwardedSignal of FORWARDED_SIGNALS) {
      process.on(forwardedSignal, () => {
        try { child.kill(forwardedSignal); } catch {}
      });
    }

    child.on('error', (spawnError) => {
      exitOnLauncherFailure(`failed to start Bun (${spawnError.message})`);
    });

    child.on('close', (exitCode, exitSignal) => {
      if (exitCode === 0) {
        process.exit(0);
      }
      exitOnLauncherFailure(`worker exited ${exitSignal ?? exitCode}`, exitCode ?? 1);
    });

    if (child.stdin) {
      child.stdin.on('error', () => {});
      if (stdinData) child.stdin.write(stdinData);
      child.stdin.end();
    }
  });
}

async function main(): Promise<void> {
  const launcherArguments = process.argv.slice(2);

  if (launcherArguments.length === 0) {
    // stderr, not stdout: Claude Code parses hook stdout as JSON.
    process.stderr.write(`${USAGE_TEXT}\n`);
    process.exit(0);
  }

  if (launcherArguments[0] === '--version') {
    process.stdout.write(`${LAUNCHER_PROTOCOL}\n`);
    process.exit(0);
  }

  // Re-entry guard (#4933): BUN_BE_BUN=1 is only ever set for a child that
  // should be the bun CLI. Reaching launcher code with it set means the
  // runtime ignored it, and spawning again would start an endless chain.
  // Exit 1 (never 2, which blocks in Claude Code); the parent fails open.
  if (process.env.BUN_BE_BUN === '1') {
    process.stderr.write(`claude-mem: started with BUN_BE_BUN=1 but Bun ${process.versions.bun ?? 'unknown'} ignored it; not starting the worker again (upgrade Bun to 1.2.16+ and run \`npx claude-mem install\`)\n`);
    process.exit(1);
  }

  await runThroughWorker(launcherArguments);
}

main().catch((unexpectedError: unknown) => {
  exitOnLauncherFailure(
    `launcher error (${unexpectedError instanceof Error ? unexpectedError.message : String(unexpectedError)})`,
  );
});
