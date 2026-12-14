import { expect, it } from 'bun:test';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { buildContentOperation } from '../../../src/services/sync/CanonicalContent.js';
import { SyncApply } from '../../../src/services/sync/SyncApply.js';
import { decodeChanges } from '../../../src/services/sync/SyncClient.js';
import { libraryOutputIdentity } from '../../../src/shared/library-output-identity.js';
import type { LibraryOutputsPayload } from '../../../src/shared/library-outputs.js';
import { attachLibraryRepresentation, registerLibraryOutputs } from '../../../src/services/work-view/library-registration.js';
import { LiveFeedOrigin } from '../../../src/services/work-view/live-feed-origin.js';
import { authorRecordedFeedChange } from '../../../src/services/work-view/live-feed-author.js';
import { listFeedRecords } from '../../../src/services/work-view/feed-index.js';
import { WorkFeedReader } from '../../../src/services/work-view/feed-reader.js';
import { libraryReviewCards } from '../../../src/services/work-view/automatic-deliverable-reviews.js';
import { prepareReviewStackWrite, renderReviewStack } from '../../../src/services/work-view/review-stack.js';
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
  return { store, principal, feed, deck, asset, reviewOptions, records };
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
    const live = new LiveFeedOrigin(store.db, () => writer.principal, () => {});
    const submit = async (file: 'research' | 'revision', at: number, slot: string, turn: string) => {
      const bytes = readFixture(file);
      const policy = { principal: writer.principal, share: true, capture: true, media: true };
      const payload: LibraryOutputsPayload = {
        originDeviceId: 'render-host', platformSource: 'claude', contentSessionId: 'lake', requestNativeId: 'live-claude:' + turn,
        files: [{ name: 'storage.pdf', contentHash: digest(file), assetType: 'pdf', signal: 'attachment', declared: true,
          sourceEventId: 'attachment-' + at, outputSlot: slot, version: file, availability: 'origin-only', occurredAtEpoch: at,
          representation: { mimeType: 'application/pdf', extension: 'pdf', recipe: 'library-qpdf-v1', sha256: digest(bytes), bytes: bytes.length } }],
      };
      expect(registerLibraryOutputs(store, payload, policy).registered).toBe(1);
      const attached = attachLibraryRepresentation(store, payload, bytes, policy);
      expect(attached?.inserted).toBe(true);
      await live.completedLibraryOutput(attached!.id, bytes);
      return libraryOutputIdentity(payload, payload.files[0], writer.principal.deviceId).id;
    };

    const firstFile = await submit('research', 20, 'draft-directory', 'first');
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
    for (const host of [writer, replica]) {
      expect(host.feed().find(entry => entry.id === delivery.id)?.ownerAction?.approvalBy).toBe('reviewer');
    }

    const card = writer.deck().cards[0];
    expect(card.id).toBe(replica.deck().cards[0].id);
    const mutation = prepareReviewStackWrite(writer.records().values(), 'action',
      { action: 'approve', cardId: card.id, expectedReviewId: null }, randomUUID(), 23,
      { ...writer.reviewOptions(), reviewerId: writer.principal.readerId });
    publishSharedRecords(store.db, { deviceId: writer.principal.deviceId, project: '__my_work__',
      updates: mutation.updates, validateValue: isSharedProjectionValue });
    syncRecords(writer, replica);
    expect(replica.deck().reviews).toMatchObject([{ cardId: card.id, action: 'approve', reviewerId: 'reviewer' }]);
    for (const host of [writer, replica]) {
      expect(host.feed().find(entry => entry.id === delivery.id)?.ownerAction).toBeUndefined();
    }

    // Replacing the sole requested, named file from a different folder changes
    // the producer's path-based outputSlot. It is still a revision of this ask.
    const replacement = await submit('revision', 30, 'final-directory', 'first');
    syncRecords(writer, replica);
    for (const host of [writer, replica]) {
      expect(host.asset(replacement)?.inspection?.findings.at(-1)?.result).toBe('unmet');
      expect(host.feed().some(entry => entry.body.includes('All requested files'))).toBe(false);
      expect(host.deck().reviews).toMatchObject([{ cardId: card.id }]);
    }

    const second = store.saveNativeUserPrompt('lake', session, 'live-claude:second', revisedAsk, revisedAsk,
      { createdAtEpoch: 40, liveOwnerInput: true }).id;
    const next = await submit('revision', 50, 'final-directory', 'second');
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
      expect(host.feed().some(entry => entry.assetIds.includes(next))).toBe(false);
      expect(host.asset(firstFile)?.inspection?.requestHash).toBe(digest(originalAsk));
    }
  } finally {
    writer.store.close();
    replica.store.close();
  }
});
