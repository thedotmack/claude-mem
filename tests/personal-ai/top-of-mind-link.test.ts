// me.md in the real top of mind, on a database of its own.
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeChoices } from '../../plugin/ui/personal-ai/core.mjs';
import { startFolder } from '../../src/services/personal-ai/folder.js';
import { PERSONAL_AI_MENU } from '../../src/services/personal-ai/service.js';
import { createTopOfMindLink } from '../../src/services/personal-ai/top-of-mind-link.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { markTopOfMind, readTopOfMindForRanking, topOfMindHowItemId } from '../../src/services/top-of-mind/top-of-mind.js';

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

  it('comes out again, and leaves the owner’s other rules alone', () => {
    markTopOfMind(store, { kind: 'how', node: 'plan', text: 'Plan first.' });
    link().sync(dir);
    expect(link().off()).toBeGreaterThan(0);
    expect(on().map(one => one.node)).toEqual(['plan']);
    expect(link().off()).toBe(0);
  });
});
