import type { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SyncApply } from '../../../src/services/sync/SyncApply.js';

/** Deliver one observation of `memorySessionId` the way Cloud Sync does before any prompt of it arrives. */
export function applySyncedObservation(store: SessionStore, memorySessionId: string, project: string): void {
  const createdAtEpoch = 1751328000000;
  new SyncApply(store.db, { deviceId: 'this-device', chromaSync: null, now: () => createdAtEpoch } as any).applyOps([{
    seq: '1', kind: 'observation', origin_device: 'other-device', origin_id: '11', rev: '1', server_ts: createdAtEpoch,
    body: JSON.stringify({
      memory_session_id: memorySessionId, project, text: null, type: 'discovery', title: 'Synced earlier', subtitle: null,
      facts: '[]', narrative: 'n', concepts: '[]', files_read: '[]', files_modified: '[]', prompt_number: 9,
      discovery_tokens: 0, content_hash: 'synced', created_at: new Date(createdAtEpoch).toISOString(), created_at_epoch: createdAtEpoch,
    }),
  }] as any, { epoch: 'e' } as any);
}
