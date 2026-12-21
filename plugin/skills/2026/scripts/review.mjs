import profile from './profile.cjs';
import announcement from './announcement.cjs';
import stats from './stats-failures.json' with { type: 'json' };
import { aggregate } from './summarize.mjs';
import { JOURNEYS, CLOUD_VIEWS, cloudView, hasOwnReceipt } from './cloud.mjs';
import { Database, constants } from 'bun:sqlite';
import fs from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { homedir, tmpdir } from 'node:os';
import { join, dirname, resolve, isAbsolute, parse } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const asset = (file) => join(dirname(fileURLToPath(import.meta.url)), '..', 'assets', file);
export const { ReviewError, dataDir } = profile;
const YEAR = 2026;
const toTitle = (text) => {
  if (typeof text !== 'string') return null;
  const v = text
    .normalize('NFC')
    .replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (
    !v ||
    /<private\b|\b(?:api[ _-]?keys?|secret|passwords?|bearer|access[ _-]?token|authorization|private key)\b|(?:sk-|ghp_|gho_|github_pat_|xox[abpr]-)[\w-]{7}|[\w.+-]+@[\w-]+\.[\w.]+|(?:\/Users\/|\/home\/|[A-Za-z]:\\Users\\)|https?:\/\/|\b[A-Za-z0-9_+/=-]{32,}/i.test(
      v,
    )
  )
    return null;
  const chars = Array.from(v);
  return chars.length <= 135 ? v : chars.slice(0, 132).join('') + '…';
};
const required = {
  observations: [
    'id',
    'type',
    'created_at_epoch',
    'origin_device_id',
    'memory_session_id',
    'prompt_number',
    'agent_id',
    'agent_type',
    'metadata',
  ],
  sdk_sessions: ['id', 'memory_session_id', 'content_session_id', 'platform_source', 'cwd'],
  deleted_memory_sessions: ['memory_session_id'],
  deleted_content_sessions: ['platform_source', 'content_session_id', 'deleted_at_epoch_ms'],
  private_prompt_turns: ['session_db_id'],
  user_prompts: [
    'id',
    'session_db_id',
    'prompt_number',
    'prompt_text',
    'created_at_epoch',
    'native_prompt_id',
    'submitted_by_agent_id',
    'origin_device_id',
  ],
};
// The host may configure a dedicated temp location. Do not let a relative
// value or filesystem root classify an entire profile as temporary.
function tempRoot(path) {
  if (!isAbsolute(path)) return '';
  const root = resolve(path);
  if (root === parse(root).root) return '';
  return root.replaceAll('\\', '/') + '/';
}

// macOS SQLite may refuse a read-only connection to a checkpointed WAL
// database once the worker closes and removes its sidecars. Only retry a
// completely quiescent file. No checkpoint, worker start or database copy.
function closedFileStamp(path) {
  for (const suffix of ['-wal', '-shm', '-journal']) {
    if (fs.lstatSync(path + suffix, { throwIfNoEntry: false })) throw Error('Active journal');
  }
  const st = fs.statSync(path, { bigint: true });
  return [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join('/');
}

function startRead(path, { immutable = false } = {}) {
  // Some SQLite builds require OPEN_URI to recognize immutable=1. Only the
  // checked, escaped file URL uses flags. Bun's strict option covers named
  // bindings, and the snapshot queries use positional parameters throughout.
  const db = immutable
    ? new Database(pathToFileURL(path).href + '?immutable=1', constants.SQLITE_OPEN_READONLY | constants.SQLITE_OPEN_URI)
    : new Database(path, { readonly: true, create: false, strict: true });
  try {
    db.exec(
      'PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; PRAGMA busy_timeout=1500; BEGIN',
    );
    // A deferred BEGIN alone does not establish a snapshot.
    db.query('SELECT 1 FROM sqlite_master LIMIT 1').get();
    return db;
  } catch (e) {
    db.close();
    throw e;
  }
}

// A text-only hook can run out of time before we finish counting. Narrow
// the inputs to the same selector, never its exclusions. Include *every*
// prompt version for these turns so duplicates still disqualify a memory.
// A miss says nothing about the rest of the year.
function recentRecords(sql) {
  return `WITH observations AS (
      SELECT ${required.observations.join(',')} FROM main.observations ORDER BY id DESC LIMIT 16
    ), user_prompts AS (
      SELECT ${required.user_prompts.join(',')} FROM main.user_prompts
      WHERE (session_db_id, prompt_number) IN (
        SELECT s.id, o.prompt_number FROM observations o
        JOIN main.sdk_sessions s ON s.memory_session_id = o.memory_session_id
      )
    ) SELECT * FROM (${sql})`;
}

// All times are measured in this device's calendar. endExclusive is a ceiling on event
// timestamps, not a time-travel copy of data that may have been deleted or backfilled.
export function readYear(databasePath, endExclusive = Date.now(), { titles = false, cloud = 'none', onEligible, onFailure } = {}) {
  if (!Number.isSafeInteger(endExclusive)) throw new ReviewError('Check the clock on this device.');
  const start = +new Date(YEAR, 0, 1),
    limit = +new Date(YEAR + 1, 0, 1),
    stop = Math.min(limit, endExclusive);
  if (stop <= start) throw new ReviewError('Your 2026 review opens on January 1, 2026.');
  let stat;
  try {
    stat = fs.statSync(databasePath);
  } catch (e) {
    onFailure?.(e.code === 'ENOENT' ? stats.history_missing : stats.history_unavailable);
    if (e.code === 'ENOENT')
      throw new ReviewError(
        'No local Claude-Mem database found. Check your active profile or start a session, then retry /2026.',
      );
    throw new ReviewError('Claude-Mem could not read local history. Check its permissions and retry.');
  }
  if (!stat.isFile() || !stat.size) {
    onFailure?.(stat.isFile() ? stats.schema_unready : stats.history_unavailable);
    throw new ReviewError('No readable Claude-Mem database found. Check your active profile.');
  }
  let db, closedPath, stamp;
  try {
    // The worker's writes finish in milliseconds. Waiting up to 1.5 s rides out a checkpoint; past that, say so
    // instead of looking stuck.
    try {
      db = startRead(databasePath);
    } catch (e) {
      if (e.code !== 'SQLITE_CANTOPEN') throw e;
      closedPath = fs.realpathSync(databasePath);
      stamp = closedFileStamp(closedPath);
      db = startRead(closedPath, { immutable: true });
    }
    for (const [table, list] of Object.entries(required)) {
      const tableDef = db.query('SELECT type FROM sqlite_master WHERE name=?').get(table);
      const found = new Set(
        db
          .query("PRAGMA table_info('" + table + "')")
          .all()
          .map((x) => x.name),
      );
      if (
        tableDef?.type !== 'table' ||
        !list.every((c) => found.has(c)) ||
        (titles && table === 'observations' && !found.has('title'))
      ) {
        onFailure?.(stats.schema_unready);
        throw new ReviewError(
          'This database lacks the fields needed to verify local records. Update Claude-Mem and start a new session, then retry /2026.',
        );
      }
    }
    const sql = fs.readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'records.sql'), 'utf8');
    const args = [start, stop, tempRoot(tmpdir()), Number(process.platform === 'win32')];
    // The immutable fallback cannot be validated until the end of the read.
    if (onEligible && !closedPath) {
      try {
        if (aggregate(db.query(recentRecords(sql)).iterate(...args), null, stop).views.standard.total)
          onEligible();
      } catch { /* A failed preview must never prevent a full count. */ }
    }
    const selectTitle = titles
      ? db.query('SELECT title FROM observations WHERE id=? AND origin_device_id IS NULL')
      : null;
    const getTitle = titles ? (id) => toTitle(selectTitle.get(id)?.title) : null;
    const result = aggregate(db.query(sql).iterate(...args), getTitle, stop);
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    let next = CLOUD_VIEWS.includes(cloud) ? cloud : 'none';
    if (!result.views.standard.total) next = 'none';
    if (next === 'synced') next = 'check'; // No caller may assert a receipt.
    if (next !== 'none' && hasOwnReceipt(db)) {
      // An old receipt with missing settings means reconnect, even on a fresh local setup.
      next = next === 'check' ? 'synced' : 'connect';
    }
    // The fallback bypasses SQLite's locking. Discard the entire snapshot
    // if the file moved or changed, or a writer opened it during the read.
    if (closedPath && (fs.realpathSync(databasePath) !== closedPath || closedFileStamp(closedPath) !== stamp))
      throw Error('Database changed');
    return {
      version: 'cmem-2026/1',
      year: YEAR,
      zone,
      cloud: next,
      start: new Date(start).toISOString(),
      endExclusive: new Date(stop).toISOString(),
      closed: stop === limit,
      titles: Boolean(titles),
      ...result,
    };
  } catch (e) {
    if (e instanceof ReviewError) throw e;
    // The immutable checks touch both the profile path and its resolved file.
    // A missing query asset can also raise ENOENT here.
    const historyFile = typeof e?.path === 'string' && (e.path === databasePath || e.path === closedPath);
    onFailure?.(announcement.statsCode(e, historyFile));
    throw new ReviewError(
      'Claude-Mem could not verify a consistent local snapshot. Check the active profile and try again in a moment.',
    );
  } finally {
    if (db) db.close();
  }
}
function binary(file) {
  return fs.readFileSync(asset(file)).toString('base64');
}
function source(file) {
  return fs.readFileSync(asset(file), 'utf8');
}
export function render(year, { sample = false, post = '', fromPanel = false } = {}) {
  const html = source('review.html'),
    styles = source('theme.css') + '\n' + source('cloud.css'),
    code =
      "'use strict';\nconst JOURNEYS=" +
      JSON.stringify(JOURNEYS) +
      ';\n' +
      ['artwork.js', 'film.js', 'cloud.js', 'review.js'].map(source).join('\n').replace(/\r\n?/g, '\n');
  const sources = {
    // The HTML parser normalizes CRLF. Hash the normalized bundled script only.
    HASH: createHash('sha256').update(code).digest('base64'),
    MODEL: Buffer.from(JSON.stringify({ ...year, sample, ...(fromPanel ? { fromPanel: true } : {}), post: sample ? '' : announcement.destination(post), postExpiry: announcement.end })).toString('base64'),
    FACE: binary('geist.woff2'),
    MONO: binary('geist-mono.woff2'),
    WORD: binary('wordmark.svg'),
    MARK: binary('cmem-logo.svg'),
    LICENSE: source('geist-OFL.txt') + '\n' + source('geist-mono-OFL.txt'),
  };
  const out = html
    .replace('@@CSS@@', () => styles)
    .replace('@@JS@@', () => code)
    .replace(/@@([A-Z]+)@@/g, (s, k) => sources[k] ?? s);
  if (/@@[A-Z]+@@/.test(out))
    throw new ReviewError('Review assets are incomplete. Reinstall the matching skill bundle.');
  return out;
}
export function savePrivate(html, root = join(homedir(), '.claude-mem')) {
  // Keep a single replaceable file in a private directory. Never write to the working tree.
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const where = join(root, 'year-in-review');
  try {
    fs.mkdirSync(where, { mode: 0o700 });
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
  }
  const st = fs.lstatSync(where);
  if (
    !st.isDirectory() ||
    st.isSymbolicLink() ||
    (process.platform !== 'win32' && process.getuid && (st.uid !== process.getuid() || st.mode & 0o077))
  )
    throw new ReviewError('Use an owner-only folder for the year in review.');
  const fn = join(where, 'Claude-Mem-2026.html'),
    tmp = join(where, '.' + randomUUID() + '.tmp');
  try {
    fs.writeFileSync(tmp, html, { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, fn);
  } finally {
    try {
      fs.unlinkSync(tmp);
    } catch {}
  }
  return fn;
}
if (import.meta.main) {
  try {
    const root = dataDir();
    if (process.argv[2] === '--dismiss') {
      if (announcement.stop(root) === undefined) throw new ReviewError('Cannot save dismissal. Check local folder permissions.');
      process.stdout.write(JSON.stringify({ dismissed: true }));
      process.exit(0);
    }
    const titles = process.argv.length === 3 && process.argv[2] === '--with-titles';
    const now = Date.now();
    const data = readYear(join(root, 'claude-mem.db'), now, { titles, cloud: cloudView(root, now) });
    const completed = data.views.standard.total > 0 && process.env.CMEM_REVIEW_NO_OPEN !== '1';
    const url = completed ? announcement.campaign() : '';
    let post = '';
    if (url) {
      try {
        if (announcement.ledger(root, db => !db.query("SELECT 1 FROM events WHERE kind='stop'").get())) post = url;
      } catch {} // A campaign failure must never prevent a private recap.
    }
    const filename = savePrivate(render(data, { post, fromPanel: Boolean(post) && process.argv[2] === '--from-panel' }), root);
    // Only a successful save counts. Completion is independent of the launch URL or opt-out.
    if (completed) {
      try { if (!announcement.stop(root)) post = ''; } catch { post = ''; }
    }
    process.stdout.write(JSON.stringify({ uri: pathToFileURL(filename).href, post, empty: data.views.standard.total === 0 }));
  } catch (e) {
    process.stdout.write(
      JSON.stringify({
        error:
          e instanceof ReviewError ? e.message : 'Unable to create the recap. Check local folder permissions.',
      }),
    );
    process.exitCode = 1;
  }
}
