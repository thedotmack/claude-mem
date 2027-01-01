import { describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { focusAreaRowFields, MY_FOCUS_LIST, readFocus } from '../../src/services/work-view/my-focus.mjs';

const AT = Date.UTC(2026, 11, 9, 12);
const area = (focusAreaId: string, change: Record<string, unknown> = {}) => focusAreaRowFields({
  focusAreaId, name: focusAreaId, goal: null, status: 'kept', priorityRank: null, ownerRank: null,
  source: 'seed', mergedInto: null, evidence: null, decidedBy: 'system', ...change,
} as any);

describe('readFocus across legacy seconds and milliseconds', () => {
  it('replays a newer legacy-second row after an older millisecond row and reports its real instant', () => {
    const db = new Database(':memory:');
    db.exec('CREATE TABLE work_state_entries (id INTEGER PRIMARY KEY, project TEXT, list_name TEXT, fields TEXT, created_at_epoch INTEGER)');
    const insert = db.prepare('INSERT INTO work_state_entries (project, list_name, fields, created_at_epoch) VALUES (?, ?, ?, ?)');
    insert.run('home', MY_FOCUS_LIST, JSON.stringify(area('fa_cards', { name: 'Old name' })), AT);
    // A newer write synced from a device that still stores seconds.
    insert.run('home', MY_FOCUS_LIST, JSON.stringify(area('fa_cards', { name: 'New name' })), Math.floor((AT + 60_000) / 1000));
    const card = readFocus(db, { localDeviceId: '' }).focusAreas.find(item => item.focusAreaId === 'fa_cards');
    expect(card?.name).toBe('New name');
    expect(card?.savedAt).toBe(new Date(AT + 60_000).toISOString());
    db.close();
  });
});
