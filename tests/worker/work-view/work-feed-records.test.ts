import { describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { foldPortableSharedRows, publishSharedRecords, readSharedRecords } from '../../../src/services/work-view/shared-record-store.mjs';
import { isSharedProjectionValue as valid } from '../../../src/services/work-view/shared-projection.mjs';
import { createSharedBatch, createSharedEntry, sharedRecordKey,
  workFeedDefinitionId, workFeedEntryId, workFeedAssetId, workFeedSeenKey } from '../../../src/services/work-view/shared-records.mjs';
import type { FeedAsset, FeedEntry } from '../../../src/shared/work-feed.js';

const writer = 'device-A';
const id = workFeedEntryId(writer, 'observation-8', 'general');
const assetId = workFeedAssetId(writer, 'write-42', '2', 'v1');
const scopes = { projectIds: ['tools/client'], agentIds: ['agent-a', 'agent-b'], focusIds: ['launch'], personIds: [], instructionIds: [] };
const ref = { kind: 'prompt', device: writer, row: '42' } as const;
const entry: FeedEntry = { id, originDeviceId: writer, cause: 'observation-8', purpose: 'general', createdAt: 100, headline: 'Ready for review',
  body: 'Both agents finished their assigned changes.', request: ref, evidence: [ref], assetIds: [assetId], scopes };
const asset: FeedAsset = { id: assetId, originDeviceId: writer, sourceEventId: 'write-42', outputSlot: '2', version: 'v1',
  title: 'Review PDF', assetType: 'pdf', eventAt: 98, provenance: [ref], scopes, availability: 'origin-only', inspectionRefs: [] };
const definitionId = workFeedDefinitionId('person-a', 'unique-token');
const definition = { id: definitionId, ownerId: 'person-a', instruction: 'Find work that needs my attention.', scopes };
type Input = {kind: string; key: string; value: unknown; deleted?: boolean};
function rows(batchId: string, revision: string, inputs: Input[], source = writer) {
  const opts = { batchId, writer: source };
  return createSharedBatch(inputs.map(input => createSharedEntry({ ...input, ...opts, revision })), opts)
    .map((r, i) => ({ id: batchId + '-' + i, list_name: r.listName, fields: r.fields, origin_device_id: source }));
}
const entryInput = { kind: 'feed-entry', key: id, value: entry };
const assetInput = { kind: 'feed-asset', key: assetId, value: asset };

describe('portable Work Viewer records', () => {
  test('only a complete valid batch appears; replay, enrichment and origin withdrawal preserve the stable identity', () => {
    const original = rows('first', '1', [entryInput, assetInput]);
    const fold = (r: typeof original) => foldPortableSharedRows(r, valid);
    expect(fold(original.slice(1)).records.size).toBe(0);
    expect(fold([...original, ...original]).records.size).toBe(2);
    const changed = { ...entry, headline: 'Owner decision requested' };
    const enriched = rows('next', '2', [{ ...entryInput, value: changed }]);
    const read = (...r: typeof original) => fold([...original, ...r]).records.get(sharedRecordKey('feed-entry', id));
    expect(read(...enriched)?.value).toEqual(changed);
    const unsafe = rows('invalid', '3', [entryInput, { ...assetInput, value: { ...asset, sourcePath: '/server/private.pdf' } }]);
    expect(read(...enriched, ...unsafe)?.revision).toBe('2');
    const withdrawal = rows('removed', '3', [{ ...entryInput, value: null, deleted: true }]);
    expect(read(...withdrawal)?.deleted).toBe(true);
    expect(read(...rows('impersonation', '99', [{ ...entryInput, value: null, deleted: true }], 'other'))?.deleted).toBe(false);
  });

  test('origin provenance, key binding, scope, references and private data are checked before activation', () => {
    expect(valid('feed-entry', id, entry, false, writer)).toBe(true);
    expect(valid('feed-entry', id, entry, false, 'device-B')).toBe(false);
    for (const patch of [
      { cause: 'different' }, { authorId: 'You' }, { evidence: [] }, { assetIds: ['12'] },
      { request: { kind: 'prompt', id: 12 } }, { continuation: { kind: 'url', url: 'file:///private' } },
      { ownerAction: { text: 'Decide now', evidence: [{ ...ref, row: '001' }] } },
      { scopes: { ...scopes, agentIds: ['same', 'same'] } }, { scopes: { ...scopes, projectIds: ['/Users/a/private'] } },
      { body: 'Open /Users/owner/report.pdf' }, { body: 'Get https://host.io/abc?token=P' }, { body: 'a'.repeat(2401) },
    ]) expect(valid('feed-entry', id, { ...entry, ...patch }, false, writer)).toBe(false);
    expect(valid('feed-definition', definitionId, definition)).toBe(true);
    expect(valid('feed-definition', definitionId, { ...definition, ownerId: 'other' })).toBe(false);
    expect(valid('feed-definition', definitionId, null, true)).toBe(true);
    const refs = [
      { kind: 'progress', key: 'g_123456789abc', revision: '2', facet: 'milestone', index: 0 },
      { kind: 'progress', key: 'g_123456789abc', revision: '2', facet: 'outcome' },
      { kind: 'rule', key: 'pref_123456789abc', device: writer, row: '5', revision: '1' },
      { kind: 'asset', key: assetId },
    ];
    expect(valid('feed-entry', id, { ...entry, evidence: refs })).toBe(true);
    expect(valid('feed-entry', id, { ...entry, evidence: [{ ...refs[0], index: 100 }] })).toBe(false);
    expect(valid('feed-asset', assetId, { ...asset, version: 'changed' })).toBe(false);
    expect(valid('feed-asset', assetId, { ...asset, representation: { id: 'https://x.test', recipe: 'v1' } })).toBe(false);
    expect(valid('feed-asset', assetId, { ...asset, availability: 'failed' })).toBe(false);
    const failed = { ...asset, availability: 'failed', failureReason: 'Preview conversion failed.' };
    expect(valid('feed-asset', assetId, failed)).toBe(true);
    expect(valid('feed-asset', assetId, { ...failed, representation: { id: 'attachment1', recipe: 'v1' } })).toBe(false);
  });

  test('seen revisions merge by decimal max across devices and affect only the opened entry', () => {
    const key = workFeedSeenKey('reader-1', id);
    const update = (seenRevision: string) => ({ kind: 'feed-seen', key, value: { readerId: 'reader-1', entryId: id, seenRevision } });
    const large = '9007199254740994';
    const high = rows('a-open', large, [update(large)], 'device-A');
    const low = rows('b-open', '2', [update('2')], 'device-B');
    for (const input of [[...low, ...high], [...high, ...low]]) {
      const state = foldPortableSharedRows(input, valid);
      expect([...state.records.values()].map(r => r.value)).toEqual([update(large).value]);
      expect(state.diagnostics.conflicts).toHaveLength(0);
    }
    expect(() => rows('forged', '2000', [update('2')])).toThrow('invalid seen revision');
    expect(valid('feed-seen', key, { ...update('1').value, readerId: 'someone-else' })).toBe(false);
    expect(valid('feed-seen', key, null, true)).toBe(false);
    const db = new Database(':memory:');
    try {
      new SessionStore(db);
      const publish = (rev: string) => publishSharedRecords(db, {
        deviceId: writer, project: 'work', validateValue: valid, updates: [update(rev)],
      });
      expect(publish('2').changed).toBe(1);
      expect(publish(large).changed).toBe(1);
      expect(publish('4').changed).toBe(0);
      expect(publish(large).changed).toBe(0);
      expect(readSharedRecords(db, { deviceId: writer, validateValue: valid }).records.get(sharedRecordKey('feed-seen', key))?.revision).toBe(large);
    } finally { db.close(); }
  });
});
