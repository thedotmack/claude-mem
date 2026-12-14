import { randomUUID } from 'node:crypto';
import { canonicalJson, compareCanonicalDecimals, incrementCanonicalDecimal, sha256Base64Url } from '../sync/CanonicalContent.js';
import { SHARED_WORK_MAX_UPDATES, sharedIdentity, sharedWriter, sharedValueHash, sharedEntryRef,
  sharedRecordKey, sharedKindResolvesConflict, createSharedEntry, createSharedBatch, parseSharedRow, isSharedWorkList, sharedWorkListSql } from './shared-records.mjs';
import { assertSharedMetadataRedactionSafe, readSharedRedactionReceipts, redactSharedValue, sharedReviewCardRepairClock } from './shared-redaction.mjs';
import { isReviewStackImagePart } from './review-stack-schema.js';
import { isReviewStackKind } from '../../shared/review-stack.js';
import { isWorkFeedKind } from '../../shared/work-feed.js';
import { flushInstalledFeedIndex, indexedFeedWriteState } from './feed-index-projector.js';
import { logger } from '../../utils/logger.js';

const compareText = (a, b) => a === b ? 0 : a < b ? -1 : 1;

const SHARED_ROW_COLUMNS = 'id, list_name, fields, origin_device_id, origin_local_id, sync_rev';
const INVALID_ROW = Symbol('invalid shared row');
const SKIPPED_ROW = Symbol('not a shared row');
const UNSUPPORTED_ROW = Symbol('unsupported shared row');

/**
 * What each committed shared row parsed to, per connection, device and validator, so a read
 * parses only the rows it has not seen. A row's content changes only when a pulled higher
 * revision rewrites it (SyncApply.applyWorkState), which changes its sync_rev; local rows are
 * only ever inserted. A pulled tombstone deletes a row (SyncApply.applyOp), which only drops it
 * from the scan, and work_state_entries ids are AUTOINCREMENT, so a committed id is never
 * reused. So id, origin and sync_rev name a row's content. Only reads that are not inside a
 * caller's transaction fill it: an open transaction may hold rows it never commits, and a
 * rolled-back id can be reused by different content.
 *
 * A summary keeps no payload: an entry keeps what the fold compares, a manifest its entry
 * references (each as the canonical string an entry's own reference is compared with) and a
 * commit its hash, count and part hashes (the part hashes say which manifest is missing or
 * wrong, so a pending batch still reads as pending and a bad one as invalid).
 */
const committedRowSummaries = new WeakMap();

/**
 * Measured 2026-11-11 (.scratch/review-fixes/per-row-cost.ts, Bun 1.3.9, JSC heap after a full GC)
 * on a history shaped like the cloud viewer's heavy account (24,399 rows: 9,136 entries with
 * 4.4 KB payloads, 7,633 manifests, 7,630 commits, 1,587 current objects), as the slope between
 * one and two copies of that history: the summaries cost SHARED_ROW_SUMMARY_BYTES per row, against
 * 757 before manifests and commits dropped their payloads (by row type: entries about 1,020 both
 * times; manifests 1,019 then 625; commits 546 then 444).
 */
const SHARED_ROW_SUMMARY_BYTES = 604;
/**
 * The history size the cloud viewer's machine was sized for. services/viewer-host/fly.toml gives it
 * 1,536 MB: with one My Work tab open the heavy account's worker peaked at 833 MB at 24,424 shared
 * rows, and the gate and Fly's ssh agent take about 40 MB, which leaves 663 MB for the history to
 * grow into. Three copies of these summaries are kept: the My Work reader thread, the shared-work
 * sync thread, and the main thread, whose connection (worker-service.ts) SharedWorkSync.persistCopy
 * and prepareOwnerAction read through. So the margin is used up at
 * 24,424 + 663 MB / (3 x SHARED_ROW_SUMMARY_BYTES) rows (408,091; at about 4,500 new rows a day that
 * is about 85 days past the measurement). Past it that size no longer holds;
 * nothing is dropped, and the error says so, because a larger machine or compacting superseded
 * shared history (a sync design change) is the remedy.
 */
const SHARED_ROW_CACHE_CEILING = 24_424 + Math.floor(663 * 2 ** 20 / (3 * SHARED_ROW_SUMMARY_BYTES));

function summariesFor(db, deviceId, validateValue) {
  let byValidator = committedRowSummaries.get(db);
  if (!byValidator) committedRowSummaries.set(db, byValidator = new Map());
  let byDevice = byValidator.get(validateValue ?? null);
  if (!byDevice) byValidator.set(validateValue ?? null, byDevice = new Map());
  let summaries = byDevice.get(deviceId);
  if (!summaries) byDevice.set(deviceId, summaries = { rows: new Map(), values: new Map(), ceilingReported: false });
  return summaries;
}

/** A kept row summary disagrees with its row on a re-read: the cache is wrong, not the database. */
class StaleRowSummaryError extends Error {
  constructor(rowId) {
    super('Shared My Work: a shared row changed while it was being read');
    this.rowId = rowId;
  }
}

/**
 * Read only. Incomplete/invalid batches never displace an earlier complete value.
 *
 * The shared rows are an append-only history: every revision of every object
 * stays, so they grow with use (about 4,500 rows a day on the cloud viewer's
 * account) while the current state stays small. That account had 24,424 rows,
 * 50 MB of JSON, for 1,587 current objects. Reading all of it held 140 MB live
 * inside one read, added about 600 MB to the process, and ran every few
 * seconds, so the worker was killed for memory on its 1 GB machine. So each
 * row is parsed once into a summary without its value, a read parses only rows
 * it has not seen, and only the entries in the result are parsed for values.
 */
export function readSharedRecords(db, options) {
  return readShared(db, options, !db.inTransaction);
}

/** Fetch one validated native image part inside the same snapshot that selected its head. */
export function readSharedRecordValue(db, deviceId, head) {
  if (!head.valueOmitted) return head.value;
  if (!Number.isSafeInteger(head.sourceId)) throw new StaleRowSummaryError(head.sourceId);
  const byId = db.prepare(`SELECT ${SHARED_ROW_COLUMNS} FROM work_state_entries WHERE id = ?`);
  try {
    const row = byId.get(head.sourceId);
    const entry = row ? parseRow({ db, deviceId }, row) : null;
    if (entry?.record !== 'entry' || entry.kind !== head.kind || entry.key !== head.key
      || entry.revision !== head.revision || entry.writer !== head.writer || entry.batch !== head.batchId
      || entry.hash !== head.hash || sharedValueHash(entry.kind, entry.key, entry.value, entry.deleted) !== head.valueHash) {
      throw new StaleRowSummaryError(head.sourceId);
    }
    return entry.value;
  } finally { byId.finalize(); }
}

/** Fold supplied canonical cloud rows without a SQLite connection or any device-local receipts. */
export function foldPortableSharedRows(rows, validateValue) {
  const context = {
    deviceId: '', validateValue, reread: row => row, redactionReceipts: new Map(),
    // Persist the verified source, even when a bad sibling makes the same identity/hash claims.
    sourceId: summary => summary.source.id,
  };
  return foldSharedRows(rows.map(row => summarizeRow(context, row, row)), context, false, new Map());
}

/**
 * fillCacheFromOwnTransaction: the read runs in a transaction that cannot roll back rows it sees
 * (its own read transaction), so it may fill the row cache.
 */
function readShared(db, options, fillCacheFromOwnTransaction) {
  // Preloaded rows are already in memory and must not cost another query.
  if (options.rows) {
    const context = { db, deviceId: options.deviceId, validateValue: options.validateValue, reviewStack: options.reviewStack, excludeFeed: options.excludeFeed ?? options.reviewStack === 'exclude', reread: row => row,
      ...(options.includeSourceId ? { sourceId: summary => summary.source.id } : {}), receiptRowIds: options.rows.map(row => row.id) };
    return foldSharedRows(options.rows.map(row => summarizeRow(context, row, row)), context, options.includeHistory ?? false, new Map());
  }
  try { return scanShared(db, options, fillCacheFromOwnTransaction); }
  catch (error) {
    if (!(error instanceof StaleRowSummaryError)) throw error;
    // Read again from the rows themselves once. A second mismatch then is a real change and throws.
    committedRowSummaries.delete(db);
    logger.error('WORKER', 'Shared My Work: a kept shared row summary no longer matches its row; cleared this connection\'s row cache and read again', { rowId: error.rowId });
    return scanShared(db, options, fillCacheFromOwnTransaction);
  }
}

function scanShared(db, { deviceId, validateValue, includeHistory = false, reviewStack = 'full', excludeFeed = reviewStack === 'exclude' }, fillCacheFromOwnTransaction) {
  // The value re-reads below must see the same rows as the scan, so both run in one read transaction.
  const read = () => {
    let scan, byId;
    try {
      scan = db.prepare(`SELECT id, origin_device_id, sync_rev FROM work_state_entries WHERE ${sharedWorkListSql('list_name')}`);
      byId = db.prepare(`SELECT ${SHARED_ROW_COLUMNS} FROM work_state_entries WHERE id = ?`);
    } catch (error) {
      scan?.finalize();
      if (/no such (table|column)/i.test(String(error.message))) return emptySharedState(includeHistory);
      throw error;
    }
    try {
      const summaries = summariesFor(db, deviceId, validateValue);
      const repairClock = sharedReviewCardRepairClock(db);
      if ((summaries.repairClock ?? '') !== repairClock) {
        summaries.rows.clear();
        summaries.values.clear();
        summaries.repairClock = repairClock;
      }
      const context = { db, deviceId, validateValue, reviewStack, excludeFeed, reread: id => byId.get(id) };
      const seen = new Map();
      const items = [];
      for (const head of scan.iterate()) {
        const stamp = `${head.origin_device_id ?? ''}\u0000${head.sync_rev ?? ''}`;
        let summary = summaries.rows.get(head.id);
        if (summary?.stamp !== stamp) {
          const row = byId.get(head.id);
          summary = { stamp, item: row ? summarizeRow(context, row, head.id) : SKIPPED_ROW };
        }
        seen.set(head.id, summary);
        items.push(summary.item);
      }
      const values = new Map();
      const state = foldSharedRows(items, context, includeHistory, values, summaries.values);
      if (fillCacheFromOwnTransaction) {
        summaries.rows = seen;
        summaries.values = values;
        if (seen.size > SHARED_ROW_CACHE_CEILING && !summaries.ceilingReported) {
          summaries.ceilingReported = true;
          logger.error('WORKER', 'Shared My Work history is past the size the cloud viewer machine was sized for; nothing was dropped, but resize from a new measurement or compact superseded history', {
            rows: seen.size, ceiling: SHARED_ROW_CACHE_CEILING, bytesPerRow: SHARED_ROW_SUMMARY_BYTES });
        }
      }
      return state;
    } finally { scan.finalize(); byId.finalize(); }
  };
  return db.inTransaction ? read() : db.transaction(read)();
}

function emptySharedState(includeHistory) {
  return { records: new Map(), heads: new Map(), ...(includeHistory ? { history: new Map() } : {}), revision: sha256Base64Url('[]'),
    diagnostics: { pending: 0, invalid: 0, unsupported: 0, conflicts: [] } };
}

function parseRow(context, row) {
  try { return parseSharedRow(row, context.deviceId); }
  catch {
    context.redactionReceipts ??= readSharedRedactionReceipts(context.db, context.receiptRowIds);
    const receipt = context.redactionReceipts.get(String(row.id));
    if (!receipt) return INVALID_ROW;
    try { return parseSharedRow(row, context.deviceId, { redactionReceipt: receipt }); }
    catch { return INVALID_ROW; }
  }
}

/** One row as the fold sees it: a marker, a manifest or commit, or an entry without its value. */
function summarizeRow(context, row, source) {
  if (!isSharedWorkList(row.list_name)) return SKIPPED_ROW;
  const parsed = parseRow(context, row);
  if (parsed === INVALID_ROW) return INVALID_ROW;
  if (!parsed) return SKIPPED_ROW;
  if (parsed.unsupported) return UNSUPPORTED_ROW;
  if (parsed.record === 'entry') return entrySummary(parsed, source, context.validateValue);
  if (parsed.record === 'manifest') {
    return { record: 'manifest', batch: parsed.batch, writer: parsed.writer, part: parsed.part, hash: parsed.hash,
      refs: parsed.refs.map(ref => canonicalJson(ref)) };
  }
  return { record: 'commit', batch: parsed.batch, writer: parsed.writer, count: parsed.count, hash: parsed.hash, parts: parsed.parts };
}

function foldSharedRows(items, context, includeHistory, values, previousValues = new Map()) {
  const records = new Map();
  const heads = new Map();
  const history = includeHistory ? new Map() : undefined;
  const diagnostics = { pending: 0, invalid: 0, unsupported: 0, conflicts: [] };
  // The full entry (with its value) for a kept identity, parsed again from its own row.
  const full = entry => {
    let record = values.get(entry) ?? previousValues.get(entry);
    if (!record) {
      const row = context.reread(entry.source);
      record = row ? parseRow(context, row) : INVALID_ROW;
      if (record === INVALID_ROW || record?.record !== 'entry' || record.hash !== entry.hash || record.revision !== entry.revision
        || record.batch !== entry.batch || record.writer !== entry.writer || record.kind !== entry.kind || record.key !== entry.key) {
        throw new StaleRowSummaryError(entry.source);
      }
    }
    if (!entry.imageHead || context.reviewStack == null || context.reviewStack === 'full') values.set(entry, record);
    return record;
  };
  const batches = new Map();
  for (const item of items) {
    if (item === SKIPPED_ROW) continue;
    if (item === INVALID_ROW) { diagnostics.invalid++; continue; }
    if (item === UNSUPPORTED_ROW) { diagnostics.unsupported++; continue; }
    const id = canonicalJson([item.writer, item.batch]);
    let batch = batches.get(id);
    if (!batch) { batch = { entries: new Map(), manifests: new Map(), commits: new Map(), invalid: false }; batches.set(id, batch); }
    const map = item.record === 'entry' ? batch.entries : item.record === 'manifest' ? batch.manifests : batch.commits;
    const key = item.record === 'entry' ? sharedRecordKey(item.kind, item.key) : item.record === 'manifest' ? item.part : item.hash;
    const previous = map.get(key);
    const comparable = record => canonicalJson(record.record === 'entry' ? full(record) : record);
    if (previous && comparable(previous) !== comparable(item)) batch.invalid = true;
    map.set(key, item);
  }
  const candidates = new Map();
  for (const batch of batches.values()) {
    if (batch.invalid || batch.commits.size > 1) { diagnostics.invalid++; continue; }
    const commit = [...batch.commits.values()][0];
    if (!commit) { diagnostics.pending++; continue; }
    const entries = [];
    let incomplete = false, invalid = false, byRef;
    for (let index = 0; index < commit.parts.length; index++) {
      const manifest = batch.manifests.get(index);
      if (!manifest) { incomplete = true; break; }
      if (manifest.hash !== commit.parts[index]) { invalid = true; break; }
      for (const ref of manifest.refs) {
        byRef ??= new Map([...batch.entries.values()].map(entry => [entry.ref, entry]));
        const entry = byRef.get(ref);
        if (!entry) {
          // No entry with this reference: one with the same identity is a different entry (invalid), none is still pending.
          const { kind, key } = JSON.parse(ref);
          if (batch.entries.has(sharedRecordKey(kind, key))) invalid = true; else incomplete = true;
          break;
        }
        entries.push(entry);
      }
    }
    if (invalid) { diagnostics.invalid++; continue; }
    if (incomplete) { diagnostics.pending++; continue; }
    if (entries.length !== commit.count || batch.entries.size !== commit.count || batch.manifests.size !== commit.parts.length
      || new Set(entries.map(entry => sharedRecordKey(entry.kind, entry.key))).size !== entries.length) {
      diagnostics.invalid++; continue;
    }
    if (context.validateValue && !entries.every(entry => entry.valid)) { diagnostics.invalid++; continue; }
    for (const entry of entries) {
      // Ordinary My Work and its sync projection never inspect cards. Still verify every member
      // and manifest above so invalid or mixed batches keep the same atomic visibility.
      if (context.reviewStack === 'exclude' && isReviewStackKind(entry.kind)) continue;
      if (context.excludeFeed && isWorkFeedKind(entry.kind)) continue;
      const identity = sharedRecordKey(entry.kind, entry.key);
      if (!candidates.has(identity)) candidates.set(identity, []);
      candidates.get(identity).push(entry);
    }
  }
  for (const [identity, entries] of [...candidates].sort(([a], [b]) => compareText(a, b))) {
    entries.sort((a, b) => compareCanonicalDecimals(a.revision, b.revision)
      || compareText(a.writer, b.writer) || compareText(a.batch, b.batch));
    const latest = entries.at(-1);
    const sameRevision = entries.filter(entry => entry.revision === latest.revision);
    const recordOf = summary => {
      if (context.reviewStack === 'metadata' && summary.imageHead) {
        // Every member passed the same entry, manifest, commit and domain checks above.
        // Keep the validated locator and both hashes. The image endpoint fetches only its winning parts.
        return { kind: summary.kind, key: summary.key, value: null, valueOmitted: true,
          sourceId: typeof summary.source === 'object' ? summary.source.id : summary.source,
          revision: summary.revision, writer: summary.writer, hash: summary.hash, batchId: summary.batch, ...summary.imageHead };
      }
      const entry = full(summary);
      return { ...(context.sourceId ? { sourceId: context.sourceId(summary) } : {}),
        kind: entry.kind, key: entry.key, value: entry.value, deleted: entry.deleted,
        revision: entry.revision, writer: entry.writer, hash: entry.hash, batchId: entry.batch, base: entry.base,
        valueHash: sharedValueHash(entry.kind, entry.key, entry.value, entry.deleted) };
    };
    // Materialize each head once: recordOf hashes the entire local value, which can
    // differ from the writer's hash. Keep the three views' metadata independent.
    const currentHeads = sameRevision.map(recordOf);
    heads.set(identity, currentHeads);
    if (history && latest.kind === 'group') {
      const earlier = entries.slice(0, -currentHeads.length).map(recordOf);
      history.set(identity, earlier.concat(currentHeads.map(head => ({ ...head }))));
    }
    if (new Set(sameRevision.map(entry => entry.hash)).size > 1 && !sharedKindResolvesConflict(latest.kind)) {
      diagnostics.conflicts.push({ kind: latest.kind, key: latest.key, revision: latest.revision,
        writers: [...new Set(sameRevision.map(entry => entry.writer))].sort() });
    }
    records.set(identity, { ...currentHeads.at(-1) });
  }
  diagnostics.conflicts.sort((a, b) => compareText(sharedRecordKey(a.kind, a.key), sharedRecordKey(b.kind, b.key)));
  const revision = sha256Base64Url(canonicalJson([...records].sort(([a], [b]) => compareText(a, b))
    .map(([key, record]) => [key, record.revision, record.writer, record.hash, record.valueHash,
      heads.get(key).map(head => [head.hash, head.valueHash]).sort((a, b) => compareText(canonicalJson(a), canonicalJson(b)))])));
  return { records, heads, ...(history ? { history } : {}), revision, diagnostics };
}

/** What the fold needs from one history entry, without its value: the value is read again only if the entry is kept. */
function entrySummary(entry, source, validateValue) {
  let valid = true;
  if (validateValue) {
    try { valid = validateValue(entry.kind, entry.key, entry.value, entry.deleted, entry.writer) === true; }
    catch { valid = false; }
  }
  return { record: 'entry', kind: entry.kind, key: entry.key, revision: entry.revision, writer: entry.writer, batch: entry.batch,
    hash: entry.hash, ref: canonicalJson(sharedEntryRef(entry)), valid, source,
    ...(entry.kind === 'stack-part' && isReviewStackImagePart(entry.key) ? { imageHead: {
      base: entry.base, deleted: entry.deleted, valueHash: sharedValueHash(entry.kind, entry.key, entry.value, entry.deleted),
    } } : {}) };
}

/**
 * count:highest id:exact summed sync_rev of the work_state_entries rows matching `where`. An
 * insert raises the highest id (ids are AUTOINCREMENT), a pulled higher revision rewriting a row
 * (SyncApply.applyWorkState applies only a strictly higher revision) raises the exact sum, and a
 * pulled tombstone (SyncApply.applyOp) lowers the count, so it changes with any of them.
 *
 * The sum must be exact: sync_rev is a canonical uint64 decimal (CanonicalContent), so a +1
 * rewrite is lost in a float sum (TOTAL) past 2^53, CAST clamps every value past 2^63 - 1 to the
 * same integer, and SUM past 2^63 - 1 is an SQLite error, which must not fail a read. So each
 * revision is summed as its last REVISION_LOW_DIGITS digits and the digits above them: both sums
 * are exact integers, and equal pairs mean an equal total (high * 10^10 + low). With a uint64 at
 * most 20 digits, a part is below 10^10, so neither sum leaves SQLite's integer range before about
 * 922 million rows (2^63 / 10^10). Both come back as text: bun:sqlite returns integers past 2^53
 * as rounded numbers.
 */
const REVISION_LOW_DIGITS = 10;
export function workStateRowsRevision(db, { where = '1', syncRev = true } = {}) {
  const revisionSums = syncRev
    ? `, CAST(SUM(CAST(substr(sync_rev, -${REVISION_LOW_DIGITS}) AS INTEGER)) AS TEXT) AS low,
       CAST(SUM(CASE WHEN length(sync_rev) > ${REVISION_LOW_DIGITS}
         THEN CAST(substr(sync_rev, 1, length(sync_rev) - ${REVISION_LOW_DIGITS}) AS INTEGER) ELSE 0 END) AS TEXT) AS high`
    : '';
  const statement = db.prepare(`SELECT COUNT(*) AS count, MAX(id) AS id${revisionSums} FROM work_state_entries WHERE ${where}`);
  try {
    const row = statement.get();
    const stamp = `${row.count}:${row.id ?? 0}:${row.high ?? 0}:${row.low ?? 0}`;
    const repairClock = sharedReviewCardRepairClock(db);
    return repairClock ? stamp + ':' + repairClock : stamp;
  } finally { statement.finalize(); }
}

/** Each reader createSharedRecordReader made, with the database, device and validator it reads. */
const sharedRecordReaders = new WeakMap();

/**
 * Whether anything was committed or written on `db` since: PRAGMA data_version moves when another connection commits,
 * and total_changes() when this connection writes a row. Both are counters SQLite keeps, so no row is read.
 */
const writeMark = (db) => `${db.query('PRAGMA data_version').get().data_version}:${db.query('SELECT total_changes() AS changes').get().changes}`;

/**
 * One reader that reuses its last read until the shared rows change (workStateRowsRevision). A
 * pull that touches other tables, which on a replica is almost every commit, reuses the last read
 * instead of parsing the history again. A read inside a caller's transaction may include rows it
 * has not committed, so neither that read nor its row summaries are kept; a read in the reader's
 * own read transaction sees only committed rows, so both are.
 */
export function createSharedRecordReader(db, options) {
  let kept = null;
  const revisionOf = () => {
    try { return workStateRowsRevision(db, { where: sharedWorkListSql('list_name') }); }
    catch (error) {
      if (/no such (table|column)/i.test(String(error.message))) return null;
      throw error;
    }
  };
  // lastInTransaction: what this reader returned inside the caller's open transaction and the database's writeMark then,
  // for publishSharedRecords' readState.
  const reads = { db, deviceId: options.deviceId, validateValue: options.validateValue ?? null, reviewStack: options.reviewStack, excludeFeed: options.excludeFeed ?? options.reviewStack === 'exclude', lastInTransaction: null };
  const reader = () => {
    if (db.inTransaction) {
      const revision = revisionOf();
      const state = kept && revision !== null && revision === kept.revision ? kept.state : readSharedRecords(db, options);
      reads.lastInTransaction = { state, mark: writeMark(db) };
      return state;
    }
    reads.lastInTransaction = null;
    return db.transaction(() => {
      const revision = revisionOf();
      if (kept && revision !== null && revision === kept.revision) return kept.state;
      const state = readShared(db, options, true);
      kept = revision === null ? null : { revision, state };
      return state;
    })();
  };
  sharedRecordReaders.set(reader, reads);
  return reader;
}

/**
 * Atomic local commit; callers emit notifications only after this returns.
 * readState: the state `reader` returned inside the caller's open transaction, which has written nothing since (checked
 * by writeMark), so this publish builds on it instead of reading again. SharedLedgerAdapter.stageFile reads under the write lock and publishes
 * next; a second read there held the lock 0.2 to 0.7 s longer on the owner's Mac (2026-11-27). Used once.
 */
export function publishSharedRecords(db, { deviceId, project, updates, now = Date.now(), validateValue, reader, readState }) {
  sharedWriter(deviceId);
  // A kept reader (createSharedRecordReader) saves a read, but only one of this database, device and validator
  // sees the records this publish must build on.
  if (reader !== undefined) {
    const reads = sharedRecordReaders.get(reader);
    if (!reads || reads.db !== db || reads.deviceId !== deviceId || reads.validateValue !== (validateValue ?? null)) {
      throw new TypeError('Shared My Work: the reader reads another database, device or validator');
    }
    if (reads.excludeFeed && Array.isArray(updates) && updates.some(update => isWorkFeedKind(update.kind))) {
      throw new TypeError('Shared My Work: the reader excludes feed updates');
    }
    if (reads.reviewStack === 'exclude' && Array.isArray(updates) && updates.some(update => isReviewStackKind(update.kind))) {
      throw new TypeError('Shared My Work: the reader excludes review stack updates');
    }
  }
  if (readState !== undefined) {
    // The same open transaction and nothing written since: no other connection committed (a state read in an earlier
    // transaction fails here) and this one wrote no row.
    const reads = reader === undefined ? null : sharedRecordReaders.get(reader);
    const last = reads?.lastInTransaction;
    if (!last || !db.inTransaction || readState !== last.state || writeMark(db) !== last.mark) throw new TypeError('Shared My Work: readState must be what this reader returned in the open transaction, with nothing written since');
    reads.lastInTransaction = null;
  }
  if (typeof project !== 'string' || !project.trim() || project.length > 1_024) throw new TypeError('Shared My Work: invalid project');
  if (!Array.isArray(updates) || updates.length > SHARED_WORK_MAX_UPDATES) throw new RangeError('Shared My Work: too many updates');
  if (!Number.isSafeInteger(now) || now < 0 || !Number.isFinite(new Date(now).getTime())) throw new TypeError('Shared My Work: invalid timestamp');
  return db.transaction(() => {
    const state = readState ?? indexedFeedWriteState(db, deviceId, updates, validateValue)
      ?? (reader ? reader() : readSharedRecords(db, { deviceId, validateValue, reviewStack: 'metadata',
        excludeFeed: !updates.some(update => isWorkFeedKind(update.kind)) }));
    const batchId = randomUUID();
    const entries = [], seen = new Set();
    for (const update of updates) {
      const identity = sharedIdentity(update.kind, update.key);
      if (seen.has(identity)) throw new TypeError('Shared My Work: duplicate update');
      seen.add(identity);
      const previous = state.records.get(identity);
      if (Object.hasOwn(update, 'expectedHash') && update.expectedHash !== (previous?.hash ?? null)) throw new Error('Shared My Work: changed since read');
      const deleted = update.deleted === true;
      const value = deleted ? null : redactSharedValue(update.value);
      if (validateValue && validateValue(update.kind, update.key, value, deleted, deviceId) !== true) throw new TypeError('Shared My Work: invalid object value');
      // A seen position is the greatest entry revision this reader opened.
      // Its envelope revision is that exact decimal, so concurrent devices
      // converge during the ordinary shared fold, independently of arrival.
      let revision;
      if (update.kind === 'feed-seen') {
        if (deleted || !value) throw new TypeError('Shared My Work: invalid seen position');
        revision = value.seenRevision;
        if (previous && compareCanonicalDecimals(revision, previous.revision) <= 0) continue;
      }
      const conflicted = state.diagnostics.conflicts.some(conflict => sharedRecordKey(conflict.kind, conflict.key) === identity);
      if (!conflicted && (previous?.valueHash ?? previous?.hash) === sharedValueHash(update.kind, update.key, value, deleted)) continue;
      if (!previous && deleted) continue;
      if (conflicted && !Object.hasOwn(update, 'expectedHash')) throw new Error('Shared My Work: unresolved conflict requires expectedHash');
      entries.push(createSharedEntry({ batchId, writer: deviceId, kind: update.kind, key: update.key,
        revision: revision ?? incrementCanonicalDecimal(previous?.revision ?? '0'), base: previous?.hash ?? null, value, deleted }));
    }
    if (!entries.length) return { changed: 0, rowIds: [], batchId: null };
    const rows = createSharedBatch(entries, { batchId, writer: deviceId });
    for (const row of rows) assertSharedMetadataRedactionSafe(row.fields, project);
    const insert = db.prepare('INSERT INTO work_state_entries (project, list_name, fields, created_at, created_at_epoch) VALUES (?, ?, ?, ?, ?)');
    try {
      const rowIds = rows.map(row => Number(insert.run(project, row.listName, canonicalJson(row.fields), new Date(now).toISOString(), now).lastInsertRowid));
      flushInstalledFeedIndex(db, deviceId);
      return { changed: entries.length, rowIds, batchId };
    } finally { insert.finalize(); }
  })();
}
