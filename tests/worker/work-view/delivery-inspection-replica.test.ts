import { installFeedContentJournal } from '../../../src/services/sqlite/feed-content-journal.js';
import { expect, it, spyOn } from 'bun:test';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { createFeedIndexSchema } from '../../../src/services/sqlite/feed-index-schema.js';
import { buildContentOperation } from '../../../src/services/sync/CanonicalContent.js';
import { SyncApply } from '../../../src/services/sync/SyncApply.js';
import { decodeChanges } from '../../../src/services/sync/SyncClient.js';
import { libraryOutputIdentity } from '../../../src/shared/library-output-identity.js';
import { REQUEST_BINDING_REASONS } from '../../../src/shared/delivery-inspection.js';
import type { LibraryOutputsPayload } from '../../../src/shared/library-outputs.js';
import { attachLibraryRepresentation, registerLibraryOutputs } from '../../../src/services/work-view/library-registration.js';
import { LiveFeedOrigin } from '../../../src/services/work-view/live-feed-origin.js';
import { authorRecordedFeedChange } from '../../../src/services/work-view/live-feed-author.js';
import { forYouSignals } from '../../../src/services/work-view/live-feed-intent.js';
import { listFeedRecords } from '../../../src/services/work-view/feed-index.js';
import { WorkFeedReader } from '../../../src/services/work-view/feed-reader.js';
import { libraryReviewCards } from '../../../src/services/work-view/automatic-deliverable-reviews.js';
import { prepareReviewStackWrite, renderReviewStack } from '../../../src/services/work-view/review-stack.js';
import { workFeedEntryId } from '../../../src/services/work-view/shared-records.mjs';
import { publishSharedRecords, readSharedRecords } from '../../../src/services/work-view/shared-record-store.mjs';
import { isSharedProjectionValue } from '../../../src/services/work-view/shared-projection.mjs';

const digest = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
const originalAsk = 'Deliver "storage.pdf" in My Work.\nInclude the exact text "The median change was 17 cubic metres."\nAsk me to approve the report.';
const revisedAsk = originalAsk.replace('17 cubic', '12 cubic');
const readFixture = (file: 'research' | 'revision') =>
  readFileSync(new URL('../../fixtures/delivery-inspection/' + file + '.pdf', import.meta.url));

function openReplica(deviceId: string) {
  const store = new SessionStore(':memory:');
  store.setLocalSyncDeviceId(deviceId);
  const principal = { deviceId, readerId: 'reviewer' };
  const feed = () => listFeedRecords(store.db, new WorkFeedReader(store.db, principal).options('feed-entry')).items
    .flatMap(item => item.kind === 'feed-entry' ? [item.value] : []);
  const records = () => readSharedRecords(store.db, {
    deviceId, reviewStack: 'metadata', excludeFeed: true, validateValue: isSharedProjectionValue,
  }).records;
  const reviewOptions = () => ({ automaticCards: libraryReviewCards(store.db, principal) });
  const deck = () => renderReviewStack(records().values(), reviewOptions());
  const asset = (key: string) => {
    const record = new WorkFeedReader(store.db, principal).get('feed-asset', key);
    return record?.kind === 'feed-asset' ? record.value : undefined;
  };
  const rankedPage = (before?: string | null) => {
    const reader = new WorkFeedReader(store.db, principal);
    return listFeedRecords(store.db, { ...reader.options('feed-entry'), limit: 1, before,
      rankSignals: () => forYouSignals(store.db, principal, reader, 100) });
  };
  const live = new LiveFeedOrigin(store.db, () => principal, () => {});
  const submit = async (file: 'research' | 'revision', at: number, slot: string, turn: string,
    output?: { name:string; signal:'write'|'attachment'; agentId:string }) => {
    const bytes = readFixture(file);
    const policy = { principal: principal, share: true, capture: true, media: true };
    const payload: LibraryOutputsPayload = {
      originDeviceId: 'render-host', platformSource: 'claude', contentSessionId: 'lake', requestNativeId: 'live-claude:' + turn,
      ...(output && {agentId:output.agentId}),
      files: [{ name: output?.name ?? 'storage.pdf', contentHash: digest(file), assetType: 'pdf', signal: output?.signal ?? 'attachment', declared: output?.signal !== 'write',
        sourceEventId: 'attachment-' + at, outputSlot: slot, version: file, availability: 'origin-only', occurredAtEpoch: at,
        representation: { mimeType: 'application/pdf', extension: 'pdf', recipe: 'library-qpdf-v1', sha256: digest(bytes), bytes: bytes.length } }],
    };
    expect(registerLibraryOutputs(store, payload, policy).registered).toBe(1);
    const attached = attachLibraryRepresentation(store, payload, bytes, policy);
    expect(attached?.inserted).toBe(true);
    await live.completedLibraryOutput(attached!.id, bytes);
    return libraryOutputIdentity(payload, payload.files[0], principal.deviceId).id;
  };
  return { store, principal, feed, deck, asset, reviewOptions, records, rankedPage, submit };
}

type Replica = ReturnType<typeof openReplica>;

/** These are the portable records the receiving worker can actually use.
 * Deliberately leave source rows, Library bytes and local links out of sync. */
function syncRecords(from: Replica, to: Replica) {
  const apply = new SyncApply(to.store.db, { deviceId: to.principal.deviceId });
  const run = (op: ReturnType<typeof buildContentOperation>) => {
    const seq = String(Number(apply.getCursor()) + 1);
    expect(apply.applyOps(decodeChanges([{ ...op, seq }])).quarantined).toBe(0);
  };
  const prompts = from.store.db.query<{
    id: number; sync_rev: string; prompt_text: string; prompt_number: number; created_at_epoch: number; created_at: string;
  }, []>("SELECT * FROM user_prompts WHERE content_session_id='lake' AND origin_device_id IS NULL ORDER BY id").all();
  for (const row of prompts) run(buildContentOperation({
    kind: 'prompt', originDeviceId: from.principal.deviceId, originLocalId: String(row.id), entityRev: row.sync_rev,
    payload: { project: 'survey', platform_source: 'claude', content_session_id: 'lake', memory_session_id: null,
      prompt_text: row.prompt_text, prompt_number: String(row.prompt_number), created_at: row.created_at, created_at_epoch: String(row.created_at_epoch) },
  }));
  const entries = from.store.db.query<{
    id: number; sync_rev: string; project: string; list_name: string; fields: string; created_at_epoch: number; created_at: string;
  }, []>("SELECT * FROM work_state_entries WHERE origin_device_id IS NULL AND project='__my_work__' ORDER BY id").all();
  for (const row of entries) run(buildContentOperation({
    kind: 'work_state', originDeviceId: from.principal.deviceId, originLocalId: String(row.id), entityRev: row.sync_rev,
    payload: { project: row.project, list_name: row.list_name, fields: JSON.parse(row.fields),
      created_at: row.created_at, created_at_epoch: String(row.created_at_epoch) },
  }));
}

it('explains old registrations only from the request evidence held on that device', () => {
  const origin = openReplica('office'), replica = openReplica('laptop');
  try {
    const {store, principal} = origin;
    const session = store.createSDKSession('lake', 'survey', originalAsk);
    store.saveNativeUserPrompt('lake', session, 'live-claude:turn', originalAsk, originalAsk,
      {createdAtEpoch:10, liveOwnerInput:true, liveOwnerId:principal.readerId});
    for (const pinned of [true, false]) {
      const payload: LibraryOutputsPayload = {platformSource:'claude', contentSessionId:'lake', originDeviceId:'producer',
        ...(pinned && {requestNativeId:'live-claude:turn'}), files:[{name:'storage.pdf', assetType:'pdf',
          signal:'attachment', declared:true, sourceEventId:'capture', outputSlot:'out', version:pinned ? 'one' : 'two',
          availability:'origin-only', occurredAtEpoch:20}]};
      expect(registerLibraryOutputs(store,payload,{principal,share:true,media:true,capture:true}).registered).toBe(1);
      const key = libraryOutputIdentity(payload,payload.files[0],principal.deviceId).id;
      const {requestBindingReason, requestBinding, ...oldValue} = origin.asset(key)!;
      expect(requestBindingReason).toBe(pinned ? undefined : REQUEST_BINDING_REASONS.missing);
      expect(!!requestBinding).toBe(pinned);
      syncRecords(origin,replica);
      expect(replica.asset(key)?.requestBindingReason).toBe(requestBindingReason);
      expect(replica.asset(key)?.scopes.personIds).toEqual(pinned ? [principal.readerId] : []);
      // A pre-upgrade registration never attested the prompt's author.
      oldValue.scopes = {...oldValue.scopes,personIds:[]};
      publishSharedRecords(store.db,{deviceId:principal.deviceId, project:'__my_work__', validateValue:isSharedProjectionValue,
        updates:[{kind:'feed-asset',key,value:oldValue}]});
      syncRecords(origin,replica);
      expect(origin.asset(key)?.requestBindingReason).toBe(requestBindingReason);
      expect(replica.asset(key)?.requestBindingReason).toBe(REQUEST_BINDING_REASONS.unavailable);
      expect(replica.asset(key)?.inspection).toBeUndefined();
      if (pinned) {
        // Earlier verified-deliverable writers used session provenance without a producer ID.
        const {producerId, ...historic} = oldValue;
        expect(producerId).toBeDefined();
        publishSharedRecords(store.db,{deviceId:principal.deviceId, project:'__my_work__', validateValue:isSharedProjectionValue,
          updates:[{kind:'feed-asset',key,value:{...historic,provenance:[{kind:'session',
            conversation:JSON.stringify(['conversation','claude','lake'])},...historic.provenance]}}]});
        syncRecords(origin,replica);
        expect(replica.asset(key)?.requestBindingReason).toBe(REQUEST_BINDING_REASONS.unavailable);
      }
    }
    expect(replica.feed()).toEqual([]);
  } finally { origin.store.close(); replica.store.close(); }
});

it('rechecks person filters against the captured request on the origin and replica', () => {
  const origin = openReplica('office'), replica = openReplica('laptop');
  try {
    const {store, principal} = origin;
    const session = store.createSDKSession('lake','survey',originalAsk);
    const {id:prompt} = store.saveNativeUserPrompt('lake',session,'live-claude:turn',originalAsk,originalAsk,
      {createdAtEpoch:10, liveOwnerInput:true, liveOwnerId:principal.readerId});
    const receipt:LibraryOutputsPayload = {originDeviceId:'producer', platformSource:'claude', contentSessionId:'lake',
      requestNativeId:'live-claude:turn',files:[{name:'Notes',assetType:'text',signal:'write',declared:false,
        sourceEventId:'capture',outputSlot:'one',version:'1',availability:'origin-only',occurredAtEpoch:20}]};
    expect(registerLibraryOutputs(store,receipt,{principal,share:true,media:true,capture:true}).registered).toBe(1);
    const key = libraryOutputIdentity(receipt,receipt.files[0],principal.deviceId).id;
    const check = (readerId:string,visible:boolean) => {
      for (const host of [origin,replica]) {
        const reader = new WorkFeedReader(host.store.db,{...host.principal,readerId});
        expect(reader.get('feed-asset',key)?.value.scopes.personIds).toEqual(visible ? [principal.readerId] : []);
        const page = listFeedRecords(host.store.db,{...reader.options('feed-asset'),filters:{person:principal.readerId}});
        expect(page.items.map(record=>record.key)).toEqual(visible ? [key] : []);
      }
    };
    syncRecords(origin,replica);
    check(principal.readerId,true);
    check('different-reader',false);
    expect(registerLibraryOutputs(store,receipt,{principal:{...principal, readerId:'different-reader'},
      share:true, media:true, capture:true}).registered).toBe(1);
    syncRecords(origin,replica);
    check(principal.readerId,true);
    store.db.query("UPDATE user_prompts SET prompt_text=?,sync_rev='2' WHERE id=?").run(revisedAsk,prompt);
    syncRecords(origin,replica);
    check(principal.readerId,false);
    expect(replica.asset(key)?.requestBindingReason).toBe(REQUEST_BINDING_REASONS.changed);
  } finally { origin.store.close(); replica.store.close(); }
});

it.each([
  {signal:'attachment',name:'storage.pdf'}, {signal:'write',name:'notes.pdf'},
] as const)('rechecks inherited $signal delivery attribution on origin and replica reads', async output => {
  const origin = openReplica('office'), replica = openReplica('laptop');
  try {
    const {store, principal} = origin;
    const ask = 'Deliver "storage.pdf" in My Work.';
    const session = store.createSDKSession('lake','survey',ask);
    const {id:prompt} = store.saveNativeUserPrompt('lake',session,'live-claude:first',ask,ask,
      {createdAtEpoch:10, liveOwnerInput:true, liveOwnerId:principal.readerId});
    const key = await origin.submit('research',20,'draft','first',{...output,agentId:'report-agent'});
    const [delivery] = origin.feed();
    expect(delivery.assetIds).toEqual([key]);
    expect(!!delivery.deliveryFacts).toBe(output.signal === 'attachment');
    // Keep a real earlier revision for journal replay as well as the current head.
    publishSharedRecords(store.db,{deviceId:principal.deviceId,project:'__my_work__',validateValue:isSharedProjectionValue,
      updates:[{kind:'feed-entry',key:delivery.id,value:{...delivery,headline:'Updated file details'}}]});
    syncRecords(origin,replica);
    const check = (readerId:string|null, attributed:boolean) => {
      const people = attributed ? [principal.readerId] : [];
      for (const host of [origin,replica]) {
        const db = host.store.db;
        const reader = new WorkFeedReader(db,{...host.principal,readerId:readerId ?? 'local-'+host.principal.deviceId});
        const options = reader.options('feed-entry');
        expect(reader.get('feed-asset',key)?.value.scopes.personIds).toEqual(people);
        for (const filters of [{person:principal.readerId},{hasScope:'personIds'}] as const) {
          expect(listFeedRecords(db,{...options,filters}).items.map(item=>item.key)).toEqual(attributed ? [delivery.id] : []);
        }
        const direct = reader.get('feed-entry',delivery.id);
        expect(direct?.value).toMatchObject({headline:'Updated file details',scopes:{personIds:people,agentIds:['report-agent']}});
        const historical = db.query<{key:string;revision:string;source_id:number},[string]>(
          "SELECT key,revision,source_id FROM work_feed_candidates WHERE kind='feed-entry' AND key=? AND revision='1'").get(delivery.id)!;
        const replay = reader.replay('feed-entry',{...historical,operation:'upsert'});
        expect(replay?.value).toMatchObject({headline:delivery.headline,scopes:{personIds:people,agentIds:['report-agent']}});
        if (output.signal === 'write') expect(replay?.value).toHaveProperty('authorId','report-agent');
      }
    };
    check(principal.readerId,true);
    check('other-owner',false);
    check(null,false);
    if (output.signal === 'write') {
      // An older writer can replace the portable file with a version that
      // predates producer IDs and the bound submitter's attribution.
      const current = origin.asset(key)!;
      const {producerId,requestBinding,...legacy} = current;
      const publishAsset = (value:typeof current) => publishSharedRecords(store.db,{
        deviceId:principal.deviceId,project:'__my_work__',validateValue:isSharedProjectionValue,
        updates:[{kind:'feed-asset',key,value}],
      });
      publishAsset({...legacy,scopes:{...legacy.scopes,personIds:[]}});
      syncRecords(origin,replica);
      check(principal.readerId,false);
      publishAsset(current);
      syncRecords(origin,replica);
      check(principal.readerId,true);
    }
    store.db.query("UPDATE user_prompts SET sync_rev='2' WHERE id=?").run(prompt);
    syncRecords(origin,replica);
    if (output.signal === 'write') check(principal.readerId,false);
    else for (const host of [origin,replica]) expect(host.feed()).toEqual([]);

    // A separate actor's update can direct the reader to precisely the same file.
    const source = {kind:'asset' as const,key};
    expect(authorRecordedFeedChange(store.db,principal,{
      authorId:'editor',request:delivery.request,fresh:[delivery.request],evidence:[delivery.request,source],
      scopes:{...delivery.scopes,personIds:['editor']},continuation:source,createdAt:30,
      headline:'Editor reviewed the file',body:'Open the file to see the edits.',
    }).changed).toBe(1);
    syncRecords(origin,replica);
    for (const host of [origin,replica]) {
      const reader = new WorkFeedReader(host.store.db,{...host.principal,readerId:'other-owner'});
      const page = listFeedRecords(host.store.db,{...reader.options('feed-entry'),filters:{person:'editor'}});
      expect(page.items.map(item=>item.value)).toMatchObject([{authorId:'editor',scopes:{personIds:['editor']}}]);
    }
  } finally { origin.store.close(); replica.store.close(); }
});

it('keeps approval and findings attached to their actual request and output across replicas and paths', async () => {
  const writer = openReplica('office');
  const replica = openReplica('laptop');
  try {
    const store = writer.store;
    const unrelated = replica.store.createSDKSession('other', 'personal', 'other');
    replica.store.saveUserPrompt('other', 1, 'A different owner request.', unrelated);
    replica.store.appendWorkStateEntry({ project: 'personal', listName: 'tasks', fields: { task: 'Another task' } });
    const session = store.createSDKSession('lake', 'survey', 'Survey request');
    const first = store.saveNativeUserPrompt('lake', session, 'live-claude:first', originalAsk, originalAsk,
      { createdAtEpoch: 10, liveOwnerInput: true }).id;

    const firstFile = await writer.submit('research', 20, 'draft-directory', 'first');
    syncRecords(writer, replica);
    const remoteId = replica.store.db.query<{id: number}, [string]>(
      "SELECT id FROM user_prompts WHERE origin_device_id='office' AND origin_local_id=?").get(String(first))!.id;
    expect(remoteId).not.toBe(first);
    expect(replica.asset(firstFile)?.inspection).toEqual(writer.asset(firstFile)?.inspection);
    expect(replica.asset(firstFile)?.inspection?.inspectedHash).toBe(digest(readFixture('research')));
    expect(replica.feed()).toEqual(writer.feed());
    expect(replica.feed()[0].body).toContain('All requested files');
    expect(replica.deck().reviews).toEqual([]);
    expect(replica.store.db.query('SELECT count(*) AS n FROM library_representations').get()).toEqual({ n: 0 });

    const delivery = writer.feed()[0];
    expect(delivery.ownerAction?.approvalBy).toBe('reviewer');
    const update = authorRecordedFeedChange(store.db, writer.principal, {
      request: delivery.request, scopes: delivery.scopes, evidence: [{ kind: 'asset', key: firstFile }],
      createdAt: 21, headline: 'Calculations checked', body: 'The calculations have been checked.', resolvesAttention: true,
    });
    expect(update.changed).toBeGreaterThan(0);
    syncRecords(writer, replica);
    const newer = writer.feed().find(entry => entry.headline === 'Calculations checked')!;
    const checkOrder = (open: boolean) => {
      for (const host of [writer, replica]) {
        const first = host.rankedPage();
        expect(first.items.map(item => item.key)).toEqual([open ? delivery.id : newer.id]);
        expect(first.nextCursor).toBeString();
        const second = host.rankedPage(first.nextCursor);
        expect(second.items.map(item => item.key)).toEqual([open ? newer.id : delivery.id]);
        expect(second.nextCursor).toBeNull();
        const record = (open ? first : second).items[0];
        expect(record.kind === 'feed-entry' && record.value.ownerAction?.approvalBy).toBe(open ? 'reviewer' : undefined);
      }
    };
    checkOrder(true);
    const card = writer.deck().cards[0];
    expect(card.id).toBe(replica.deck().cards[0].id);
    const review = (input: Parameters<typeof prepareReviewStackWrite>[2], at: number, reviewerId = writer.principal.readerId) => {
      const id = randomUUID();
      const mutation = prepareReviewStackWrite(writer.records().values(), 'action', input, id, at,
        { ...writer.reviewOptions(), reviewerId });
      publishSharedRecords(store.db, { deviceId: writer.principal.deviceId, project: '__my_work__',
        updates: mutation.updates, validateValue: isSharedProjectionValue });
      syncRecords(writer, replica);
      return id;
    };
    const seen = review({ action: 'seen', cardId: card.id, expectedReviewId: null }, 22);
    checkOrder(true);
    const other = review({ action: 'approve', cardId: card.id, expectedReviewId: seen }, 23, 'other-reviewer');
    checkOrder(true);
    review({ action: 'undo', cardId: card.id, reviewId: other }, 24);
    for (const host of [writer,replica]) installFeedContentJournal(host.store.db);
    const approval = review({ action: 'approve', cardId: card.id, expectedReviewId: null }, 25);
    checkOrder(false);
    for (const host of [writer,replica]) {
      const ref=host.store.db.query<{key:string;revision:string;source_id:number;operation:string},[string]>(`
        SELECT key,revision,source_id,operation FROM work_feed_content_journal
        WHERE kind='feed-entry' AND key=? ORDER BY seq DESC LIMIT 1`).get(delivery.id)!;
      expect(ref.key).toBe(delivery.id);
      const replay=new WorkFeedReader(host.store.db,host.principal).replay('feed-entry',ref);
      expect(replay?.kind==='feed-entry' && replay.value.ownerAction).toBeUndefined();
    }
    review({ action: 'undo', cardId: card.id, reviewId: approval }, 26);
    checkOrder(true);
    review({ action: 'approve', cardId: card.id, expectedReviewId: null }, 27);
    checkOrder(false);

    const separateSession = store.createSDKSession('other-report', 'another-project', 'Prepare another report.');
    const separatePrompt = store.saveUserPrompt('other-report', 1, 'Prepare another report.', separateSession);
    const cause = 'different-request-same-approved-file';
    const key = workFeedEntryId(delivery.originDeviceId, cause, delivery.purpose);
    const misattributed = {
      ...delivery, id:key, cause, request:{kind:'prompt',device:writer.principal.deviceId,row:String(separatePrompt)},
      scopes:{...delivery.scopes,projectIds:['another-project']},
    };
    expect(publishSharedRecords(store.db, {deviceId:writer.principal.deviceId,project:'__my_work__',
      updates:[{kind:'feed-entry',key,value:misattributed}],validateValue:isSharedProjectionValue}).changed).toBe(1);
    syncRecords(writer, replica);
    for (const host of [writer, replica]) {
      expect(new WorkFeedReader(host.store.db,host.principal).get('feed-entry',key)).toBeNull();
    }

    // Replacing the sole requested, named file from a different folder changes
    // the producer's path-based outputSlot. It is still a revision of this ask.
    const replacement = await writer.submit('revision', 30, 'final-directory', 'first');
    syncRecords(writer, replica);
    for (const host of [writer, replica]) {
      expect(host.asset(replacement)?.inspection?.findings.at(-1)?.result).toBe('unmet');
      const ranked = host.rankedPage().items[0];
      expect(ranked.kind === 'feed-entry' && ranked.value).toMatchObject({assetIds:[replacement],ownerAction:{approvalBy:'reviewer'}});
      expect(host.feed().some(entry => entry.body.includes('All requested files'))).toBe(false);
      expect(host.deck().reviews).toMatchObject([{ cardId: card.id }]);
    }

    const second = store.saveNativeUserPrompt('lake', session, 'live-claude:second', revisedAsk, revisedAsk,
      { createdAtEpoch: 40, liveOwnerInput: true }).id;
    const next = await writer.submit('revision', 50, 'final-directory', 'second');
    syncRecords(writer, replica);
    for (const host of [writer, replica]) {
      const report = host.asset(next)?.inspection;
      expect(report?.request).toEqual({ kind: 'prompt', device: 'office', row: String(second) });
      expect(report?.requestHash).toBe(digest(revisedAsk));
      expect(report?.findings.at(-1)?.result).toBe('met');
      const entries = host.feed().filter(entry => entry.request.kind === 'prompt' && entry.request.row === String(second));
      expect(entries).toHaveLength(1);
      expect(entries[0].assetIds).toEqual([next]);
      expect(host.deck().reviews).toMatchObject([{ cardId: card.id }]);
    }

    store.db.query("UPDATE user_prompts SET prompt_text=?,sync_rev='2' WHERE id=?")
      .run('Use a different comparison period.', second);
    syncRecords(writer, replica);
    for (const host of [writer, replica]) {
      expect(host.asset(next)?.inspection).toBeUndefined();
      expect(host.asset(next)?.requestBindingReason).toBe(REQUEST_BINDING_REASONS.changed);
      expect(host.asset(firstFile)?.requestBindingReason).toBeUndefined();
      expect(host.feed().some(entry => entry.assetIds.includes(next))).toBe(false);
      expect(host.asset(firstFile)?.inspection?.requestHash).toBe(digest(originalAsk));
    }
  } finally {
    writer.store.close();
    replica.store.close();
  }
});

it('reads one ranked page without loading the history of approved entries or replaying reviews', async () => {
  const host = openReplica('office');
  const { store, principal } = host;
  try {
    const session = store.createSDKSession('lake', 'survey', 'Survey request');
    store.saveNativeUserPrompt('lake', session, 'live-claude:first', originalAsk, originalAsk,
      { createdAtEpoch: 10, liveOwnerInput: true });
    await host.submit('research', 20, 'draft', 'first');
    const [entry] = host.feed();
    const [card] = host.deck().cards;
    const publish = (updates: Parameters<typeof publishSharedRecords>[1]['updates']) =>
      publishSharedRecords(store.db, { deviceId: principal.deviceId, project: '__my_work__', updates, validateValue: isSharedProjectionValue });
    publish(prepareReviewStackWrite(host.records().values(), 'action', {action:'approve',cardId:card.id,expectedReviewId:null},
      randomUUID(), 21, {...host.reviewOptions(),reviewerId:principal.readerId}).updates);
    const update = (n:number, action = true) => {
      const cause = 'delivery-update-' + n;
      const key = workFeedEntryId(principal.deviceId,cause,entry.purpose);
      const value = {...entry,id:key,cause,createdAt:21+n};
      if (!action) delete value.ownerAction;
      return {kind:'feed-entry',key,value};
    };
    for (let start=0; start<400; start+=40) publish(Array.from({length:40},(_,i)=>update(start+i)));
    const latest=update(400,false);
    publish([latest]);

    // Upgrade a populated pre-approval index using only the already committed heads.
    store.db.exec(`DROP VIEW work_feed_attention; DROP TABLE work_feed_delivery_reviews;
      ALTER TABLE work_feed_requests DROP COLUMN approval_asset; ALTER TABLE work_feed_requests DROP COLUMN approval_by`);
    createFeedIndexSchema(store.db);
    expect(host.rankedPage().items.map(item=>item.key)).toEqual([latest.key]);
    const reader=new WorkFeedReader(store.db,principal);
    const options=reader.options('feed-entry');
    const authorize=spyOn(options,'authorize');
    const query=spyOn(store.db,'query');
    try {
      const page=listFeedRecords(store.db,{...options,limit:1,rankSignals:()=>forYouSignals(store.db,principal,reader,100)});
      expect(page.items.map(item=>item.key)).toEqual([latest.key]);
      expect(authorize).toHaveBeenCalledTimes(2); // returned head and its lookahead
      expect(query.mock.calls.filter(([sql])=>sql.includes('work_feed_review_cards'))).toHaveLength(0);
    } finally { query.mockRestore(); authorize.mockRestore(); }
  } finally { store.close(); }
});
