// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { stableDocumentId } from '../../../src/services/sync/CanonicalContent.js';
import {
  TOP_OF_MIND_EVENTS_LIST, TOP_OF_MIND_ITEMS_LIST, TOP_OF_MIND_PROJECT,
  TOP_OF_MIND_METADATA_KEY, TOP_OF_MIND_OBSERVATION_TYPE,
  appendTopOfMindEvents, markTopOfMind, observationDocIdForLocalId, rankTopOfMind, readTopOfMind, readTopOfMindForRanking,
  recordTopOfMindOpens, topOfMindItemId, topOfMindScore, writeTopOfMindObservation,
  appendTopOfMindMiss, formatTopOfMindListing, rankTopOfMindHowNodes, topOfMindHowItemId, topOfMindKeyedItemId,
  TOP_OF_MIND_ITEM_OBSERVATION_EVENTS, readTopOfMindItems, readTopOfMindObservationRows, readTopOfMindRecord,
  type TopOfMindEvent, type TopOfMindItem, type TopOfMindMarkInput,
} from '../../../src/services/top-of-mind/top-of-mind.js';
import { isTopOfMindDate } from '../../../src/services/top-of-mind/dates.js';
import { readWorkStateRows, reduceWorkState } from '../../../src/services/work-view/work-state-reduce.mjs';
import { workStateItems } from '../../../src/services/work-view/work-state-labels.mjs';
import { isSessionStartWorkStateList } from '../../../src/services/context/sections/WorkStateRenderer.js';
import { parseWorkStateWriteArgs } from '../../../src/shared/work-state-batch.js';

const DAY = 86_400_000;
const NOW = 1_800_000_000_000;

const item = (overrides: Partial<TopOfMindItem> = {}): TopOfMindItem => ({
  itemId: 'tom_a', kind: 'rule', observation: `observation:${'a'.repeat(43)}`, text: 'Rule', skill: null, ruleId: null,
  status: 'on', setBy: 'owner', markedAtEpoch: NOW - DAY, firstMarkedAtEpoch: NOW - DAY, ...overrides,
});
const event = (kind: TopOfMindEvent['event'], atEpoch: number, itemId = 'tom_a'): TopOfMindEvent => ({
  eventId: `${kind}-${atEpoch}`, itemId, event: kind, atEpoch, readId: null, position: null,
  contentSessionId: null, sourceProject: null, platformSource: null, agentId: null,
});

describe('top of mind score (contract test vectors, now = 1,800,000,000,000)', () => {
  it('marked 1 day ago scores 1.0', () => {
    expect(topOfMindScore(item(), [], NOW)).toBeCloseTo(1, 12);
  });
  it('marked 4 days ago scores 0.5', () => {
    expect(topOfMindScore(item({ firstMarkedAtEpoch: NOW - 4 * DAY }), [], NOW)).toBeCloseTo(0.5, 12);
  });
  it('marked 4 days ago plus one open 1 day ago scores 1.5', () => {
    expect(topOfMindScore(item({ firstMarkedAtEpoch: NOW - 4 * DAY }), [event('open', NOW - DAY)], NOW)).toBeCloseTo(1.5, 12);
  });
  it('marked 1 day ago plus one correction 1 day ago scores 0 and stays in, last', () => {
    const marked = item();
    const other = item({ itemId: 'tom_b', firstMarkedAtEpoch: NOW - 9 * DAY });
    const events = [event('correction', NOW - DAY)];
    expect(topOfMindScore(marked, events, NOW)).toBe(0);
    // A correction lowers the order; only the off switch takes an item out.
    const ranked = rankTopOfMind([marked, other], events, NOW);
    expect(ranked.map(entry => entry.itemId)).toEqual(['tom_b', 'tom_a']);
    expect(ranked[1].score).toBe(0);
  });
  it('marked 30 minutes ago floors its age at 1/24 day: √24', () => {
    expect(topOfMindScore(item({ firstMarkedAtEpoch: NOW - 30 * 60_000 }), [], NOW)).toBeCloseTo(Math.sqrt(24), 12);
    expect(Math.sqrt(24)).toBeCloseTo(4.898979, 6);
  });
  it('counts repeats like opens, and shown not at all', () => {
    const base = item({ firstMarkedAtEpoch: NOW - 4 * DAY });
    expect(topOfMindScore(base, [event('repeat', NOW - DAY)], NOW)).toBeCloseTo(1.5, 12);
    expect(topOfMindScore(base, [event('shown', NOW - DAY)], NOW)).toBeCloseTo(0.5, 12);
    expect(topOfMindScore(base, [event('open', NOW - DAY, 'tom_other')], NOW)).toBeCloseTo(0.5, 12);
  });
});

describe('rankTopOfMind', () => {
  it('keeps every item that is on, highest first, ties by newest positive event then item id, never cut to a count', () => {
    const items = [
      item({ itemId: 'tom_old', firstMarkedAtEpoch: NOW - 4 * DAY }),
      item({ itemId: 'tom_new', firstMarkedAtEpoch: NOW - DAY }),
      item({ itemId: 'tom_off', status: 'off', firstMarkedAtEpoch: NOW - DAY / 48 }),
      item({ itemId: 'tom_b', firstMarkedAtEpoch: NOW - 9 * DAY }),
      item({ itemId: 'tom_c', firstMarkedAtEpoch: NOW - 9 * DAY }),
    ];
    expect(rankTopOfMind(items, [], NOW).map(ranked => ranked.itemId)).toEqual(['tom_new', 'tom_old', 'tom_b', 'tom_c']);
    const many = Array.from({ length: 30 }, (_, n) => item({ itemId: `tom_${String(n).padStart(2, '0')}` }));
    expect(rankTopOfMind(many, [], NOW)).toHaveLength(30);
  });
});

describe('top of mind rows', () => {
  let store: SessionStore;
  let observationIds: number[];

  beforeEach(() => {
    store = new SessionStore(':memory:', { syncOpsEnabled: false });
    const session = store.createSDKSession('content-1', 'proj', 'ask', undefined, 'claude');
    store.ensureMemorySessionIdRegistered(session, 'memory-1');
    observationIds = [1, 2, 3].map(n => store.storeObservation('memory-1', 'proj', {
      type: 'discovery', title: `Note ${n}`, subtitle: null, narrative: `Finding ${n}`,
      facts: [], concepts: [], files_read: [], files_modified: [],
    }, 1, 0, Date.parse('2026-12-01T00:00:00Z') + n).id);
    store.setLocalSyncDeviceId('device-a');
  });
  afterEach(() => store.close());

  it('names an item by sha256 of kind and observation, the same on every device', () => {
    const observation = `observation:${'b'.repeat(43)}`;
    const expected = `tom_${createHash('sha256').update(`tool\n${observation}`).digest('hex').slice(0, 20)}`;
    expect(topOfMindItemId('tool', observation)).toBe(expected);
    expect(expected).toMatch(/^tom_[0-9a-f]{20}$/);
  });

  it('converts a local id to the stable doc id: this device for a native note, its origin for a pulled one', () => {
    expect(observationDocIdForLocalId(store.db, observationIds[0], 'device-a'))
      .toBe(stableDocumentId('observation', 'device-a', String(observationIds[0])));
    store.db.prepare("UPDATE observations SET origin_device_id = 'device-b', origin_local_id = '77' WHERE id = ?").run(observationIds[1]);
    expect(observationDocIdForLocalId(store.db, observationIds[1], 'device-a'))
      .toBe(stableDocumentId('observation', 'device-b', '77'));
    expect(observationDocIdForLocalId(store.db, 999_999, 'device-a')).toBeNull();
    expect(observationDocIdForLocalId(store.db, observationIds[0], '')).toBeNull();
    expect(stableDocumentId('observation', 'device-a', '1')).toMatch(/^observation:[A-Za-z0-9_-]{43}$/);
  });

  it('writes one top_of_mind observation per mark, with its record under metadata.cmem_tom_v1 and no work_state row', () => {
    const result = markTopOfMind(store, { observation: observationIds[0], kind: 'tool', text: 'Make release videos\nwith the OpenRouter script', skill: 'make-a-video', setBy: 'owner' }, NOW);
    expect(result.ok).toBe(true);
    expect(store.db.prepare('SELECT COUNT(*) AS n FROM work_state_entries').get()).toEqual({ n: 0 });
    const rows = store.db.prepare('SELECT id, project, type, title, narrative, metadata, created_at_epoch, memory_session_id FROM observations WHERE project = ?')
      .all(TOP_OF_MIND_PROJECT) as Array<{ id: number; project: string; type: string; title: string; narrative: string; metadata: string; created_at_epoch: number; memory_session_id: string }>;
    expect(rows).toHaveLength(1);
    const observation = stableDocumentId('observation', 'device-a', String(observationIds[0]));
    const itemId = topOfMindItemId('tool', observation);
    expect(rows[0]).toMatchObject({ project: TOP_OF_MIND_PROJECT, type: TOP_OF_MIND_OBSERVATION_TYPE, narrative: 'Make release videos with the OpenRouter script', created_at_epoch: NOW });
    expect(rows[0].title).toStartWith('Top of mind: mark tool ');
    const record = JSON.parse(rows[0].metadata)[TOP_OF_MIND_METADATA_KEY];
    expect(record).toMatchObject({
      v: 1, event: 'mark', at_epoch: NOW, item_id: itemId, kind: 'tool', status: 'on', set_by: 'owner',
      text: 'Make release videos with the OpenRouter script', skill: 'make-a-video', target: observation, links: [], sources: [],
    });
    expect(record.event_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(result.ok && result.observationId).toBe(rows[0].id);
    const { items } = readTopOfMind(store.db, 'device-a');
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ itemId, kind: 'tool', observation, skill: 'make-a-video', markObservationId: rows[0].id });
  });

  it('keeps two identical repeats as two rows with different hashes, and counts both (I14)', () => {
    const text = 'Ship it means babysit and version-bump';
    markTopOfMind(store, { observation: observationIds[0], kind: 'rule', text }, NOW - 4 * DAY);
    markTopOfMind(store, { observation: observationIds[0], kind: 'rule', text }, NOW - DAY);
    markTopOfMind(store, { observation: observationIds[0], kind: 'rule', text }, NOW - DAY);
    const rows = store.db.prepare('SELECT content_hash, memory_session_id FROM observations WHERE project = ? ORDER BY id').all(TOP_OF_MIND_PROJECT) as Array<{ content_hash: string; memory_session_id: string }>;
    expect(rows).toHaveLength(3);
    expect(new Set(rows.map(row => row.content_hash)).size).toBe(3);
    expect(new Set(rows.map(row => row.memory_session_id)).size).toBe(1);
    // A pulled row is inserted ON CONFLICT(memory_session_id, content_hash) DO NOTHING: distinct hashes stay distinct rows.
    for (const row of rows) expect(row.content_hash).toStartWith('event-');
    const { items, events } = readTopOfMindForRanking(store.db, 'device-a');
    expect(events.map(e => e.event)).toEqual(['repeat', 'repeat']);
    // marked 4 days ago (0.5) plus two repeats 1 day ago (1 + 1).
    expect(rankTopOfMind(items, events, NOW)[0].score).toBeCloseTo(2.5, 12);
  });

  it('writes through the batch store with a source-event key, never the single-row wrapper', () => {
    const calls: Array<{ options: unknown; observations: Array<{ type: string; metadata?: string | null }> }> = [];
    const spy = {
      db: store.db,
      appendWorkStateEntry: store.appendWorkStateEntry.bind(store),
      getLocalSyncDeviceId: () => 'device-a',
      getOrCreateManualSession: (project: string) => store.getOrCreateManualSession(project),
      storeObservations: (...args: Parameters<SessionStore['storeObservations']>) => {
        calls.push({ options: args[8], observations: args[2] });
        return store.storeObservations(...args);
      },
      storeObservation: () => { throw new Error('the single-row wrapper must not be used'); },
    };
    const result = markTopOfMind(spy, { observation: observationIds[0], kind: 'rule', text: 'A rule' }, NOW);
    expect(result.ok).toBe(true);
    expect(calls).toHaveLength(1);
    const record = JSON.parse(calls[0].observations[0].metadata!)[TOP_OF_MIND_METADATA_KEY];
    expect(calls[0].options).toEqual({ skipTitleDedup: true, sourceEventKey: record.event_id });
    expect(calls[0].observations[0].type).toBe('top_of_mind');
  });

  it('folds a legacy work_state item and an observation repeat into one item, counting both', () => {
    const observation = `observation:${'d'.repeat(43)}`;
    const itemId = topOfMindItemId('rule', observation);
    store.appendWorkStateEntry({ project: TOP_OF_MIND_PROJECT, listName: TOP_OF_MIND_ITEMS_LIST, createdAtEpoch: NOW - 4 * DAY, fields: {
      task: `Top of mind: ${itemId}`, item_id: itemId, kind: 'rule', observation, text: 'Legacy rule', skill: null,
      rule_id: null, status: 'on', set_by: 'owner', marked_at_epoch: NOW - 4 * DAY,
    } });
    appendTopOfMindEvents(store, [{ itemId, event: 'open' }], NOW - DAY);
    const legacyOnly = readTopOfMindForRanking(store.db, 'device-a');
    // A legacy item with no new writes scores exactly as on 17.20.9: 0.5 + 1.
    expect(rankTopOfMind(legacyOnly.items, legacyOnly.events, NOW)[0].score).toBeCloseTo(1.5, 12);
    const again = markTopOfMind(store, { observation, kind: 'rule', text: 'Legacy rule' }, NOW - DAY);
    expect(again.ok && again.event).toBe('repeat');
    const { items, events } = readTopOfMindForRanking(store.db, 'device-a');
    expect(items).toHaveLength(1);
    expect(items[0].firstMarkedAtEpoch).toBe(NOW - 4 * DAY);
    expect(rankTopOfMind(items, events, NOW)[0].score).toBeCloseTo(2.5, 12);
  });

  it('lets a later observation turning an item off beat an older work_state row that has it on', () => {
    const observation = `observation:${'e'.repeat(43)}`;
    const itemId = topOfMindItemId('tool', observation);
    store.appendWorkStateEntry({ project: TOP_OF_MIND_PROJECT, listName: TOP_OF_MIND_ITEMS_LIST, createdAtEpoch: NOW - 2 * DAY, fields: {
      task: `Top of mind: ${itemId}`, item_id: itemId, kind: 'tool', observation, text: 'Old tool', skill: null,
      rule_id: null, status: 'on', set_by: 'owner', marked_at_epoch: NOW - 2 * DAY,
    } });
    markTopOfMind(store, { observation, kind: 'tool', text: 'Old tool', status: 'off' }, NOW - DAY);
    const { items } = readTopOfMind(store.db, 'device-a');
    expect(items).toHaveLength(1);
    expect(items[0].status).toBe('off');
    expect(rankTopOfMind(items, [], NOW)).toEqual([]);
  });

  it('keeps shown events in work_state', () => {
    appendTopOfMindEvents(store, [{ itemId: 'tom_x', event: 'shown' }], NOW);
    expect(store.db.prepare('SELECT list_name FROM work_state_entries').all()).toEqual([{ list_name: TOP_OF_MIND_EVENTS_LIST }]);
    expect(store.db.prepare('SELECT COUNT(*) AS n FROM observations WHERE project = ?').get(TOP_OF_MIND_PROJECT)).toEqual({ n: 0 });
  });

  it('writes through nothing but the manual session and the batch store, so no export hook runs', () => {
    const touched: string[] = [];
    const stub = {
      getOrCreateManualSession: (project: string) => { touched.push(`session:${project}`); return 'memory-x'; },
      storeObservations: () => { touched.push('store'); return { observationIds: [42] }; },
    };
    const id = writeTopOfMindObservation(stub, {
      v: 1, event: 'mark', event_id: 'event-1', at_epoch: NOW, item_id: 'tom_a', kind: 'rule', status: 'on', set_by: 'owner', text: 'A rule',
    }, { title: 'Top of mind: mark rule A rule', narrative: 'A rule' });
    expect(id).toBe(42);
    expect(touched).toEqual([`session:${TOP_OF_MIND_PROJECT}`, 'store']);
  });

  it('turns a second mark into a repeat, a correction when asked, and nothing when it is turned off', () => {
    const first = markTopOfMind(store, { observation: observationIds[0], kind: 'rule', text: 'Ship it means babysit and version-bump' }, NOW - 4 * DAY);
    expect(first.ok && first.created && first.event).toBe(null);
    const again = markTopOfMind(store, { observation: observationIds[0], kind: 'rule', text: 'Ship it means babysit and version-bump' }, NOW - DAY);
    expect(again.ok && again.event).toBe('repeat');
    const corrected = markTopOfMind(store, { observation: observationIds[0], kind: 'rule', text: 'Ship it means babysit and version-bump', event: 'correction' }, NOW - DAY);
    expect(corrected.ok && corrected.event).toBe('correction');
    const off = markTopOfMind(store, { observation: observationIds[0], kind: 'rule', text: 'Ship it means babysit and version-bump', status: 'off' }, NOW);
    expect(off.ok && off.event).toBe(null);

    const { items, events } = readTopOfMind(store.db, 'device-a');
    expect(items).toHaveLength(1);
    expect(items[0].status).toBe('off');
    expect(items[0].firstMarkedAtEpoch).toBe(NOW - 4 * DAY);
    expect(events.map(e => e.event)).toEqual(['repeat', 'correction']);
    // marked 4 days ago, a repeat and a correction 1 day ago: 0.5 + 1 − 1.
    expect(topOfMindScore(items[0], events, NOW)).toBeCloseTo(0.5, 12);
    expect(rankTopOfMind(items, events, NOW)).toEqual([]);
    appendTopOfMindEvents(store, [{ itemId: items[0].itemId, event: 'shown' }], NOW);
    const eventRow = store.db.prepare('SELECT fields FROM work_state_entries WHERE list_name = ? LIMIT 1').get(TOP_OF_MIND_EVENTS_LIST) as { fields: string };
    expect(Object.keys(JSON.parse(eventRow.fields)).sort()).toEqual([
      'agent_id', 'at_epoch', 'content_session_id', 'event', 'event_id', 'item_id', 'platform_source', 'position', 'read_id', 'source_project', 'task',
    ]);
  });

  it('folds the latest row per item, and rows pulled from another device converge on the same item', () => {
    const observation = `observation:${'c'.repeat(43)}`;
    markTopOfMind(store, { observation, kind: 'tool', text: 'Old words' }, NOW - 2 * DAY);
    const itemId = topOfMindItemId('tool', observation);
    store.db.prepare(`INSERT INTO work_state_entries (project, list_name, fields, created_at, created_at_epoch, origin_device_id, origin_local_id)
      VALUES (?, ?, ?, ?, ?, 'device-b', '5')`).run(TOP_OF_MIND_PROJECT, TOP_OF_MIND_ITEMS_LIST, JSON.stringify({
      task: `Top of mind: ${itemId}`, item_id: itemId, kind: 'tool', observation, text: 'New words', skill: null,
      rule_id: null, status: 'on', set_by: 'owner', marked_at_epoch: NOW - DAY,
    }), new Date(NOW - DAY).toISOString(), NOW - DAY);
    const { items } = readTopOfMind(store.db, 'device-a');
    expect(items).toHaveLength(1);
    expect(items[0].text).toBe('New words');
    expect(items[0].firstMarkedAtEpoch).toBe(NOW - 2 * DAY);
  });

  it('takes a local id the way search prints it, and refuses a prompt id', () => {
    const plain = markTopOfMind(store, { observation: String(observationIds[0]), kind: 'rule', text: 'x' }, NOW);
    const listed = markTopOfMind(store, { observation: `#${observationIds[0]}`, kind: 'rule', text: 'x' }, NOW);
    if (!plain.ok || !listed.ok) throw new Error('not marked');
    expect(listed.item.itemId).toBe(plain.item.itemId);
    expect(markTopOfMind(store, { observation: `#P${observationIds[0]}`, kind: 'rule', text: 'x' }, NOW).ok).toBe(false);
  });

  it('refuses a local id with no cross-device id, and a malformed observation', () => {
    store.setLocalSyncDeviceId('');
    const result = markTopOfMind(store, { observation: String(observationIds[0]), kind: 'rule', text: 'x' }, NOW);
    expect(result.ok).toBe(false);
    expect(markTopOfMind(store, { observation: 'observation:short', kind: 'rule', text: 'x' }, NOW).ok).toBe(false);
    expect(markTopOfMind(store, { observation: 999_999, kind: 'rule', text: 'x' }, NOW).ok).toBe(false);
    expect(store.db.prepare('SELECT COUNT(*) AS n FROM work_state_entries').get()).toEqual({ n: 0 });
    expect(store.db.prepare('SELECT COUNT(*) AS n FROM observations WHERE project = ?').get(TOP_OF_MIND_PROJECT)).toEqual({ n: 0 });
  });

  it('records an open only for an opened observation that is a marked item with status on', () => {
    markTopOfMind(store, { observation: observationIds[0], kind: 'rule', text: 'Marked and on' }, NOW);
    markTopOfMind(store, { observation: observationIds[1], kind: 'tool', text: 'Marked then off' }, NOW);
    markTopOfMind(store, { observation: observationIds[1], kind: 'tool', text: 'Marked then off', status: 'off' }, NOW);
    const written = recordTopOfMindOpens(store, [observationIds[2], observationIds[1], observationIds[0]], {
      readId: 'read-1', contentSessionId: 'session-1', sourceProject: 'proj', platformSource: 'claude', agentId: 'agent-1', atEpoch: NOW,
    });
    expect(written).toBe(1);
    const { events } = readTopOfMind(store.db, 'device-a');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      event: 'open', itemId: topOfMindItemId('rule', stableDocumentId('observation', 'device-a', String(observationIds[0]))),
      readId: 'read-1', position: 2, contentSessionId: 'session-1', sourceProject: 'proj', platformSource: 'claude', agentId: 'agent-1', atEpoch: NOW,
    });
  });

  it('ranks from the events that move a score, leaving shown rows on the timeline only', () => {
    const marked = markTopOfMind(store, { observation: observationIds[0], kind: 'rule', text: 'A rule' }, NOW - 4 * DAY);
    if (!marked.ok) throw new Error('mark failed');
    appendTopOfMindEvents(store, [
      { itemId: marked.item.itemId, event: 'shown' }, { itemId: marked.item.itemId, event: 'open' }, { itemId: marked.item.itemId, event: 'shown' },
    ], NOW - DAY);
    expect(readTopOfMind(store.db, 'device-a').events.map(e => e.event)).toEqual(['shown', 'open', 'shown']);
    const forRanking = readTopOfMindForRanking(store.db, 'device-a');
    expect(forRanking.events.map(e => e.event)).toEqual(['open']);
    expect(rankTopOfMind(forRanking.items, forRanking.events, NOW)[0].score).toBeCloseTo(1.5, 12);
  });

  it('keeps its rows out of to-do lists, My Work items, SessionStart and work_state_write', () => {
    markTopOfMind(store, { observation: observationIds[0], kind: 'rule', text: 'A rule' }, NOW);
    appendTopOfMindEvents(store, [{ itemId: 'tom_x', event: 'shown' }], NOW);
    store.appendWorkStateEntry({ project: 'proj', listName: 'release', fields: { task: 'Tag it', status: 'todo' } });
    const state = reduceWorkState(readWorkStateRows(store.db), { localDeviceId: 'device-a' });
    expect(state.lists.map((list: { name: string }) => list.name)).toEqual(['release']);
    expect(state.projects.map((project: { name: string }) => project.name)).toEqual(['proj']);
    expect(state.events.every((e: { listName: string }) => e.listName === 'release')).toBe(true);
    expect(workStateItems(state).map((entry: { name: string }) => entry.name)).toEqual(['Tag it']);
    expect(isSessionStartWorkStateList(TOP_OF_MIND_ITEMS_LIST)).toBe(false);
    expect(isSessionStartWorkStateList(TOP_OF_MIND_EVENTS_LIST)).toBe(false);
    expect(parseWorkStateWriteArgs({ list: TOP_OF_MIND_ITEMS_LIST, fields: { task: 'x' } }).kind).toBe('error');
    expect(parseWorkStateWriteArgs({ list: TOP_OF_MIND_EVENTS_LIST, fields: { task: 'x' } }).kind).toBe('error');
  });
});

describe('the how-to graph (kind how)', () => {
  let store: SessionStore;

  beforeEach(() => {
    store = new SessionStore(':memory:', { syncOpsEnabled: false });
    store.setLocalSyncDeviceId('device-a');
  });
  afterEach(() => store.close());

  const how = (node: string, parent: string | null, text: string, at = NOW) =>
    markTopOfMind(store, { kind: 'how', node, parent, text, setBy: 'owner' }, at);

  it('names a node by its key, and keeps the id, history and score when it is re-pointed', () => {
    const first = how('publish-a-blog-post', null, 'A choice comes first', NOW - 4 * DAY);
    expect(first.ok && first.item.itemId).toBe(topOfMindHowItemId('publish-a-blog-post'));
    expect(topOfMindHowItemId('publish-a-blog-post')).toBe(`tom_${createHash('sha256').update('how\npublish-a-blog-post').digest('hex').slice(0, 20)}`);
    const moved = markTopOfMind(store, { kind: 'how', node: 'publish-a-blog-post', text: 'A choice comes first', links: ['plan'], event: 'mark' }, NOW - DAY);
    expect(moved.ok && moved.item.itemId).toBe(topOfMindHowItemId('publish-a-blog-post'));
    const { items, events } = readTopOfMindForRanking(store.db, 'device-a');
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ links: ['plan'], firstMarkedAtEpoch: NOW - 4 * DAY, observation: null });
    expect(rankTopOfMindHowNodes(items, events, NOW)[0].score).toBeCloseTo(0.5, 12);
  });

  it('keeps every node and every rule in: 25 rules + 5 nodes rank as 25 + 5, a corrected rule last', () => {
    for (let n = 0; n < 25; n++) {
      markTopOfMind(store, { kind: 'rule', key: `rule/r${n}`, text: `Rule ${n}` }, NOW - (n + 1) * DAY);
    }
    for (let n = 0; n < 5; n++) how(`job-${n}`, null, `Job ${n}`, NOW - 300 * DAY);
    markTopOfMind(store, { kind: 'how', node: 'job-0', text: 'Job 0', event: 'correction' }, NOW - DAY);
    markTopOfMind(store, { kind: 'how', node: 'job-0', text: 'Job 0', event: 'correction' }, NOW - DAY);
    markTopOfMind(store, { kind: 'rule', key: 'rule/r0', text: 'Rule 0', event: 'correction' }, NOW - DAY / 2);
    markTopOfMind(store, { kind: 'rule', key: 'rule/r0', text: 'Rule 0', event: 'correction' }, NOW - DAY / 2);
    const { items, events } = readTopOfMindForRanking(store.db, 'device-a');
    const rules = rankTopOfMind(items, events, NOW);
    expect(rules).toHaveLength(25);
    // Corrected below zero: last in the order, still asked about.
    expect(rules.at(-1)).toMatchObject({ key: 'rule/r0' });
    expect(rules.at(-1)!.score).toBeLessThan(0);
    const nodes = rankTopOfMindHowNodes(items, events, NOW);
    expect(nodes).toHaveLength(5);
    // A node scored below zero is still in: only status off takes one out.
    expect(nodes.some(node => node.score <= 0)).toBe(true);
    how('job-1', null, 'Job 1');
    markTopOfMind(store, { kind: 'how', node: 'job-1', text: 'Job 1', status: 'off' }, NOW);
    const after = readTopOfMindForRanking(store.db, 'device-a');
    expect(rankTopOfMindHowNodes(after.items, after.events, NOW).map(node => node.node)).not.toContain('job-1');
  });

  it('refuses a cycle, a how without a node, a bad key and a rule with no target or key', () => {
    expect(how('a', null, 'A').ok).toBe(true);
    expect(how('a/b', 'a', 'B').ok).toBe(true);
    const cycle = markTopOfMind(store, { kind: 'how', node: 'a', parent: 'a/b', text: 'A' }, NOW);
    expect(cycle.ok).toBe(false);
    expect(markTopOfMind(store, { kind: 'how', node: 'self', parent: 'self', text: 'S' }, NOW).ok).toBe(false);
    expect(markTopOfMind(store, { kind: 'how', text: 'No node' }, NOW).ok).toBe(false);
    expect(markTopOfMind(store, { kind: 'how', node: 'Not A Key', text: 'x' }, NOW).ok).toBe(false);
    expect(markTopOfMind(store, { kind: 'rule', text: 'No target' }, NOW).ok).toBe(false);
  });

  it('is skipped by a 17.20.9 reader, which knows only rule and tool', () => {
    // The 17.20.9 kind check (top-of-mind.ts parseItem): `isOneOf(['rule', 'tool'], fields.kind)`.
    const kinds1720 = ['rule', 'tool'];
    how('plan', null, 'Plan');
    const record = JSON.parse((store.db.prepare('SELECT metadata FROM observations WHERE project = ?').get(TOP_OF_MIND_PROJECT) as { metadata: string }).metadata)[TOP_OF_MIND_METADATA_KEY];
    expect(record.kind).toBe('how');
    expect(kinds1720.includes(record.kind)).toBe(false);
    // 17.20.9 reads only work_state markers, and a how node is never written there.
    expect(store.db.prepare('SELECT COUNT(*) AS n FROM work_state_entries').get()).toEqual({ n: 0 });
  });

  it('lists the graph as a tree before the rules and tools', () => {
    how('publish-a-blog-post', null, 'A choice comes first, because there are two blogs:');
    markTopOfMind(store, { kind: 'how', node: 'publish-a-blog-post/newsletter', parent: 'publish-a-blog-post', title: 'newsletter', text: 'a separate site' }, NOW);
    markTopOfMind(store, { kind: 'how', node: 'build', text: 'build', links: ['plan'] }, NOW);
    markTopOfMind(store, { kind: 'rule', key: 'rule/x', text: 'A rule' }, NOW);
    const { items, events } = readTopOfMindForRanking(store.db, 'device-a');
    const listing = formatTopOfMindListing(rankTopOfMind(items, events, NOW), rankTopOfMindHowNodes(items, events, NOW));
    expect(listing).toBe([
      'How-to graph (open a node with get_observations and its top-of-mind: link):',
      '- build (top-of-mind:build)',
      '  → top-of-mind:plan',
      '- publish a blog post: A choice comes first, because there are two blogs: (top-of-mind:publish-a-blog-post)',
      '  - newsletter: a separate site (top-of-mind:publish-a-blog-post/newsletter)',
      '',
      'Top of mind, highest first:',
      '1. [rule] A rule',
      `   score ${rankTopOfMind(items, events, NOW)[0].score.toFixed(3)} · item ${topOfMindKeyedItemId('rule', 'rule/x')} · key rule/x`,
    ].join('\n'));
  });

  it('records an open when an agent opens a node through its link', () => {
    const node = how('plan', null, 'Plan');
    if (!node.ok || node.observationId === null) throw new Error('mark failed');
    expect(recordTopOfMindOpens(store, [node.observationId], { atEpoch: NOW })).toBe(1);
    expect(readTopOfMind(store.db, 'device-a').events.map(e => [e.event, e.itemId])).toEqual([['open', topOfMindHowItemId('plan')]]);
  });

  it('records a miss as its own observation, which moves no score', () => {
    const id = appendTopOfMindMiss(store, { job: 'set up a podcast feed', contentSessionId: 's-1', promptNumber: 4, sourceProject: 'proj', platformSource: 'claude' }, NOW);
    expect(id).toBeNumber();
    const { items, misses } = readTopOfMind(store.db, 'device-a');
    expect(items).toEqual([]);
    expect(misses).toEqual([expect.objectContaining({ job: 'set up a podcast feed', contentSessionId: 's-1', promptNumber: 4, sourceProject: 'proj', platformSource: 'claude', atEpoch: NOW })]);
    const row = store.db.prepare('SELECT prompt_number, type FROM observations WHERE id = ?').get(id!) as { prompt_number: number; type: string };
    expect(row).toEqual({ prompt_number: 4, type: 'top_of_mind' });
  });
});

describe('layer 3 records (a learned how node and a run record)', () => {
  let store: SessionStore;

  beforeEach(() => {
    store = new SessionStore(':memory:', { syncOpsEnabled: false });
    store.setLocalSyncDeviceId('device-a');
  });
  afterEach(() => store.close());

  const learn = (at = NOW) => markTopOfMind(store, {
    kind: 'how', node: 'learned-key-rotate-signing-abc123', parent: null, text: 'rotate the signing key', title: 'rotate the signing key',
    narrative: '1. Run the rotate script.', setBy: 'layer3', event: 'mark',
    layer3: { miss_event_ids: ['miss-1'], source_event_ids: [7], source_turns: [{ session_db_id: 1, prompt_number: 2 }], tool_use_id: 'top-of-mind-layer3:k1:miss-1' },
  }, at);
  const runRecord = (at = NOW) => writeTopOfMindObservation(store, {
    v: 1, event: 'layer3', event_id: `run-${at}`, at_epoch: at,
    layer3: { job: 'rotate the signing key', key: 'k1', outcome: 'nothing_found', tool_use_id: 'top-of-mind-layer3:k1:miss-1', miss_event_ids: ['miss-1'] },
  }, { title: 'Top of mind: layer 3 rotate the signing key', narrative: 'Layer 3 found nothing' });

  it('folds a learned node like any how node, set by layer 3, and keeps where it came from in its record', () => {
    const learned = learn();
    if (!learned.ok || learned.observationId === null) throw new Error('mark failed');
    const [item] = readTopOfMindItems(store.db, 'device-a');
    expect(item).toMatchObject({ kind: 'how', node: 'learned-key-rotate-signing-abc123', setBy: 'layer3', status: 'on', narrative: '1. Run the rotate script.' });
    const row = store.db.prepare('SELECT metadata FROM observations WHERE id = ?').get(learned.observationId) as { metadata: string };
    expect(readTopOfMindRecord(row.metadata)?.layer3).toEqual({
      miss_event_ids: ['miss-1'], source_event_ids: [7], source_turns: [{ session_db_id: 1, prompt_number: 2 }], tool_use_id: 'top-of-mind-layer3:k1:miss-1',
    });
  });

  it('keeps a run record on the timeline: no item, no miss, no score', () => {
    expect(runRecord()).toBeNumber();
    const { items, events, misses } = readTopOfMind(store.db, 'device-a');
    expect({ items, events, misses }).toEqual({ items: [], events: [], misses: [] });
  });

  it('lets the owner mark a learned node again: set by them now, steps kept, layer 3 record not carried', () => {
    learn(NOW - DAY);
    const owner = markTopOfMind(store, { kind: 'how', node: 'learned-key-rotate-signing-abc123', text: 'rotate the signing key', setBy: 'owner' }, NOW);
    expect(owner.ok && owner.event).toBe('repeat');
    const [item] = readTopOfMindItems(store.db, 'device-a');
    expect(item).toMatchObject({ setBy: 'owner', narrative: '1. Run the rotate script.' });
    if (!owner.ok || owner.observationId === null) throw new Error('mark failed');
    const row = store.db.prepare('SELECT metadata FROM observations WHERE id = ?').get(owner.observationId) as { metadata: string };
    expect(readTopOfMindRecord(row.metadata)?.layer3).toBeUndefined();
  });

  it('ignores a record whose event or writer this version does not know, as an older version ignores layer 3', () => {
    writeTopOfMindObservation(store, { v: 1, event: 'layer4' as never, event_id: 'e-future', at_epoch: NOW }, { title: 'future', narrative: 'future' });
    writeTopOfMindObservation(store, {
      v: 1, event: 'mark', event_id: 'e-future-writer', at_epoch: NOW, item_id: 'tom_future', kind: 'how', status: 'on',
      set_by: 'someone-new' as never, text: 'a job', node: 'a-job',
    }, { title: 'future', narrative: 'a job' });
    expect(readTopOfMind(store.db, 'device-a')).toEqual({ items: [], events: [], misses: [] });
  });

  it('leaves misses and run records out of the read the per-prompt ranking makes', () => {
    learn();
    runRecord();
    appendTopOfMindMiss(store, { job: 'rotate the signing key', contentSessionId: 's-1', promptNumber: 2 }, NOW);
    const all = readTopOfMindObservationRows(store.db);
    const forItems = readTopOfMindObservationRows(store.db, 0, TOP_OF_MIND_ITEM_OBSERVATION_EVENTS);
    expect(all).toHaveLength(3);
    expect(forItems.map(row => readTopOfMindRecord(row.metadata)?.event)).toEqual(['mark']);
    // A row whose metadata is not JSON is skipped, not an error.
    store.db.prepare("UPDATE observations SET metadata = 'not json' WHERE id = ?").run(all[2].id);
    expect(readTopOfMindObservationRows(store.db, 0, TOP_OF_MIND_ITEM_OBSERVATION_EVENTS)).toHaveLength(1);
    expect(readTopOfMindForRanking(store.db, 'device-a').items.map(item => item.node)).toEqual(['learned-key-rotate-signing-abc123']);
  });
});

describe('dates an item came up before it was marked', () => {
  // NOW is January 15, 2027.
  it('takes a day, a month or a year, and nothing else', () => {
    for (const date of ['2006-04-09', '2024-02-29', '2006-04', '2005']) expect(isTopOfMindDate(date)).toBe(true);
    for (const date of ['2005-6-7', '2005-02-30', '2005-13', '0050', '2006-04-09T10:00:00Z', 'April 2006', '', 2005, null]) expect(isTopOfMindDate(date)).toBe(false);
  });

  it('counts each like a repeat then: a day at its noon, a month and a year at their middle', () => {
    const marked = item({ firstMarkedAtEpoch: NOW - DAY });
    const at = (date: string) => 1 / (topOfMindScore({ ...marked, dates: [date] }, [], NOW) - 1) ** 2;
    const age = (from: number, to: number) => (NOW - (from + to) / 2) / DAY;
    expect(at('2026-12-01')).toBeCloseTo(age(Date.UTC(2026, 11, 1), Date.UTC(2026, 11, 2)), 6);
    expect(at('2026-11')).toBeCloseTo(age(Date.UTC(2026, 10, 1), Date.UTC(2026, 11, 1)), 6);
    expect(at('2005')).toBeCloseTo(age(Date.UTC(2005, 0, 1), Date.UTC(2006, 0, 1)), 4);
    // The month still running counts from the middle of what has passed.
    expect(at('2027-01')).toBeCloseTo(age(Date.UTC(2027, 0, 1), NOW), 6);
  });

  it('counts nothing for a date still to come', () => {
    expect(topOfMindScore(item({ dates: ['2027-03-01', '2027-02', '2031'] }), [], NOW)).toBeCloseTo(1, 12);
  });
});

describe('dates and pins on the timeline', () => {
  let store: SessionStore;
  beforeEach(() => {
    store = new SessionStore(':memory:', { syncOpsEnabled: false });
    store.setLocalSyncDeviceId('device-a');
  });
  afterEach(() => store.close());

  const mark = (input: Partial<TopOfMindMarkInput>, at = NOW) => {
    const result = markTopOfMind(store, { kind: 'how', node: 'food/plums', text: '', ...input }, at);
    if (!result.ok) throw new Error(result.error);
    return result;
  };
  const read = () => readTopOfMindForRanking(store.db, 'device-a');
  const order = (at = NOW) => { const { items, events } = read(); return rankTopOfMindHowNodes(items, events, at).map(one => one.node); };

  it('keeps a pinned item before the rest, whatever its score, until the pin comes off', () => {
    mark({ text: 'Plums.' }, NOW - 400 * DAY);
    mark({ node: 'food/toast', text: 'Toast.' }, NOW - DAY);
    expect(order()).toEqual(['food/toast', 'food/plums']);
    expect(mark({ pinned: true }).item).toMatchObject({ text: 'Plums.', pinned: true });
    expect(order()).toEqual(['food/plums', 'food/toast']);
    // Said again and corrected, by a caller that says nothing of the pin.
    mark({ text: 'Plums.' });
    mark({ text: 'Plums.', event: 'correction' });
    expect(order()[0]).toBe('food/plums');
    mark({ pinned: false });
    mark({ text: 'Plums.', event: 'correction' });
    expect(order()).toEqual(['food/toast', 'food/plums']);
  });

  it('a pin is not a repeat, said once or twice, and a repeat may carry one', () => {
    mark({ text: 'Plums.' });
    for (const pinned of [false, true, true, false]) expect(mark({ pinned }).event).toBeNull();
    expect(read().events).toEqual([]);
    expect(mark({ pinned: true, event: 'repeat' }).event).toBe('repeat');
    expect(read().events).toHaveLength(1);
  });

  it('lets go of an item that is off without turning it on', () => {
    mark({ text: 'Plums.', pinned: true });
    mark({ status: 'off' });
    expect(mark({ pinned: false }).item).toMatchObject({ status: 'off', pinned: false });
    expect(mark({ pinned: true }).item).toMatchObject({ status: 'on', pinned: true });
  });

  it('keeps the words of an item marked again without them, new title or not, and refuses a new rule with none', () => {
    mark({ title: 'plums', text: 'Plums, ripe.' });
    expect(mark({ title: 'plums and jam' }).item).toMatchObject({ title: 'plums and jam', text: 'Plums, ripe.' });
    const observation = `observation:${'b'.repeat(43)}`;
    mark({ kind: 'rule', node: null, observation, text: 'Use plain links.' });
    expect(mark({ kind: 'rule', node: null, observation, pinned: true }).item.text).toBe('Use plain links.');
    expect(markTopOfMind(store, { kind: 'rule', observation: `observation:${'c'.repeat(43)}`, text: '' }, NOW).ok).toBe(false);
    const { items, events } = read();
    expect(rankTopOfMind(items, events, NOW)[0]).toMatchObject({ kind: 'rule', pinned: true });
  });

  it('keeps pins and dates through a write from a version that does not know them', () => {
    mark({ text: 'Plums.', pinned: true, dates: ['2011-05-02', '2009', '2009'] });
    const row = store.db.prepare('SELECT metadata FROM observations ORDER BY id DESC LIMIT 1').get() as { metadata: string };
    const { pinned, dates, ...older } = readTopOfMindRecord(row.metadata)!;
    expect([pinned, dates]).toEqual([true, ['2009', '2011-05-02']]);
    writeTopOfMindObservation(store, { ...older, event: 'repeat', event_id: 'e-older', at_epoch: NOW + 1 }, { title: 'older', narrative: 'Plums.' });
    expect(read().items[0]).toMatchObject({ pinned: true, dates: ['2009', '2011-05-02'], markedAtEpoch: NOW + 1 });
  });

  it('refuses a date it cannot read and writes nothing', () => {
    expect(markTopOfMind(store, { kind: 'how', node: 'food/plums', text: 'Plums.', dates: ['May 2011'] }, NOW)).toMatchObject({ ok: false });
    expect(read().items).toEqual([]);
  });

  it('lists every level of the graph by use, pinned first, and says what is always kept up', () => {
    mark({ node: 'food', text: 'Food.' });
    for (const [node, daysAgo] of [['apples', 300], ['bread', 3], ['cherries', 30], ['dates', 3]] as const) mark({ node: `food/${node}`, parent: 'food', text: node }, NOW - daysAgo * DAY);
    mark({ node: 'food/cherries', pinned: true });
    const { items, events } = read();
    expect(formatTopOfMindListing([], rankTopOfMindHowNodes(items, events, NOW)).split('\n').slice(1)).toEqual([
      '- food: Food. (top-of-mind:food)',
      '  - cherries (top-of-mind:food/cherries) · always kept up',
      '  - bread (top-of-mind:food/bread)', // The same score as dates, so by key.
      '  - dates (top-of-mind:food/dates)',
      '  - apples (top-of-mind:food/apples)',
    ]);
  });
});
