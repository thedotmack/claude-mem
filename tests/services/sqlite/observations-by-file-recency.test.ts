import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { getObservationsByFilePath } from '../../../src/services/sqlite/observations/get.js';

describe('file context recency', () => {
  let store: SessionStore;
  let serial = 0;
  const epoch = 1_700_000_000_000;

  beforeEach(() => { store = new SessionStore(':memory:'); serial = 0; });
  afterEach(() => store.close());

  it('compares imported seconds and milliseconds before limiting file history', () => {
    const path = 'src/services/sqlite/observations/get.ts';
    const project = 'claude-mem';
    // Three changes to this file, with the middle one imported in seconds.
    function importChange(commit: string, title: string, at: string, seconds = false) {
      const session = store.createSDKSession(commit, project, title);
      const memory = store.ensureMemorySessionIdRegistered(session, commit);
      return store.importObservation({
        memory_session_id: memory, project, type: 'bugfix', title, text: null, subtitle: null,
        facts: null, narrative: null, concepts: null, files_read: null, files_modified: JSON.stringify([path]),
        prompt_number: null, discovery_tokens: 0, created_at: at,
        created_at_epoch: seconds ? Date.parse(at) / 1000 : Date.parse(at),
      }).id;
    }

    const newest = importChange('e758ce0e', 'Order tied observations before limiting', '2026-11-15T18:19:20Z');
    const middle = importChange('88a3c213', 'Preserve literal backslashes in POSIX file history', '2026-11-11T18:46:27Z', true);
    importChange('2502fbef', 'Follow whole project merges in file history', '2026-11-10T19:51:18Z');

    const rows = getObservationsByFilePath(store.db, path, { projects: [project], limit: 2 });
    expect(rows.map(row => row.id)).toEqual([newest, middle]);
    expect(rows[1].created_at_epoch).toBe(Date.parse(rows[1].created_at) / 1000);
  });

  function seed(options: { at?: number; paths?: string[]; project?: string; platform?: string } = {}): number {
    const identity = `file-recency-${++serial}`;
    const project = options.project ?? 'repo';
    const session = store.createSDKSession(identity, project, 'prompt', undefined, options.platform ?? 'claude');
    store.ensureMemorySessionIdRegistered(session, identity);
    return store.storeObservations(identity, project, [{
      type: 'discovery', title: identity, subtitle: null, narrative: identity, facts: [], concepts: [],
      files_read: options.paths ?? ['src/main.ts'], files_modified: [],
    }], null, 0, 0, options.at ?? epoch).observationIds[0];
  }

  it('keeps the newest observations from a same-millisecond batch before applying the limit', () => {
    const ids = Array.from({ length: 6 }, () => seed());
    expect(getObservationsByFilePath(store.db, 'src/main.ts', { limit: 2 }).map(row => row.id))
      .toEqual(ids.slice(-2).reverse());
  });

  it('orders equal timestamps globally across path aliases without duplicating a row', () => {
    const first = seed({ paths: ['src/main.ts'] });
    const second = seed({ paths: ['/checkout/src/main.ts'] });
    const latest = seed({ paths: ['src/main.ts', '/checkout/src/main.ts'] });
    for (const paths of [['src/main.ts', '/checkout/src/main.ts'], ['/checkout/src/main.ts', 'src/main.ts']]) {
      expect(getObservationsByFilePath(store.db, paths).map(row => row.id)).toEqual([latest, second, first]);
      expect(getObservationsByFilePath(store.db, paths, { limit: 2 }).map(row => row.id)).toEqual([latest, second]);
    }
  });

  it('applies project and platform scope before selecting tied rows', () => {
    seed();
    const latest = seed();
    seed({ project: 'other' });
    seed({ platform: 'codex' });
    expect(getObservationsByFilePath(store.db, 'src/main.ts', {
      projects: ['repo'], platformSource: 'claude', limit: 1,
    }).map(row => row.id)).toEqual([latest]);
  });

  it('reads full observation bodies only for the selected file history', () => {
    seed({ at: epoch - 1 });
    const latest = seed({ paths: ['src/main.ts', '/checkout/src/main.ts'] });
    // A computed column makes reading the older body fail, without timing the query.
    store.db.exec(`
      CREATE TEMP VIEW observations AS
      SELECT *, CASE WHEN id <> ${latest} THEN json('unselected body') END AS body_probe
      FROM main.observations
    `);
    const paths = ['/checkout/src/main.ts', 'src/main.ts'];
    const rows = getObservationsByFilePath(store.db, paths, { limit: 1 });
    expect(rows.map(row => row.id)).toEqual([latest]);
  });

  it('keeps the timestamp as the primary ordering key', () => {
    const newer = seed({ at: epoch + 1 });
    seed({ at: epoch - 1 });
    expect(getObservationsByFilePath(store.db, 'src/main.ts', { limit: 1 }).map(row => row.id)).toEqual([newer]);
  });
});
