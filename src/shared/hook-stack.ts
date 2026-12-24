/**
 * One reading of the local capture stack: installed plugin version, the
 * launcher protocol that plugin expects, the on-PATH launcher's protocol, and
 * the worker version. TeamBrain, doctor, and the session-start heal all use
 * this so a stale launcher cannot silently split teammates onto different
 * hook contracts.
 *
 * The expected protocol comes from the installed plugin, not from the npx
 * CLI running the check. `npx claude-mem@latest` can be newer than the
 * plugin the hooks actually run.
 */
import { existsSync, readFileSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import { findExecutableOnPath, probeLauncherVersion } from '../launcher/install-launcher.js';
import { LAUNCHER_PROTOCOL } from '../launcher/launcher-protocol.js';
import { readLauncherMode } from './hooks-launcher-selection.js';
import { getWorkerBaseUrl, resolvePluginRoot, type PluginRootResolution } from './worker-utils.js';

export const INSTALLED_LAUNCHER_PROTOCOL_FILENAME = 'launcher-protocol';
export const HOOK_LAUNCHER_HEAL_SKIP_ENV = 'CLAUDE_MEM_HOOK_LAUNCHER_HEAL';

export interface HookStack {
  pluginRoot: string | null;
  pluginVersion: string | null;
  expectedProtocol: number | null;
  launcherPath: string | null;
  launcherProtocol: number | null;
  launcherMode: 'node' | 'compiled';
  workerVersion: string | null;
}

export function parseLauncherProtocol(value: string): number | null {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const protocol = Number(trimmed);
  return Number.isInteger(protocol) && protocol > 0 ? protocol : null;
}

/** Protocol the installed plugin's launcher and self-heal were built with. */
export function readInstalledLauncherProtocol(pluginRoot: string): number | null {
  const protocolPath = join(pluginRoot, 'scripts', INSTALLED_LAUNCHER_PROTOCOL_FILENAME);
  if (existsSync(protocolPath)) {
    try {
      const fromFile = parseLauncherProtocol(readFileSync(protocolPath, 'utf-8'));
      if (fromFile !== null) return fromFile;
    } catch {
      // Fall through to the bundled self-heal, which older plugins still ship.
    }
  }
  const ensureLauncherPath = join(pluginRoot, 'scripts', 'ensure-launcher.cjs');
  if (!existsSync(ensureLauncherPath)) return null;
  try {
    return parseLauncherProtocolFromBundle(readFileSync(ensureLauncherPath, 'utf-8'));
  } catch {
    return null;
  }
}

/** Minified ensure-launcher.cjs keeps the protocol as a literal next to these phrases. */
export function parseLauncherProtocolFromBundle(source: string): number | null {
  const patterns = [
    /protocol!==(\d+)/,
    /expected \$\{(\d+)\}/,
    /protocol \$\{(\d+)\}/,
    /\(protocol \$\{(\d+)\}\)/,
  ];
  for (const pattern of patterns) {
    const match = source.match(pattern);
    if (match) return parseLauncherProtocol(match[1] ?? '');
  }
  return null;
}

export function placedLauncherPath(
  homeDirectory: string = homedir(),
  platform: NodeJS.Platform = process.platform,
  environment: NodeJS.ProcessEnv = process.env,
): string {
  if (platform === 'win32') {
    const localAppData = environment.LOCALAPPDATA || join(homeDirectory, 'AppData', 'Local');
    return join(localAppData, 'claude-mem', 'bin', 'claude-mem.exe');
  }
  return join(homeDirectory, '.local', 'bin', 'claude-mem');
}

export function resolveLauncherOnPath(
  environment: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string | null {
  return findExecutableOnPath('claude-mem', environment.PATH ?? '', platform);
}

function readLauncherModeSafe(): 'node' | 'compiled' {
  try {
    return readLauncherMode();
  } catch {
    return 'compiled';
  }
}

async function readWorkerVersion(timeoutMs: number): Promise<string | null> {
  try {
    // readOnly: a TeamBrain status or join check must not seed settings.json.
    const response = await fetch(`${getWorkerBaseUrl({ readOnly: true })}/api/health`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    const body = await response.json() as { version?: unknown };
    return typeof body.version === 'string' && body.version.trim() ? body.version.trim() : null;
  } catch {
    return null;
  }
}

export async function readHookStack(options: {
  plugin?: PluginRootResolution | null;
  timeoutMs?: number;
  probeLauncher?: boolean;
} = {}): Promise<HookStack> {
  const plugin = options.plugin === undefined ? resolvePluginRoot() : options.plugin;
  const launcherMode = readLauncherModeSafe();
  const launcherPath = launcherMode === 'compiled'
    ? (resolveLauncherOnPath() ?? (existsSync(placedLauncherPath()) ? placedLauncherPath() : null))
    : null;
  const launcherProtocol = options.probeLauncher === false || launcherPath === null
    ? null
    : probeLauncherVersion(launcherPath).protocol;
  return {
    pluginRoot: plugin?.root ?? null,
    pluginVersion: plugin?.version ?? null,
    expectedProtocol: plugin ? readInstalledLauncherProtocol(plugin.root) : null,
    launcherPath,
    launcherProtocol,
    launcherMode,
    workerVersion: await readWorkerVersion(options.timeoutMs ?? 2_000),
  };
}

export function hookStackProblems(stack: HookStack): string[] {
  if (!stack.pluginRoot) return [];
  const problems: string[] = [];
  if (
    stack.launcherMode === 'compiled'
    && stack.expectedProtocol !== null
    && stack.launcherProtocol !== null
    && stack.launcherProtocol !== stack.expectedProtocol
  ) {
    problems.push(
      `the hook launcher speaks protocol ${stack.launcherProtocol}, and the installed plugin expects ${stack.expectedProtocol}`,
    );
  }
  if (
    stack.pluginVersion
    && stack.workerVersion
    && stack.pluginVersion !== stack.workerVersion
  ) {
    problems.push(`the worker is ${stack.workerVersion}, and the installed plugin is ${stack.pluginVersion}`);
  }
  return problems;
}

export function hookStackMatches(stack: HookStack): boolean {
  return hookStackProblems(stack).length === 0;
}

export function describeHookStack(stack: HookStack): string {
  if (!stack.pluginRoot) return 'Hooks: no installed plugin';
  const plugin = stack.pluginVersion ? `plugin ${stack.pluginVersion}` : 'plugin installed';
  const worker = stack.workerVersion ? `worker ${stack.workerVersion}` : 'worker version unknown';
  if (stack.launcherMode === 'node') {
    return `Hooks: ${plugin}, ${worker}, Node launcher`;
  }
  const launcher = stack.launcherProtocol !== null
    ? `launcher protocol ${stack.launcherProtocol}`
    : 'launcher protocol unknown';
  const expected = stack.expectedProtocol !== null ? `, plugin expects ${stack.expectedProtocol}` : '';
  return `Hooks: ${plugin}, ${worker}, ${launcher}${expected}`;
}

export function hookStackFixHint(): string {
  return 'Run `npx claude-mem install`, then start a new session so every agent refreshes the hook launcher.';
}

/** Fallback when an older plugin has no recorded protocol: this package's own protocol. */
export function expectedProtocolOrPackage(pluginRoot: string | null): number {
  if (!pluginRoot) return LAUNCHER_PROTOCOL;
  return readInstalledLauncherProtocol(pluginRoot) ?? LAUNCHER_PROTOCOL;
}
