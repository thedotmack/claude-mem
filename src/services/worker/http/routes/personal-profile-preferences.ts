import { Database } from 'bun:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { join } from 'node:path';

// Match the closed suggestion vocabulary in lab/repo/practice.py. Neither a
// browser annotation nor a GitHub portfolio can grant workspace recall access.
const ALLOWED_LABELS = new Set([
  'Local implementation', 'Empirical validation', 'Visual review', 'Continuing independently',
  'Pull request follow-through', 'Review before changing', 'Concise explanations',
]);
type Choice = 'confirm' | 'suppress' | 'reset';
type Profile = {
  reviewScope: string;
  asOf: number;
  graph: { preferences: Record<string, { review?: unknown; paused?: boolean }> };
};
type Saved = { label: string; accepted: number; at: number };
export type Edit = { revision: string; choices: Record<string, Choice> };

export function validEdit(input: unknown): input is Edit {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  const { revision, choices } = input as Edit;
  if (Object.keys(input).length !== 2 || typeof revision !== 'string' || !/^[a-f0-9]{64}$/.test(revision)
    || !choices || typeof choices !== 'object' || Array.isArray(choices)) return false;
  const entries = Object.entries(choices);
  return entries.length > 0 && entries.length <= ALLOWED_LABELS.size && entries.every(([label, action]) =>
    ALLOWED_LABELS.has(label) && ['confirm', 'suppress', 'reset'].includes(action));
}

export class ChangedProfile extends Error {}

/**
 * Use the pilot's existing preference table. Leave the snapshot, source
 * memories, permissions, pins and notes untouched. Read through the table
 * after a save so the viewer reflects edits before the next indexing cycle.
 */
export async function localPreferences(directory: string, profile: Profile, edit?: Edit) {
  const file = join(directory, 'profile.sqlite');
  const info = await lstat(file).catch(() => null);
  if (!info || !info.isFile() || info.uid !== process.getuid?.() || (info.mode & 0o077)
    || info.nlink !== 1 || await realpath(file) !== file) {
    if (edit) throw new ChangedProfile();
    return;
  }
  const db = new Database(file, { readonly: !edit, create: false });
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=40');
    const meta = db.query<{value: string}, [string]>('SELECT value FROM metadata WHERE key=?');
    const saved = db.query<Saved, []>('SELECT label, accepted, at FROM preferences ORDER BY label');
    const revision = () => createHash('sha256').update(JSON.stringify([
      profile.reviewScope, profile.asOf, meta.get('preference_revision')?.value, saved.all(),
    ])).digest('hex');
    const sync = db.transaction(() => {
      if (meta.get('review_scope')?.value !== profile.reviewScope
        || Number(meta.get('refresh')?.value) !== profile.asOf) throw new ChangedProfile();
      const preferences = profile.graph.preferences;
      if (edit) {
        if (revision() !== edit.revision || profile.asOf <= 0 || profile.asOf > Date.now()) throw new ChangedProfile();
        for (const [label, action] of Object.entries(edit.choices)) {
          if (!Object.hasOwn(preferences, label)) throw new ChangedProfile();
          if (action === 'reset') {
            db.run('DELETE FROM preferences WHERE label=?', [label]);
          } else {
            // Confirm only through the evidence the user saw, never through
            // the wall clock at click time. Later disagreement stays a veto.
            const at = action === 'confirm' ? profile.asOf : Date.now();
            db.run('INSERT OR REPLACE INTO preferences(label,accepted,at) VALUES(?,?,?)',
              [label, action === 'confirm' ? 1 : 0, at]);
          }
          db.run('INSERT OR REPLACE INTO metadata(key,value) VALUES(?,?)', ['reviewed/' + label, String(Date.now())]);
        }
        db.run("INSERT OR REPLACE INTO metadata(key,value) VALUES('preference_revision',?)", [randomUUID()]);
      }
      const current = new Map(saved.all().map(row => [row.label, row]));
      const contrary = db.query("SELECT 1 FROM evidence WHERE subject='self' AND relation='requested' AND object=? AND sign<0 AND at>? LIMIT 1");
      const reviews = Object.fromEntries(Object.keys(preferences).filter(label => ALLOWED_LABELS.has(label)).map(label => {
        const row = current.get(label);
        const review = row ? { confirmed: !!row.accepted, at: row.at } : null;
        const paused = !!review?.confirmed && (review.at > profile.asOf || !!contrary.get(label, review.at));
        return [label, { review, paused }];
      }));
      return { revision: revision(), reviews };
    });
    return edit ? sync.immediate() : sync();
  } finally {
    db.close();
  }
}
