// SPDX-License-Identifier: Apache-2.0
// bun scripts/preview-observer-expiry.ts --snapshot backup.db --settings settings-copy.json --session 42 --fingerprints digests.txt
// Use a standalone SQLite backup from the same installation. Paste only the
// fingerprints values, one per line (including any colon separators).
import { Database } from 'bun:sqlite';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import { parseArgs } from 'node:util';
import { parseExpiryFingerprints, previewObserverExpiry } from '../src/services/sqlite/observer-expiry-preview.js';
import { SettingsDefaultsManager } from '../src/shared/SettingsDefaultsManager.js';
import { DB_FILENAME, resolveDbPath } from '../src/shared/paths.js';

export function openExpirySnapshot(snapshot: string): Database {
  const file = realpathSync(snapshot);
  const stat = statSync(file);
  if (!stat.isFile() || stat.nlink !== 1 || basename(file).toLowerCase() === DB_FILENAME ||
      ['-wal', '-shm', '-journal'].some(suffix => existsSync(file + suffix))) {
    throw new Error('Expected an isolated standalone backup');
  }
  const live = statSync(resolveDbPath(), { throwIfNoEntry: false });
  if (live && live.dev === stat.dev && live.ino === stat.ino) throw new Error('Live database rejected');
  return new Database(file, { readonly: true });
}

if (import.meta.main) {
  try {
    const { values: { snapshot, settings, session, fingerprints } } = parseArgs({
      options: { snapshot: { type: 'string' }, settings: { type: 'string' }, session: { type: 'string' }, fingerprints: { type: 'string' } },
    });
    if (!snapshot || !settings || !session || !fingerprints || !statSync(settings).isFile()) {
      throw new Error('Missing arguments');
    }
    const digests = parseExpiryFingerprints(readFileSync(fingerprints, 'utf8'));
    let warned = false;
    const policy = SettingsDefaultsManager.loadFromFile(settings, false, { readOnly: true, warn: () => { warned = true; } });
    if (warned) throw new Error('Check snapshot settings');
    const db = openExpirySnapshot(snapshot);
    try {
      const report = previewObserverExpiry(db, policy, Number(session), digests);
      console.log(JSON.stringify(report));
      if (report.otherManifestCandidates) console.error('Session recovery would include additional candidates. Do not replay the whole session.');
    } finally {
      db.close();
    }
  } catch {
    console.error('Preview failed. Check --snapshot (standalone backup), --settings, --session (numeric ID) and --fingerprints (digest lists only).');
    process.exitCode = 1;
  }
}
