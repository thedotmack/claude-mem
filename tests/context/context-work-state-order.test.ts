import { describe, expect, it } from 'bun:test';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { getWorkStateEntries } from '../../src/services/sqlite/work-state.js';

describe('work-state read ordering', () => {
  it('orders native and synced writes using the current local device identity', () => {
    const store = new SessionStore(':memory:');
    try {
      store.appendWorkStateEntry({ project: 'app', listName: 'tasks', fields: { label: 'native' }, createdAtEpoch: 1_000 });
      const remoteId = store.appendWorkStateEntry({ project: 'app', listName: 'tasks', fields: { label: 'remote' }, createdAtEpoch: 1_000 });
      const statement = store.db.prepare('UPDATE work_state_entries SET origin_device_id = ?, origin_local_id = ? WHERE id = ?');
      try {
        statement.run('device-a', '7', remoteId);
      } finally {
        statement.finalize();
      }
      store.setLocalSyncDeviceId('device-z');
      expect(store.getWorkStateEntries(['app']).map(entry => entry.fields.label)).toEqual(['remote', 'native']);
    } finally {
      store.close();
    }
  });

  it('keeps write order for synced IDs beyond Number.MAX_SAFE_INTEGER', () => {
    const store = new SessionStore(':memory:');
    try {
      const later = store.appendWorkStateEntry({ project: 'app', listName: 'tasks', fields: { label: 'later' }, createdAtEpoch: 1_000 });
      const earlier = store.appendWorkStateEntry({ project: 'app', listName: 'tasks', fields: { label: 'earlier' }, createdAtEpoch: 1_000 });
      const statement = store.db.prepare('UPDATE work_state_entries SET origin_device_id = ?, origin_local_id = ? WHERE id = ?');
      try {
        statement.run('device-a', '9007199254740993', later);
        statement.run('device-a', '9007199254740992', earlier);
      } finally {
        statement.finalize();
      }
      expect(store.getWorkStateEntries(['app']).map(entry => entry.fields.label)).toEqual(['earlier', 'later']);
    } finally {
      store.close();
    }
  });

  it('sorts without a SQLite temp B-tree', () => {
    const store = new SessionStore(':memory:');
    const prepare = store.db.prepare;
    const queries: string[] = [];
    try {
      store.db.prepare = ((...args: Parameters<typeof prepare>) => {
        queries.push(args[0]);
        return prepare.apply(store.db, args);
      }) as typeof prepare;
      getWorkStateEntries(store.db, ['app']);
      expect(queries).toHaveLength(1);
      const plan = store.db.query(`EXPLAIN QUERY PLAN ${queries[0]}`).all('app') as Array<{ detail: string }>;
      expect(plan.map(row => row.detail)).not.toContain('USE TEMP B-TREE FOR ORDER BY');
    } finally {
      store.close();
    }
  });
});
