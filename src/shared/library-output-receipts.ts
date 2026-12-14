import { createHash, randomUUID } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveDataDir } from './paths.js';

const digest = (value: string) => createHash('sha256').update(value).digest('hex');

function directory(platform: string, session: string): string {
  return join(resolveDataDir(), 'state', 'library-output-receipts', digest(JSON.stringify([platform, session])));
}

/** Only the first observed version may represent this completed producer event.
 * Publish an immutable digest atomically, even when two Stop hooks overlap. */
export function acceptsLibraryEventVersion(platform: string, session: string, event: string, version: string): boolean {
  const dir = directory(platform, session);
  const path = join(dir, digest(event));
  try { return readFileSync(path, 'utf8') === version; } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temporary = join(dir, randomUUID());
  writeFileSync(temporary, version, { flag: 'wx', mode: 0o600 });
  try { linkSync(temporary, path); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  } finally { unlinkSync(temporary); }
  return readFileSync(path, 'utf8') === version;
}

export function eraseLibraryEventReceipts(platform: string, session: string): void {
  rmSync(directory(platform, session), { recursive: true, force: true });
}
