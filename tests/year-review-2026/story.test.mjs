import { expect, test } from 'bun:test';
import { aggregate, kinds } from '../../plugin/skills/2026/scripts/summarize.mjs';

function stories(days, start = 1) {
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
      ms: +new Date(2026, 0, i + start, 12),
    })),
  );
  return aggregate(
    rows,
    () => '<private>title must never become artwork</private>',
    +new Date(2026, 0, start + days.length),
  ).views;
}
const week = (...items) => Array.from({ length: 7 }, () => items);
const threeWeeks = (day) => stories(Array.from({ length: 21 }, (_, i) => day(i % 7, i)), 5);
const copies = (n, kind = 'discovery') => Array.from({ length: n }, () => [kind]);

test('weekend totals earn an honest, dated comparison in either direction, including exact ties', () => {
  // Five weekdays x 40 and two weekend days x 95 per week. A difference of
  // one memory beyond the 95% boundary must not earn the same claim.
  const result = (delta) => threeWeeks((d, i) => copies(d < 5 ? 40 : 95 + (i === 20 ? delta : 0))).standard.story;
  expect(result(0)).toMatchObject({
    label: 'The Weekend Explorer',
    line: 'Two days nearly beat five.',
    proof: 'Just 30 memories apart over three weeks.',
    weekend: { from: '2026-01-05', to: '2026-01-25', weekdays: 600, weekends: 570 },
  });
  expect(result(-1).weekend).toBeUndefined();
  expect(result(29).proof).toBe('Just 1 memory apart over three weeks.');
  expect(result(30).line).toBe('Two days matched five.');
  expect(result(31).line).toBe('Two days edged out five.');
  expect(JSON.stringify(result(0))).not.toMatch(/title|private|sync|card/i);
});

test('sparse, single-day dominated or tag-dependent totals cannot earn a weekend comparison', () => {
  const sparse = threeWeeks((d) => copies(d === 0 ? 10 : d < 5 ? 0 : 5));
  const outlier = threeWeeks((d, i) => copies(d < 5 ? 4 : i === 20 ? 55 : 1));
  const tagged = threeWeeks((d) =>
    d < 5 ? copies(4) : [['discovery'], ...copies(9).map(() => ['discovery', true])],
  );
  for (const view of [sparse, outlier, tagged]) expect(view.standard.story.weekend).toBeUndefined();
  const withTemp = threeWeeks((d) =>
    d < 5 ? copies(4) : [...copies(10), ...copies(10).map(() => ['discovery', false, true])],
  );
  expect(withTemp.standard.story.weekend.weekends).toBe(60);
  expect(withTemp.all.story.weekend).toBeUndefined();
});

test('a recurring peak must lead all three weeks without ties, including after filtering agents', () => {
  const busy = threeWeeks((d) => copies(d === 4 ? 7 : 2, 'bugfix'));
  expect(busy.standard.story).toMatchObject({
    label: 'The Friday Fixer',
    value: '3/3',
    unit: 'weeks',
    proof: 'Friday led all three weeks, Jan 5–25.',
  });
  const tie = threeWeeks((d, i) => copies(d === 4 || i === 3 ? 7 : 2, 'bugfix'));
  expect(tie.standard.story.label).toBe('The Fixer');
  const tagged = threeWeeks((d) =>
    d === 4 ? [['bugfix'], ['bugfix'], ['bugfix', true]] : copies(2, 'bugfix'),
  );
  expect(tagged.standard.story.label).toBe('The Fixer');
});

test('two recurring categories and a first decision tell different stories with no invented intent', () => {
  const mixed = Array.from({ length: 12 }, () => [...copies(4), ['decision']]);
  expect(stories(mixed).standard.story.proof).toBe('Discoveries and decisions on 12 of 12 active days.');
  const tagged = mixed.map((day) => [...day.slice(0, -1), ['decision', true]]);
  expect(stories(tagged).standard.story.proof).not.toContain('and decisions');
  const one = stories([[['decision']]]);
  expect(one.standard.story.line).toBe('It started with a decision.');
  expect(one.standard.style).toBeNull();
});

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
