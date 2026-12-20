import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';

describe('session catalog order across legacy seconds and milliseconds epochs', () => {
  let store: SessionStore;

  beforeEach(() => { store = new SessionStore(':memory:'); });
  afterEach(() => store.close());

  function session(contentId: string, project: string, startedAt: number): void {
    const id = store.createSDKSession(contentId, project, 'first prompt');
    store.ensureMemorySessionIdRegistered(id, `mem-${contentId}`);
    store.db.prepare('UPDATE sdk_sessions SET started_at_epoch = ? WHERE id = ?').run(startedAt, id);
  }

  it('lists a newer legacy seconds session ahead of an older millisecond session', () => {
    const olderMs = Date.UTC(2026, 6, 1, 12);
    const newerMs = Date.UTC(2026, 6, 2, 12);
    session('older-ms', 'proj', olderMs);
    session('newer-seconds', 'proj', newerMs / 1000);

    const rows = store.getSessionCatalog({ project: 'proj' }).sessions;
    expect(rows.map(row => row.content_session_id)).toEqual(['newer-seconds', 'older-ms']);
    expect(rows.some(row => 'session_row_id' in row)).toBe(false);
  });

  it('pages the catalog newest first without skipping the legacy seconds session', () => {
    const olderMs = Date.UTC(2026, 6, 1, 12);
    const middleMs = Date.UTC(2026, 6, 2, 12);
    const newerMs = Date.UTC(2026, 6, 3, 12);
    session('older-ms', 'proj', olderMs);
    session('middle-ms', 'proj', middleMs);
    session('newer-seconds', 'proj', newerMs / 1000);

    const first = store.getSessionCatalog({ project: 'proj', limit: 2 });
    expect(first.sessions.map(row => row.content_session_id)).toEqual(['newer-seconds', 'middle-ms']);
    expect(first.hasMore).toBe(true);
    const second = store.getSessionCatalog({ project: 'proj', limit: 2, offset: 2 });
    expect(second.sessions.map(row => row.content_session_id)).toEqual(['older-ms']);
    expect(second.hasMore).toBe(false);
  });
});
