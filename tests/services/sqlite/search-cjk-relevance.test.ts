import { afterEach, beforeEach, expect, it } from 'bun:test';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';

let store: SessionStore;
let search: SessionSearch;
const old = 1_700_000_000_000;

beforeEach(() => {
  store = new SessionStore(':memory:');
  const session = store.createSDKSession('content', 'project', 'prompt');
  store.ensureMemorySessionIdRegistered(session, 'memory');
  search = new SessionSearch(store.db);
});
afterEach(() => store.close());

function observation(title: string, narrative: string, epoch: number): number {
  return store.storeObservation('memory', 'project', {
    type: 'discovery', title, subtitle: null, facts: [], narrative, concepts: [], files_read: [], files_modified: [],
  }, 1, 0, epoch).id;
}

it('puts a title match above a newer narrative match only in relevance order', () => {
  const title = observation('接続プールの設定', 'read before deploying', old);
  const narrative = observation('Read before deploying', '接続プールの設定', old + 10);
  expect(search.searchObservations('接続プール').map(row => row.id)).toEqual([title, narrative]);
  expect(search.searchObservations('接続プール', { orderBy: 'date_desc' }).map(row => row.id)).toEqual([narrative, title]);
});

it('scores mixed-script terms in the fields that contain them', () => {
  const title = observation('worker 接続プール', 'other', old);
  const split = observation('worker', '接続プール', old + 10);
  expect(search.searchObservations('worker 接続プール').map(row => row.id)).toEqual([title, split]);
});

it('uses request and learned weights when ranking summaries', () => {
  const summary = (request: string, learned: string, notes: string, epoch: number) =>
    store.storeSummary('memory', 'project', { request, investigated: '', learned, completed: '', next_steps: '', notes },
      1, 0, epoch).id;
  const request = summary('設定', '', '', old);
  const learned = summary('', '設定', '', old + 1);
  const notes = summary('', '', '設定', old + 2);
  expect(search.searchSessions('設定').map(row => row.id)).toEqual([request, learned, notes]);
});

it('ranks both plus-separated keywords and keeps percent literal', () => {
  const literal = observation('项目+配置', '数据%池', old);
  const separated = observation('项目 配置', '数据百分比池', old + 1);
  expect(search.searchObservations('项目+配置').map(row => row.id)).toEqual([separated, literal]);
  expect(search.searchObservations('数据%池').map(row => row.id)).toEqual([literal]);
});
