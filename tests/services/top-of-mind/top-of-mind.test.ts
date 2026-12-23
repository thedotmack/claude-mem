// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { stableDocumentId } from '../../../src/services/sync/CanonicalContent.js';
import {
  TOP_OF_MIND_EVENTS_LIST, TOP_OF_MIND_ITEMS_LIST, TOP_OF_MIND_PROJECT,
  appendTopOfMindEvents, markTopOfMind, observationDocIdForLocalId, rankTopOfMind, readTopOfMind, readTopOfMindForRanking,
  recordTopOfMindOpens, topOfMindItemId, topOfMindScore,
  type TopOfMindEvent, type TopOfMindItem,
} from '../../../src/services/top-of-mind/top-of-mind.js';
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
  it('marked 1 day ago plus one correction 1 day ago scores 0 and drops out', () => {
    const marked = item();
    const events = [event('correction', NOW - DAY)];
    expect(topOfMindScore(marked, events, NOW)).toBe(0);
    expect(rankTopOfMind([marked], events, NOW)).toEqual([]);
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
  it('keeps items that are on and above zero, highest first, ties by newest positive event then item id, at most 20', () => {
    const items = [
      item({ itemId: 'tom_old', firstMarkedAtEpoch: NOW - 4 * DAY }),
      item({ itemId: 'tom_new', firstMarkedAtEpoch: NOW - DAY }),
      item({ itemId: 'tom_off', status: 'off', firstMarkedAtEpoch: NOW - DAY / 48 }),
      item({ itemId: 'tom_b', firstMarkedAtEpoch: NOW - 9 * DAY }),
      item({ itemId: 'tom_c', firstMarkedAtEpoch: NOW - 9 * DAY }),
    ];
    expect(rankTopOfMind(items, [], NOW).map(ranked => ranked.itemId)).toEqual(['tom_new', 'tom_old', 'tom_b', 'tom_c']);
    const many = Array.from({ length: 25 }, (_, n) => item({ itemId: `tom_${String(n).padStart(2, '0')}` }));
    expect(rankTopOfMind(many, [], NOW)).toHaveLength(20);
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

  it('writes an item row in the contract shape under the top-of-mind project', () => {
    const result = markTopOfMind(store, { observation: observationIds[0], kind: 'tool', text: 'Make release videos\nwith the OpenRouter script', skill: 'make-a-video', setBy: 'owner' }, NOW);
    expect(result.ok).toBe(true);
    const row = store.db.prepare('SELECT project, list_name, fields, created_at_epoch FROM work_state_entries').get() as { project: string; list_name: string; fields: string; created_at_epoch: number };
    const fields = JSON.parse(row.fields);
    const observation = stableDocumentId('observation', 'device-a', String(observationIds[0]));
    expect(row.project).toBe(TOP_OF_MIND_PROJECT);
    expect(row.list_name).toBe(TOP_OF_MIND_ITEMS_LIST);
    expect(fields).toEqual({
      task: `Top of mind: ${topOfMindItemId('tool', observation)}`, item_id: topOfMindItemId('tool', observation),
      kind: 'tool', observation, text: 'Make release videos with the OpenRouter script', skill: 'make-a-video',
      rule_id: null, status: 'on', set_by: 'owner', marked_at_epoch: NOW,
    });
    expect(row.fields.length).toBeLessThan(2000);
    for (const value of Object.values(fields)) expect(['string', 'number', 'boolean'].includes(typeof value) || value === null).toBe(true);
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

  it('refuses a local id with no cross-device id, and a malformed observation', () => {
    store.setLocalSyncDeviceId('');
    const result = markTopOfMind(store, { observation: String(observationIds[0]), kind: 'rule', text: 'x' }, NOW);
    expect(result.ok).toBe(false);
    expect(markTopOfMind(store, { observation: 'observation:short', kind: 'rule', text: 'x' }, NOW).ok).toBe(false);
    expect(markTopOfMind(store, { observation: 999_999, kind: 'rule', text: 'x' }, NOW).ok).toBe(false);
    expect(store.db.prepare('SELECT COUNT(*) AS n FROM work_state_entries').get()).toEqual({ n: 0 });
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
