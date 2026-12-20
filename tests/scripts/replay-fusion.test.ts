import { expect, test } from 'bun:test';
import { replayFusion } from '../../scripts/eval/replay-fusion.js';

const docs = [
  { key: 'queue', title: 'Bounded retries', narrative: 'Use a timer', createdAt: 2_000_000_000_000 },
  { key: 'log', title: 'Audit', narrative: 'Log a receipt', createdAt: 2_000_000_000_001 },
];
const query = { key: 'q', group: 'literal', text: 'receipt missing entry', target: 'log', semantic: ['queue', 'log'] };

test('reports paired gains and losses even when the hit rate stays flat', async () => {
  const report = await replayFusion({ docs, queries: [
    query,
    { ...query, key: 'q2', target: 'queue', text: 'receipt backoff policy' },
  ] });
  expect(report.groups[0]).toMatchObject({
    group: 'literal', count: 2, top1: { full: 1, current: 1, gained: ['q2'], lost: ['q'] },
  });
  expect(report.cases[0]).toMatchObject({
    key: 'q', widened: true, ranks: { semantic: 2, keyword: 1, full: 1, current: 2 },
    first: { full: 'log', current: 'queue' },
  });
  expect(report.groups[0].top3.lost).toEqual([]);
  expect(JSON.stringify(report)).not.toContain('receipt');
});

test('keeps separate groups, exact matches and missing legs', async () => {
  const report = await replayFusion({ docs, queries: [
    { ...query, text: 'Log a receipt' },
    { ...query, semantic: [], group: 'empty-vector', key: 'q2' },
    { ...query, text: 'unknown', semantic: ['queue'], group: 'absent', key: 'q3' },
  ] });
  expect(report.groups).toHaveLength(3);
  expect(report.cases[0]).toMatchObject({ widened: false, ranks: { current: 1 } });
  expect(report.cases[1].ranks).toEqual({ semantic: null, keyword: 1, full: 1, current: 1 });
  expect(report.cases[2].ranks).toEqual({ semantic: null, keyword: null, full: null, current: null });
});

test('rejects ambiguous identities and references instead of scoring partial fixtures', async () => {
  for (const fixture of [
    { docs: [...docs, docs[0]], queries: [query] },
    { docs, queries: [query, query] },
    { docs, queries: [{ ...query, semantic: ['log', 'log'] }] },
    { docs, queries: [{ ...query, semantic: ['unknown'] }] },
    { docs, queries: [{ ...query, target: 'unknown' }] },
  ]) await expect(replayFusion(fixture)).rejects.toThrow();
});

test('rejects an overlong semantic list instead of letting extra candidates vote', async () => {
  const many = Array.from({ length: 101 }, (_, i) => ({
    ...docs[0], key: String(i), title: 'entry ' + i,
  }));
  await expect(replayFusion({ docs: many, queries: [
    { ...query, target: '0', semantic: many.map(doc => doc.key) },
  ] })).rejects.toThrow();
});

test('keeps identical notes from different sessions independently rankable', async () => {
  const older = docs[0];
  const newer = { ...older, key: 'copy', createdAt: older.createdAt + 1 };
  const report = await replayFusion({ docs: [older, newer], queries: [
    { ...query, text: 'unrelated', target: 'copy', semantic: ['copy', 'queue'] },
    { ...query, key: 'other', text: 'unrelated', target: 'queue', semantic: ['copy', 'queue'] },
    { ...query, key: 'keyword', text: 'timer', target: 'copy', semantic: [] },
  ] });
  expect(report.cases.slice(0, 2).map(row => row.ranks.current)).toEqual([1, 2]);
  expect(report.cases.slice(0, 2).map(row => row.first.current)).toEqual(['copy', 'copy']);
  expect(report.cases[2].ranks.keyword).not.toBeNull();
});
