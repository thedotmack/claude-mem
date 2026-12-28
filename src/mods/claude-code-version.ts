export type ClaudeCodeVersion = readonly [major: number, minor: number, patch: number];

/** Whether a Claude Code version (`2.1.326`, `2.1.326-dev…`) is `minimum` or newer. */
export function isClaudeCodeAtLeast(version: string | undefined, minimum: ClaudeCodeVersion): boolean {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version ?? '');
  if (!match) return false;
  for (let i = 0; i < minimum.length; i += 1) {
    const part = Number(match[i + 1]);
    if (part !== minimum[i]) return part > minimum[i];
  }
  return true;
}
