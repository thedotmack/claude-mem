import { accessSync, constants, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { posix } from 'node:path';

/** The default setting value; a bare name resolved through PATH by spawn. */
export const CODEX_DEFAULT_COMMAND = 'codex';

/** True for a regular file this process can execute. */
export function isExecutablePosixFile(candidate: string): boolean {
  try {
    if (!statSync(candidate).isFile()) return false;
    accessSync(candidate, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Where the Codex CLI usually lives when the worker runs with a minimal PATH
 * (macOS GUI/launchd, systemd user services): the per-user bin folder, the
 * Homebrew and /usr/local prefixes, and the desktop app bundles.
 * `claude-mem doctor` keeps its own list in src/npx-cli/install/tool-path.ts.
 */
export function codexPosixFallbackPaths(home: string = homedir()): string[] {
  return [
    posix.join(home, '.local', 'bin', 'codex'),
    '/opt/homebrew/bin/codex',
    '/usr/local/bin/codex',
    '/home/linuxbrew/.linuxbrew/bin/codex',
    '/Applications/ChatGPT.app/Contents/Resources/codex',
    '/Applications/Codex.app/Contents/Resources/codex',
    '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex',
  ];
}

export interface ResolveCodexOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  home?: string;
  isExecutable?: (candidate: string) => boolean;
}

/**
 * Resolve the default `codex` command to an absolute executable on POSIX.
 *
 * A worker started by launchd or a minimal service PATH cannot spawn a bare
 * `codex`: `/opt/homebrew/bin`, `/usr/local/bin` and `~/.local/bin` are absent
 * from that PATH, so the app-server launch failed with ENOENT even though the
 * CLI was installed (#7281). PATH order is kept first, and a PATH hit is
 * returned as its absolute path (the same file exec would pick), so the
 * executable fingerprint sees an in-place upgrade. When PATH has no codex, the
 * usual install locations are probed; a miss keeps the bare name. Anything
 * else (an explicit setting, or Windows, whose .cmd shim
 * resolveCodexAppServerCommand looks up) is left untouched. Only stat calls:
 * nothing is executed.
 */
export function resolveCodexExecutable(codexPath: string, options: ResolveCodexOptions = {}): string {
  if (codexPath !== CODEX_DEFAULT_COMMAND) return codexPath;
  const platform = options.platform ?? process.platform;
  if (platform === 'win32') return codexPath;
  const env = options.env ?? process.env;
  const home = options.home ?? homedir();
  const isExecutable = options.isExecutable ?? isExecutablePosixFile;
  for (const entry of (env.PATH ?? '').split(':')) {
    // Relative entries would resolve against the worker's own cwd, not the
    // caller's; only absolute directories are trusted for a lookup like this.
    if (!entry || !entry.startsWith('/')) continue;
    const candidate = posix.join(entry, CODEX_DEFAULT_COMMAND);
    if (isExecutable(candidate)) return candidate;
  }
  for (const candidate of codexPosixFallbackPaths(home)) {
    if (isExecutable(candidate)) return candidate;
  }
  return codexPath;
}
