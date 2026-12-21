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
type Preferences = Record<string, { review?: unknown; paused?: boolean }>;
type Profile = {
  reviewScope: string;
  localOnly: boolean;
  recordChoices?: Record<string, unknown>;
  citations?: Record<string, { at: number; editable?: boolean; via?: string }>;
  asOf: number;
  graph: { preferences: Preferences; preferenceOptions?: Preferences };
};

export function displayedPreferences(profile: Profile): Preferences {
  return profile.localOnly
    ? { ...profile.graph.preferenceOptions, ...profile.graph.preferences }
    : profile.graph.preferences;
}
type Saved = { label: string; accepted: number; at: number };
type RecordEdit = { ref: number; at: number; action: 'hide' | 'pin' | 'reset' };
type SavedRecord = { ref: number; at: number; action: 'hide' | 'pin'; chosen: string };
export type Edit = { revision: string } & ({ choices: Record<string, Choice> } | { record: RecordEdit });

export function validEdit(input: unknown): input is Edit {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  const data = input as Edit;
  if (Object.keys(data).length !== 2 || typeof data.revision !== 'string' || !/^[a-f0-9]{64}$/.test(data.revision)) return false;
  if ('record' in data) {
    const r = data.record;
    return !!r && typeof r === 'object' && !Array.isArray(r) && Object.keys(r).length === 3
      && Number.isSafeInteger(r.ref) && r.ref > 0 && Number.isSafeInteger(r.at) && r.at > 0
      && ['hide', 'pin', 'reset'].includes(r.action);
  }
  const { choices } = data;
  if (!choices || typeof choices !== 'object' || Array.isArray(choices)) return false;
  const entries = Object.entries(choices);
  return entries.length > 0 && entries.length <= ALLOWED_LABELS.size && entries.every(([label, action]) =>
    ALLOWED_LABELS.has(label) && ['confirm', 'suppress', 'reset'].includes(action));
}

export class ChangedProfile extends Error {}

// Same record identity and pin proof as profile_graph.choose_record. The
// browser supplies no path, source text, fingerprint or prompt permission.
function applyRecord(db: Database, profile: Profile, edit: RecordEdit) {
  const { ref, at, action } = edit;
  const prior = db.query<{ at: number }, [number]>('SELECT at FROM record_choices WHERE ref=?').get(ref);
  if (at > profile.asOf || (prior && prior.at !== at)) throw new ChangedProfile();
  if (action === 'reset') {
    // The latest build may already have pruned the hidden citation.
    if (!prior) throw new ChangedProfile();
    db.run('DELETE FROM record_choices WHERE ref=?', [ref]);
    db.run('DELETE FROM pin_proof WHERE ref=?', [ref]);
  } else {
    const citation = profile.citations?.['o' + ref];
    if (citation?.editable !== true || citation.at !== at) throw new ChangedProfile();
    const rows = db.query<{ at: number; basis: string }, [string, string, string]>(`
      SELECT DISTINCT at,basis FROM evidence WHERE source='file event' AND ref=?
      UNION SELECT DISTINCT at,basis FROM evidence
        WHERE source='observation' AND relation='recorded' AND ref=? AND ?='hide'
    `).all(String(ref), String(ref), action);
    if (!rows.length || rows.some(r => r.at !== at)) throw new ChangedProfile();
    if (action === 'pin') {
      const match = /^(checkout|parent)\/([a-f0-9]{32})$/.exec(rows[0].basis);
      if (!profile.localOnly || rows.length !== 1 || !match || citation.via !== match[1]) throw new ChangedProfile();
      db.run('INSERT OR REPLACE INTO pin_proof(ref,fingerprint) VALUES(?,?)', [ref, match[2]]);
    } else {
      db.run('DELETE FROM pin_proof WHERE ref=?', [ref]);
    }
    // The Python reader sorts mixed CLI and viewer actions by nanoseconds.
    db.run('INSERT OR REPLACE INTO record_choices(ref,at,action,chosen) VALUES(?,?,?,?)',
      [ref, at, action, String(Date.now()) + '000000']);
  }
  db.run('INSERT OR REPLACE INTO metadata(key,value) VALUES(?,?)', ['reviewed-record/' + ref, String(Date.now())]);
}

/**
 * Reuse the pilot's review tables. Leave the snapshot, source memories,
 * permissions and browser notes untouched. Read through the tables after
 * a save so the viewer reflects edits before the next indexing cycle.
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
    const records = profile.recordChoices && profile.citations ? db.query<SavedRecord, []>(
      'SELECT ref,at,action,CAST(chosen AS TEXT) AS chosen FROM record_choices ORDER BY ref') : null;
    const revision = () => createHash('sha256').update(JSON.stringify([
      profile.reviewScope, profile.asOf, meta.get('preference_revision')?.value, saved.all(), records?.all(),
    ])).digest('hex');
    const sync = db.transaction(() => {
      if (meta.get('review_scope')?.value !== profile.reviewScope
        || Number(meta.get('refresh')?.value) !== profile.asOf) throw new ChangedProfile();
      const preferences = displayedPreferences(profile);
      if (edit) {
        if (revision() !== edit.revision || profile.asOf <= 0 || profile.asOf > Date.now()) throw new ChangedProfile();
        if ('record' in edit) {
          if (!records) throw new ChangedProfile();
          applyRecord(db, profile, edit.record);
        } else for (const [label, action] of Object.entries(edit.choices)) {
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
      const recordChoices = records ? Object.fromEntries(
        records.all().map(({ ref, at, action }) => [ref, { at, action }])) : undefined;
      return { revision: revision(), reviews, recordChoices };
    });
    return edit ? sync.immediate() : sync();
  } finally {
    db.close();
  }
}
