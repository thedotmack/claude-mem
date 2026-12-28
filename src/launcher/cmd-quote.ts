/**
 * Windows command-line quoting for the launcher's `.cmd`/`.bat` bun shim.
 *
 * Kept in this directory (rather than `src/shared/spawn.ts`) because the
 * launcher is compiled into a version-stable binary that must not import
 * worker/shared helpers (`claude-mem-launcher.ts` header).
 *
 * Node cannot start a `.cmd`/`.bat` shim directly on Windows, so it runs
 * through cmd.exe. `cmd /s /c` strips ONE outer quote pair, so the payload is
 * per-arg quoted and wrapped once; `windowsVerbatimArguments` stops Node from
 * re-escaping it. This mirrors `commandInvocation()` in `src/shared/spawn.ts`.
 */

export interface CmdWrapperInvocation {
  command: string;
  args: string[];
  windowsVerbatimArguments: boolean;
}

/**
 * Quote one argument for cmd.exe: wrap in quotes, double any embedded quote, and
 * double a trailing run of backslashes.
 *
 * The program cmd.exe starts parses its arguments with the CRT rules: a backslash
 * directly before a double quote escapes that quote. Undoubled, `C:\work\proj\`
 * swallows the closing quote and reaches the child as `C:\work\proj\"`, which is
 * also how an argument can smuggle text past its own quoting.
 */
export function quoteCmdArgument(value: string): string {
  const text = String(value).replace(/"/g, '""');
  return `"${text.replace(/\\+$/, run => run + run)}"`;
}

export function buildCmdWrapperInvocation(
  comspec: string,
  command: string,
  args: readonly string[],
): CmdWrapperInvocation {
  const commandLine = [command, ...args].map(quoteCmdArgument).join(' ');
  return {
    command: comspec,
    args: ['/d', '/s', '/c', `"${commandLine}"`],
    windowsVerbatimArguments: true,
  };
}