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

  it('reads the counts and titles of the requested page only', () => {
    for (let index = 0; index < 30; index++) session(`s${index}`, 'proj', Date.UTC(2026, 6, 1, 12, index));
    const prepare = store.db.prepare;
    const rowsRead: number[] = [];
    store.db.prepare = ((...args: Parameters<typeof prepare>) => {
      const statement = prepare.apply(store.db, args);
      if (!args[0].includes('item_count')) return statement;
      const all = statement.all.bind(statement);
      statement.all = ((...bindings: Parameters<typeof all>) => {
        const rows = all(...bindings);
        rowsRead.push(rows.length);
        return rows;
      }) as typeof statement.all;
      return statement;
    }) as typeof prepare;
    const page = store.getSessionCatalog({ project: 'proj', limit: 5, offset: 20 });
    store.db.prepare = prepare;
    expect(page.sessions.map(row => row.content_session_id)).toEqual(['s9', 's8', 's7', 's6', 's5']);
    // Five rows and the hasMore probe, not the twenty before them.
    expect(rowsRead).toEqual([6]);
  });

  it('orders getSdkSessionsBySessionIds across legacy seconds and milliseconds epochs', () => {
    const olderMs = Date.UTC(2026, 6, 1, 12);
    const sameInstantMs = Date.UTC(2026, 6, 2, 12);
    const newerMs = Date.UTC(2026, 6, 3, 12);
    session('older-ms', 'proj', olderMs);
    session('same-seconds', 'proj', sameInstantMs / 1000);
    session('same-ms', 'proj', sameInstantMs);
    session('newer-seconds', 'proj', newerMs / 1000);

    const rows = store.getSdkSessionsBySessionIds([
      'mem-older-ms',
      'mem-same-seconds',
      'mem-same-ms',
      'mem-newer-seconds',
    ]);
    expect(rows.map(row => row.content_session_id)).toEqual([
      'newer-seconds',
      'same-ms',
      'same-seconds',
      'older-ms',
    ]);
    // Raw started_at_epoch values are preserved for export/import fidelity.
    expect(rows.map(row => row.started_at_epoch)).toEqual([
      newerMs / 1000,
      sameInstantMs,
      sameInstantMs / 1000,
      olderMs,
    ]);
  });
});
