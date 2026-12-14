import { hasNewerDelivery } from '../sqlite/feed-index-schema.js';
import type { Database } from 'bun:sqlite';
import type { FeedEntry } from '../../shared/work-feed.js';
import type { DeliveryInspection, CriterionFinding } from '../../shared/delivery-inspection.js';
import { canonicalJson } from '../sync/CanonicalContent.js';
import { validateLibraryRepresentation } from '../../shared/library-representation.js';
import { WorkFeedReader, type FeedPrincipal } from './feed-reader.js';
import { inspectionPrompt } from './inspection-prompt.js';
import { trustedLiveOwnerPrompt } from './live-feed-owner-prompt.js';
import { requestedFiles, requestTextHash, inspectionDigest, inspectCriteria } from './delivery-criteria.js';
import { inspectDeliveryFile } from './inspect-delivery-file.js';
import { inspectDeliveryPdf } from './inspect-delivery-pdf.js';
import { isFeedWording, isWorkFeedValue } from './work-feed-schema.js';
import { workFeedEntryId } from './shared-records.mjs';
import { publishSharedRecords } from './shared-record-store.mjs';
import { isSharedProjectionValue } from './shared-projection.mjs';
import { privateInspectionText } from './inspection-privacy.js';
import { createHash } from 'node:crypto';

function capture(db:Database,p:FeedPrincipal,id:number) {
  const row=db.query<{key:string;prompt_id:number;request_revision:string;request_hash:string;sync_rev:string;stored_hash:string|null;
    manifest:string|null;prompt_number:number},[number,string]>(`SELECT r.asset_id AS key,o.prompt_id,o.request_revision,o.request_hash,
    p.sync_rev,o.stored_hash,o.manifest,p.prompt_number FROM library_output_details o JOIN user_prompts p ON p.id=o.prompt_id
    JOIN library_source_refs r ON r.deliverable_id=o.deliverable_id WHERE o.deliverable_id=?
    AND o.request_revision=p.sync_rev AND (p.live_owner_id IS NULL OR p.live_owner_id=?)`).get(id,p.readerId);
  if (!row || !db.query("SELECT 1 FROM work_feed_heads WHERE kind='feed-asset' AND key=? AND writer=? AND deleted=0").get(row.key,p.deviceId)) return null;
  const ask=trustedLiveOwnerPrompt(db,row.prompt_id) ?? inspectionPrompt(db,row.prompt_id);
  if (!ask || privateInspectionText([ask.text]) || requestTextHash(ask.text)!==row.request_hash) return null;
  const reader=new WorkFeedReader(db,p);
  const asset=reader.get('feed-asset',row.key);
  if (asset?.kind!=='feed-asset' || asset.writer!==p.deviceId || !reader.canReadOriginal({deliverableId:id})) return null;
  const request={kind:'prompt' as const,device:p.deviceId,row:String(ask.id)};
  if (!asset.value.provenance.some(ref=>canonicalJson(ref)===canonicalJson(request))) return null;
  const files=requestedFiles(ask.text);
  const item=files.find(f=>f.name===asset.value.title) ?? (files.length===1 && !files[0].name ? files[0] : undefined);
  if (asset.value.captureSignal==='write' && !item?.name) return null;
  return {row,ask,reader,asset,request,files,item};
}

export type DeliverySemanticReview = (input:{sessionId:number;promptNumber:number;key:string;request:string;
  findings:CriterionFinding[];wholeFileText?:boolean;pages:Promise<string[]|undefined>;current:()=>boolean})=>Promise<CriterionFinding[]|undefined>;

export async function verifyLiveDelivery(db:Database,principal:()=>FeedPrincipal|null,id:number,body?:Buffer,
  semantic?:DeliverySemanticReview):Promise<boolean> {
  const p=principal();
  if (!p) return false;
  const start=capture(db,p,id);
  if (!start) return false;
  const {row,asset,files,item}=start;
  if (asset.value.inspection && asset.value.inspection.inspectedHash===(row.stored_hash ?? undefined)) return true;
  const hash=body && createHash('sha256').update(body).digest('hex');
  if (body && (!row.stored_hash || !row.manifest || hash!==row.stored_hash || !validateLibraryRepresentation(body,JSON.parse(row.manifest)))) return false;
  if (!body && row.stored_hash) return false;
  const pin=canonicalJson([p.readerId,p.deviceId,row.key,row.request_revision,row.request_hash,row.stored_hash]);
  const current=()=>{
    const latest=principal();
    const next=latest && capture(db,latest,id);
    return next && canonicalJson([latest!.readerId,latest!.deviceId,next.row.key,next.row.request_revision,next.row.request_hash,next.row.stored_hash])===pin ? next : null;
  };
  const recipe=asset.value.representation?.recipe;
  const pages=body && (recipe==='library-qpdf-v1' || (!item?.pdf && recipe==='library-office-pdf-v1')) ?
    inspectDeliveryPdf(body) : Promise.resolve(undefined);
  const format=item?.checks.find(c=>c.format)?.format;
  const content=body && recipe && format ? inspectDeliveryFile(body,recipe,asset.value,format) : Promise.resolve(undefined);
  const wholeFileText=recipe==='library-publication-v1' || recipe==='library-workbook-v1';
  const extracts=wholeFileText ? content.then(checked=>checked?.text ? [checked.text] : undefined) : pages;
  const semanticChecks=item?.checks.filter(c=>!c.format && !c.section && !c.literal && c.count===undefined) ?? [];
  const age=Date.now()-asset.value.eventAt;
  const reviewed=body && semantic && age>=0 && age<300_000 && semanticChecks.length ? semantic({sessionId:start.ask.sessionId,promptNumber:row.prompt_number,
    key:requestTextHash(pin),request:start.ask.text,findings:semanticChecks.map(c=>({criterion:c.label,result:'inconclusive',evidence:''})),
    pages:extracts,wholeFileText,current:()=>!!current()}) : undefined;
  const findings:CriterionFinding[]=item ? inspectCriteria(item,await pages,await content) : [{
    criterion:'Requested output',result:'unmet',evidence:'This version does not identify one of the requested files.'}];
  for (const verified of await reviewed ?? []) {
    const index=findings.findIndex(f=>f.criterion===verified.criterion && f.result==='inconclusive');
    if (index>=0) findings[index]=verified;
  }
  const fact:DeliveryInspection={request:start.request,requestRevision:row.request_revision,requestHash:row.request_hash,
    assetVersion:asset.value.version,...(hash && {inspectedHash:hash}),
    deliveredToLibrary:!!body && !!item?.library && ['attachment','declaration'].includes(asset.value.captureSignal ?? ''),findings};
  return db.transaction(()=>{
    const next=current();
    if (!next) return false;
    const value={...next.asset.value,inspection:fact};
    if (!isWorkFeedValue('feed-asset',row.key,value,false,p.deviceId)) return false;
    const facts=[{assetId:row.key,digest:inspectionDigest(fact)}];
    let complete=!!item && fact.deliveredToLibrary && findings.every(f=>f.result==='met') &&
      !hasNewerDelivery(db,canonicalJson(fact.request),value);
    // Every named output must have a fully checked current version from the same
    // owner turn. Two live events for the same slot are ordered by occurrence.
    for (const required of files) {
      if (!complete || (!required.name && required===item)) continue;
      const last=db.query<{key:string;at:number},[number,string]>(`SELECT r.asset_id AS key,r.event_at AS at FROM library_output_details o
        JOIN library_source_refs r ON r.deliverable_id=o.deliverable_id JOIN deliverables d ON d.id=o.deliverable_id
        WHERE o.prompt_id=? AND d.title=? ORDER BY r.event_at DESC LIMIT 2`)
        .all(row.prompt_id,required.name!);
      if (!last.length || last[0].at===last[1]?.at) { complete=false; break; }
      if (required===item) { complete=last[0].key===row.key; continue; }
      const sibling=next.reader.get('feed-asset',last[0].key);
      const other=sibling?.kind==='feed-asset' && sibling.value.inspection;
      if (!other || !other.deliveredToLibrary || other.requestRevision!==fact.requestRevision || other.requestHash!==fact.requestHash ||
          !other.findings.every(f=>f.result==='met') || canonicalJson(other.request)!==canonicalJson(fact.request)) { complete=false; break; }
      facts.push({assetId:last[0].key,digest:inspectionDigest(other)});
    }
    const cause='delivery.'+requestTextHash(canonicalJson([fact.request,fact.requestRevision,facts]));
    const key=workFeedEntryId(p.deviceId,cause,'general');
    if (db.query("SELECT 1 FROM work_feed_heads WHERE kind='feed-entry' AND key=?").get(key)) return true;
    const verified=findings.filter(f=>f.result==='met').length;
    const bodyText=(fact.deliveredToLibrary?'Delivered to the My Work Library. ':hash?'Viewing copy verified. Delivery to the requested destination is unconfirmed. ':'No accessible viewing copy was verified. ')+
      (complete?'All requested files and content requirements were verified.':`${verified} of ${findings.length} requirements verified for this file.`);
    const refs=facts.map(f=>({kind:'asset' as const,key:f.assetId}));
    const entry:FeedEntry={id:key,cause,originDeviceId:p.deviceId,purpose:'general',createdAt:value.eventAt,request:start.request,
      evidence:[start.request,...refs],assetIds:facts.map(f=>f.assetId),scopes:value.scopes,
      deliveryFacts:facts,...(item?.needsOwnerApproval && !!hash && {ownerAction:{approvalBy:p.readerId,
        text:'Do you approve this version? Open the file in Review Stack to decide.',evidence:[refs[0]]}}),headline:isFeedWording(value.title,200)?value.title:'Deliverable inspection',body:bodyText,continuation:refs[0]};
    if (!isWorkFeedValue('feed-entry',key,entry,false,p.deviceId)) return false;
    const updates=[
      {kind:'feed-asset',key:row.key,value},
      {kind:'feed-entry',key,value:entry,expectedHash:null},
    ];
    return !!publishSharedRecords(db,{deviceId:p.deviceId,project:'__my_work__',updates,validateValue:isSharedProjectionValue}).changed;
  }).immediate();
}
