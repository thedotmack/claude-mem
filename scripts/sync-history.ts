#!/usr/bin/env bun
/**
 * Explicit owner-operated full native-memory audit and recovery.
 * The manifest holds metadata only. All uploads use the installed worker's
 * durable guarded recovery queue. The CLI never uploads a canonical body.
 */
import { Database } from 'bun:sqlite';
import { chmodSync, closeSync, existsSync, lstatSync, mkdirSync, openSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { DB_PATH, USER_SETTINGS_PATH } from '../src/shared/paths.js';
import { CANONICAL_CLOUD_SYNC_HUB_URL, SettingsDefaultsManager } from '../src/shared/SettingsDefaultsManager.js';
import { getNativeContentOperation } from '../src/services/sync/CloudSync.js';
import { parseCanonicalOperation, type ContentKind } from '../src/services/sync/CanonicalContent.js';
import { isSharedWorkList } from '../src/services/work-view/shared-records.mjs';
import { HISTORY_CHECK_PAGE, classifyHistoryPage, type HistoryIdentity } from '../src/services/sync/HistoryVerification.js';
import type { RecoveryPreview, RecoveryJob, RecoveryScope } from '../src/services/sync/SyncRecovery.js';

const TABLES: Record<ContentKind,string> = {observation:'observations',summary:'session_summaries',prompt:'user_prompts',work_state:'work_state_entries'};
const USAGE = 'bun scripts/sync-history.ts audit --dir NEW_PRIVATE_DIR [--include-work-state]\n'
  +'bun scripts/sync-history.ts apply --dir AUDIT_DIR --confirm-upload\n'
  +'bun scripts/sync-history.ts status --dir AUDIT_DIR\n'
  +'Audit is read-only; apply explicitly authorizes recovery of reviewed historical records. Run a fresh audit to verify later changes.';

type LocalState = 'historical'|'live_queue'|'quarantine'|'private'|'invalid'|'held';
interface ManifestRow {
  kind:ContentKind; local_id:string; entity_id:string|null; project:string|null; occurred_ms:string|null;
  revision:string|null; payload_hash:string|null; operation_hash:string|null; local_state:LocalState;
  cloud_state:string; job_id:string|null; apply_state:string;
}
const delay=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
function safeDecimal(x:unknown): x is string {return typeof x==='string' && /^(0|[1-9][0-9]{0,19})$/.test(x);}
function getMeta(db:Database,key:string):string|null {
  return (db.prepare('SELECT value FROM meta WHERE key=?').get(key) as {value:string}|null)?.value??null;
}
function setMeta(db:Database,key:string,value:string) {
  db.prepare('INSERT INTO meta VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key,value);
}
function ensureManifest(dir:string,create:boolean,readOnly=false):Database {
  const file=join(dir,'history.sqlite');
  if (!existsSync(dir)) {
    if (!create) throw new Error('Audit directory does not exist');
    mkdirSync(dir,{mode:0o700});
  }
  const d=lstatSync(dir);
  if (!d.isDirectory() || (d.mode&0o077)!==0) throw new Error('Audit directory must be private (0700) and not a symlink');
  const fresh = !existsSync(file);
  if (fresh) {
    if (!create) throw new Error('Audit manifest does not exist');
    closeSync(openSync(file,'wx',0o600));
  }
  const f=lstatSync(file);
  if (!f.isFile() || (f.mode&0o077)!==0) throw new Error('Audit manifest must be a private regular file');
  const db=new Database(file,{readonly:readOnly});
  db.run('PRAGMA busy_timeout=5000');
  if (!fresh) {
    const marker=db.query('PRAGMA application_id').get() as {application_id:number};
    if (marker.application_id!==1129137485) {db.close();throw new Error('Not a CMEM history manifest; choose a new private directory');}
    return db;
  }
  db.transaction(()=>{
  db.run('PRAGMA application_id=1129137485');
  db.run('CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY,value TEXT NOT NULL)');
  db.run(`CREATE TABLE IF NOT EXISTS inventory(
    kind TEXT NOT NULL, local_id TEXT NOT NULL, entity_id TEXT, project TEXT, occurred_ms TEXT, revision TEXT,
    payload_hash TEXT, operation_hash TEXT, local_state TEXT NOT NULL, cloud_state TEXT NOT NULL,
    job_id TEXT, apply_state TEXT NOT NULL DEFAULT 'pending', PRIMARY KEY(kind,local_id))`);
  db.run('CREATE INDEX IF NOT EXISTS inventory_cloud ON inventory(cloud_state,local_state,apply_state,kind,project,local_id)');
  db.run('CREATE INDEX IF NOT EXISTS inventory_job ON inventory(job_id,apply_state)');
  })();
  chmodSync(file,0o600);
  return db;
}

function summary(db:Database) {
  return {
    snapshotComplete:getMeta(db,'snapshot_complete')==='true', auditComplete:getMeta(db,'audit_complete')==='true',
    snapshotAt:getMeta(db,'snapshot_at'), epoch:getMeta(db,'epoch'), firstCheckedHead:getMeta(db,'first_head'),
    lastCheckedHead:getMeta(db,'last_head'), replicaRows:JSON.parse(getMeta(db,'replicas')??'{}'),
    scope:JSON.parse(getMeta(db,'kinds')??'[]'),
    counts:db.prepare('SELECT kind,local_state,cloud_state,apply_state,count(*) AS count FROM inventory GROUP BY 1,2,3,4 ORDER BY 1,2,3,4').all(),
    // A finite local snapshot, not a claim about disconnected origins or later writes.
    verifiedNativeSnapshot:getMeta(db,'audit_complete')==='true'
      && !!db.prepare("SELECT 1 FROM inventory WHERE cloud_state='verified' LIMIT 1").get()
      && !(db.prepare("SELECT 1 FROM inventory WHERE cloud_state!='verified' AND local_state NOT IN ('private','held') LIMIT 1").get()),
  };
}

function identity(row:ManifestRow):HistoryIdentity {
  if (!row.entity_id || !row.revision || !row.payload_hash || !row.operation_hash || row.occurred_ms===null) throw new Error('Manifest lacks identity');
  return {id:row.entity_id,kind:row.kind,origin_local_id:row.local_id,created_at_epoch:row.occurred_ms,
    revision:row.revision,payloadHash:row.payload_hash,operationHash:row.operation_hash};
}

export function* nativeHistoryPages(source: Database, kind: ContentKind) {
  // Keep row IDs lossless on the wire, but page on the integer column. An
  // unqualified ORDER BY id resolves to the text alias and can skip or repeat rows.
  const page = source.prepare(`SELECT CAST(t.id AS TEXT) AS id, t.synced_at FROM ${TABLES[kind]} t
    WHERE t.origin_device_id IS NULL AND t.id > CAST(? AS INTEGER) ORDER BY t.id LIMIT 1000`);
  let cursor = '0';
  for (;;) {
    const rows = page.all(cursor) as { id: string; synced_at: number | null }[];
    if (!rows.length) return;
    cursor = rows[rows.length - 1].id;
    yield rows;
  }
}

function snapshot(db:Database,device:string,account:string,kinds:ContentKind[],sharedWork:boolean) {
  const source=new Database(DB_PATH,{readonly:true});
  source.run('PRAGMA busy_timeout=5000');
  const insert=db.prepare('INSERT INTO inventory(kind,local_id,entity_id,project,occurred_ms,revision,payload_hash,operation_hash,local_state,cloud_state) VALUES(?,?,?,?,?,?,?,?,?,?)');
  const replicas:Record<string,number>={};
  try {
    source.transaction(()=>{
      db.transaction(()=>{
        // A failed capture has no trusted cursor; rebuild only the private manifest.
        db.run('DELETE FROM inventory');
        setMeta(db,'snapshot_at',new Date().toISOString());
        for (const kind of kinds) {
          const table=TABLES[kind];
          replicas[kind]=(source.prepare(`SELECT count(*) n FROM ${table} WHERE origin_device_id IS NOT NULL`).get() as {n:number}).n;
          for (const rows of nativeHistoryPages(source, kind)) {
            for (const row of rows) {
              let state:LocalState=row.synced_at===null?'live_queue':row.synced_at>0?'historical':'quarantine';
              let cloudState='pending_check';
              let data:HistoryIdentity|null=null; let project:string|null=null;
              try {
                const native=getNativeContentOperation(source,kind,row.id,device,undefined,account);
                if (!native) state=kind==='prompt'?'private':'invalid';
                else {
                  const body=parseCanonicalOperation(native.operation);
                  if (kind==='work_state' && !sharedWork && isSharedWorkList(String(body.payload?.list_name??''))) state='held';
                  else {
                    const ms=body.payload?.created_at_epoch;
                    const p=body.payload?.project;
                    if (!safeDecimal(ms) || !Number.isSafeInteger(Number(ms)) || Number(ms)<0 || Number(ms)>=8.64e15
                        || typeof p!=='string' || !p.trim() || p.length>512) state='invalid';
                    else {
                      project=p;
                      data={id:body.id,kind,origin_local_id:row.id,created_at_epoch:ms,revision:native.revision,
                        payloadHash:body.payload_sha256,operationHash:native.operation.operation_sha256};
                    }
                  }
                }
              } catch { state='invalid'; }
              if (!data) cloudState='not_checked';
              insert.run(kind,row.id,data?.id??null,project,data?.created_at_epoch??null,data?.revision??null,
                data?.payloadHash??null,data?.operationHash??null,state,cloudState);
            }
          }
        }
        setMeta(db,'replicas',JSON.stringify(replicas));setMeta(db,'snapshot_complete','true');
      })();
    })();
  } finally {source.close();}
}

class RequestFailure extends Error {constructor(readonly status:number){super('History request failed (HTTP '+status+'); no ordinary upload fallback');}}
async function jsonRequest(url:string,body:unknown,headers:Record<string,string>={}) {
  for(let attempt=0;;attempt++){
    let response:Response;
    try {
      response=await fetch(url,{method:body===undefined?'GET':'POST',redirect:'error',headers:{
        ...(body===undefined?{}:{'Content-Type':'application/json'}),...headers},
        ...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(30_000)});
    } catch {
      if(attempt>=2)throw new Error('History transport failed; rerun to resume');
      await delay(1000*2**attempt);continue;
    }
    if(response.ok)return response.json();
    await response.body?.cancel();
    if(attempt>=2||!(response.status===429||response.status>=500))throw new RequestFailure(response.status);
    await delay(1000*2**attempt);
  }
}

async function main(argv:string[]) {
  const [command,...args]=argv;
  if(!command||command==='--help'){console.log(USAGE);return;}
  if(!['audit','apply','status'].includes(command))throw new Error(USAGE);
  const index=args.indexOf('--dir');
  if(index<0||!args[index+1])throw new Error(USAGE);
  const dir=resolve(args[index+1]);args.splice(index,2);
  const includeWork=args.includes('--include-work-state');if(includeWork)args.splice(args.indexOf('--include-work-state'),1);
  const confirm=args.includes('--confirm-upload');if(confirm)args.splice(args.indexOf('--confirm-upload'),1);
  if(args.length||includeWork&&command!=='audit'||confirm&&command!=='apply')throw new Error(USAGE);
  if(command==='apply'&&!confirm)throw new Error('Review the audit and explicitly authorize upload with --confirm-upload');
  const db=ensureManifest(dir,command==='audit',command==='status');
  try {
    if(command==='status'){console.log(JSON.stringify(summary(db),null,2));return;}
    const settings=SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH,true,{readOnly:true});
    const account=settings.CLAUDE_MEM_CLOUD_SYNC_USER_ID,device=settings.CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID,token=settings.CLAUDE_MEM_CLOUD_SYNC_TOKEN;
    if(!account||!device||!token||settings.CLAUDE_MEM_CLOUD_SYNC_HUB_URL.replace(/\/+$/,'')!==CANONICAL_CLOUD_SYNC_HUB_URL)throw new Error('A configured canonical cmem.ai sync device is required');
    const port=Number(settings.CLAUDE_MEM_WORKER_PORT);
    if(!Number.isInteger(port)||port<1||port>65535)throw new Error('Invalid worker port');
    const local=(path:string,body?:unknown)=>jsonRequest('http://127.0.0.1:'+port+'/api/sync/recovery'+path,body);
    const inventory=await local('/inventory') as {deviceId:string;epoch:string|null};
    if(inventory.deviceId!==device||!safeDecimal(inventory.epoch)||inventory.epoch==='0')throw new Error('Installed worker identity or epoch unavailable');
    const epoch=inventory.epoch;
    const headers={Authorization:'Bearer '+token,'X-User-Id':account,'X-Device-Id':device};
    const cloudCheck=async(rows:ManifestRow[])=>{
      const requested=rows.map(identity);
      const proof=classifyHistoryPage(requested,await jsonRequest(CANONICAL_CLOUD_SYNC_HUB_URL+'/v1/sync/history/check',
        {expected_epoch:epoch,items:requested.map(({id,kind,origin_local_id,created_at_epoch})=>({id,kind,origin_local_id,created_at_epoch}))},headers),epoch,device);
      db.transaction(()=>{
        if(!getMeta(db,'first_head'))setMeta(db,'first_head',proof.headSeq);
        setMeta(db,'last_head',proof.headSeq);
        const update=db.prepare('UPDATE inventory SET cloud_state=? WHERE entity_id=?');
        for(const [id,state] of proof.states)update.run(state,id);
      })();
      return proof.states;
    };
    const existingAccount=getMeta(db,'account');
    if(existingAccount&&(existingAccount!==account||getMeta(db,'device')!==device||getMeta(db,'epoch')!==epoch))throw new Error('Manifest belongs to a different account, device or cloud epoch; create a new audit');
    if(command==='audit'){
      if(!existingAccount) db.transaction(()=>{
        setMeta(db,'account',account);setMeta(db,'device',device);setMeta(db,'epoch',epoch);
        setMeta(db,'kinds',JSON.stringify(includeWork?Object.keys(TABLES):['observation','summary','prompt']));
      })();
      if(getMeta(db,'snapshot_complete')!=='true')snapshot(db,device,account,JSON.parse(getMeta(db,'kinds')!),settings.CLAUDE_MEM_WORK_VIEW_SHARED_STATE==='true');
      for(;;){
        const rows=db.prepare("SELECT * FROM inventory WHERE cloud_state='pending_check' ORDER BY kind,local_id LIMIT ?").all(HISTORY_CHECK_PAGE) as ManifestRow[];
        if(!rows.length)break;await cloudCheck(rows);
      }
      setMeta(db,'audit_complete','true');console.log(JSON.stringify(summary(db),null,2));return;
    }
    if(!existingAccount||getMeta(db,'audit_complete')!=='true')throw new Error('Complete and review an audit before apply');
    // Durable job membership is recorded before resume. Re-running the command
    // after a lost response reuses the same preview/job or skips a verified ID.
    for(;;){
      let rows:ManifestRow[];
      let job:RecoveryJob;
      const submitted=db.prepare("SELECT job_id FROM inventory WHERE apply_state='submitted' LIMIT 1").get() as {job_id:string}|null;
      if(submitted){
        if(!/^[0-9a-f-]{36}$/.test(submitted.job_id))throw new Error('Invalid stored job identifier');
        rows=db.prepare("SELECT * FROM inventory WHERE job_id=? AND apply_state='submitted'").all(submitted.job_id) as ManifestRow[];
        job=await local('/jobs/'+submitted.job_id) as RecoveryJob;
      }else{
        const first=db.prepare("SELECT * FROM inventory WHERE cloud_state='missing' AND local_state='historical' AND apply_state='pending' LIMIT 1").get() as ManifestRow|null;
        if(!first)break;
        rows=db.prepare("SELECT * FROM inventory WHERE cloud_state='missing' AND local_state='historical' AND apply_state='pending' AND kind=? AND project=? ORDER BY local_id LIMIT ?").all(first.kind,first.project,HISTORY_CHECK_PAGE) as ManifestRow[];
        const fresh=await cloudCheck(rows);rows=rows.filter(r=>fresh.get(r.entity_id!)==='missing');
        if(!rows.length)continue;
        const times=rows.map(r=>Number(r.occurred_ms));
        const scope:RecoveryScope={project:rows[0].project!,kinds:[rows[0].kind],
          from:new Date(Math.min(...times)).toISOString(),to:new Date(Math.max(...times)+1).toISOString(),
          maxItems:rows.length,missingOnlyIds:rows.map(r=>r.local_id)};
        const preview=await local('/preview',scope) as RecoveryPreview;
        const expected=new Map(rows.map(r=>[r.entity_id,r]));
        if(preview.epoch!==epoch||preview.deviceId!==device||preview.count!==rows.length
          ||preview.items.length!==rows.length||new Set(preview.items.map(i=>i.entityId)).size!==rows.length
          ||!preview.scope.missingOnlyIds||preview.items.some(i=>{const r=expected.get(i.entityId);return !r||r.revision!==i.revision||r.operation_hash!==i.operationSha256;}))throw new Error('Reviewed local history changed; create a fresh audit');
        job=await local('/jobs',{scope:preview.scope,previewToken:preview.previewToken}) as RecoveryJob;
        if(!/^[0-9a-f-]{36}$/.test(job.id)||job.epoch!==epoch||job.device_id!==device||!job.scope.missingOnlyIds)throw new Error('Unexpected recovery job proof');
        db.transaction(()=>{const update=db.prepare("UPDATE inventory SET job_id=?,apply_state='submitted' WHERE kind=? AND local_id=?");for(const r of rows)update.run(job.id,r.kind,r.local_id);})();
      }
      if(job.epoch!==epoch||job.device_id!==device||!job.scope.missingOnlyIds)throw new Error('Recovery proof changed; audit again');
      if(job.status==='paused')job=await local('/jobs/'+job.id+'/transition',{action:'resume',expectedEpoch:epoch}) as RecoveryJob;
      const deadline=Date.now()+180_000;
      while(job.status==='running'&&Date.now()<deadline){await delay(2000);job=await local('/jobs/'+job.id) as RecoveryJob;}
      if(job.status==='running')throw new Error('Guarded job still running; rerun apply to continue from the saved checkpoint');
      if(job.status==='paused')throw new Error('Guarded job paused; inspect the worker and create a fresh audit if the epoch changed');
      // "complete" only means terminal items. Re-read every exact cloud identity.
      const final=await cloudCheck(rows);
      db.transaction(()=>{const update=db.prepare('UPDATE inventory SET apply_state=? WHERE kind=? AND local_id=?');
        for(const r of rows)update.run(final.get(r.entity_id!)==='verified'?'verified':'unresolved',r.kind,r.local_id);})();
    }
    const result=summary(db);console.log(JSON.stringify(result,null,2));if(!result.verifiedNativeSnapshot)process.exitCode=2;
  }finally{db.close();}
}

if(import.meta.main)main(process.argv.slice(2)).catch(error=>{console.error(error instanceof Error?error.message:'History recovery failed');process.exitCode=1;});
