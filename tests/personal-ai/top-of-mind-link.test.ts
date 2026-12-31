// me.md in the real top of mind, on a database of its own.
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addLine, readMe, setImportant, shortDate, writeChoices } from '../../plugin/ui/personal-ai/core.mjs';
import { startFolder } from '../../src/services/personal-ai/folder.js';
import { PERSONAL_AI_MENU } from '../../src/services/personal-ai/service.js';
import { createTopOfMindLink } from '../../src/services/personal-ai/top-of-mind-link.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { markTopOfMind, rankTopOfMindHowNodes, readTopOfMindForRanking, topOfMindHowItemId } from '../../src/services/top-of-mind/top-of-mind.js';

const ME = `# Me

## Food

- **Plum jam:** still true. <!-- id: plum-jam -->
  - May 2, 2011: made nine jars.
- **Toast:** burnt is fine. <!-- id: toast -->

## Money

- **Coupons:** never uses them. <!-- id: coupons -->
`;

let dir: string, store: SessionStore, written: number;
const link = () => createTopOfMindLink({ store: () => store, written: () => { written++; }, menu: () => PERSONAL_AI_MENU });
const on = () => readTopOfMindForRanking(store.db, store.getLocalSyncDeviceId()).items.filter(item => item.status === 'on');
const item = (id: string) => on().find(one => one.itemId === topOfMindHowItemId(`me/${id}`));
const events = (id: string) => readTopOfMindForRanking(store.db, store.getLocalSyncDeviceId()).events.filter(event => event.itemId === topOfMindHowItemId(`me/${id}`)).map(event => event.event);

beforeEach(() => {
  dir = join(mkdtempSync(join(tmpdir(), 'pai-link-')), 'mine');
  startFolder(dir);
  writeFileSync(join(dir, 'me.md'), ME);
  store = new SessionStore(':memory:');
  written = 0;
});
afterEach(() => { store.close(); rmSync(join(dir, '..'), { recursive: true, force: true }); });

describe('me.md in top of mind', () => {
  it('is out until the owner asks', () => {
    link().refresh(dir);
    link().opened('toast');
    link().said('toast');
    expect(link().isOn()).toBe(false);
    expect(on()).toHaveLength(0);
    expect(written).toBe(0);
  });

  it('goes in, and writes nothing when nothing changed', () => {
    expect(link().sync(dir)).toMatchObject({ entries: 3, leftOut: [] });
    expect(item('plum-jam')?.text).toBe('still true.');
    expect(link().isOn()).toBe(true);
    expect(link().sync(dir)).toMatchObject({ entries: 3, changed: 0 });
    expect(written).toBe(1);
  });

  it('puts what is used most first in me.md, and keeps every line', () => {
    link().sync(dir);
    for (let i = 0; i < 4; i++) link().said('toast');
    link().opened('toast');
    expect(events('toast')).toContain('repeat');
    expect(events('toast')).toContain('open');
    expect(item('toast')?.text).toBe('burnt is fine.');
    link().sync(dir);
    const now = readFileSync(join(dir, 'me.md'), 'utf8'), food = now.slice(now.indexOf('## Food'));
    expect(food.indexOf('**Toast:**')).toBeLessThan(food.indexOf('**Plum jam:**'));
    for (const line of ME.split('\n').filter(Boolean)) expect(now).toContain(line);
  });

  it('follows a change, and takes out what is gone or locked', () => {
    link().sync(dir);
    writeFileSync(join(dir, 'me.md'), ME.replace('burnt is fine.', 'only rye now.').replace(/- \*\*Plum jam[^]*?jars\.\n/, ''));
    writeFileSync(join(dir, 'choices.md'), writeChoices('', PERSONAL_AI_MENU, { parts: { Money: 'never' } }));
    link().refresh(dir);
    expect(item('toast')?.text).toBe('only rye now.');
    expect(item('plum-jam')).toBeUndefined();
    expect(item('coupons')).toBeUndefined();
  });

  it('starts in the order the dates give, before anything has been used', () => {
    writeFileSync(join(dir, 'me.md'), ME.replace('- **Plum jam:**', '- **Rye bread:** yes. <!-- id: rye-bread -->\n  - May 1990: once.\n- **Plum jam:**'));
    link().sync(dir);
    const names = readMe(readFileSync(join(dir, 'me.md'), 'utf8')).sections[0].entries.map(entry => entry.id);
    expect(names).toEqual(['plum-jam', 'rye-bread', 'toast']);
  });

  it('keeps an entry marked important up in top of mind itself, and lets go when the mark comes off', () => {
    const path = join(dir, 'me.md'), first = () => { const { items, events } = readTopOfMindForRanking(store.db, store.getLocalSyncDeviceId()); return rankTopOfMindHowNodes(items, events, Date.now())[0].node; };
    link().sync(dir);
    writeFileSync(path, setImportant(readFileSync(path, 'utf8'), 'toast', true));
    link().refresh(dir);
    for (let i = 0; i < 4; i++) link().said('plum-jam');
    expect(first()).toBe('me/toast');
    writeFileSync(path, setImportant(readFileSync(path, 'utf8'), 'toast', false));
    link().refresh(dir);
    expect(item('toast')?.pinned).toBe(false);
    expect(first()).toBe('me/plum-jam');
  });

  it('leaves a pin set in top of mind itself, and me.md follows it', () => {
    link().sync(dir);
    markTopOfMind(store, { kind: 'how', node: 'me/toast', pinned: true });
    expect(link().sync(dir).changed).toBe(0);
    expect(item('toast')?.pinned).toBe(true);
    expect(readMe(readFileSync(join(dir, 'me.md'), 'utf8')).sections[0].entries[0].id).toBe('toast');
  });

  it('counts a use once: a line with the day of a use is top of mind’s to count, any other is a date', () => {
    const path = join(dir, 'me.md'), days = (n: number) => new Date(Date.now() - n * 86_400_000);
    link().sync(dir);
    // A rule filed under the same node has its own first day.
    markTopOfMind(store, { kind: 'rule', key: 'rule/jam', node: 'me/plum-jam', text: 'Plum first.' }, days(3).getTime());
    link().said('plum-jam');
    writeFileSync(path, addLine(addLine(readFileSync(path, 'utf8'), 'plum-jam', 'again.'), 'plum-jam', 'said it elsewhere.', days(3)));
    link().refresh(dir);
    expect(item('plum-jam')?.dates).toEqual(['2011-05-02', shortDate(days(3))]);
    expect(item('plum-jam')?.narrative).toContain('again.');
    expect(events('plum-jam')).toEqual(['repeat']);
    expect(link().sync(dir).changed).toBe(0);
  });

  it('comes out again, and leaves the owner’s other rules alone', () => {
    markTopOfMind(store, { kind: 'how', node: 'plan', text: 'Plan first.' });
    link().sync(dir);
    expect(link().off()).toBeGreaterThan(0);
    expect(on().map(one => one.node)).toEqual(['plan']);
    expect(link().off()).toBe(0);
  });
});
