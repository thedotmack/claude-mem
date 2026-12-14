import { FEED_COLLECTIONS, type FeedCollection, type FeedRecordDetail } from '../../../../shared/work-feed-stream.js';
import { installFeedContentJournal } from '../../../sqlite/feed-content-journal.js';
import { FeedContentStream, feedReplica, feedWatermark, rememberDisclosure } from '../../../work-view/feed-content-stream.js';
import { createHash, randomUUID } from 'node:crypto';
import { canonicalJson } from '../../../sync/CanonicalContent.js';
import type { LibraryOutput } from '../../../../shared/library-outputs.js';
import { LIBRARY_REPRESENTATION_MAX_BYTES, validateLibraryRepresentation } from '../../../../shared/library-representation.js';
import type { Database } from 'bun:sqlite';
import type { Application, Request, Response, RequestHandler } from 'express';
import { basename, isAbsolute } from 'node:path';
import { z } from 'zod';
import { FEED_ASSET_TYPES, FEED_ATTRIBUTION_SCOPES } from '../../../../shared/work-feed.js';
import { listFeedRecords, type FeedIndexKind, type FeedIndexRecord } from '../../../work-view/feed-index.js';
import { feedInstructionFields } from '../../../work-view/work-feed-schema.js';
import { forYouSignals } from '../../../work-view/live-feed-intent.js';
import { decodeFeedCursor } from '../../../work-view/feed-index-query.js';
import { getLegacyLibrarySource, type LibrarySource } from '../../../work-view/legacy-library.js';
import { readEvidence } from '../../../work-view/agent-view.mjs';
import { WorkFeedReader, feedSources, type FeedPrincipal } from '../../../work-view/feed-reader.js';
import { readFeedFile, type FeedFile } from '../../../work-view/feed-file.js';
import { safeReviewBucketPath } from '../../../work-view/automatic-deliverable-reviews.js';
import { isSharedProjectionValue } from '../../../work-view/shared-projection.mjs';
import { publishSharedRecords } from '../../../work-view/shared-record-store.mjs';
import { SHARED_WORK_MAX_VALUE_BYTES, workFeedDefinitionId, workFeedIdBelongsTo, workFeedSeenKey } from '../../../work-view/shared-records.mjs';
import { remoteSpoolEnvelopeSchema } from '../../../../shared/hook-spool-remote.js';
import { isExpiredObserverEvent } from '../../../../shared/observer-work-policy.js';
import type { SpooledDeliverablesPayload } from '../../../../shared/hook-spool.js';
import { BaseRouteHandler } from '../BaseRouteHandler.js';

type LibraryBlob = {manifest:NonNullable<LibraryOutput['representation']>;name:string;deliverableId:number};
const base = '/api/work-view/feed';
const collections = FEED_COLLECTIONS;
const idChecks = {
  'feed-entry': /^entry_[a-f0-9]{64}$/,
  'feed-asset': /^asset_[a-f0-9]{64}$/,
  'feed-definition': /^definition_[a-f0-9]{64}$/,
};
const decimal = z.string().regex(/^(0|[1-9][0-9]*)$/).transform(Number).pipe(z.number().int().safe().nonnegative());
const revision = z.string().regex(/^[1-9][0-9]{0,19}$/).refine(s => s.length < 20 || s <= '18446744073709551615');
const revisionQuery = z.strictObject({revision});
const identity = z.string().min(1).max(200).regex(/^[\w.:-]+$/);
const multiple = <T extends z.ZodType<string>>(value:T) => value.or(z.array(value).min(1).max(64)).optional();
const scopeQuery = z.strictObject({
  id:z.string().max(80).optional(), asset:z.string().regex(idChecks['feed-asset']).optional(), order:z.literal('for-you').optional(),
  hasScope:z.enum(FEED_ATTRIBUTION_SCOPES).optional(),
  since:decimal.optional(), until:decimal.optional(), type:multiple(z.enum(FEED_ASSET_TYPES)),
  project:multiple(z.string().max(200).regex(/^[\w.-]+(?:\/[\w.-]+)?$/)), agent:multiple(identity),
  focus:multiple(identity), person:multiple(identity), instruction:multiple(z.string().regex(idChecks['feed-definition'])),
});
const orderedDates = (q:{since?:number; until?:number}) => q.until === undefined || q.since === undefined || q.since <= q.until;
const pagination = {limit:decimal.pipe(z.number().min(1).max(100)).optional(), before:z.string().max(6000).optional()};
const validCursor = (q:{before?:string;order?:'for-you'}) => {
  try { decodeFeedCursor(q.before,!!q.order); return true; } catch { return false; }
};
const pageQuery = scopeQuery.extend(pagination).refine(orderedDates).refine(validCursor);
const collectionFilters = (kind:keyof typeof idChecks, q:z.infer<typeof scopeQuery>) =>
  (q.id === undefined || idChecks[kind].test(q.id)) && (!q.type || kind === 'feed-asset') && (!(q.order || q.asset || q.hasScope) || kind === 'feed-entry');
const streamQuery = scopeQuery.extend({
  ...pagination,
  collection:z.enum(Object.keys(collections) as [keyof typeof collections,...(keyof typeof collections)[]]),
  after:z.string().max(128).optional(), token:z.string().max(1024).optional(),
}).refine(orderedDates).refine(validCursor).refine(q => q.order || (!q.limit && !q.before)).refine(q => collectionFilters(collections[q.collection],q));
const seenBody = z.strictObject({entryId:z.string().regex(idChecks['feed-entry']),revision});
const definitionVersion = {id:z.string().regex(idChecks['feed-definition']),revision,editToken:z.string().regex(/^[\w-]{43}$/).optional()};
const definitionBody = z.union([feedInstructionFields,feedInstructionFields.extend(definitionVersion),
  z.strictObject({...definitionVersion,remove:z.literal(true)})]);
const none = z.strictObject({});
const unavailable = (res: Response) => res.status(404).json({error:'This work is unavailable.'});

export interface WorkFeedService {
  db: Database;
  principal: () => FeedPrincipal;
  notifySeen: () => void;
  liveDeliverables?: (payload:SpooledDeliverablesPayload & {enqueuedAtEpochMs:number}) => Promise<void>;
  sharedWritesEnabled: () => boolean;
  settingsPath?: string;
  isUpstreamLive?: () => boolean;
  onUpstreamLiveChange?: (listener: () => void) => () => void;
  readImage?: (attachmentId: string) => Promise<Buffer>;
}

export class WorkFeedRoutes extends BaseRouteHandler {
  private servingBytes = 0;
  private readonly stream:FeedContentStream;
  constructor(private readonly service: WorkFeedService) {
    super();
    this.stream=new FeedContentStream(service,(...args) => this.detail(...args));
  }
  close():void { this.stream.close(); }

  originalEvidence(kind:string,id:number): Record<string,unknown> | null {
    const {db} = this.service;
    return db.transaction(() => {
      const reader = new WorkFeedReader(db,this.service.principal());
      return reader.allowsOriginalEvidence(kind,id) ? readEvidence(db,kind,id) : null;
    })();
  }

  canReadOriginal(source: LibrarySource): boolean {
    return new WorkFeedReader(this.service.db, this.service.principal()).canReadOriginal(source);
  }

  setupRoutes(app: Application, loopback: RequestHandler, readOrigin: RequestHandler, writeOrigin: RequestHandler): void {
    const noCache: RequestHandler = (_req,res,next) => { res.setHeader('Cache-Control','private, no-store'); next(); };
    app.post(base+'/live-deliverables',noCache,loopback,writeOrigin,this.wrapHandler(async(req,res) => {
      const data = remoteSpoolEnvelopeSchema.safeParse(req.body);
      if (!data.success || data.data.entry.kind !== 'deliverables') { this.badRequest(res,'Invalid live copies.'); return; }
      const {payload,enqueuedAtEpochMs} = data.data.entry;
      if (req.headers.origin || req.headers['sec-fetch-site']) { res.sendStatus(403); return; }
      if (this.service.sharedWritesEnabled() && this.service.liveDeliverables && enqueuedAtEpochMs <= Date.now()
          && !isExpiredObserverEvent(enqueuedAtEpochMs)) {
        await this.service.liveDeliverables({...payload,enqueuedAtEpochMs});
      }
      res.sendStatus(204);
    }));
    app.get(base+'/events',noCache,loopback,readOrigin,this.wrapHandler((req,res) => {
      const q=streamQuery.safeParse(req.query);
      if (!q.success) { this.badRequest(res,'Invalid feed subscription.'); return; }
      installFeedContentJournal(this.service.db);
      const {collection,after,order,limit,before,token: _token,...filters} = q.data;
      this.stream.open(res,collection,req.get('Last-Event-ID') ?? after ?? '',filters,order && {limit,before});
    }));
    for (const [collection,kind] of Object.entries(collections)) {
      const path = base + '/' + collection;
      app.get(path,noCache,loopback,readOrigin,this.wrapHandler((req,res) => {
        const q = pageQuery.safeParse(req.query);
        if (!q.success || !collectionFilters(kind,q.data)) { this.badRequest(res,'Invalid feed filters.'); return; }
        const {before,limit,order,...filters} = q.data;
        const principal = this.service.principal();
        const reader = new WorkFeedReader(this.service.db,principal);
        const {db}=this.service;
        installFeedContentJournal(db);
        const page=db.transaction(() => {
          const rankSignals = order ? () => forYouSignals(db,principal,reader,Date.now()) : undefined;
          const result=listFeedRecords(db,{...reader.options(kind),before,limit,filters,rankSignals});
          const replica=feedReplica(db,principal,filters);
          for (const item of result.items) {
            if (filters.id) item.detail=this.detail(collection as FeedCollection,reader,item);
            rememberDisclosure(db,replica,item.key);
          }
          return {...result,watermark:feedWatermark(db,replica,order && result)};
        }).immediate();
        res.json(page);
      }));
      app.get(path+'/:id',noCache,loopback,readOrigin,this.wrapHandler((req,res) => {
        if (!none.safeParse(req.query).success) { this.badRequest(res,'Invalid detail query.'); return; }
        this.open(req,res,kind,(reader,record) => {
          res.json({record,...this.detail(collection as FeedCollection,reader,record)});
        });
      }));
      app.get(path+'/:id/sources/:index',noCache,loopback,readOrigin,this.wrapHandler((req,res) => {
        const parsed = revisionQuery.safeParse(req.query);
        const index = decimal.safeParse(req.params.index);
        if (!parsed.success || !index.success) { this.badRequest(res,'Invalid source link.'); return; }
        this.open(req,res,kind,(reader,record) => {
          const ref = feedSources(record)[index.data];
          if (record.revision !== parsed.data.revision || !ref) { unavailable(res); return; }
          const value = reader.evidence(ref);
          if (value === null) { unavailable(res); return; }
          res.json({ref,value,...(ref.kind === 'asset' ? {detailHref:base+'/assets/'+ref.key} : {})});
        });
      }));
    }
    app.get(base+'/assets/:id/origin',noCache,loopback,readOrigin,this.wrapHandler((req,res) => {
      const parsed = revisionQuery.safeParse(req.query);
      if (!parsed.success) { this.badRequest(res,'Invalid asset version.'); return; }
      this.open(req,res,'feed-asset',(reader,record) => {
        const locator = record.revision===parsed.data.revision && this.originLocator(reader,record);
        if (!locator) { unavailable(res); return; }
        res.json(locator);
      });
    }));
    app.get(base+'/assets/:id/content',noCache,loopback,readOrigin,this.wrapHandler(async (req,res) => {
      const parsed = revisionQuery.extend({token:z.string().max(1024).optional()}).safeParse(req.query);
      if (!parsed.success) { this.badRequest(res,'Invalid asset version.'); return; }
      const resolve = () => this.open(req,res,'feed-asset',(reader,record) =>
        record.revision === parsed.data.revision ? this.localContent(reader,record) : null);
      const content = resolve();
      if (!content) { if (!res.headersSent) unavailable(res); return; }
      res.setHeader('X-Content-Type-Options','nosniff');
      res.setHeader('Content-Security-Policy','sandbox');
      if ('manifest' in content) {
        const {manifest} = content;
        if (manifest.bytes + this.servingBytes > LIBRARY_REPRESENTATION_MAX_BYTES) { res.sendStatus(429); return; }
        const row = this.service.db.query<{content:Uint8Array},[number,string,number]>(`
          SELECT b.content FROM library_representations b JOIN library_output_details o ON o.stored_hash=b.sha256
          WHERE o.deliverable_id=? AND b.sha256=? AND length(b.content)=?`).get(content.deliverableId,manifest.sha256,manifest.bytes);
        if (!row || createHash('sha256').update(row.content).digest('hex') !== manifest.sha256
            || !validateLibraryRepresentation(row.content,manifest)) { unavailable(res); return; }
        this.servingBytes += manifest.bytes;
        const release = () => {
          res.off('finish',release).off('close',release);
          this.servingBytes -= manifest.bytes;
        };
        res.once('finish',release).once('close',release);
        res.setHeader('Content-Length',manifest.bytes);
        res.attachment(content.name+'.'+manifest.extension).type(manifest.mimeType).end(Buffer.from(row.content.buffer,row.content.byteOffset,row.content.length));
      } else if ('path' in content) {
        const file = await readFeedFile(content);
        if (!file) { unavailable(res); return; }
        try {
          const current = resolve();
          if (!current || !('path' in current) || current.hash !== content.hash || current.path !== content.path || res.destroyed) {
            file.release();
            if (!res.headersSent && !res.destroyed) unavailable(res);
            return;
          }
          res.once('finish',file.release).once('close',file.release);
          res.attachment(basename(content.path)).end(file.bytes);
        } catch (error) { file.release(); throw error; }
      } else if (this.service.readImage) {
        const bytes = await this.service.readImage(content.attachmentId);
        const current = resolve();
        if (!current || !('attachmentId' in current) || current.attachmentId !== content.attachmentId) {
          if (!res.headersSent) unavailable(res);
          return;
        }
        res.type('image/webp').end(bytes);
      } else unavailable(res);
    }));
    app.post(base+'/definitions',noCache,loopback,writeOrigin,this.wrapHandler((req,res) => {
      const parsed = definitionBody.safeParse(req.body);
      if (!parsed.success || !none.safeParse(req.query).success) { this.badRequest(res,'Invalid feed instruction.'); return; }
      if (!this.service.sharedWritesEnabled()) { res.status(403).json({error:'Feed instructions are read-only on this installation.'}); return; }
      const {db} = this.service, principal = this.service.principal(), input = parsed.data;
      const kind = 'feed-definition' as const;
      const createKey = 'id' in input ? undefined : req.get('Idempotency-Key');
      if (createKey !== undefined && !z.uuid().safeParse(createKey).success) {
        this.badRequest(res,'Use a UUID in Idempotency-Key.'); return;
      }
      const id = 'id' in input ? input.id : workFeedDefinitionId(principal.readerId,
        createKey ? 'http-create:'+createKey.toLowerCase() : randomUUID());
      const value = 'remove' in input ? null : {id,ownerId:principal.readerId,instruction:input.instruction,scopes:input.scopes};
      const result = db.transaction(() => {
        const reader = new WorkFeedReader(db,principal);
        let expectedHash: string | undefined;
        if ('id' in input || createKey) {
          if (!workFeedIdBelongsTo('definition',id,principal.readerId)) return 'unavailable';
          const previous = reader.get(kind,id);
          if (previous) {
            if ('id' in input) {
              if (previous.kind !== kind || previous.revision !== input.revision) return 'stale';
              if (input.editToken !== undefined) {
                if (previous.editToken !== input.editToken) return 'stale';
                // The authorized displayed version matched inside this write transaction.
                // Publish against the canonical hash, including on a redacted replica.
                expectedHash = db.query<{hash:string},[string]>(`SELECT json_extract(e.fields,'$.hash') AS hash
                  FROM work_feed_heads h JOIN work_state_entries e ON e.id=h.source_id
                  WHERE h.kind='feed-definition' AND h.key=?`).get(id)!.hash;
              }
            } else {
              return previous.revision === '1' && canonicalJson(previous.value) === canonicalJson(value)
                ? {revision:previous.revision,changed:0} : 'stale';
            }
          } else {
            const head = db.query<{deleted:number},[string]>("SELECT deleted FROM work_feed_heads WHERE kind='feed-definition' AND key=?").get(id);
            if (head?.deleted) return 'stale';
            if (head || 'id' in input) return 'unavailable';
          }
        }
        if (value && Buffer.byteLength(JSON.stringify(value))>SHARED_WORK_MAX_VALUE_BYTES) return 'oversized';
        if (value && !reader.options(kind).authorize({kind,key:id,writer:principal.deviceId,revision:'1',value})) return 'unavailable';
        let write;
        try {
          write = publishSharedRecords(db,{deviceId:principal.deviceId,project:'__my_work__',validateValue:isSharedProjectionValue,
            updates:[{kind,key:id,value,deleted:value===null,...(expectedHash === undefined ? {} : {expectedHash})}]});
        } catch (error) {
          if (error instanceof Error && (error.message==='Shared My Work: unresolved conflict requires expectedHash'
              || error.message==='Shared My Work: changed since read')) return 'stale';
          throw error;
        }
        const head = db.query<{revision:string},[string]>("SELECT revision FROM work_feed_heads WHERE kind='feed-definition' AND key=?").get(id)!;
        return {revision:head.revision,changed:write.changed};
      }).immediate();
      if (result === 'oversized') { this.badRequest(res,'This instruction has too many scope identifiers.'); return; }
      if (result === 'unavailable') { unavailable(res); return; }
      if (result === 'stale') { res.status(409).json({error:'This instruction changed. Open its current version.'}); return; }
      if (result.changed) this.service.notifySeen();
      res.json({id,revision:result.revision});
    }));
    app.post(base+'/seen',noCache,loopback,writeOrigin,this.wrapHandler((req,res) => {
      const parsed = seenBody.safeParse(req.body);
      if (!parsed.success || !none.safeParse(req.query).success) { this.badRequest(res,'Invalid seen entry.'); return; }
      if (!this.service.sharedWritesEnabled()) {
        res.status(403).json({error:'Seen markers are read-only on this installation.'}); return;
      }
      const principal = this.service.principal();
      const {db} = this.service;
      const {entryId,revision} = parsed.data;
      const result = db.transaction(() => {
        const reader = new WorkFeedReader(db,principal);
        const record = reader.get('feed-entry',entryId);
        if (!record) return null;
        if (record.revision !== revision) return 'stale';
        if (record.seenRevision === revision) return false;
        const key = workFeedSeenKey(principal.readerId,entryId);
        return publishSharedRecords(db,{deviceId:principal.deviceId,project:'__my_work__',validateValue:isSharedProjectionValue,
          updates:[{kind:'feed-seen',key,value:{readerId:principal.readerId,entryId,seenRevision:revision}}]}).changed > 0;
      }).immediate();
      if (result === null) { unavailable(res); return; }
      if (result === 'stale') { res.status(409).json({error:'This entry changed. Open its current version.'}); return; }
      if (result) this.service.notifySeen();
      res.json({entryId,seenRevision:revision});
    }));
  }

  private open<T>(req:Request,res:Response,kind:Exclude<FeedIndexKind,'feed-seen'>,
    read:(reader:WorkFeedReader,record:FeedIndexRecord) => T): T | undefined {
    const key = this.toStringParam(req.params.id);
    if (!idChecks[kind].test(key)) { this.badRequest(res,'Invalid work identifier.'); return; }
    return this.service.db.transaction(() => {
      const reader = new WorkFeedReader(this.service.db,this.service.principal());
      const record = reader.get(kind,key);
      if (!record) { unavailable(res); return; }
      return read(reader,record);
    })();
  }

  private detail(collection:FeedCollection,reader:WorkFeedReader,record:FeedIndexRecord):FeedRecordDetail {
    const url = base+'/'+collection+'/'+record.key;
    const sources = feedSources(record).map((ref,i) => ({ref,href:url+'/sources/'+i+'?revision='+record.revision}));
    const detail:FeedRecordDetail = {sources};
    if (record.kind==='feed-asset') {
      if (this.localContent(reader,record)) detail.contentHref=url+'/content?revision='+record.revision;
      if (this.originLocator(reader,record)) detail.originHref=url+'/origin?revision='+record.revision;
    } else if (record.kind==='feed-entry') {
      const quote=reader.originalAsk(record);
      if (quote) detail.originalAsk=quote;
    }
    let asset = record.kind==='feed-asset' ? record : undefined;
    if (record.kind==='feed-entry' && record.value.deliveryFacts?.length) {
      const link=this.service.db.query<{asset:string},[string]>(`SELECT approval_asset AS asset FROM work_feed_requests
        WHERE key=? AND approval_asset IS NOT NULL`).get(record.key);
      const delivery=link && reader.get('feed-asset',link.asset);
      if (delivery?.kind==='feed-asset') asset=delivery;
    }
    if (asset?.value.inspection && asset.value.producerId && asset.value.representation) {
      const review=this.service.db.query<{card:string;reviewer:string|null},[string]>(`SELECT card,reviewer
        FROM work_feed_delivery_reviews WHERE asset=? AND NOT EXISTS (
          SELECT 1 FROM work_feed_heads WHERE kind='stack-card' AND key=card)`).get(asset.key);
      if (review) detail.reviewCardId=review.card;
      if (review?.reviewer) detail.reviewer=review.reviewer;
    }
    return detail;
  }

  /** Producer-local explicit detail. The shared asset and its list expose neither locator. */
  private originLocator(reader:WorkFeedReader,record:FeedIndexRecord) {
    if (record.kind!=='feed-asset') return null;
    const db = this.service.db;
    const backing = getLegacyLibrarySource(db,{...reader.options('feed-asset'),key:record.key});
    if (!backing || !('deliverableId' in backing)) return null;
    const row = db.query<{source_path:string|null;published_url:string|null},[number]>(`
      SELECT d.source_path,o.published_url FROM deliverables d LEFT JOIN library_output_details o ON o.deliverable_id=d.id
      WHERE d.id=?`).get(backing.deliverableId);
    if (row?.published_url) {
      try {
        const url = new URL(row.published_url);
        if (['http:','https:'].includes(url.protocol) && !url.search && !url.hash && !url.username && !url.password)
          return {publishedUrl:url.href};
      } catch { return null; }
    }
    return row?.source_path && isAbsolute(row.source_path) ? {sourcePath:row.source_path} : null;
  }

  private localContent(reader:WorkFeedReader,record:FeedIndexRecord): FeedFile|LibraryBlob|{attachmentId:string}|null {
    if (record.kind !== 'feed-asset' || !['available','origin-only'].includes(record.value.availability)) return null;
    const {db} = this.service;
    const backing = getLegacyLibrarySource(db,{...reader.options('feed-asset'),key:record.key});
    if (!backing) return null;
    if ('attachmentId' in backing) return backing.attachmentId === record.value.representation?.id ? backing : null;
    if (record.value.representation) {
      const stored = db.query<{stored_hash:string;manifest:string},[number,string]>(
        'SELECT stored_hash,manifest FROM library_output_details WHERE deliverable_id=? AND stored_hash=?')
        .get(backing.deliverableId,record.value.representation.id);
      if (!stored) return null;
      const manifest = JSON.parse(stored.manifest) as LibraryBlob['manifest'];
      if (manifest.recipe !== record.value.representation.recipe || manifest.sha256 !== stored.stored_hash) return null;
      return {manifest,name:record.value.title,deliverableId:backing.deliverableId};
    }
    const row = db.query<{bucket_path:string|null;bytes:number|null;sha256:string|null},[number]>(
      'SELECT bucket_path,bytes,sha256 FROM deliverables WHERE id=? AND unavailable_reason IS NULL').get(backing.deliverableId);
    if (!row?.bucket_path || !row.sha256 || row.bytes === null || (record.value.contentHash && record.value.contentHash !== row.sha256)) return null;
    const path = safeReviewBucketPath(row.bucket_path);
    return path ? {path,hash:row.sha256,size:row.bytes} : null;
  }
}
