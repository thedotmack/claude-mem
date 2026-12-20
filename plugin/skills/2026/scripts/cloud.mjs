import { readFileSync, lstatSync } from 'node:fs';
import { join } from 'node:path';

// The offline review can observe this computer, never account entitlement.
// Only the key crosses from the local snapshot to the renderer. The UI also
// imports these titles. No account fields are serialized.
// cloudView: local -> offer, unknown -> options, prior access -> connect.
// readYear: configured -> check -> synced only after an own-memory receipt.
// Missing, conflicting or stale connection evidence never grants a trial.
export const JOURNEYS = Object.freeze({
  none: null,
  offer: ['cloud', 'Bring your memory <span>everywhere.</span>', 'Start my free 30-day trial',
    'No credit card required. No automatic charges.',
    '$12/month if you opt in. Already on a trial? Sign in to connect.'],
  options: ['cloud', 'One memory. <span>Across your agents.</span>', 'Explore Cloud Sync',
    'Sign in to check your free trial eligibility or connect an existing plan.'],
  connect: ['laptop', 'Pick up where you left off.', 'Connect another agent',
    'Sign in with your existing account, then approve the device code.'],
  check: ['cloud', 'Cloud Sync settings found.', 'Check sync status',
    'Sign in to check whether your account has received a memory.'],
  synced: ['check', 'This computer has synced a memory.', 'Manage Cloud Sync', ''],
});
export const CLOUD_VIEWS = Object.keys(JOURNEYS);

const isObject = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const filled = (v) => typeof v === 'string' && !!v.trim();
const syncKeys = ['CLAUDE_MEM_CLOUD_SYNC_TOKEN', 'CLAUDE_MEM_CLOUD_SYNC_USER_ID', 'CLAUDE_MEM_CLOUD_SYNC_HUB_URL'];
// The worker gives every local writer a device ID before it has credentials.
// Names and device IDs alone cannot distinguish Cloud Sync from a Free profile.
const historyKeys = [
  'CLAUDE_MEM_PRO_TRIAL_STATE',
  'CLAUDE_MEM_PRO_TRIAL_AT',
  'CLAUDE_MEM_PRO_TRIAL_ENDS_AT',
  'CLAUDE_MEM_PRO_TRIAL_EMAIL',
  'CLAUDE_MEM_PRO_MEMORY_KEY',
  'CLAUDE_MEM_PRO_FALLBACK_AT',
  'CLAUDE_MEM_TEAMBRAIN_TEAM_ID',
  'CLAUDE_MEM_TEAMBRAIN_URL',
];

function readObject(file) {
  let st;
  try {
    st = lstatSync(file);
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
  // Real settings and setup files are a few KB. 1 MB stops a mistaken or hostile file from being loaded whole.
  if (!st.isFile() || st.size > 1024 * 1024) throw new Error('Unavailable');
  const value = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  if (!isObject(value)) throw new Error('Unavailable');
  return value;
}

export function cloudView(root, now = Date.now(), env = process.env) {
  try {
    const stored = readObject(join(root, 'settings.json'));
    const settings = stored ?? {};
    if (settings.env != null && !isObject(settings.env)) return 'none';
    const nested = !!settings.env && Object.keys(settings.env).some((k) => k.startsWith('CLAUDE_MEM_'));
    const cfg = nested ? settings.env : settings;
    const read = (k) => env[k] ?? cfg[k];
    if (syncKeys.every((k) => filled(read(k)))) return 'check';
    // A legacy Pro marker (even an expired one) isn't proof of a Cloud Sync trial.
    const sources = [env, cfg, ...(nested ? [settings] : [])];
    if (
      sources.some(
        (source) =>
          [...syncKeys, ...historyKeys].some((k) => source[k] != null && source[k] !== '') ||
          (source.CLAUDE_MEM_PRO_PLAN && source.CLAUDE_MEM_PRO_PLAN !== 'none') ||
          /(?:^|[/.])cmem\.ai(?:[/:]|$)/i.test(source.CLAUDE_MEM_OPENROUTER_BASE_URL || ''),
      )
    )
      return 'connect';
    const state = readObject(join(root, 'setup-state.json'));
    if (!state) return 'options';
    if (state.choice?.branch === 'go' || state.installer?.stage === 'go-kept-existing-pro' || state.checkout)
      return 'connect';
    if (!stored || state.status !== 'complete' || !isObject(state.choice)) return 'options';
    if (
      state.choice.branch !== 'home' ||
      state.choice.memoryBilling !== 'existing' ||
      state.choice.cloudSyncOffer ||
      (state.installer && state.installer.stage !== 'home-ready')
    )
      return 'options';
    const at = state.choice.chosenAt;
    if (!filled(at) || !Number.isFinite(now) || !Number.isFinite(Date.parse(at)) || now < Date.parse(at))
      return 'options';
    // A user requested this review. Keep the full local story available even on day one.
    return 'offer';
  } catch {
    return 'none';
  }
}

// Same evidence as Claude-Mem's src/services/sync/own-memory-synced.ts.
// A receipt for an observation or summary proves historical sync on this computer.
// It establishes neither current account access nor a complete backup.
export function hasOwnReceipt(db) {
  try {
    const table = (name) => db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
    if (!table('sync_launch_exclusions')) return false;
    for (const [kind, name] of [
      ['observation', 'observations'],
      ['summary', 'session_summaries'],
    ]) {
      if (!table(name)) continue;
      const columns = new Set(
        db
          .query(`PRAGMA table_info('${name}')`)
          .all()
          .map((x) => x.name),
      );
      if (!['id', 'origin_device_id', 'synced_at', 'sync_rev'].every((k) => columns.has(k))) continue;
      const ok = db
        .query(
          `SELECT 1 FROM ${name} t
         WHERE t.origin_device_id IS NULL AND typeof(t.synced_at)='integer' AND t.synced_at>0
         AND CAST(t.sync_rev AS TEXT) GLOB '[1-9]*' AND CAST(t.sync_rev AS TEXT) NOT GLOB '*[^0-9]*'
         AND NOT EXISTS (SELECT 1 FROM sync_launch_exclusions e
           WHERE e.kind=? AND e.origin_local_id=CAST(t.id AS TEXT)
             AND (length(CAST(t.sync_rev AS TEXT))<length(e.through_rev)
               OR (length(CAST(t.sync_rev AS TEXT))=length(e.through_rev) AND CAST(t.sync_rev AS TEXT)<=e.through_rev)))
         LIMIT 1`,
        )
        .get(kind);
      if (ok) return true;
    }
  } catch {
    /* An optional receipt must never prevent a local recap. */
  }
  return false;
}
