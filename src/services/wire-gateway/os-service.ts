// SPDX-License-Identifier: Apache-2.0
//
// Per-user OS service for the wire gateway (plan D14). After a reboot, wired
// agents need the gateway before any Claude Code session starts the worker,
// and claude-mem has no OS autostart of its own. Every service runs
// `bun <plugin>/scripts/wire-gateway-service.cjs start --foreground`.
//
//   macOS   ~/Library/LaunchAgents/ai.claude-mem.wire-gateway.plist
//           https://developer.apple.com/library/archive/documentation/MacOSX/Conceptual/BPSystemStartup/Chapters/CreatingLaunchdJobs.html
//   Linux   ~/.config/systemd/user/claude-mem-wire-gateway.service
//           https://www.freedesktop.org/software/systemd/man/latest/systemd.service.html
//   Windows schtasks /Create /SC ONLOGON
//           https://learn.microsoft.com/windows-server/administration/windows-commands/schtasks-create

import { spawnSync } from 'child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { homedir } from 'os';
import { dirname, join } from 'path';
import { DATA_DIR } from '../../shared/paths.js';
import { sanitizeEnv } from '../../supervisor/env-sanitizer.js';
import { logger } from '../../utils/logger.js';

export const LAUNCH_AGENT_LABEL = 'ai.claude-mem.wire-gateway';
export const SYSTEMD_UNIT_NAME = 'claude-mem-wire-gateway.service';
export const WINDOWS_TASK_NAME = 'claude-mem wire gateway';

// How long past the drain budget a supervisor waits after SIGTERM before it
// SIGKILLs the gateway. `wire stop` waits the same window.
export const WIRE_GATEWAY_STOP_EXIT_MARGIN_MS = 15_000;

export interface WireGatewayServiceCommand {
  bunPath: string;
  scriptPath: string;
  /** CLAUDE_MEM_WIRE_GATEWAY_DRAIN_TIMEOUT_MS: the supervisor's stop timeout covers it. */
  drainTimeoutMs: number;
  /** Defaults to the resolved DATA_DIR, so a shell-only CLAUDE_MEM_DATA_DIR survives a reboot. */
  dataDir?: string;
  /**
   * The resolved CLAUDE_MEM_WIRE_GATEWAY_HOST and _PORT. connect writes this
   * address into the agent's config, so the service pins it: a shell-only
   * override must survive a login, or the wired agent dials a dead port.
   */
  host: string;
  port: number;
}

/** The env every service definition sets before it starts Bun. */
function serviceEnvironment(command: WireGatewayServiceCommand): Array<[name: string, value: string]> {
  return [
    ['CLAUDE_MEM_DATA_DIR', command.dataDir ?? DATA_DIR],
    ['CLAUDE_MEM_WIRE_GATEWAY_HOST', command.host],
    ['CLAUDE_MEM_WIRE_GATEWAY_PORT', String(command.port)],
  ];
}

/** Seconds a supervisor must allow between SIGTERM and exit: the drain plus a margin. */
export function serviceStopTimeoutSeconds(drainTimeoutMs: number): number {
  return Math.ceil((drainTimeoutMs + WIRE_GATEWAY_STOP_EXIT_MARGIN_MS) / 1000);
}

function serviceArguments(command: WireGatewayServiceCommand): string[] {
  return [command.bunPath, command.scriptPath, 'start', '--foreground'];
}

export function launchAgentPlistPath(home: string = homedir()): string {
  return join(home, 'Library', 'LaunchAgents', `${LAUNCH_AGENT_LABEL}.plist`);
}

export function systemdUnitPath(home: string = homedir()): string {
  return join(home, '.config', 'systemd', 'user', SYSTEMD_UNIT_NAME);
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * KeepAlive restarts the gateway only after a failed exit: `wire stop` and a
 * second instance that finds one already running both exit 0 and stay down.
 */
export function buildLaunchAgentPlist(command: WireGatewayServiceCommand): string {
  const dataDir = command.dataDir ?? DATA_DIR;
  const programArguments = serviceArguments(command)
    .map(argument => `    <string>${escapeXml(argument)}</string>`)
    .join('\n');
  const environmentVariables = serviceEnvironment(command)
    .map(([name, value]) => `    <key>${name}</key>\n    <string>${escapeXml(value)}</string>`)
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LAUNCH_AGENT_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${programArguments}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${environmentVariables}
  </dict>
  <key>WorkingDirectory</key>
  <string>${escapeXml(dataDir)}</string>
  <key>RunAtLoad</key>
  <true/>
  <key>ExitTimeOut</key>
  <integer>${serviceStopTimeoutSeconds(command.drainTimeoutMs)}</integer>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
</dict>
</plist>
`;
}

/** A literal `%` in a unit file: systemd expands `%h` and the like in every path and command. */
function escapeSystemdSpecifiers(value: string): string {
  return value.replace(/%/g, '%%');
}

/** systemd quotes: wrap in double quotes, escape backslash and double quote. */
function quoteSystemdArgument(value: string): string {
  return `"${escapeSystemdSpecifiers(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

export function buildSystemdUnit(command: WireGatewayServiceCommand): string {
  const dataDir = command.dataDir ?? DATA_DIR;
  // WorkingDirectory= takes the rest of the line as the path: a quote would be part of it, and systemd then refuses the whole unit.
  return `[Unit]
Description=claude-mem wire gateway

[Service]
Type=simple
ExecStart=${serviceArguments(command).map(quoteSystemdArgument).join(' ')}
${serviceEnvironment(command).map(([name, value]) => `Environment=${quoteSystemdArgument(`${name}=${value}`)}`).join('\n')}
WorkingDirectory=${escapeSystemdSpecifiers(dataDir)}
Restart=on-failure
TimeoutStopSec=${serviceStopTimeoutSeconds(command.drainTimeoutMs)}

[Install]
WantedBy=default.target
`;
}

/**
 * cmd.exe parses the task line in two passes (https://ss64.com/nt/syntax-esc.html):
 * %VAR% expansion over the whole line, quoted or not, then `& | < > ( ) ^`
 * as operators outside double quotes, where `^` escapes the next character.
 * Every literal `%` is written as `^%`, so the text between any two `%` ends
 * in `^` and never names a variable; the caret is removed in the second pass.
 * Windows paths cannot contain `"`, so one is refused rather than escaped.
 */
function refuseDoubleQuote(value: string): string {
  if (value.includes('"')) {
    throw new Error(`Cannot write a Windows logon task for a path containing a double quote: ${value}`);
  }
  return value;
}

/** A quoted cmd argument: inside quotes only `%` is live, so each `%` steps outside as `"^%"`. */
function quoteCmdArgument(value: string): string {
  return `"${refuseDoubleQuote(value).replace(/%/g, '"^%"')}"`;
}

/** An unquoted cmd value: every metacharacter caret-escaped. */
function escapeCmdUnquoted(value: string): string {
  return refuseDoubleQuote(value).replace(/[\^&|<>()%!]/g, '^$&');
}

/**
 * A logon task has no environment of its own, so the task runs cmd.exe to set
 * CLAUDE_MEM_DATA_DIR and the gateway host and port before it starts Bun. `/s`
 * makes cmd strip only the outer quotes; `/v:off` keeps `!` literal. Each value uses the unquoted
 * `set VAR=value` form: the quoted `set "VAR=value"` form cannot carry the
 * `"^%"` escape. Windows has no SIGTERM drain to wait for (stop tree-kills).
 * https://learn.microsoft.com/windows-server/administration/windows-commands/cmd
 */
export function buildSchtasksCreateArguments(command: WireGatewayServiceCommand): string[] {
  const setCommands = serviceEnvironment(command).map(([name, value]) => `set ${name}=${escapeCmdUnquoted(value)}&& `).join('');
  const bunCommand = serviceArguments(command).map(quoteCmdArgument).join(' ');
  const taskRun = `cmd.exe /d /v:off /s /c "${setCommands}${bunCommand}"`;
  return ['/Create', '/F', '/SC', 'ONLOGON', '/RL', 'LIMITED', '/TN', WINDOWS_TASK_NAME, '/TR', taskRun];
}

/** Run an OS service manager command with a sanitized env. Throws with its stderr on failure. */
function runServiceManager(executable: string, args: string[], options: { allowFailure?: boolean } = {}): void {
  const result = spawnSync(executable, args, {
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    env: sanitizeEnv(process.env),
  });
  if (result.error && !options.allowFailure) {
    throw new Error(`${executable} could not run: ${result.error.message}`);
  }
  if (result.status !== 0 && !options.allowFailure) {
    throw new Error(`${executable} ${args.join(' ')} exited ${result.status ?? 'null'}: ${(result.stderr ?? '').trim()}`);
  }
}

/** A definition file whose service could not be started is taken away again, so a computer without the service manager never looks installed. */
function removingFileOnFailure(filePath: string, startService: () => void): void {
  try {
    startService();
  } catch (error) {
    rmSync(filePath, { force: true });
    throw error;
  }
}

function launchctlDomain(): string {
  const uid = process.getuid?.();
  if (uid === undefined) {
    throw new Error('launchctl needs a user id');
  }
  return `gui/${uid}`;
}

/** Install and start the per-user service. Returns a line for the user. */
export function installWireGatewayOsService(command: WireGatewayServiceCommand): string {
  switch (process.platform) {
    case 'darwin': {
      const plistPath = launchAgentPlistPath();
      mkdirSync(dirname(plistPath), { recursive: true });
      writeFileSync(plistPath, buildLaunchAgentPlist(command));
      removingFileOnFailure(plistPath, () => {
        // bootout first so a changed plist replaces the loaded one; it fails when nothing is loaded.
        runServiceManager('launchctl', ['bootout', launchctlDomain(), plistPath], { allowFailure: true });
        runServiceManager('launchctl', ['bootstrap', launchctlDomain(), plistPath]);
      });
      logger.info('WIRE', 'Installed wire gateway LaunchAgent', { plistPath });
      return `Installed ${plistPath}`;
    }
    case 'linux': {
      const unitPath = systemdUnitPath();
      mkdirSync(dirname(unitPath), { recursive: true });
      writeFileSync(unitPath, buildSystemdUnit(command));
      removingFileOnFailure(unitPath, () => {
        runServiceManager('systemctl', ['--user', 'daemon-reload']);
        runServiceManager('systemctl', ['--user', 'enable', '--now', SYSTEMD_UNIT_NAME]);
      });
      logger.info('WIRE', 'Installed wire gateway systemd user unit', { unitPath });
      return `Installed ${unitPath}`;
    }
    case 'win32': {
      runServiceManager('schtasks', buildSchtasksCreateArguments(command));
      runServiceManager('schtasks', ['/Run', '/TN', WINDOWS_TASK_NAME], { allowFailure: true });
      logger.info('WIRE', 'Installed wire gateway logon task', { taskName: WINDOWS_TASK_NAME });
      return `Installed logon task "${WINDOWS_TASK_NAME}"`;
    }
    default:
      throw new Error(`claude-mem wire service install does not support ${process.platform}`);
  }
}

/**
 * Point an installed service at this copy of the gateway: an update can move the plugin to a new folder and remove the
 * old one, and the service would then start nothing at the next login. Only the definition file is rewritten; the
 * running gateway is left alone. Returns whether it changed. A Windows logon task has no file to compare, so it is
 * written again (`/Create /F`), which the caller asks for only when the version changed.
 */
export function refreshWireGatewayOsService(command: WireGatewayServiceCommand, options: { versionChanged: boolean }): boolean {
  if (process.platform === 'win32') {
    if (!options.versionChanged || !isWireGatewayOsServiceInstalled()) return false;
    runServiceManager('schtasks', buildSchtasksCreateArguments(command));
    return true;
  }
  const [filePath, content] = process.platform === 'darwin'
    ? [launchAgentPlistPath(), buildLaunchAgentPlist(command)]
    : [systemdUnitPath(), buildSystemdUnit(command)];
  if (!existsSync(filePath) || readFileSync(filePath, 'utf8') === content) return false;
  writeFileSync(filePath, content);
  return true;
}

/** Whether the per-user service is installed (connect installs it once, plan D14). */
export function isWireGatewayOsServiceInstalled(): boolean {
  switch (process.platform) {
    case 'darwin':
      return existsSync(launchAgentPlistPath());
    case 'linux':
      return existsSync(systemdUnitPath());
    case 'win32':
      return spawnSync('schtasks', ['/Query', '/TN', WINDOWS_TASK_NAME], { stdio: 'ignore', windowsHide: true, env: sanitizeEnv(process.env) }).status === 0;
    default:
      return false;
  }
}

/** Stop and remove the per-user service. Returns a line for the user. */
export function uninstallWireGatewayOsService(): string {
  switch (process.platform) {
    case 'darwin': {
      const plistPath = launchAgentPlistPath();
      if (!existsSync(plistPath)) return 'Wire gateway LaunchAgent is not installed';
      runServiceManager('launchctl', ['bootout', launchctlDomain(), plistPath], { allowFailure: true });
      rmSync(plistPath, { force: true });
      return `Removed ${plistPath}`;
    }
    case 'linux': {
      const unitPath = systemdUnitPath();
      if (!existsSync(unitPath)) return 'Wire gateway systemd user unit is not installed';
      runServiceManager('systemctl', ['--user', 'disable', '--now', SYSTEMD_UNIT_NAME], { allowFailure: true });
      rmSync(unitPath, { force: true });
      runServiceManager('systemctl', ['--user', 'daemon-reload'], { allowFailure: true });
      return `Removed ${unitPath}`;
    }
    case 'win32': {
      runServiceManager('schtasks', ['/Delete', '/F', '/TN', WINDOWS_TASK_NAME]);
      return `Removed logon task "${WINDOWS_TASK_NAME}"`;
    }
    default:
      throw new Error(`claude-mem wire service uninstall does not support ${process.platform}`);
  }
}
