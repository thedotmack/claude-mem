import { existsSync, readFileSync, writeFileSync } from 'fs';

/** Copy a user config to `<path>.bak-YYYYMMDD` once per day before claude-mem rewrites it. */
export function backupOnce(configPath: string): void {
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const backupPath = `${configPath}.bak-${stamp}`;
  if (existsSync(configPath) && !existsSync(backupPath)) {
    // Owner-only: the backup holds every setting in the file, and the default
    // umask would make it world-readable even when the original is not.
    writeFileSync(backupPath, readFileSync(configPath, 'utf-8'), { mode: 0o600 });
  }
}
