/**
 * Which agent CLIs on this machine can run a headless job for claude-mem right
 * now, and are they already logged in?
 *
 * The install funnel extracts Work, Goals and Rules with whatever agent the
 * user already has and is already logged in to, so the user never logs in to
 * anything extra. This module only looks: it never starts a login, never
 * writes agent config, and makes no network call of its own (the agent CLIs
 * it runs may sign in to their own accounts). Every check runs
 * commands with `spawn` (argv, never a shell) and never throws. A check waits
 * as long as the CLI takes to answer (owner rule, Oct 22: no time limits or
 * skip-if-slow fallbacks) — the one exception is the Gemini account probe, which
 * stops itself at a deadline: gemini-cli can stop answering altogether (#7111:
 * it sits at its re-authentication prompt and never exits on stdin EOF, and one
 * stale login then hung every work-view refresh forever — stuck, not slow). An
 * agent is "not usable" only when its CLI is not installed, says it
 * is logged out, its account is refused, or it exits with an error:
 * `{ authenticated: false, reason }`.
 *
 * Priority order (the first authenticated agent wins downstream):
 * Claude Code → Codex → Gemini.
 *
 * Commands used, verified against local `--help` output:
 *   - `claude auth status --json`  (Claude Code 2.1.308: `--json  Output as JSON (default)`)
 *   - `codex login status`         (codex-cli 0.163.0: prints "Logged in using ChatGPT" to stderr, exit 0)
 *   - Gemini has no status subcommand (gemini 0.49.0). Its login is found in
 *     `~/.gemini/settings.json` `security.auth.selectedType` + `~/.gemini/oauth_creds.json`,
 *     or `GEMINI_API_KEY`. Credential files alone are not proof: Google can refuse the
 *     account (`IneligibleTierError`, e.g. "This client is no longer supported for Gemini
 *     Code Assist for individuals"). So a Google login is checked with the account probe below.
 *
 * Gemini account probe: `gemini --skip-trust -e none --allowed-mcp-server-names <none> -o json`
 * with empty stdin. Headless startup signs in and sets up the Code Assist account first
 * (`refreshAuth` → `setupUser`, the call that throws `IneligibleTierError`), printing
 * "Error authenticating: <error>" to stderr on failure. With no prompt it then exits 42
 * ("No input provided via stdin") before any model request, so the probe uses no generation.
 * Verified against gemini 0.49.0's bundle and on the owner's Mac (about 6 s). One probe per
 * worker lifetime and login: cached until `oauth_creds.json`'s refresh token or the auth type changes.
 * A probe that has not exited within GEMINI_ACCOUNT_PROBE_TIMEOUT_MS is stopped (SIGTERM to its
 * process group, SIGKILL to what is left after a grace window) and counts as not signed in. While it
 * runs, the probe is kept in the worker's process registry (processRegistry), so a worker shutdown
 * stops one still running instead of orphaning it (#7111: each restart orphaned a hung probe).
 */

import { spawn, type SpawnOptions } from 'child_process';
import { createHash } from 'crypto';
import { existsSync, readFileSync } from 'fs';
import { homedir } from 'os';
import { join, resolve } from 'path';
import { findClaudeExecutable } from '../../shared/find-claude-executable.js';
import { logger } from '../../utils/logger.js';
import { readClaudeOAuthToken, type OAuthTokenResult } from '../../shared/oauth-token.js';
import { buildOpenCodeEnv, hasAnthropicApiKey, hasAnthropicAuthToken, hasConfiguredClaudeOAuthToken } from '../../shared/EnvManager.js';

import { commandInvocation, resolveVoltaShim, selectWindowsCommandCandidate, windowsWhereExecutablePath } from '../../shared/spawn.js';
import { PROCESS_EXIT_POLL_INTERVAL_MS, processGroupHasProcessesThatHaveNotExited, type ProcessRegistry } from '../../supervisor/process-registry.js';

export type UsableAgentId = 'claude-code' | 'codex' | 'gemini' | 'opencode';

export interface UsableAgent {
  id: UsableAgentId;
  /** Resolved executable path, or null when the CLI is not installed. */
  path: string | null;
  authenticated: boolean;
  /** Why the agent is or is not usable, in plain words. Never contains a credential. */
  reason: string;
}

export interface CommandResult {
  /** Exit code, or null when the process never started or a signal ended it. */
  exitCode: number | null;
  stdout: string;
  stderr: string;
  /** True when stdout passed the capture cap and only its head and tail were kept. */
  stdoutTruncated?: boolean;
  /** True when stderr passed the capture cap and only its head and tail were kept. */
  stderrTruncated?: boolean;
  /**
   * Set only when the process could not be started (e.g. ENOENT). A command stopped through `CommandOptions.signal`
   * did start, so a stop never sets it: `exitCode` and the output tell how the command ended.
   */
  spawnError?: Error;
}

export interface CommandOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  /** Written to stdin, which is then closed; without it stdin is ignored. */
  input?: string;
  /**
   * Aborting it stops the command with `killSignal` (SIGTERM when none is given). The result still comes once the
   * command has exited, with everything it printed.
   *
   * On macOS and Linux the command starts as the leader of a process group of its own, and the signal goes to that
   * whole group, as Ctrl+C in a terminal does. The command found on PATH can be a launcher script that runs the real
   * CLI as its child and passes no signal on: an agent wrapper written in bash that traps INT is one, because bash runs
   * a trap only after its foreground child has exited, so a signal sent to the script alone never reaches the CLI.
   *
   * There the command has exited only once every process in its group has exited too. A launcher can exit before the CLI
   * it started: one with no SIGINT handler (a Node script, by Node's default) dies on the stop at once, while the CLI it
   * ran, sent the same stop, goes on writing out its turn. Its 'close' then comes when the CLI's output closes, or at once
   * when the CLI does not write to the command's own stdout and stderr. So the result comes once no process that has not
   * exited is left in the group (onProcessesLeftInItsGroup), and until then aborting still sends `killSignal` to what is
   * left of it. A process that has exited but that its parent never collects (a zombie) counts as exited: a container's
   * PID 1 that does not reap can adopt the CLI and leave it so for good (processGroupHasProcessesThatHaveNotExited).
   *
   * On Windows the signal goes to the command alone, through Node's own `signal` and `killSignal` options, as before.
   * Windows has no process group a signal can be sent to, Node ends a Windows process forcefully whatever the signal,
   * and a `.cmd` shim's program runs in a child of cmd.exe that this does not reach. Reaching that child would take
   * `taskkill /T /F`, which also kills outright: unlike SIGINT, it leaves the CLI no way to end its turn. So on
   * Windows a stop may not stop the program behind a shim.
   */
  signal?: AbortSignal;
  killSignal?: NodeJS.Signals;
  /**
   * Told at once, with the error, when the stop could not be sent to the command's process group on macOS and Linux:
   * during the abort, or before runCommand returns when `signal` was aborted already. "No such process" is not such an
   * error: the command has exited, so nothing was left to stop. After it, the command runs on until it ends by itself,
   * and its result comes as usual. Without it, the error is thrown during the abort, which reaches no caller: the
   * runtime reports it as an uncaught exception.
   */
  onStopNotSent?: (error: Error) => void;
  /**
   * Told the command's process id once it has started, with the process group a stop goes to: its own pid on macOS and
   * Linux when `signal` is given (see CommandOptions.signal), and undefined otherwise. Not told when it never started.
   * The conversation runner keeps a command with them while it runs, among its own running commands and in the worker's
   * process registry like every other process the worker starts, so the worker's shutdown waits for it and force-stops
   * it if it has not exited before the worker does.
   */
  onSpawn?: (started: { pid: number; processGroupId: number | undefined }) => void;
  /**
   * Told once, on macOS and Linux when `signal` is given, when everything the command wrote has been read and the
   * command has exited, but processes that have not exited are still left in its process group (see
   * CommandOptions.signal): the processes it started, such as the CLI behind a launcher that has exited. The result comes
   * once none is left, and a stop sent meanwhile still reaches them.
   */
  onProcessesLeftInItsGroup?: (left: { processGroupId: number; exitCode: number | null }) => void;
}

/** The spawn options that let `signal` stop the command (see CommandOptions.signal), and none without a signal. */
function stopOptionsFor(options: CommandOptions): Pick<SpawnOptions, 'detached' | 'signal' | 'killSignal'> {
  if (options.signal === undefined) return {};
  if (process.platform !== 'win32') return { detached: true };
  return { signal: options.signal, killSignal: options.killSignal };
}

/**
 * The most characters a collected stdout/stderr stream keeps whole. A child prints for as long as it runs (there is no
 * time limit, by owner rule), so without a ceiling a looping CLI grows worker memory without bound. Past it the middle
 * is dropped, logged once at WARN and marked in the text, and callers that parse the output refuse it (cutOutputText).
 *
 * Measured 2026-11-21 on the maintainer's machine. The largest output a caller parses is Claude Code's verbose
 * `--output-format json` turn, an array of that turn's messages. Summing the transcript records of each turn, from one
 * typed prompt to the next, over 6,618 turns in ~/.claude/projects gave 51.49 MiB at most (38 turns above 8 MiB), and
 * a UTF-8 byte count is never below its character count. `codex exec`'s final message peaked at 23,926 characters and
 * a Gemini reply at 19,320. 128 Mi characters sits about 2.5 times above the largest turn.
 */
export const MAX_STREAM_CHARS = 128 * 1024 * 1024;

/**
 * What a caller says when it will not read a stream the cap cut: the part it would parse is missing, so parsing what is
 * left would report a healthy CLI as broken, or accept a partial answer as the whole one.
 */
export function cutOutputText(toolName: string): string {
  return `${toolName} printed more than ${MAX_STREAM_CHARS.toLocaleString('en-US')} characters, the capture cap, so its output was not kept whole and is not read.`;
}

/**
 * A bounded stdout/stderr accumulator. The stream is kept as its chunks. While it fits the cap it is kept whole. Once
 * it passes the cap its first half-cap characters become a fixed head, and the rest is a rolling tail of chunks: the
 * oldest is dropped only while the others still hold half the cap. So the kept text is at most the cap plus one chunk,
 * a looping child pays one append per chunk instead of re-copying megabytes each time it prints, and no character (or
 * surrogate pair, which the UTF-8 decoder never splits across chunks) is cut. The cut is logged once, and the text marks
 * where the middle was dropped and how many characters it held. Callers that parse the text check `truncated()` first.
 */
function createCollectedStream(command: string, stream: 'stdout' | 'stderr') {
  const halfCap = MAX_STREAM_CHARS / 2;
  let head: string | null = null;
  /** The kept chunks are chunks[firstKept..]: dropping one moves the index, so no drop shifts the whole list. */
  const chunks: string[] = [];
  let firstKept = 0;
  let keptChars = 0;
  let droppedChars = 0;
  /** The first halfCap characters, taken out of the chunks; a chunk that straddles the boundary is split there. */
  const takeHead = (): string => {
    const parts: string[] = [];
    let taken = 0;
    let index = 0;
    while (taken + chunks[index].length <= halfCap) {
      parts.push(chunks[index]);
      taken += chunks[index].length;
      index++;
    }
    const straddling = chunks[index];
    let cut = halfCap - taken;
    // Never end the head between the two halves of a surrogate pair.
    const before = straddling.charCodeAt(cut - 1);
    if (before >= 0xd800 && before <= 0xdbff) cut--;
    parts.push(straddling.slice(0, cut));
    chunks.splice(0, index + 1, straddling.slice(cut));
    const text = parts.join('');
    keptChars -= text.length;
    return text;
  };
  return {
    add(chunk: string): void {
      chunks.push(chunk);
      keptChars += chunk.length;
      if (head === null) {
        if (keptChars <= MAX_STREAM_CHARS) return;
        head = takeHead();
        logger.warn('WORKER', 'Command output passed the capture cap; the middle is dropped', { command, stream, capChars: MAX_STREAM_CHARS });
      }
      while (keptChars - chunks[firstKept].length >= halfCap) {
        keptChars -= chunks[firstKept].length;
        droppedChars += chunks[firstKept].length;
        firstKept++;
      }
      // Compact once the dropped entries are the majority: the copy is paid for by the drops before it.
      if (firstKept * 2 > chunks.length) {
        chunks.splice(0, firstKept);
        firstKept = 0;
      }
    },
    truncated(): boolean {
      return head !== null;
    },
    text(): string {
      if (head === null) return chunks.join('');
      return `${head}\n[${droppedChars.toLocaleString('en-US')} characters dropped here: ${stream} passed the ${MAX_STREAM_CHARS.toLocaleString('en-US')} character capture cap]\n${chunks.slice(firstKept).join('')}`;
    },
  };
}

/**
 * Run a command with argv (no shell) and wait for it to exit, however long
 * that takes. Never rejects. The one spawn-and-collect helper for agent
 * detection, agent runs and the refresh's skill scripts.
 */
export function runCommand(command: string, args: string[], options?: CommandOptions): Promise<CommandResult>;
export function runCommand(spawnImplementation: typeof spawn, command: string, args: string[], options?: CommandOptions): Promise<CommandResult>;
export function runCommand(first: typeof spawn | string, second: string | string[], third: string[] | CommandOptions = {}, fourth: CommandOptions = {}): Promise<CommandResult> {
  const spawnImplementation = typeof first === 'string' ? spawn : first;
  const command = typeof first === 'string' ? first : second as string;
  const args = (typeof first === 'string' ? second : third) as string[];
  const options = (typeof first === 'string' ? third : fourth) as CommandOptions;
  return new Promise<CommandResult>(resolve => {
    const invocation = commandInvocation(command, args);
    const stopOptions = stopOptionsFor(options);
    const child = spawnImplementation(invocation.command, invocation.args, {
      windowsVerbatimArguments: invocation.windowsVerbatimArguments,
      cwd: options.cwd,
      env: options.env,
      ...stopOptions,
      windowsHide: true,
      stdio: [options.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    });
    // A group's id is its leader's pid, and `detached` made the command one (stopOptionsFor).
    if (child.pid !== undefined) options.onSpawn?.({ pid: child.pid, processGroupId: stopOptions.detached ? child.pid : undefined });
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    // A chatty or looping CLI would otherwise grow the retained string with
    // every chunk it prints, for as long as it runs (no time limit is an
    // owner rule). Past the cap each stream keeps its head and its tail in
    // bounded chunks; the truncation flags let callers tell a cut stream from
    // a complete one before they parse it.
    const stdoutStream = createCollectedStream(command, 'stdout');
    const stderrStream = createCollectedStream(command, 'stderr');
    let spawnError: Error | undefined;
    let settled = false;
    // macOS and Linux: aborting signals the command's whole process group, which `detached` made it the leader of.
    const processGroupStopSignal = stopOptions.detached ? options.signal : undefined;
    const stopProcessGroup = () => {
      // A command that never started has no group to stop; its 'error' reports that it did not start.
      if (child.pid === undefined) return;
      try {
        // A group's id is its leader's pid.
        process.kill(-child.pid, options.killSignal ?? 'SIGTERM');
      } catch (error) {
        // ESRCH: every process in the group has exited already, so nothing is left to stop.
        if ((error as NodeJS.ErrnoException).code === 'ESRCH') return;
        // Anything else: the stop was not sent, and the command runs on until it ends by itself (onStopNotSent).
        if (!options.onStopNotSent) throw error;
        options.onStopNotSent(error as Error);
      }
    };
    const settle = (result: CommandResult) => {
      if (settled) return;
      settled = true;
      // Once the command has ended, a late abort must not signal a process group that may no longer be its own.
      processGroupStopSignal?.removeEventListener('abort', stopProcessGroup);
      resolve(result);
    };
    // macOS and Linux: the processes it started may still be at work in its group (CommandOptions.signal). It ends once
    // every process in its group has exited, looked for again at the supervisor's interval for its own waits on processes
    // to exit.
    const settleOnceEveryProcessInItsGroupHasExited = async (processGroupId: number, result: CommandResult) => {
      if (await processGroupHasProcessesThatHaveNotExited(processGroupId)) {
        options.onProcessesLeftInItsGroup?.({ processGroupId, exitCode: result.exitCode });
        do await new Promise(resolveAfterTheInterval => setTimeout(resolveAfterTheInterval, PROCESS_EXIT_POLL_INTERVAL_MS));
        while (await processGroupHasProcessesThatHaveNotExited(processGroupId));
      }
      settle(result);
    };
    if (processGroupStopSignal?.aborted) stopProcessGroup();
    else processGroupStopSignal?.addEventListener('abort', stopProcessGroup, { once: true });
    child.on('error', error => {
      // Windows: Node's own abort (see CommandOptions.signal) stops a command that did start, and emits this
      // AbortError at once, while the command may still be finishing. It is not a failure to start: the command's
      // 'close' follows when it has exited, so wait for that.
      if (error.name === 'AbortError' && options.signal?.aborted) return;
      spawnError = error;
      // A child that never started may not emit 'close' on every runtime.
      settle({ exitCode: null, stdout: stdoutStream.text(), stderr: stderrStream.text(), spawnError });
    });
    child.stdout?.on('data', (chunk: string) => {
      stdoutStream.add(chunk);
    });
    child.stderr?.on('data', (chunk: string) => {
      stderrStream.add(chunk);
    });
    child.on('close', code => {
      const result: CommandResult = {
        exitCode: code,
        stdout: stdoutStream.text(),
        stderr: stderrStream.text(),
        stdoutTruncated: stdoutStream.truncated(),
        stderrTruncated: stderrStream.truncated(),
        spawnError,
      };
      // It has exited now when it has no process group of its own (no signal, or Windows).
      if (processGroupStopSignal === undefined || child.pid === undefined) {
        settle(result);
        return;
      }
      // A group's id is its leader's pid.
      void settleOnceEveryProcessInItsGroupHasExited(child.pid, result);
    });
    if (options.input !== undefined) {
      child.stdin?.on('error', () => { /* The exit code reports a command that stopped reading. */ });
      child.stdin?.end(options.input);
    }
  // A spawn that throws synchronously (bad arguments) rejects the executor; report it like a failed start.
  }).catch((error: unknown) => ({
    exitCode: null,
    stdout: '',
    stderr: '',
    spawnError: error instanceof Error ? error : new Error(String(error)),
  }));
}

export interface AgentDetectionDependencies {
  spawn: typeof spawn;
  findClaudeExecutable: () => string | Promise<string>;
  readClaudeOAuthToken: () => Promise<OAuthTokenResult>;
  hasAnthropicApiKey: () => boolean;
  hasAnthropicAuthToken: () => boolean;
  hasConfiguredClaudeOAuthToken: () => boolean;
  fileExists: (path: string) => boolean;
  readTextFile: (path: string) => string;
  environment: NodeJS.ProcessEnv;
  homeDirectory: () => string;
  platform: () => NodeJS.Platform;
  /** Wall clock, for token expiry. */
  now: () => number;
  /** Gemini account probe results by login (see the header), kept for the worker's lifetime. */
  geminiAccountChecks: Map<string, Promise<UsableAgent>>;
  /**
   * Where a running Gemini account probe is kept while it runs, so the worker's shutdown stops one
   * still running (see the header). Absent: the probe still cleans up after itself at its deadline.
   */
  processRegistry?: Pick<ProcessRegistry, 'register' | 'unregister'>;
}

/** Gemini with no MCP server allowed (none is named this), so no MCP server starts. */
export const GEMINI_NO_MCP_SERVERS = 'claude-mem-refresh-uses-no-mcp-servers';
/** gemini 0.49.0 ExitCodes.FATAL_INPUT_ERROR: startup (including sign-in) finished, no prompt was given. */
const GEMINI_NO_INPUT_EXIT_CODE = 42;
const GEMINI_ACCOUNT_PROBE_ARGS = ['--skip-trust', '-e', 'none', '--allowed-mcp-server-names', GEMINI_NO_MCP_SERVERS, '-o', 'json'];

/**
 * The probe exits in seconds when the CLI is healthy (about 6 s on the maintainer's Mac). gemini-cli 0.60.0 with
 * an expired OAuth sign-in instead prints its re-authentication prompt and never exits on stdin EOF (#7111), and
 * the refresh awaited this check with no bound, so one stale login hung every work-view refresh forever. The probe
 * stops itself at this deadline (see the header) and a timed-out probe counts as not signed in. Generous next to
 * the ~6 s a healthy probe takes, so a slow machine is not mistaken for a stuck one.
 */
export const GEMINI_ACCOUNT_PROBE_TIMEOUT_MS = 30_000;
/** How long the stopped probe has after its SIGTERM before SIGKILL goes to what is left of its process group. */
const GEMINI_ACCOUNT_PROBE_STOP_GRACE_MS = 5_000;
/** What a running account probe is called in the worker's process registry (ManagedProcessInfo.type). */
const GEMINI_ACCOUNT_CHECK_PROCESS_TYPE = 'gemini-account-check';

function geminiAccountCheckTimeoutReason(): string {
  return `Gemini is installed, but its account check did not exit within ${Math.round(GEMINI_ACCOUNT_PROBE_TIMEOUT_MS / 1000)} seconds (gemini-cli can sit at its re-authentication prompt instead of exiting on an empty stdin), so the check was stopped and Gemini is treated as not signed in`;
}

const defaultDependencies: AgentDetectionDependencies = {
  spawn,
  findClaudeExecutable: () => findClaudeExecutable('WORKER'),
  readClaudeOAuthToken: () => readClaudeOAuthToken(),
  hasAnthropicApiKey,
  hasAnthropicAuthToken,
  hasConfiguredClaudeOAuthToken,
  fileExists: existsSync,
  readTextFile: path => readFileSync(path, 'utf8'),
  environment: process.env,
  homeDirectory: homedir,
  platform: () => process.platform,
  now: Date.now,
  geminiAccountChecks: new Map(),
};

function describeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.split('\n')[0].trim() || 'unknown error';
}

/** Resolve a command on PATH the way ide-detection.ts does (`which` / `where.exe`). */
async function resolveOnPath(
  dependencies: AgentDetectionDependencies,
  command: string,
): Promise<{ path: string } | { path: null; reason: string }> {
  const windows = dependencies.platform() === 'win32';
  const lookup = windows ? windowsWhereExecutablePath(dependencies.environment) : 'which';
  const result = await runCommand(dependencies.spawn, lookup, [command]);
  const lines = result.stdout.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const firstLine = windows ? selectWindowsCommandCandidate(lines.filter(dependencies.fileExists), shim => resolveVoltaShim(command, shim)) : lines[0];
  if (result.exitCode !== 0 || !firstLine) {
    return { path: null, reason: `not installed: \`${command}\` is not on PATH` };
  }
  return { path: firstLine };
}

function commandFailureReason(command: string, result: CommandResult): string {
  if (result.spawnError) return `\`${command}\` could not start: ${describeError(result.spawnError)}`;
  const output = `${result.stdout}\n${result.stderr}`.trim().split('\n')[0]?.trim();
  return `\`${command}\` exited ${result.exitCode}${output ? `: ${output}` : ''}`;
}

async function detectClaudeCode(dependencies: AgentDetectionDependencies): Promise<UsableAgent> {
  let path: string;
  try {
    path = await dependencies.findClaudeExecutable();
  } catch (error) {
    return { id: 'claude-code', path: null, authenticated: false, reason: `not installed: ${describeError(error)}` };
  }

  if (dependencies.hasAnthropicApiKey()) {
    return { id: 'claude-code', path, authenticated: true, reason: 'ANTHROPIC_API_KEY in ~/.claude-mem/.env' };
  }
  if (dependencies.hasAnthropicAuthToken()) {
    return { id: 'claude-code', path, authenticated: true, reason: 'ANTHROPIC_AUTH_TOKEN in ~/.claude-mem/.env' };
  }
  if (dependencies.hasConfiguredClaudeOAuthToken()) {
    return { id: 'claude-code', path, authenticated: true, reason: 'CLAUDE_CODE_OAUTH_TOKEN in ~/.claude-mem/.env' };
  }

  const token = await dependencies.readClaudeOAuthToken();
  if (token.kind === 'present' && (token.expiresAt === undefined || token.expiresAt > dependencies.now())) {
    return { id: 'claude-code', path, authenticated: true, reason: `Claude Code OAuth login (${token.source})` };
  }

  // The token read is inconclusive: an expired access token is normally
  // refreshed by the CLI itself, and an absent read can be a keychain the
  // worker cannot see. Ask the CLI.
  const tokenSummary = token.kind === 'present' ? 'stored token expired' : `token ${token.kind}: ${token.reason}`;
  const status = await runCommand(dependencies.spawn, path, ['auth', 'status', '--json']);
  if (status.exitCode !== 0 && !status.stdout.trim()) {
    return {
      id: 'claude-code',
      path,
      authenticated: false,
      reason: `${tokenSummary}; ${commandFailureReason('claude auth status --json', status)}`,
    };
  }
  let parsed: { loggedIn?: unknown; authMethod?: unknown };
  try {
    parsed = JSON.parse(status.stdout);
  } catch (error) {
    return {
      id: 'claude-code',
      path,
      authenticated: false,
      reason: `${tokenSummary}; \`claude auth status --json\` printed unreadable JSON: ${describeError(error)}`,
    };
  }
  if (parsed.loggedIn === true) {
    const method = typeof parsed.authMethod === 'string' ? parsed.authMethod : 'unknown method';
    return { id: 'claude-code', path, authenticated: true, reason: `\`claude auth status\` reports logged in (${method})` };
  }
  return { id: 'claude-code', path, authenticated: false, reason: '`claude auth status` reports logged out' };
}

async function detectCodex(dependencies: AgentDetectionDependencies): Promise<UsableAgent> {
  const resolved = await resolveOnPath(dependencies, 'codex');
  if (resolved.path === null) return { id: 'codex', path: null, authenticated: false, reason: resolved.reason };
  const path = resolved.path;

  const status = await runCommand(dependencies.spawn, path, ['login', 'status']);
  // codex-cli prints the status line to stderr.
  const output = `${status.stdout}\n${status.stderr}`;
  if (status.exitCode === 0 && /Logged in/.test(output)) {
    const line = output.split('\n').map(text => text.trim()).find(text => /Logged in/.test(text));
    return { id: 'codex', path, authenticated: true, reason: line ?? 'Logged in' };
  }
  return {
    id: 'codex',
    path,
    authenticated: false,
    reason: commandFailureReason('codex login status', status),
  };
}

async function detectGemini(dependencies: AgentDetectionDependencies): Promise<UsableAgent> {
  const resolved = await resolveOnPath(dependencies, 'gemini');
  if (resolved.path === null) return { id: 'gemini', path: null, authenticated: false, reason: resolved.reason };
  const path = resolved.path;

  if (dependencies.environment.GEMINI_API_KEY?.trim()) {
    return { id: 'gemini', path, authenticated: true, reason: 'GEMINI_API_KEY is set' };
  }

  const configuredHome = dependencies.environment.GEMINI_CLI_HOME;
  const geminiDirectory = join(configuredHome ? resolve(configuredHome) : dependencies.homeDirectory(), '.gemini');
  const settingsPath = join(geminiDirectory, 'settings.json');
  const credentialsPath = join(geminiDirectory, 'oauth_creds.json');
  const settingsLabel = configuredHome ? settingsPath : '~/.gemini/settings.json';
  const credentialsLabel = configuredHome ? credentialsPath : '~/.gemini/oauth_creds.json';
  if (!dependencies.fileExists(settingsPath)) {
    return { id: 'gemini', path, authenticated: false, reason: `no GEMINI_API_KEY and no ${settingsLabel}` };
  }
  let selectedType: unknown;
  try {
    const settings = JSON.parse(dependencies.readTextFile(settingsPath)) as { security?: { auth?: { selectedType?: unknown } } };
    selectedType = settings.security?.auth?.selectedType;
  } catch (error) {
    return { id: 'gemini', path, authenticated: false, reason: `${settingsLabel} is unreadable: ${describeError(error)}` };
  }
  if (typeof selectedType !== 'string' || !selectedType) {
    return { id: 'gemini', path, authenticated: false, reason: `${settingsLabel} names no auth type` };
  }
  if (!dependencies.fileExists(credentialsPath)) {
    return { id: 'gemini', path, authenticated: false, reason: `auth type ${selectedType} but no ${credentialsLabel}` };
  }
  const loginKey = [path, selectedType, geminiLoginFingerprint(dependencies, credentialsPath)].join('\0');
  let check = dependencies.geminiAccountChecks.get(loginKey);
  if (!check) {
    check = probeGeminiAccount(dependencies, path, selectedType);
    dependencies.geminiAccountChecks.set(loginKey, check);
  }
  const result = await check;
  // Share in-flight checks, but retry failed probes on the next detection pass.
  if (!result.authenticated && dependencies.geminiAccountChecks.get(loginKey) === check) dependencies.geminiAccountChecks.delete(loginKey);
  return result;
}

/** A hash of the stored refresh token (it changes only on a new login), never the token itself. */
function geminiLoginFingerprint(dependencies: AgentDetectionDependencies, credentialsPath: string): string {
  let material: string;
  try {
    const credentials = JSON.parse(dependencies.readTextFile(credentialsPath)) as { refresh_token?: unknown };
    material = typeof credentials.refresh_token === 'string' ? credentials.refresh_token : JSON.stringify(credentials);
  } catch (error) {
    material = `unreadable: ${describeError(error)}`;
  }
  return createHash('sha256').update(material).digest('hex');
}

/** What one account probe ended with: the command's result, or the deadline that stopped it (#7111). */
interface GeminiAccountProbeOutcome {
  result?: CommandResult;
  timedOut: boolean;
}

/**
 * Runs the account probe with a bound. gemini-cli 0.60.0 with an expired OAuth sign-in prints its re-authentication
 * prompt and never exits on stdin EOF (#7111), and detection awaited this check with no bound, so one stale login
 * hung every work-view refresh forever. The probe stops at GEMINI_ACCOUNT_PROBE_TIMEOUT_MS: runCommand's abort
 * sends SIGTERM to the probe's whole process group (the process alone on Windows), and a CLI that outlives that
 * is force-stopped with its children after a grace window. The outcome is returned at the deadline either way —
 * the refresh proceeds without waiting for the CLI to actually die. While it runs, the probe is kept in the
 * worker's process registry (processRegistry), so a worker shutdown stops one still running instead of orphaning
 * it (#7111: each restart left another hung `gemini` process pair behind).
 */
async function runGeminiAccountProbe(dependencies: AgentDetectionDependencies, path: string): Promise<GeminiAccountProbeOutcome> {
  const registry = dependencies.processRegistry;
  // One timer drives both halves of the deadline: it stops the probe (SIGTERM to its group through runCommand's
  // abort) and resolves the outcome at the same moment, so the caller never waits twice.
  const controller = new AbortController();
  /** Set from onSpawn; the deadline's stop goes to this process group on macOS/Linux, to the process on Windows. */
  let started: { pid: number; processGroupId: number | undefined } | undefined;
  let exited = false;
  const registryId = () => (started === undefined ? null : `${GEMINI_ACCOUNT_CHECK_PROCESS_TYPE}:${started.pid}`);
  // CLAUDE_MEM_INTERNAL=1 keeps claude-mem's own Gemini hooks from recording the probe.
  const finished = runCommand(dependencies.spawn, path, GEMINI_ACCOUNT_PROBE_ARGS, {
    cwd: dependencies.homeDirectory(), env: { ...dependencies.environment, CLAUDE_MEM_INTERNAL: '1',
      // The probe runs in a different cwd; retain the profile selected here.
      ...(dependencies.environment.GEMINI_CLI_HOME ? { GEMINI_CLI_HOME: resolve(dependencies.environment.GEMINI_CLI_HOME) } : {}),
    }, input: '',
    signal: controller.signal,
    onSpawn: spawnStarted => {
      started = spawnStarted;
      // While it runs, the worker's shutdown stops it like every other process the worker starts.
      const id = registryId();
      if (registry && id) {
        const { pid, processGroupId } = spawnStarted;
        registry.register(id, {
          pid, type: GEMINI_ACCOUNT_CHECK_PROCESS_TYPE, startedAt: new Date().toISOString(),
          ...(processGroupId === undefined ? {} : { pgid: processGroupId }),
        });
      }
    },
  }).then(result => {
    exited = true;
    const id = registryId();
    // Only its own record goes, even if its pid has been given to another process since (ProcessRegistry.unregister).
    if (registry && id) registry.unregister(id, started!.pid);
    return result;
  });
  const deadline = new Promise<null>(resolve => {
    const timer = setTimeout(() => {
      controller.abort();
      resolve(null);
    }, GEMINI_ACCOUNT_PROBE_TIMEOUT_MS);
    // The probe's clock alone never keeps a worker alive: a shutdown stops the probe through the process registry
    // (when there is one) or leaves it to the stop sent here.
    timer.unref?.();
    finished.then(() => clearTimeout(timer));
  });
  const result = await Promise.race([finished, deadline]);
  if (result !== null) return { result, timedOut: false };
  // The deadline passed and the CLI has not exited: the abort above has sent its stop. What survives SIGTERM is
  // force-stopped with its children after the grace window. The timer is not kept alive for this: if the worker
  // exits first, the stop has been sent already and the process registry (when there is one) covers the rest.
  const forceStop = setTimeout(() => {
    if (exited || started === undefined) return;
    try {
      // The group, which may hold children it started; the process alone on Windows, which has no group.
      process.kill(started.processGroupId === undefined ? started.pid : -started.processGroupId, 'SIGKILL');
    } catch { /* Every process in the group has exited already. */ }
  }, GEMINI_ACCOUNT_PROBE_STOP_GRACE_MS);
  forceStop.unref?.();
  return { timedOut: true };
}

/** Parses the outcome of an account probe that exited by itself (see the header for the exits). */
function geminiAccountProbeResult(path: string, selectedType: string, result: CommandResult): UsableAgent {
  const authenticationError = /Error authenticating:\s*(.+)/.exec(result.stderr)?.[1]?.trim();
  if (authenticationError) {
    const googleMessage = authenticationError.replace(/^[A-Za-z]*Error:\s*/, '');
    const reason = /IneligibleTierError/.test(authenticationError)
      ? `Gemini is installed, but this Google account can't use it: ${googleMessage}`
      : `Gemini is installed, but its Google sign-in failed: ${googleMessage}`;
    return { id: 'gemini', path, authenticated: false, reason };
  }
  // 42 = signed in, then stopped for lack of a prompt; 0 = a startup hook supplied one and Gemini answered it.
  if (result.exitCode === GEMINI_NO_INPUT_EXIT_CODE || result.exitCode === 0) {
    return { id: 'gemini', path, authenticated: true, reason: `auth type ${selectedType}: Gemini signed in to this Google account` };
  }
  return { id: 'gemini', path, authenticated: false, reason: commandFailureReason('gemini (account check)', result) };
}

/** Starts Gemini headless with no prompt: it signs in, then exits before any model request (see the header). */
async function probeGeminiAccount(dependencies: AgentDetectionDependencies, path: string, selectedType: string): Promise<UsableAgent> {
  logger.info('WORKER', 'Gemini account check started', { authType: selectedType });
  const { result, timedOut } = await runGeminiAccountProbe(dependencies, path);
  if (timedOut || result === undefined) {
    logger.warn('WORKER', 'Gemini account check did not exit before its deadline; stopped it and treated it as not signed in', { authType: selectedType, deadlineMs: GEMINI_ACCOUNT_PROBE_TIMEOUT_MS });
    return { id: 'gemini', path, authenticated: false, reason: geminiAccountCheckTimeoutReason() };
  }
  const agent = geminiAccountProbeResult(path, selectedType, result);
  logger.info('WORKER', `Gemini account check ${agent.authenticated ? 'succeeded' : 'failed'}`, { authType: selectedType, reason: agent.reason });
  return agent;
}

async function detectOpenCode(dependencies: AgentDetectionDependencies): Promise<UsableAgent> {
  const resolved = await resolveOnPath(dependencies, 'opencode');
  if (resolved.path === null) return { id: 'opencode', path: null, authenticated: false, reason: resolved.reason };
  const path = resolved.path;
  const noCredentials = '`opencode auth list` reports no credentials (run `opencode auth login`)';

  // OpenCode 2.x lists stored and environment connections for each integration.
  const env = buildOpenCodeEnv();
  const list = await runCommand(dependencies.spawn, path, ['auth', 'list', '--format', 'json'], { env });
  if (list.exitCode === 0) {
    let integrations: unknown;
    try {
      integrations = JSON.parse(list.stdout);
    } catch {
      return { id: 'opencode', path, authenticated: false, reason: '`opencode auth list --format json` returned invalid JSON' };
    }
    const authenticated = Array.isArray(integrations) && integrations.some(
      integration => Array.isArray(integration?.connections) && integration.connections.length > 0,
    );
    return { id: 'opencode', path, authenticated, reason: authenticated ? '`opencode auth list` reports a connected provider' : noCredentials };
  }

  // Older CLIs reject --format and print a credential count in the plain list.
  const status = await runCommand(dependencies.spawn, path, ['auth', 'list'], { env });
  const output = `${status.stdout}\n${status.stderr}`.replace(/\x1b\[[0-9;]*m/g, '');
  if (status.exitCode !== 0) {
    return { id: 'opencode', path, authenticated: false, reason: commandFailureReason('opencode auth list', status) };
  }
  const count = Number(/(\d+)\s+credentials?\b/i.exec(output)?.[1] ?? 0);
  if (count > 0) {
    return { id: 'opencode', path, authenticated: true, reason: `\`opencode auth list\` reports ${count} credential${count === 1 ? '' : 's'}` };
  }
  return { id: 'opencode', path, authenticated: false, reason: noCredentials };
}

async function runCheck(
  id: UsableAgentId,
  check: (dependencies: AgentDetectionDependencies) => Promise<UsableAgent>,
  dependencies: AgentDetectionDependencies,
): Promise<UsableAgent> {
  try {
    return await check(dependencies);
  } catch (error) {
    return { id, path: null, authenticated: false, reason: `check failed: ${describeError(error)}` };
  }
}

/** The checks' priority order (the first authenticated agent wins downstream). */
const ALL_AGENT_IDS: readonly UsableAgentId[] = ['claude-code', 'codex', 'gemini', 'opencode'];

/**
 * Report Claude Code, Codex, Gemini and OpenCode in priority order, each with
 * whether it is installed (`path`) and logged in (`authenticated`). Never throws.
 *
 * `only` names the agents a caller may actually use: only those checks run, so a refresh pinned to one
 * agent does not start another CLI it will never use (#7111: the Gemini account probe hung the whole
 * refresh). Absent names every agent; an empty list checks nothing and reports none.
 */
export async function detectUsableAgents(
  overrides: Partial<AgentDetectionDependencies> = {},
  only?: readonly UsableAgentId[],
): Promise<UsableAgent[]> {
  const dependencies = { ...defaultDependencies, ...overrides };
  const ids = only ? ALL_AGENT_IDS.filter(id => only.includes(id)) : ALL_AGENT_IDS;
  return Promise.all(ids.map(id => runCheck(id, AGENT_CHECKS[id], dependencies)));
}

/** Each agent's own check, by id: what detectUsableAgent runs. */
const AGENT_CHECKS: Record<UsableAgentId, (dependencies: AgentDetectionDependencies) => Promise<UsableAgent>> = {
  'claude-code': detectClaudeCode,
  codex: detectCodex,
  gemini: detectGemini,
  opencode: detectOpenCode,
};

/**
 * Report one agent as detectUsableAgents reports it: whether it is installed (`path`) and logged in (`authenticated`).
 * Only that agent's own check runs, so no other CLI is started; with a Google login, Gemini's check starts the Gemini
 * CLI headless (see the header). Never throws.
 */
export async function detectUsableAgent(
  id: UsableAgentId,
  overrides: Partial<AgentDetectionDependencies> = {},
): Promise<UsableAgent> {
  return runCheck(id, AGENT_CHECKS[id], { ...defaultDependencies, ...overrides });
}
