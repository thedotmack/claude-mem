import { expect, test } from 'bun:test';
import { aggregate, kinds } from '../../plugin/skills/2026/scripts/summarize.mjs';

function stories(days) {
  let id = 0;
  const rows = days.flatMap((entries, i) =>
    entries.map(([kind, tag = false, temp = false]) => ({
      id: ++id,
      sid: id,
      turn: 1,
      kind,
      memory_agent: tag,
      temporary: temp,
      bucket: 'included',
      ms: +new Date(2026, 0, i + 1, 12),
    })),
  );
  return aggregate(rows, () => '<private>title must never become artwork</private>').views;
}
const week = (...items) => Array.from({ length: 7 }, () => items);

test('the film and cards can celebrate each of the six leading categories without private content', () => {
  const names = ['The Explorer', 'The Iterator', 'The Builder', 'The Architect', 'The Fixer', 'The Refiner'];
  const lines = new Set();
  for (const [i, kind] of kinds.entries()) {
    const { standard: view } = stories(week([kind], [kind]));
    expect(view.story.label).toBe(names[i]);
    expect(view.story.proof).toContain('all 7 active days');
    expect(view.dayLeads[kind]).toBe(7);
    expect(JSON.stringify(view.story)).not.toContain('title');
    lines.add(view.story.line);
  }
  expect(lines.size).toBe(6);
});

test('undefeated requires a full week of strict wins, including after untagged filtering', () => {
  const discovery = ['discovery'],
    agent = ['discovery', true],
    fix = ['bugfix'];
  const full = week(discovery, discovery, agent);
  expect(stories(full).standard.story.line).toBe('Curiosity went undefeated.');
  for (const days of [
    full.slice(0, 6),
    [...full, [discovery, fix]],
    [...full, [fix]],
    week(discovery, agent, fix),
    week(agent, agent, fix),
  ]) {
    const v = stories(days).standard;
    expect(v.story.label).toBe('The Explorer');
    expect(v.story.line).not.toContain('undefeated');
    expect(v.story.proof).toContain('sessions');
  }
  const tied = stories([...full, [discovery, fix]]).standard;
  expect(tied.dayLeads).toMatchObject({ discovery: 7, tie: 1, bugfix: 0 });
});

test('evidence and copy are recomputed per filter, not inherited across folders or tags', () => {
  const rows = week(['discovery'], ['discovery'], ['refactor', false, true], ['refactor', true, true]);
  const { standard, all, untaggedAll } = stories(rows);
  expect(standard.story.line).toBe('Curiosity went undefeated.');
  expect(all.style).toBeNull();
  expect(all.dayLeads.tie).toBe(7);
  expect(all.story.label).toBe('My Year');
  expect(untaggedAll.story.label).toBe('The Explorer');
  expect(untaggedAll.story.line).toBe('Curiosity went undefeated.');
});

test('short, tied, empty and full-year histories have defensible highlights', () => {
  expect(stories([]).standard.story).toBeNull();
  expect(stories([[['feature']]]).standard.story).toMatchObject({
    label: 'Day One',
    proof: 'One session. One active day.',
    unit: 'category',
  });
  const tied = stories(week(...kinds.map((kind) => [kind]))).standard;
  expect(tied.style).toBeNull();
  expect(tied.story).toMatchObject({ label: 'Full Spectrum', value: '6', proof: '42 memories across 7 active days.' });
  const year = stories(Array.from({ length: 365 }, () => [['decision']])).standard;
  expect(year.streak.length).toBe(365);
  expect(year.last).toBe('2026-12-31');
  expect(year.story.proof).toBe('Decisions led on all 365 active days.');
});
