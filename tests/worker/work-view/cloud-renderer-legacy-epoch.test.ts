import { describe, expect, test } from 'bun:test';
import { renderCloudWorkView } from '../../../src/services/work-view/cloud-renderer.js';
import type { CloudWorkDocument } from '../../../src/services/work-view/cloud-renderer-core.mjs';

function promptDocument(now: number, id: number, session: string, text: string, epoch: number): CloudWorkDocument {
  return {
    id: String(id), numeric_id: 9000 + id, session_db_id: 500 + id, kind: 'prompt', entity_rev: '1',
    origin_device_id: 'laptop', origin_local_id: String(id), created_at_epoch: epoch,
    created_at: new Date(epoch).toISOString(), platform_source: 'claude', project: 'repo',
    merged_into_project: null, content_session_id: session, memory_session_id: 'memory-' + session,
    payload: { prompt_number: '1', prompt_text: text },
  };
}

describe('Cloud Work View mixed-unit sync epochs', () => {
  test('normalizes synced legacy seconds rows to their real instant', () => {
    const now = Date.UTC(2026, 5, 1, 12, 0, 0);
    const olderMs = now - 120_000;
    const newerLegacyMs = now - 60_000;
    const documents = [
      promptDocument(now, 1, 'older-ms', 'Older milliseconds prompt', olderMs),
      // A legacy client wrote seconds for the newer prompt.
      promptDocument(now, 2, 'newer-legacy', 'Newer legacy prompt', newerLegacyMs / 1000),
    ];

    const result = renderCloudWorkView({ now, revision: '1', documents });
    const newerKey = JSON.stringify(['conversation', 'claude', 'newer-legacy']);
    const olderKey = JSON.stringify(['conversation', 'claude', 'older-ms']);

    // Newest request first: the legacy seconds row is newer than the old ms row.
    expect(result.overview.model.requests.map(request => request.id)).toEqual([newerKey, olderKey]);
    expect(result.details.map(detail => detail.id)).toEqual([newerKey, olderKey]);

    const legacyRequest = result.overview.model.requests.find(request => request.id === newerKey)!;
    expect(legacyRequest.startedAtIso).toBe(new Date(newerLegacyMs).toISOString());
    expect(result.details.find(detail => detail.id === newerKey)!.detail.request.startedAtIso)
      .toBe(new Date(newerLegacyMs).toISOString());

    const legacyEvidence = result.evidence.find(item => item.id === 9002);
    expect(legacyEvidence?.value.created_at_epoch).toBe(newerLegacyMs);
  });
});
