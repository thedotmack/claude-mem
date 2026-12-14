import type { Database, SQLQueryBindings } from 'bun:sqlite';
import { sha256Base64Url } from '../sync/CanonicalContent.js';
import { indexLibraryReferences } from '../sqlite/library-references.js';
import { WORK_FEED_SCOPE_KEYS, isWorkFeedKind } from '../../shared/work-feed.js';
import { decodeFeedCursor, encodeFeedCursor, feedSources, feedRecordTime, type FeedIndexOptions, type FeedIndexRecord,
  type FeedPage, type ScopeFilter } from './feed-index-query.js';
import { flushFeedIndex } from './feed-index-projector.js';
import { listLegacyLibraryRecords, getLegacyLibraryRecord, matchesFeedFilters } from './legacy-library.js';
import { workFeedSeenKey, sharedValueHash } from './shared-records.mjs';
import type { SharedRecord } from './shared-record-store.mjs';

export type { FeedIndexKind, FeedIndexOptions, FeedIndexRecord, FeedPage, FeedFilters } from './feed-index-query.js';
const needsProjection = Symbol();
function readSnapshot<T>(db: Database, deviceId: string, read: () => T, library = false): T {
  const libraryPending = () => library &&
    db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='library_source_refs'").get() &&
    db.query('SELECT 1 FROM library_source_refs WHERE asset_id IS NULL LIMIT 1').get();
  const project = () => {
    flushFeedIndex(db,deviceId);
    if (libraryPending()) indexLibraryReferences(db,deviceId);
  };
  if (db.inTransaction) {
    project();
    return read();
  }
  // Older writers may have changed the ledger without maintaining the index.
  // Check inside the same snapshot as selection; acquire a write lock only if needed.
  const result = db.transaction(() => db.query('SELECT 1 FROM work_feed_dirty LIMIT 1').get() || libraryPending()
    ? needsProjection : read())();
  if (result !== needsProjection) return result as T;
  return db.transaction(() => { project(); return read(); }).immediate();
}

type Selected = { kind: FeedIndexRecord['kind']; key: string; writer: string; revision: string; payload: string; ledgerHash?:string; attention?:number };
type RankedCandidate = Omit<Selected,'payload'> & {source_id:number; rank:number};
const columns = "h.kind,h.key,h.writer,h.revision,json_extract(e.fields,'$.payload') AS payload";
const from = 'work_feed_heads h JOIN work_state_entries e ON e.id=h.source_id';
export function materializeFeedRecord(row: Selected): FeedIndexRecord {
  // The verifier retains the writer's hash even when a local redaction changes
  // the displayed payload. Both are part of the editor's read precondition.
  const version = row.kind === 'feed-definition' ? {editToken:sha256Base64Url(JSON.stringify([row.ledgerHash,row.payload]))} : {};
  return { kind:row.kind, key:row.key, writer:row.writer, revision:row.revision, value:JSON.parse(row.payload), ...version } as FeedIndexRecord;
}
const ownerScoped = (kind: string) => kind === 'feed-definition' || kind === 'feed-seen';

function authorizeSelection(options: FeedIndexOptions, record: FeedIndexRecord, attention?:number): boolean {
  if (!options.authorize(record)) return false;
  if (record.kind==='feed-entry' && attention===0) delete record.value.ownerAction;
  return true;
}
function extraRecordColumns(kind:string):string {
  if (kind==='feed-entry') return ',(SELECT attention FROM work_feed_attention WHERE key=h.key) AS attention';
  if (kind==='feed-definition') return ",json_extract(e.fields,'$.hash') AS ledgerHash";
  return '';
}

function seenRevision(db: Database, options: FeedIndexOptions, record: FeedIndexRecord) {
  if (record.kind !== 'feed-entry' || !options.readerId) return;
  const seen = db.query(`SELECT revision FROM work_feed_heads WHERE kind='feed-seen' AND key=? AND owner=? AND deleted=0`)
    .get(workFeedSeenKey(options.readerId,record.key),options.readerId) as {revision:string} | null;
  if (seen) record.seenRevision = seen.revision;
}

function selected(db: Database, options: FeedIndexOptions, limit: number): FeedIndexRecord[] {
  if (ownerScoped(options.kind) && !options.readerId) return [];
  const checks = ['h.kind=?','h.deleted=0'];
  const params: SQLQueryBindings[] = [options.kind];
  if (ownerScoped(options.kind)) { checks.push('h.owner=?'); params.push(options.readerId!); }
  const signals = options.rankSignals?.();
  const before = decodeFeedCursor(options.before,!!signals);
  if (before && !signals) { checks.push('(h.event_at,h.key)<(?,?)'); params.push(before.atEpoch,before.key); }
  const filters = options.filters ?? {};
  // For a Library item, start from its reverse links and look up each head by
  // key. Walking the ordinary timeline can scan the whole ledger for one link.
  const heads = filters.asset ? 'work_feed_dependencies d CROSS JOIN work_feed_heads h ON h.kind=d.kind AND h.key=d.key' : 'work_feed_heads h';
  if (filters.id) { checks.push('h.key=?'); params.push(filters.id); }
  if (filters.asset) {
    checks.push("d.source='feed-asset' AND d.ref=? AND d.kind='feed-entry' AND d.source_id=0");
    params.push(filters.asset);
  }
  if (filters.since !== undefined) { checks.push('h.event_at>=?'); params.push(filters.since); }
  if (filters.until !== undefined) { checks.push('h.event_at<=?'); params.push(filters.until); }
  const types = [filters.type ?? []].flat();
  if (types.length) {
    checks.push('h.asset_type IN (SELECT value FROM json_each(?))');
    params.push(JSON.stringify(types));
  }
  if (filters.hasScope) {
    checks.push('EXISTS (SELECT 1 FROM work_feed_scopes s WHERE s.kind=h.kind AND s.key=h.key AND s.dimension=?)');
    params.push(filters.hasScope);
  }
  for (const dimension of WORK_FEED_SCOPE_KEYS) {
    const values = filters[dimension.slice(0,-3) as ScopeFilter];
    for (const id of new Set([values ?? []].flat())) {
      checks.push(`EXISTS (SELECT 1 FROM work_feed_scopes s WHERE s.kind=h.kind AND s.key=h.key AND s.dimension=? AND s.scope=?)`);
      params.push(dimension,id);
    }
  }
  if (options.matchingScopes) {
    if (options.kind !== 'feed-definition') throw new TypeError('Only definitions can be matched to a turn');
    for (const dimension of WORK_FEED_SCOPE_KEYS) {
      checks.push(`(NOT EXISTS (SELECT 1 FROM work_feed_scopes s WHERE s.kind=h.kind AND s.key=h.key AND s.dimension=?)
        OR EXISTS (SELECT 1 FROM work_feed_scopes s WHERE s.kind=h.kind AND s.key=h.key AND s.dimension=?
          AND s.scope IN (SELECT value FROM json_each(?))))`);
      params.push(dimension,dimension,JSON.stringify(options.matchingScopes[dimension]));
    }
  }
  let query = `SELECT ${columns}${extraRecordColumns(options.kind)} FROM ${heads} JOIN work_state_entries e ON e.id=h.source_id WHERE ${checks.join(' AND ')} ORDER BY h.event_at DESC,h.key DESC`;
  if (signals) {
    // Sort accepted head metadata. Only materialize and authorize entries
    // as the reader reaches them in this snapshot's effective order.
    // Pending owner decisions lead the page. Keep the same intent ordering
    // within that group and within the remaining entries after approval.
    const attentionBoost = 100 + Math.max(0,...Object.values(signals.requests),...Object.values(signals.focus));
    const rank = `max(coalesce(q.weight,0),coalesce((SELECT max(f.weight) FROM work_feed_scopes s
      JOIN focus f ON s.scope=f.id WHERE s.kind=h.kind AND s.key=h.key AND s.dimension='focusIds'),0)) + r.attention*?`;
    query = `WITH requests(id,weight) AS MATERIALIZED (SELECT key,value FROM json_each(?)),
      focus(id,weight) AS MATERIALIZED (SELECT key,value FROM json_each(?)),
      eligible AS (SELECT h.kind,h.key,h.writer,h.revision,h.source_id,h.event_at,r.attention,${rank} AS rank FROM ${heads}
      JOIN work_feed_attention r ON r.key=h.key LEFT JOIN requests q ON q.id=r.request
      WHERE ${checks.join(' AND ')})
      SELECT * FROM eligible v
      ${before ? 'WHERE (v.rank,v.event_at,v.key)<(?,?,?)' : ''}
      ORDER BY v.rank DESC,v.event_at DESC,v.key DESC`;
    params.unshift(JSON.stringify(signals.requests),JSON.stringify(signals.focus),attentionBoost);
    if (before) params.push(before.rank!,before.atEpoch,before.key);
  }
  if (options.candidateLimit !== undefined) {
    if (!Number.isSafeInteger(options.candidateLimit) || options.candidateLimit<1 || options.candidateLimit>512) throw new RangeError('Invalid feed candidate limit');
    query += ' LIMIT ?';
    params.push(options.candidateLimit);
  }
  const statement = db.prepare(query);
  const page: FeedIndexRecord[] = [];
  try {
    const payload = signals ? db.query<{payload:string},[number]>(
      "SELECT json_extract(fields,'$.payload') AS payload FROM work_state_entries WHERE id=?") : null;
    for (const row of statement.iterate(...params) as Iterable<Selected | RankedCandidate>) {
      options.visitCandidate?.(row.key);
      const record = materializeFeedRecord('rank' in row ? {...row,...payload!.get(row.source_id)!} : row);
      if (!authorizeSelection(options,record,row.attention)) continue;
      // A changed request or account can withdraw a captured person's attribution
      // after the durable scope index selected this candidate.
      if (record.kind==='feed-asset' && (filters.person || filters.hasScope) && !matchesFeedFilters(db,record,filters)) continue;
      if (filters.asset && !feedSources(record).some(ref => ref.kind==='asset' && ref.key===filters.asset)) continue;
      if ('rank' in row) record.rank = row.rank;
      seenRevision(db,options,record);
      page.push(record);
      if (page.length === limit) break;
    }
    return page;
  } finally { statement.finalize(); }
}

export function listFeedRecords(db: Database, options: FeedIndexOptions): FeedPage {
  if (!isWorkFeedKind(options.kind)) throw new TypeError('Invalid feed record kind');
  const limit = options.limit ?? 40;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new RangeError('Invalid feed page size');
  if (options.rankSignals && options.kind !== 'feed-entry') throw new TypeError('Only entries can be ranked');
  decodeFeedCursor(options.before,!!options.rankSignals);
  return readSnapshot(db, options.deviceId, () => {
    const items = selected(db,options,limit+1);
    let more = items.length > limit;
    if (options.kind === 'feed-asset') {
      const sharedExists = db.query("SELECT 1 FROM work_feed_heads WHERE kind='feed-asset' AND key=?");
      // A portable head, including a tombstone or a denied disclosure, replaces
      // a legacy projection of that occurrence on its origin.
      const legacy = listLegacyLibraryRecords(db,{ ...options,limit,authorize:record =>
        !sharedExists.get(record.key) && options.authorize(record) });
      items.push(...legacy.items);
      items.sort((a,b) => feedRecordTime(b)-feedRecordTime(a) || (a.key === b.key ? 0 : a.key < b.key ? 1 : -1));
      more = items.length > limit || legacy.nextCursor !== null;
    }
    const page = items.slice(0,limit);
    const last = page.at(-1);
    return { items:page,nextCursor:more && last ? encodeFeedCursor(feedRecordTime(last),last.key,last.rank) : null };
  }, options.kind === 'feed-asset');
}

export function getFeedRecord(db: Database, options: FeedIndexOptions & {key:string}): FeedIndexRecord | null {
  if (!isWorkFeedKind(options.kind)) throw new TypeError('Invalid feed record kind');
  return readSnapshot(db,options.deviceId,() => {
    const row = db.query(`SELECT ${columns}${extraRecordColumns(options.kind)},h.deleted,h.owner FROM ${from} WHERE h.kind=? AND h.key=?`)
      .get(options.kind,options.key) as Selected & {deleted:number;owner:string|null} | null;
    if (!row) return options.kind === 'feed-asset' ? getLegacyLibraryRecord(db,options) : null;
    if (row.deleted || (ownerScoped(row.kind) && (!options.readerId || options.readerId !== row.owner))) return null;
    const record = materializeFeedRecord(row);
    if (!authorizeSelection(options,record,row.attention)) return null;
    seenRevision(db,options,record);
    return record;
  }, options.kind === 'feed-asset');
}

/** Trusted lookup used only by evidence authorization in the owner's snapshot. */
export function getIndexedEvidenceHead(db: Database, deviceId: string, kind: 'group'|'progress', key: string): SharedRecord | null {
  return readSnapshot(db,deviceId,() => {
    const row = db.query(`SELECT e.fields FROM ${from} WHERE h.kind=? AND h.key=? AND h.deleted=0`).get(kind,key) as {fields:string}|null;
    if (!row) return null;
    const entry = JSON.parse(row.fields);
    const value = JSON.parse(entry.payload);
    return { kind,key,value,revision:entry.revision,writer:entry.writer,deleted:false,
      hash:entry.hash,base:entry.base,batchId:entry.batch,valueHash:sharedValueHash(kind,key,value,false) };
  });
}

/** Return a fully committed historical value only by its exact
 * version and content. Any subsequent withdrawal closes this history link. */
export function getPinnedEvidence(db: Database, kind:'group'|'progress', key: string, revision: string, valueHash: string): unknown {
  const row = db.query<{payload:string;deleted:number},[string,string,string,string]>(`
    SELECT json_extract(e.fields,'$.payload') AS payload,json_extract(e.fields,'$.deleted') AS deleted
    FROM work_feed_candidates c JOIN work_state_entries e ON e.id=c.source_id
    WHERE c.kind=? AND c.key=? AND c.revision=?
      AND NOT EXISTS (SELECT 1 FROM work_feed_candidates w JOIN work_state_entries withdrawn ON w.source_id=withdrawn.id
        WHERE w.kind=c.kind AND w.key=c.key AND (length(w.revision),w.revision)>=(length(c.revision),?)
        AND json_extract(withdrawn.fields,'$.deleted')=1)
    ORDER BY c.writer_order DESC,c.batch_order DESC LIMIT 1`).get(kind,key,revision,revision);
  if (!row || row.deleted) return null;
  const value = JSON.parse(row.payload);
  return sharedValueHash(kind,key,value,false) === valueHash ? value : null;
}
