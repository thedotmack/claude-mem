/**
 * npm install helpers for the marketplace dependency step.
 *
 * Strategy:
 *  1. Run `npm install --omit=dev --ignore-scripts` STRICTLY first.
 *  2. If it fails WITHOUT an ERESOLVE token in stderr, that's a real bug — ABORT,
 *     never retry (retrying a non-ERESOLVE failure just hides it).
 *  3. Only on a confirmed `ERESOLVE` token do we retry once with
 *     `--legacy-peer-deps`, announcing the fallback loudly.
 *
 * `--ignore-scripts` is the default: per the v12.6.1 -> v12.6.2 incident, a
 * transitive dep's network postinstall (tree-sitter-swift's nested
 * tree-sitter-cli) could hang `npx claude-mem install`. npm does NOT honor
 * `trustedDependencies` (Bun-only), so we suppress scripts at the CLI level.
 */

import { execFile, spawn } from 'child_process';
import { startAwakeTimeDeadline } from '../../shared/awake-deadline.js';
import { sanitizeEnv } from '../../supervisor/env-sanitizer.js';
import { IS_WINDOWS } from '../utils/paths.js';

const TIMEOUT_MS = 5 * 60 * 1000;
const TERMINATION_GRACE_MS = 1000;

type TerminatePosixGroup = (signal: NodeJS.Signals) => void;
const activePosixGroups = new Set<TerminatePosixGroup>();
const parentSignalHandlers = new Map<NodeJS.Signals, () => void>();
const terminateActivePosixGroups = (signal: NodeJS.Signals) => {
  for (const terminate of [...activePosixGroups]) terminate(signal);
};
const onParentExit = () => terminateActivePosixGroups('SIGKILL');
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
  parentSignalHandlers.set(signal, () => {
    terminateActivePosixGroups(signal);
    const ownHandler = parentSignalHandlers.get(signal)!;
    // Prepending lets an existing once-listener retain control too: it has
    // not removed itself yet. Do not replace the installer's own cancellation.
    if (process.listeners(signal).some(listener => listener !== ownHandler)) return;
    onParentExit();
    process.off(signal, ownHandler);
    process.kill(process.pid, signal);
  });
}

function trackPosixGroup(terminate: TerminatePosixGroup): () => void {
  if (activePosixGroups.size === 0) {
    process.on('exit', onParentExit);
    for (const [signal, handler] of parentSignalHandlers) process.prependListener(signal, handler);
  }
  activePosixGroups.add(terminate);
  return () => {
    activePosixGroups.delete(terminate);
    if (activePosixGroups.size === 0) {
      process.off('exit', onParentExit);
      for (const [signal, handler] of parentSignalHandlers) process.off(signal, handler);
    }
  };
}

export interface NpmResult {
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export function resolveInstallTimeoutMs(): number {
  const override = process.env.CLAUDE_MEM_INSTALL_TIMEOUT_MS;
  if (override && Number.isFinite(Number(override))) return Number(override);
  return TIMEOUT_MS;
}

/** Detect an npm ERESOLVE peer-dependency conflict in captured stderr. */
export function isEresolve(stderr: string): boolean {
  return /\bERESOLVE\b/.test(stderr) || /code ERESOLVE/.test(stderr);
}

/**
 * Pull the human-readable conflict block from npm's ERESOLVE stderr so we can
 * surface it verbatim. Defensive: returns the raw stderr if the markers aren't
 * found.
 */
export function extractEresolveBlock(stderr: string): string {
  const start = stderr.search(/While resolving:/);
  if (start === -1) return stderr.trim();
  return stderr.slice(start).trim();
}

/** npm's own error code from its stderr (`npm error code X` / `npm ERR! code X`), or null. */
export function npmErrorCode(stderr: string): string | null {
  return /npm (?:error|ERR!) code (\w+)/.exec(stderr)?.[1] ?? null;
}

// npm 11.16+ refuses an `allow-scripts` value from the command line in a
// project-scoped install (EALLOWSCRIPTS), and it counts the environment as the
// command line. npx (npm 11.16 through 12.1) exports a user's `allow-scripts=`
// line from ~/.npmrc to this process as npm_config_allow_scripts, so every
// child npm aborted before reading any manifest (#3697, #3835, #3774). The child
// still reads ~/.npmrc itself, where the setting is allowed. npm accepts `-` or
// `_` in the name, and Windows env names are case-insensitive.
const INHERITED_ALLOW_SCRIPTS_ENV = /^npm_config_allow[-_]scripts$/i;

/** The env for a child npm: the parent's, minus an inherited allow-scripts setting. */
export function npmChildEnv(parentEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(parentEnv).filter(([name]) => !INHERITED_ALLOW_SCRIPTS_ENV.test(name)),
  );
}

// Async (spawn, not spawnSync) so the installer's clack spinner keeps
// animating during a multi-minute npm install — a blocked event loop freezes
// the spinner mid-frame and the install looks stalled.
export function runNpmStrict(cwd: string, flags: string[], timeoutMs: number = resolveInstallTimeoutMs()): Promise<NpmResult> {
  return new Promise((resolve) => {
    const child = spawn('npm', flags, {
      cwd,
      env: npmChildEnv(sanitizeEnv(process.env)),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      // Own a POSIX process group so a timeout includes npm's children, such
      // as git processes that inherited the captured output pipes.
      ...(IS_WINDOWS ? { shell: process.env.ComSpec ?? 'cmd.exe' } : { detached: true }),
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let spawnError: Error | null = null;
    let forceKillTimer: ReturnType<typeof setTimeout> | undefined;
    const terminatePosixGroup = (signal: NodeJS.Signals) => {
      if (child.pid !== undefined) {
        try {
          process.kill(-child.pid, signal);
          return;
        } catch (error) {
          // ESRCH is expected if the group already exited. Keep other failures
          // visible and still try the direct child before releasing the pipes.
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
            stderr += `\nFailed to terminate npm process group: ${error instanceof Error ? error.message : String(error)}`;
          }
        }
      }
      child.kill(signal);
    };
    const untrackGroup = IS_WINDOWS ? () => {} : trackPosixGroup(terminatePosixGroup);

    const stopDeadline = startAwakeTimeDeadline({ deadlineMs: timeoutMs }, () => {
      timedOut = true;
      if (IS_WINDOWS) {
        // Kill the shell and npm together before terminating their parent shell.
        forceKillTimer = setTimeout(() => {
          child.kill('SIGKILL');
          child.stdout?.destroy();
          child.stderr?.destroy();
          settle(124);
        }, TERMINATION_GRACE_MS);
        // An already-exited shell's numeric PID may have been reused.
        if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
          execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
            timeout: TERMINATION_GRACE_MS,
            windowsHide: true,
            shell: false,
            env: sanitizeEnv(process.env),
          }, (error) => {
            if (error && !settled) stderr += `\nFailed to terminate npm process tree: ${error.message}`;
          });
        }
      } else {
        forceKillTimer = setTimeout(() => {
          terminatePosixGroup('SIGKILL');
          child.stdout?.destroy();
          child.stderr?.destroy();
          settle(124);
        }, TERMINATION_GRACE_MS);
        terminatePosixGroup('SIGTERM');
      }
    });

    child.stdout?.on('data', (d: Buffer) => { stdout += d.toString(); });
    child.stderr?.on('data', (d: Buffer) => { stderr += d.toString(); });
    let settled = false;
    const settle = (code: number | null) => {
      if (settled) return;
      settled = true;
      stopDeadline();
      if (forceKillTimer !== undefined) clearTimeout(forceKillTimer);
      untrackGroup();
      resolve({
        code: timedOut ? 124 : (typeof code === 'number' ? code : 1),
        stdout,
        stderr: stderr || (spawnError ? String(spawnError.message) : ''),
        timedOut,
      });
    };

    // 'close' never fires when the process fails to spawn (ENOENT), so the
    // error handler must settle too.
    child.on('error', (error) => { spawnError = error; settle(null); });
    child.on('close', (code) => {
      // Even if npm exits first, finish the grace-period cleanup for any child
      // that ignored SIGTERM (including children that closed their own pipes).
      if (!IS_WINDOWS && timedOut && forceKillTimer !== undefined) return;
      settle(code);
    });
  });
}
