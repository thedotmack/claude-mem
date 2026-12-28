import { expect, test } from 'bun:test';
import { canonicalJson, sha256Base64Url } from '../../../src/services/sync/CanonicalContent.js';
import { createSharedBatch, createSharedEntry, sharedEntryRef, SHARED_WORK_MAX_MANIFEST_BYTES } from '../../../src/services/work-view/shared-records.mjs';

const batch = { batchId: 'size-boundary', writer: 'one' };
const make = (key: string) => createSharedEntry({ ...batch, kind: 'group', key, revision: '1', value: 'record' });

test('exact-fit UTF-8 manifests stay intact and one more byte starts the next part', () => {
  const prefix = Array.from({ length: 49 }, (_, i) => make(i + ':目录😀"\n' + 'a'.repeat(790)));
  const bytesWithLast = Buffer.byteLength(canonicalJson([...prefix, make('z')].map(sharedEntryRef)));
  for (const extra of [0, 1]) {
    const entries = [...prefix, make('z' + 'b'.repeat(SHARED_WORK_MAX_MANIFEST_BYTES - bytesWithLast + extra))];
    const refs = entries.map(sharedEntryRef);
    expect(Buffer.byteLength(canonicalJson(refs))).toBe(SHARED_WORK_MAX_MANIFEST_BYTES + extra);
    const rows = createSharedBatch(entries, batch);
    const payloads = (extra ? [refs.slice(0, -1), refs.slice(-1)] : [refs]).map(canonicalJson);
    expect(rows.filter(row => row.fields.record === 'manifest').map(row => row.fields.payload)).toEqual(payloads);
    expect(rows.at(-1)!.fields.payload).toBe(canonicalJson(payloads.map(value => sha256Base64Url(value))));
  }
});
