import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { statSync, watch, type FSWatcher } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import type { Database } from 'bun:sqlite';
import type { Response } from 'express';
import { FEED_COLLECTIONS, FEED_STREAM_EVENTS, type FeedCollection, type FeedStreamBatch } from '../../shared/work-feed-stream.js';
import { matchesFeedFilters } from './legacy-library.js';
import type { FeedFilters } from './feed-index-query.js';
import { indexLibraryReferences } from '../sqlite/library-references.js';
import { flushFeedIndex } from './feed-index-projector.js';
import { WorkFeedReader, type FeedPrincipal } from './feed-reader.js';

const batchLimit = 100;
const drainDeadlineMs = 5000;

export function feedReplica(db:Database,principal:FeedPrincipal):string {
  const {id} = db.query<{id:string},[]>('SELECT id FROM work_feed_content_epoch').get()!;
  const identity=db.filename && db.filename!==':memory:' ? statSync(db.filename) : undefined;
  return createHash('sha256').update(JSON.stringify([id,identity?.dev,identity?.ino,principal.deviceId,principal.readerId,
    principal.workspaceAccount ?? null,principal.excludedProjects ?? ''])).digest('hex');
}

// Encrypt positions because the journal also contains other readers' writes.
function encodePosition(replica:string,position:number):string {
  const nonce=randomBytes(12);
  const cipher=createCipheriv('aes-256-gcm',Buffer.from(replica,'hex'),nonce);
  const value=Buffer.alloc(8);
  value.writeBigUInt64BE(BigInt(position));
  return Buffer.concat([nonce,cipher.update(value),cipher.final(),cipher.getAuthTag()]).toString('base64url');
}

function decodePosition(replica:string,token:string):number {
  if (!/^[A-Za-z0-9_-]{48}$/.test(token)) return NaN;
  try {
    const data=Buffer.from(token,'base64url');
    const cipher=createDecipheriv('aes-256-gcm',Buffer.from(replica,'hex'),data.subarray(0,12));
    cipher.setAuthTag(data.subarray(20));
    const value=Buffer.concat([cipher.update(data.subarray(12,20)),cipher.final()]);
    return Number(value.readBigUInt64BE());
  } catch { return NaN; }
}

export function feedWatermark(db:Database,replica:string):string {
  const row = db.query<{seq:number},[]>('SELECT coalesce(max(seq),0) AS seq FROM work_feed_content_journal').get()!;
  return encodePosition(replica,row.seq);
}

export function rememberDisclosure(db:Database,replica:string,key:string):void {
  db.query('INSERT INTO work_feed_disclosures(principal,key) VALUES(?,?) ON CONFLICT DO NOTHING').run(replica,key);
}

interface Service {
  db:Database;
  principal:() => FeedPrincipal;
  isUpstreamLive?:() => boolean;
  onUpstreamLiveChange?:(listener:() => void) => () => void;
  settingsPath?:string;
}

// One OS directory subscription per database/settings directory, shared by all
// connected readers. WAL, rollback journal and settings replacements also wake
// readers when a different process or an older writer commits the change.
export class FeedContentStream {
  private readonly listeners = new Set<() => void>();
  private readonly closers = new Set<() => void>();
  private watchers:FSWatcher[] = [];
  private stopUpstream?:() => void;
  constructor(private readonly service:Service) {}

  close():void {
    for (const close of [...this.closers]) close();
  }

  private start():void {
    const paths = new Map<string,Set<string>>();
    const add = (path:string,suffixes:string[]) => {
      const directory = dirname(resolve(path)), names = paths.get(directory) ?? new Set<string>();
      for (const suffix of suffixes) names.add(basename(path)+suffix);
      paths.set(directory,names);
    };
    const file = this.service.db.filename;
    if (file && file!==':memory:') add(file,['','-wal','-journal']);
    if (this.service.settingsPath) add(this.service.settingsPath,['']);
    try {
      for (const [dir,names] of paths) {
        const watcher = watch(dir,{persistent:false},(_event,name) => {
          if (!name || names.has(name.toString())) for (const wake of this.listeners) wake();
        });
        watcher.on('error',() => this.close());
        this.watchers.push(watcher);
      }
      this.stopUpstream=this.service.onUpstreamLiveChange?.(() => { for (const wake of this.listeners) wake(); });
    } catch (error) { this.stop(); throw error; }
  }

  private stop():void {
    for (const watcher of this.watchers) watcher.close();
    this.watchers=[];
    this.stopUpstream?.();
    this.stopUpstream=undefined;
  }

  open(res:Response,collection:FeedCollection,after:string,filters:FeedFilters):void {
    const {db} = this.service;
    const kind = FEED_COLLECTIONS[collection];
    const replica=feedReplica(db,this.service.principal());
    let cursor=decodePosition(replica,after);
    let queued:NodeJS.Immediate|undefined, drainTimer:NodeJS.Timeout|undefined;
    let closed=false, blocked=false, announced:boolean|undefined;

    const cleanup = () => {
      if (closed) return;
      closed=true;
      this.listeners.delete(wake);
      this.closers.delete(end);
      if (!this.listeners.size) this.stop();
      if (queued) clearImmediate(queued);
      if (drainTimer) clearTimeout(drainTimer);
      res.off('drain',drained);
    };
    const end = () => { cleanup(); res.end(); };
    const drained = () => {
      clearTimeout(drainTimer);
      blocked=false;
      wake();
    };
    const write = (event:string,id:string,data:unknown) => {
      if (res.write(`event: ${event}\nid: ${id}\ndata: ${JSON.stringify(data)}\n\n`)) return;
      // Keep at most the current serialized batch in the writable. The
      // durable journal is the backlog while this client is backpressured.
      blocked=true;
      res.once('drain',drained);
      drainTimer=setTimeout(() => { cleanup(); res.destroy(); },drainDeadlineMs);
      drainTimer.unref();
    };
    const reset = () => {
      res.write('event: '+FEED_STREAM_EVENTS.reset+'\ndata: {}\n\n');
      end();
    };
    const pump = () => {
      queued=undefined;
      if (closed || blocked) return;
      try {
        const principal=this.service.principal();
        if (!replica || !Number.isSafeInteger(cursor) || feedReplica(db,principal)!==replica) { reset(); return; }
        const result=db.transaction(() => {
          flushFeedIndex(db,principal.deviceId);
          indexLibraryReferences(db,principal.deviceId);
          const high=db.query<{seq:number},[]>('SELECT coalesce(max(seq),0) AS seq FROM work_feed_content_journal').get()!.seq;
          const oldest=db.query<{seq:number},[]>('SELECT min(seq) AS seq FROM work_feed_content_journal').get()?.seq ?? 0;
          if (cursor>high || cursor<oldest-1) return null;
          const refs=db.query<{seq:number;key:string;revision:string|null;source_id:number|null;operation:string},[string,number,string]>(`
            SELECT seq,key,revision,source_id,operation FROM work_feed_content_journal WHERE kind=?1 AND reader='' AND seq>?2
            UNION ALL SELECT seq,key,revision,source_id,operation FROM work_feed_content_journal WHERE kind=?1 AND reader=?3 AND seq>?2
            ORDER BY seq LIMIT 100`).all(kind,cursor,principal.readerId);
          const packet:FeedStreamBatch={upserts:[],removed:[]};
          const removed=new Set<string>();
          const reader=new WorkFeedReader(db,principal);
          for (const ref of refs) {
            const {key}=ref;
            const record=reader.replay(kind,ref);
            if (record && matchesFeedFilters(db,record,filters)) {
              removed.delete(key);
              packet.upserts.push(record);
              rememberDisclosure(db,replica,key);
            } else if (db.query('SELECT 1 FROM work_feed_disclosures WHERE principal=? AND key=?').get(replica,key)) {
              packet.upserts=packet.upserts.filter(item=>item.key!==key);
              removed.add(key);
            }
          }
          packet.removed=[...removed];
          const more=refs.length===batchLimit;
          return {packet,more,position:more ? refs[refs.length-1].seq : high};
        }).immediate();
        if (!result) { reset(); return; }
        cursor=result.position;
        const watermark=encodePosition(replica,cursor);
        if (result.packet.upserts.length || result.packet.removed.length) {
          write(FEED_STREAM_EVENTS.batch,watermark,result.packet);
          if (blocked || closed) return;
        }
        if (result.more) { wake(); return; }
        const upstreamLive=this.service.isUpstreamLive?.() ?? true;
        if (announced!==upstreamLive) {
          announced=upstreamLive;
          write(FEED_STREAM_EVENTS.ready,watermark,{watermark,upstreamLive});
        }
      } catch (error) {
        // A changed account may now refuse to resolve a principal. Clear
        // previously visible data before letting the client reauthenticate.
        if ((error as {status?:number;statusCode?:number}).status===403 ||
            (error as {statusCode?:number}).statusCode===403) reset();
        else end();
      }
    };
    const wake=() => {
      if (!closed && !blocked && !queued) queued=setImmediate(pump);
    };
    if (!this.listeners.size) this.start();
    this.listeners.add(wake);
    this.closers.add(end);
    res.once('close',cleanup);
    res.set({'Content-Type':'text/event-stream','Cache-Control':'private, no-store','X-Accel-Buffering':'no'});
    res.flushHeaders();
    wake();
  }
}
