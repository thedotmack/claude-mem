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

  it('does not infer mandatory approval from a request to explain the plan', () => {
    const rule = { ...sample, preference: '先列出调色方案，等确认再修改。' };
    expect(read([{ ...rule, quotes: [{ quote: '说一下配色方案' }] }])).toHaveLength(0);
    expect(read([{ ...rule, quotes: [{ quote: '选色后等我确认' }] }])).toHaveLength(1);
    expect(read([{ ...rule, preference: 'Wait for approval.', quotes: [{ quote: 'Explain the plan' }] }])).toHaveLength(0);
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

  it('retains explicit standing requests, skips unsupported one-offs and refuses invalid scopes', () => {
    const once = { ...sample, supportCount: 1 };
    expect(read([once])).toHaveLength(0);
    expect(buildRules(workStateWithRows([]), { story: { writtenAt: '2026-12-12T00:00:00Z',
      preferences: [{ ...sample, quotes: [] }] } }).rules).toHaveLength(0);
    expect(read([{ ...once, quotes: [{ quote: '以后每次都要验证' }] }])).toHaveLength(1);
    expect(read([{ ...once, kind: 'correction' }])).toHaveLength(1);
    expect(read([scoped(''), scoped('demo', 'files: ../api'), { ...sample, when: 'files: src/**' }])).toEqual([]);
  });
});
