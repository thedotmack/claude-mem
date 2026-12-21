
export class AdapterRejectedInput extends Error {
  constructor(public readonly reason: string) {
    super(`adapter rejected input: ${reason}`);
    this.name = 'AdapterRejectedInput';
  }
}

export function isValidCwd(cwd: unknown): cwd is string {
  if (typeof cwd !== 'string' || cwd.length === 0) return false;
  // Reject null bytes — path injection vector.
  if (cwd.includes('\0')) return false;
  // Reject path traversal via '..' segments.
  const segments = cwd.split(/[\\/]/);
  if (segments.includes('..')) return false;
  // Reject UNC paths (\\server\share) on Windows.
  if (cwd.startsWith('\\\\')) return false;
  return true;
}
