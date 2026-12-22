#!/usr/bin/env node
import { spawnSync, spawn } from 'child_process';
import { existsSync, readFileSync, mkdirSync, chmodSync, appendFileSync, writeFileSync } from 'fs';
import { join, dirname, resolve, basename } from 'path';
import { homedir } from 'os';
import { fileURLToPath } from 'url';

const IS_WINDOWS = process.platform === 'win32';

const __bun_runner_dirname = dirname(fileURLToPath(import.meta.url));
const RESOLVED_PLUGIN_ROOT = process.env.CLAUDE_PLUGIN_ROOT || resolve(__bun_runner_dirname, '..');

function fixBrokenScriptPath(argPath) {
  if (argPath.startsWith('/scripts/') && !existsSync(argPath)) {
    const fixedPath = join(RESOLVED_PLUGIN_ROOT, argPath);
    if (existsSync(fixedPath)) {
      return fixedPath;
    }
  }
  return argPath;
}

// Every hook is a separate process, so a Bun path discovered through where.exe
// is remembered on disk. The next hook reads it back instead of paying another
// synchronous PATH scan (#6761). Mirrors src/launcher/bun-runtime.ts.
function bunPathCacheFile() {
  const dataDir = process.env.CLAUDE_MEM_DATA_DIR
    ? expandHome(process.env.CLAUDE_MEM_DATA_DIR)
    : join(homedir(), '.claude-mem');
  return join(dataDir, 'run', 'bun-path');
}

function readCachedBunPath(cacheFile, notInCwd) {
  try {
    const cachedPath = readFileSync(cacheFile, 'utf-8').trim();
    return cachedPath && notInCwd(cachedPath) && existsSync(cachedPath) ? cachedPath : null;
  } catch {
    return null;
  }
}

function writeCachedBunPath(cacheFile, bunPath) {
  try {
    mkdirSync(dirname(cacheFile), { recursive: true, mode: 0o700 });
    writeFileSync(cacheFile, `${bunPath}\n`, { mode: 0o600 });
  } catch {
    // A read-only or unwritable data directory only costs the next where.exe.
  }
}

function findBun() {
  const bunInstall = typeof process.env.BUN_INSTALL === 'string' ? process.env.BUN_INSTALL.trim() : '';
  const bunEnv = typeof process.env.BUN === 'string' ? process.env.BUN.trim() : '';
  const bunPathEnv = typeof process.env.BUN_PATH === 'string' ? process.env.BUN_PATH.trim() : '';

  // Explicit overrides + BUN_INSTALL (official installer) + well-known homes.
  // Hook PATH from Git Bash often omits ~/.bun/bin (#3224).
  const bunPaths = IS_WINDOWS
    ? [
        bunEnv,
        bunPathEnv,
        bunInstall ? join(bunInstall, 'bin', 'bun.exe') : '',
        bunInstall ? join(bunInstall, 'bin', 'bun') : '',
        bunInstall ? join(bunInstall, 'bun.exe') : '',
        join(homedir(), '.bun', 'bin', 'bun.exe'),
      ]
    : [
        bunEnv,
        bunPathEnv,
        bunInstall ? join(bunInstall, 'bin', 'bun') : '',
        bunInstall ? join(bunInstall, 'bun') : '',
        join(homedir(), '.bun', 'bin', 'bun'),
        '/usr/local/bin/bun',
        '/opt/homebrew/bin/bun',
        '/home/linuxbrew/.linuxbrew/bin/bun'
      ];

  // Windows: an explicit or well-known Bun wins over PATH, so the usual
  // ~/.bun install never pays a synchronous `where bun`, which can stall for
  // seconds over a long PATH and blow the hook timeout (#4934). This matches
  // the compiled launcher (src/launcher/bun-runtime.ts).
  if (IS_WINDOWS) {
    for (const bunPath of bunPaths) {
      if (bunPath && existsSync(bunPath)) {
        return bunPath;
      }
    }
  }

  // `where` must be the System32 binary — a bare spawn can run a planted
  // where.exe from the current directory — and where.exe's own results include
  // that directory, which hooks run inside as the user's project: a planted
  // bun.exe there must never win.
  const whereExe = join(
    process.env.SystemRoot || process.env.SYSTEMROOT || process.env.windir || process.env.WINDIR || 'C:\\Windows',
    'System32',
    'where.exe'
  );
  const normalizeForCwdCompare = p => p.replace(/[\\/]+/g, '/').replace(/\/+$/, '').toLowerCase();
  const cwdNorm = normalizeForCwdCompare(process.cwd());
  const notInCwd = line => normalizeForCwdCompare(dirname(line)) !== cwdNorm;

  const cacheFile = IS_WINDOWS ? bunPathCacheFile() : null;
  if (cacheFile) {
    const cachedBunPath = readCachedBunPath(cacheFile, notInCwd);
    if (cachedBunPath) {
      return cachedBunPath;
    }
  }

  const pathCheck = IS_WINDOWS
    ? spawnSync(whereExe, ['bun'], {
        encoding: 'utf-8',
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true
      })
    : spawnSync('which', ['bun'], {
        encoding: 'utf-8',
        stdio: ['pipe', 'pipe', 'pipe']
      });

  if (pathCheck.status === 0 && pathCheck.stdout.trim()) {
    if (IS_WINDOWS) {
      // where.exe writes the console's active code page (e.g. cp949 on ko-KR,
      // cp932 on ja-JP) but the `encoding: 'utf-8'` above decodes those bytes
      // as UTF-8, so a non-ASCII profile folder name arrives as U+FFFD and the
      // reported path does not exist (#4694, #3865). Keep only the lines that
      // resolve on disk and thread this filtered list through EVERY return
      // below — re-reading the raw stdout would hand the garbled path back
      // even after the list was filtered.
      const bunPaths = pathCheck.stdout.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
        .filter(notInCwd)
        .filter(line => existsSync(line));
      const firstBunPath = bunPaths.find(line => {
        const lowerPath = line.toLowerCase();
        return lowerPath.endsWith('bun.exe') || lowerPath.endsWith('bun.cmd');
      });
      const firstBunDir = firstBunPath ? dirname(firstBunPath).toLowerCase() : null;
      const firstInstallPaths = firstBunDir
        ? bunPaths.filter(line => dirname(line).toLowerCase() === firstBunDir)
        : [];
      const bunExePath = firstInstallPaths.find(line => line.toLowerCase().endsWith('bun.exe'));
      if (bunExePath) {
        writeCachedBunPath(cacheFile, bunExePath);
        return bunExePath;
      }
      const bunCmdPath = firstInstallPaths.find(line => line.toLowerCase().endsWith('bun.cmd'));
      if (bunCmdPath) {
        writeCachedBunPath(cacheFile, bunCmdPath);
        return bunCmdPath;
      }
      // The official installer ships bun.exe only (no bun.cmd shim). Return
      // the resolved absolute path instead of falling through to the bare
      // name: resolving a bare `bun` later relies on the child's PATH, which
      // cmd.exe drops entirely when it exceeds ~8191 chars (issue #3196).
      const firstWherePath = bunPaths.find(Boolean);
      if (firstWherePath) {
        writeCachedBunPath(cacheFile, firstWherePath);
        return firstWherePath;
      }
      // Every where hit was garbled or stale (#4694): fall through to the
      // explicit overrides and well-known install homes below instead of
      // returning a path that can only fail with ENOENT.
    } else {
      return 'bun';
    }
  }

  for (const bunPath of bunPaths) {
    if (bunPath && existsSync(bunPath)) {
      return bunPath;
    }
  }

  return null;
}

function isPluginDisabledInClaudeSettings() {
  try {
    const configDir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
    const settingsPath = join(configDir, 'settings.json');
    if (!existsSync(settingsPath)) return false;
    // Strip a UTF-8 BOM, as the worker's own plugin-state reader does for the
    // same file: a settings.json saved by Notepad or PowerShell starts with
    // one, and this runner must reach the same answer as the worker.
    const settings = JSON.parse(readFileSync(settingsPath, 'utf-8').replace(/^\uFEFF/, ''));
    // No optional chaining (?.) here: this launcher must parse on the oldest
    // Node that any host might invoke it with. Some Claude Code installs run
    // hooks under a bundled pre-ES2020 Node whose ESM loader throws
    // "SyntaxError: Unexpected token '.'" on `?.` (issue #2791).
    return Boolean(
      settings &&
      settings.enabledPlugins &&
      settings.enabledPlugins['claude-mem@thedotmack'] === false
    );
  } catch {
    return false;
  }
}

const args = process.argv.slice(2);

// Match the launcher's host check (src/shared/claude-plugin-toggle-scope.ts).
// A bare script is the legacy Claude plugin invocation, and Claude Code's own
// `start`/`restart` hook carries CLAUDE_PLUGIN_ROOT. Other hosts and --daemon
// have their own lifecycle.
const claudeHook = args[1] === 'hook' && (args[2] === 'claude-code' || args[2] === 'claude');
const claudePluginStart = (args[1] === 'start' || args[1] === 'restart') && Boolean(process.env.CLAUDE_PLUGIN_ROOT);
if ((!args[1] || claudeHook || claudePluginStart) && process.env.CLAUDE_MEM_QODER_HOOK !== '1' && isPluginDisabledInClaudeSettings()) {
  process.exit(0);
}

if (args.length === 0) {
  console.error('Usage: node bun-runner.js <script> [args...]');
  process.exit(1);
}

args[0] = fixBrokenScriptPath(args[0]);
// Resolve a relative script path against the launch directory before the child starts in the neutral run dir (#4628)
args[0] = resolve(process.cwd(), args[0]);

// A hook is a short-lived process: parsing the whole worker bundle for it costs
// ~0.3 s and ~120 MB. Route `hook` to the hook-only sibling bundle when it
// exists; an older plugin without it keeps running worker-service.cjs. Same
// rule as the compiled launcher (src/launcher/claude-mem-launcher.ts); this
// file cannot import it.
if (args[1] === 'hook' && basename(args[0]) === 'worker-service.cjs') {
  const hookServicePath = join(dirname(args[0]), 'hook-service.cjs');
  if (existsSync(hookServicePath)) args[0] = hookServicePath;
}

const bunPath = findBun();

if (!bunPath) {
  console.error('Error: Bun not found. Please install Bun: https://bun.sh');
  console.error('After installation, restart your terminal.');
  process.exit(1);
}

function collectStdin(input = process.stdin, options = {}) {
  return new Promise((resolve) => {
    if (input.isTTY) {
      resolve(null);
      return;
    }

    const chunks = [];
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      input.removeListener('data', onData);
      input.removeListener('end', onEnd);
      input.removeListener('error', onError);
      input.pause();
      resolve(value);
    };
    const buffered = () => chunks.length > 0 ? Buffer.concat(chunks) : null;
    const onData = (chunk) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      // Codex can keep stdin open after delivering the complete hook object.
      // Other commands retain their EOF framing.
      // Same gate as the launcher's collectStdin: a complete object ends in
      // `}`, so skip the full concat + parse for chunks that cannot end one
      // (a large payload would otherwise be re-parsed once per chunk).
      if (options.json && chunk.toString('utf8').trimEnd().endsWith('}')) {
        const data = buffered();
        try {
          const value = JSON.parse(data.toString('utf8').trim());
          if (value && typeof value === 'object' && !Array.isArray(value)) finish(data);
        } catch {}
      }
    };
    const onEnd = () => finish(buffered());
    const onError = () => finish(null);
    const timer = setTimeout(() => finish(buffered()), options.timeoutMs === undefined ? 5000 : options.timeoutMs);
    input.on('data', onData);
    input.on('end', onEnd);
    input.on('error', onError);
  });
}

const stdinData = await collectStdin(process.stdin, { json: args[1] === 'hook' });

// Bun reads tsconfig.json from its working directory and prints any warnings
// about it to stderr, which hosts show as hook errors (#4628). Start it in a
// neutral directory and hand it the launch directory; the hook entry point
// (src/cli/hook-original-cwd.ts) moves back there before adapters run.
// The neutral dir must be owner-controlled, not tmpdir(): Bun also auto-loads
// bunfig.toml from cwd, and on a shared /tmp another local user could plant a
// `preload` there.
// Same rules as src/shared/expand-home.ts (this file cannot import): a
// `~/x` CLAUDE_MEM_DATA_DIR must land under home, not as a literal `~`
// directory inside the user's project.
function expandHome(filePath) {
  if (filePath === '~') return homedir();
  if (filePath.startsWith('~/') || (IS_WINDOWS && filePath.startsWith('~\\'))) {
    return join(homedir(), filePath.slice(2));
  }
  return filePath;
}
function neutralBunSpawnCwd() {
  const dataDir = process.env.CLAUDE_MEM_DATA_DIR
    ? expandHome(process.env.CLAUDE_MEM_DATA_DIR)
    : join(homedir(), '.claude-mem');
  const runDir = join(dataDir, 'run');
  try {
    mkdirSync(runDir, { recursive: true, mode: 0o700 });
    if (!IS_WINDOWS) chmodSync(runDir, 0o700);
    return runDir;
  } catch (error) {
    console.error(`[bun-runner] could not prepare ${runDir} (${error && error.message ? error.message : error}); starting Bun from the home directory`);
    return homedir();
  }
}
const spawnOptions = {
  stdio: ['pipe', 'inherit', 'inherit'],
  windowsHide: true,
  env: Object.assign({}, process.env, { CLAUDE_MEM_HOOK_ORIGINAL_CWD: process.cwd() }),
  cwd: neutralBunSpawnCwd()
};

let spawnCmd = bunPath;
let spawnArgs = args;

// Only .cmd/.bat shims need cmd.exe; a resolved bun.exe must be spawned
// directly. Routing it through `shell: true` breaks when the environment
// grows past cmd.exe's ~8191-char per-variable limit (e.g. a long PATH,
// which these hooks double via the login-shell prepend): cmd silently
// sees an empty PATH and fails with `"bun" is not recognized` even though
// `where bun` succeeded moments earlier (issue #3196).
const needsCmdShell = IS_WINDOWS && /\.(cmd|bat)$/i.test(bunPath);

if (needsCmdShell) {
  const quote = (s) => `"${String(s).replace(/"/g, '\\"')}"`;
  spawnOptions.shell = true;
  spawnCmd = [bunPath, ...args].map(quote).join(' ');
  spawnArgs = [];
}

const child = spawn(spawnCmd, spawnArgs, spawnOptions);

if (child.stdin) {
  child.stdin.on('error', () => {});
  if (stdinData && stdinData.length > 0) {
    child.stdin.write(stdinData);
    child.stdin.end();
  } else {
    // Lifecycle subcommands (start, stop, restart, status) never consume stdin —
    // they manage the worker daemon, not hook payloads.  Killing the child here
    // prevents the daemon from starting/stopping on platforms where Claude Code
    // doesn't pipe a payload for SessionStart (e.g. Windows CC ≤ 2.1.145).
    const lifecycleCommands = ['start', 'stop', 'restart', 'status'];
    const isLifecycle = lifecycleCommands.some(cmd => args.includes(cmd));

    if (isLifecycle) {
      // Lifecycle commands don't need stdin — close pipe and let child run.
      try { child.stdin.end(); } catch {}
    } else {
      // Issue #2188: empty/missing stdin previously masked by `|| '{}'` fallback,
      // which silently hid WSL bash failures (e.g. hooks invoked under a broken
      // shell that never piped a payload). Surface the failure mode instead.
      const dataDir = process.env.CLAUDE_MEM_DATA_DIR
        ? expandHome(process.env.CLAUDE_MEM_DATA_DIR)
        : join(homedir(), '.claude-mem');
      const payloadType = stdinData === null
        ? 'null (no data event or stream error)'
        : stdinData === undefined
          ? 'undefined'
          : Buffer.isBuffer(stdinData) && stdinData.length === 0
            ? 'empty Buffer (zero bytes received)'
            : `unexpected (${typeof stdinData})`;
      const payloadByteLength = (stdinData && typeof stdinData.length === 'number')
        ? stdinData.length
        : 0;
      const diagnostic = [
        `[bun-runner] empty stdin payload received — issue #2188`,
        `  script: ${args[0]}`,
        `  payload byte length: ${payloadByteLength}`,
        `  payload type: ${payloadType}`,
        `  platform: ${process.platform}`,
        `  shell: ${process.env.SHELL || 'n/a'}`,
        `  stdin TTY: ${process.stdin.isTTY === true ? 'true' : process.stdin.isTTY === false ? 'false' : 'undefined'}`,
        `  timestamp: ${new Date().toISOString()}`,
        `  CLAUDE_PLUGIN_ROOT: ${RESOLVED_PLUGIN_ROOT}`,
      ].join('\n');

      // IO discipline (see src/shared/hook-io.ts intent vocabulary):
      // - this stderr write is a USER_HINT (Claude Code surfaces it inline).
      // - the runner-errors.log entry below is the DIAGNOSTIC durable record.
      // - exit 0 below is the EXIT_SIGNAL per CLAUDE.md (Windows Terminal tab
      //   management); the log entry, not the exit code, is the durable failure
      //   record. bun-runner runs in its own node process BEFORE hookCommand's
      //   stderr buffer is installed, so this write is never swallowed.

      // Write to stderr so Claude Code surfaces the diagnostic.
      console.error(diagnostic);

      // Persist the diagnostic to the runner-errors log. We exit 0 to honor the
      // project's exit-code strategy (worker/hook errors exit 0 to prevent
      // Windows Terminal tab pileup) — the log entry is the durable record that
      // something is wrong, not the exit code.
      try {
        const logsDir = join(dataDir, 'logs');
        mkdirSync(logsDir, { recursive: true });
        appendFileSync(join(logsDir, 'runner-errors.log'), diagnostic + '\n\n');
      } catch (writeErr) {
        console.error(`[bun-runner] failed to persist diagnostic: ${writeErr && writeErr.message ? writeErr.message : writeErr}`);
      }

      try { child.stdin.end(); } catch {}
      try { child.kill(); } catch {}
      process.exit(0);
    }
  }
}

child.on('error', (err) => {
  // EXCEPTION to CLAUDE.md exit-0-on-error: Bun-not-found is a user environment
  // problem, not a hook execution failure. Surfacing exit 1 here forces Claude
  // Code to display the stderr message rather than silently retrying. This runs
  // before any hook handler, so the exit-0 tab-management rationale doesn't apply.
  console.error(`Failed to start Bun: ${err.message}`);
  process.exit(1);
});

child.on('close', (code, signal) => {
  if ((signal || code > 128) && args.includes('start')) {
    process.exit(0);
  }
  process.exit(code || 0);
});
