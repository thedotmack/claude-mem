import { describe, expect, it } from 'bun:test';
import { buildRules, ruleRowFields, ruleIdForPreference, MY_RULES_LIST } from '../../src/services/work-view/my-rules.mjs';

function workStateWithRows(rows: Array<Record<string, unknown>>) {
  return {
    events: rows.map((_, i) => ({ id: i + 1 })),
    lists: [
      {
        name: MY_RULES_LIST,
        tasks: rows.map((fields, i) => ({
          name: String(fields.task),
          fields,
          updatedAt: `2026-12-11T0${i}:00:00.000Z`,
          updatedAtEpoch: 1796970000000 + i * 1000,
          latestEntryId: i + 1,
        })),
      },
    ],
  };
}

describe('rule boundaries and suggestion evidence', () => {
  const sentence = 'Always verify the worker before opening a pull request.';
  const sample = { preference: sentence, kind: 'directive', supportCount: 2, quotes: [{ quote: 'verify the worker' }] };
  const scoped = (name: string, when = '') => ({ ...sample, scopeTier: 'project', scopeName: name, when });
  function read(preferences: unknown[], rows: Array<Record<string, unknown>> = []) {
    return buildRules(workStateWithRows(rows), { story: { preferences } }).rules;
  }

  it('keeps identical statements separate across repos, workflows and files in any order', () => {
    const items = [sample, scoped('org/a'), scoped('org/b'), scoped('org/a', 'files: src/**'), scoped('org/a', 'files: tests/**'),
      { ...sample, when: 'release' }, { ...sample, when: 'preview' }];
    const result = read(items);
    expect(new Set(result.map(rule => rule.ruleId)).size).toBe(items.length);
    expect(read([...items].reverse()).map(r => r.ruleId).sort()).toEqual(result.map(r => r.ruleId).sort());
  });

  it('defaults legacy evidence to the same kind as its rule', () => {
    const [rule] = read([{ ...sample, kind: undefined }]);
    expect(rule.kind).toBe('directive');
    expect(rule.quotes[0].kind).toBe(rule.kind);
  });

  it('keeps legacy scoped rejections local, including after a story refresh', () => {
    const [first] = read([scoped('team/one')]);
    const row = ruleRowFields({ ...first, ruleId: ruleIdForPreference(sentence), status: 'dismissed' });
    const result = read([scoped('team/one'), scoped('team/two')], [row]);
    expect(result.filter(r => r.status === 'suggested').map(r => r.scopeName)).toEqual(['team/two']);
    expect(result.filter(r => r.status === 'dismissed')).toHaveLength(1);
  });

  it('preserves a global suggestion when a legacy project rejection has the same text hash', () => {
    const [first] = read([scoped('team/one')]);
    const row = ruleRowFields({ ...first, ruleId: ruleIdForPreference(sentence), status: 'dismissed' });
    const [global] = read([sample, scoped('team/one')], [row]).filter(r => r.status === 'suggested');
    expect(global.scopeTier).toBe('everywhere');
    const approved = ruleRowFields({ ...global, setBy: 'approved', status: 'on' });
    const saved = read([scoped('team/one'), sample], [row, approved]);
    expect(saved.map(r => r.status).sort()).toEqual(['dismissed', 'on']);
  });

  it('keeps legacy situations and conditional rejections separate from global suggestions', () => {
    for (const conditional of [{ ...sample, scopeTier: 'situation', scopeName: 'publishing' },
      { ...sample, when: 'before publishing' }]) {
      const [first] = read([conditional]);
      const row = ruleRowFields({ ...first, ruleId: ruleIdForPreference(sentence), status: 'dismissed' });
      const rules = read([sample, conditional], [row]);
      expect(rules.filter(rule => rule.status === 'suggested')).toMatchObject([{ scopeTier: 'everywhere', when: '' }]);
      expect(rules.filter(rule => rule.status === 'dismissed')).toHaveLength(1);
    }
  });

  it('shows every suggestion that has no scope yet, however it was said and in any language', () => {
    for (const [preference, quote] of [
      ['Write plain words.', 'write plain words, no jargon please'],
      ['Do not use emojis.', "don't use emojis anymore"],
      ['Toujours lancer les tests.', 'il faut toujours lancer les tests'],
      ['常にテストを実行する。', '今後は必ずテストを先に実行して'],
      ['항상 테스트를 실행한다.', '앞으로 항상 테스트를 먼저 실행해'],
      ['Sempre rode os testes.', 'sempre rode os testes daqui pra frente'],
      ['Всегда запускать тесты.', 'всегда запускай тесты'],
      ['先列出调色方案，等确认再修改。', '说一下配色方案'],
      ['Wait for approval.', 'Explain the plan'],
    ]) {
      const once = { preference, supportCount: 1, kind: 'directive', quotes: [{ at: '2026-12-10T10:00:00.000Z', quote }] };
      const { rules } = buildRules(workStateWithRows([]), { story: { writtenAt: '2026-12-12T00:00:00Z', preferences: [once] } });
      expect(rules).toMatchObject([{ status: 'suggested', then: preference, timesSeen: 1 }]);
    }
    // Saved by an older version with no quotes, or with a trigger that only looks like a file condition.
    expect(read([{ ...sample, quotes: [] }, { ...sample, when: 'files: are renamed' }])).toHaveLength(2);
  });

  it('does not ask again about words the owner decided for everywhere, or approved with a scope of their own', () => {
    const [everywhere] = read([sample]);
    for (const status of ['dismissed', 'on', 'off'] as const) {
      const row = ruleRowFields({ ...everywhere, setBy: status === 'dismissed' ? 'learned' : 'approved', status });
      expect(read([sample, scoped('org/a'), { ...sample, when: 'release' }], [row]).map(rule => rule.status)).toEqual([status]);
    }
    const narrowed = ruleRowFields({ ...everywhere, setBy: 'approved', status: 'on', scopeTier: 'project', scopeName: 'org/a' });
    expect(read([sample], [narrowed])).toMatchObject([{ status: 'on', scopeName: 'org/a' }]);
  });

  it('does not suppress opposite instructions, numeric changes or different target files', () => {
    for (const [a, b] of [
      [sentence, sentence.replace('Always', 'Never')],
      ['发布前必须开启完整的代码检查流程', '发布前必须关闭完整的代码检查流程'],
      ['Retry the request 2 times before stopping.', 'Retry the request 3 times before stopping.'],
      ['Always check src/card.ts before releasing.', 'Always check src/grid.ts before releasing.'],
    ]) {
      expect(read([{ ...sample, preference: a }, { ...sample, preference: b }])).toHaveLength(2);
    }
  });

  it('refuses a suggestion whose stated scope is not valid', () => {
    expect(read([scoped(''), scoped('demo', 'files: ../api'), { ...sample, scopeTier: 'everywhere', when: 'files: src/**' }])).toEqual([]);
  });
});
