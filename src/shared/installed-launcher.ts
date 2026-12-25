/**
 * Where the placed hook launcher lives, and which protocol the installed
 * plugin expects of it. Kept free of the installer so the session-start hook
 * can import it without growing the hook bundle.
 */
import { existsSync, readFileSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';

export const INSTALLED_LAUNCHER_PROTOCOL_FILENAME = 'launcher-protocol';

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
