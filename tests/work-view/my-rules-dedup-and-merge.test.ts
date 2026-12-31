import { describe, expect, it } from 'bun:test';
import {
  CLOSE_WORDING_SIMILARITY,
  AUTO_SUPPRESS_DISMISSED_SIMILARITY,
  buildRules,
  mergeRuleRows,
  MY_RULES_LIST,
  renderRulesFile,
  ruleIdForPreference,
  ruleMergePair,
  ruleRowFields,
  ruleTextSimilarity,
  SIMILAR_HINT_MIN_SIMILARITY,
  type SavedRule,
} from '../../src/services/work-view/my-rules.mjs';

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

describe('my-rules bilingual similarity, auto-dedup, and merge', () => {
  it('scores near-duplicate CJK and Latin rules accurately without false positives', () => {
    const export1 = '批量导出时使用 UTF-8 编码，保留原有列名和行号。';
    const export2 = '批量导出使用 UTF-8 编码，保留原有列名和行号。';
    expect(ruleTextSimilarity(export1, export2)).toBeGreaterThanOrEqual(CLOSE_WORDING_SIMILARITY);

    const review1 = '提交翻译或更新旧译文前，先核对术语表的最新版本，再检查标点。';
    const review2 = '提交翻译或修改旧译文前，先核对术语表的最新版本再检查标点。';
    expect(ruleTextSimilarity(review1, review2)).toBeGreaterThanOrEqual(CLOSE_WORDING_SIMILARITY);

    const invoice1 = '导出每月账单时要核对总金额，区分税前价格和折扣后的实付价格。';
    const invoice2 = '导出每月账单时要核对总金额，列出退款流水和退款日期，不计入待审核的项目。';
    const invoiceScore = ruleTextSimilarity(invoice1, invoice2);
    expect(invoiceScore).toBeGreaterThanOrEqual(SIMILAR_HINT_MIN_SIMILARITY);
    expect(invoiceScore).toBeLessThan(CLOSE_WORDING_SIMILARITY);

    const unrelated = '图标应沿网格对齐并带有文字说明。';
    expect(ruleTextSimilarity(export1, unrelated)).toBeLessThan(0.15);

    expect(
      ruleTextSimilarity('Always run unit tests before opening a pull request.', 'Run unit tests before opening a pull request.'),
    ).toBeGreaterThanOrEqual(CLOSE_WORDING_SIMILARITY);
  });

  it('folds punctuation-only duplicates and suppresses near-duplicate dismissed rules', () => {
    const activeText = '批量导出时使用 UTF-8 编码，保留原有列名和行号。';
    const activeId = ruleIdForPreference(activeText);
    const dismissedText = '预览报表时先只加载当天的数据，不必等待整月的统计结束。';
    const dismissedId = ruleIdForPreference(dismissedText);

    const state = workStateWithRows([
      ruleRowFields({
        ruleId: activeId,
        scopeTier: 'everywhere',
        scopeName: 'Everywhere',
        when: '',
        then: activeText,
        setBy: 'approved',
        status: 'on',
        source: 'request-progress',
        timesSeen: 2,
        latestAt: '2026-12-10T10:00:00.000Z',
        quotes: [{ at: '2026-12-10T10:00:00.000Z', quote: 'use UTF-8 for exports', kind: 'directive' }],
        replacedBy: null,
        replacedAt: null,
      }),
      ruleRowFields({
        ruleId: dismissedId,
        scopeTier: 'everywhere',
        scopeName: 'Everywhere',
        when: '',
        then: dismissedText,
        setBy: 'learned',
        status: 'dismissed',
        source: 'request-progress',
        timesSeen: 1,
        latestAt: '2026-12-10T10:00:00.000Z',
        quotes: [],
        replacedBy: null,
        replacedAt: null,
      }),
    ]);

    const ledger = {
      story: {
        writtenAt: '2026-12-11T06:00:00.000Z',
        preferences: [
          {
            // Only punctuation changed.
            preference: activeText.slice(0, -1),
            kind: 'directive',
            supportCount: 1,
            quotes: [{ at: '2026-12-11T05:00:00.000Z', quote: 'keep column names' }],
          },
          {
            // Drops "只" — should be suppressed by dismissed rule.
            preference: '预览报表时先加载当天的数据，不必等待整月的统计结束。',
            kind: 'directive',
            supportCount: 2,
            quotes: [{ at: '2026-12-11T05:00:00.000Z', quote: 'start with today' }],
          },
          {
            // Distinct scoped rule — should survive as a suggestion with project scope preserved.
            preference: 'Always validate the report before publishing.',
            scopeTier: 'project',
            scopeName: 'reporting',
            kind: 'directive',
            supportCount: 3,
            quotes: [{ at: '2026-12-11T05:30:00.000Z', quote: 'validate the report' }],
          },
        ],
      },
      progress: {},
    };

    const built = buildRules(state, ledger);
    const suggestions = built.rules.filter((r) => r.status === 'suggested');
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0].scopeTier).toBe('project');
    expect(suggestions[0].scopeName).toBe('reporting');

    const active = built.rules.find((r) => r.ruleId === activeId)!;
    expect(active.timesSeen).toBe(3);
    expect(active.quotes).toHaveLength(2);
  });

  it('offers a review instead of silently deleting different wording across sources', () => {
    const state = { events: [], lists: [] };
    const ledger = {
      story: {
        writtenAt: '2026-12-11T06:00:00.000Z',
        preferences: [
          {
            when: '制作汇报材料时',
            preference: '按日期排序展示项目清单，不显示内部编号和调试字段。',
            source: 'request-progress',
            kind: 'directive',
            supportCount: 2,
            quotes: [{ at: '2026-12-10T10:00:00.000Z', quote: '隐藏调试字段和内部编号' }],
          },
          {
            when: '制作汇报材料时',
            preference: '按日期排序展示项目清单，不显示内部编号和调试用字段。',
            source: 'owner-goals',
            kind: 'directive',
            supportCount: 3,
            quotes: [{ at: '2026-12-11T04:00:00.000Z', quote: '清单按日期排列' }],
          },
        ],
      },
      progress: {},
    };

    const built = buildRules(state, ledger);
    expect(built.rules).toHaveLength(2);
    expect(built.rules[0].similarTo?.[0].ruleId).toBe(built.rules[1].ruleId);
    expect(built.rules.map(r => r.timesSeen)).toEqual([2, 3]);
    const merged = mergeRuleRows(built.rules, built.rules[0], { intoRuleId: built.rules[0].ruleId });
    expect(merged.rows[0].times_seen).toBe(5);
    expect(String(merged.rows[0].quotes).split('\n')).toHaveLength(2);
  });

  it('merges multiple rules cleanly via mergeRuleRows and hides replaced rules from MY-RULES.md', () => {
    const r1: SavedRule = {
      ruleId: 'pref_aaa111',
      scopeId: 'everywhere',
      scopeTier: 'everywhere',
      scopeName: 'Everywhere',
      when: '',
      then: '导出每月账单时要核对总金额，区分税前价格和折扣后的实付价格。',
      setBy: 'approved',
      status: 'on',
      kind: 'directive',
      source: 'request-progress',
      timesSeen: 3,
      latestAt: '2026-12-10T10:00:00.000Z',
      quotes: [{ at: '2026-12-10T10:00:00.000Z', quote: '税前和折后要区分', kind: 'directive' }],
      replacedBy: null,
      replacedAt: null,
      savedAt: null,
    };
    const r2: SavedRule = {
      ruleId: 'pref_bbb222',
      scopeId: 'everywhere',
      scopeTier: 'everywhere',
      scopeName: 'Everywhere',
      when: '',
      then: '导出每月账单时要核对总金额，列出退款流水和退款日期，不计入待审核的项目。',
      setBy: 'approved',
      status: 'on',
      kind: 'directive',
      source: 'request-progress',
      timesSeen: 2,
      latestAt: '2026-12-11T04:00:00.000Z',
      quotes: [{ at: '2026-12-11T04:00:00.000Z', quote: '列出退款时间', kind: 'correction' }],
      replacedBy: null,
      replacedAt: null,
      savedAt: null,
    };

    const { survivingRuleId, rows } = mergeRuleRows(
      [r1, r2],
      {
        scopeTier: 'situation',
        scopeName: '月度账单',
        when: '导出月度账单时',
        then: '导出前核对总额，列出税前和折后金额以及退款流水。',
      },
      { now: '2026-12-11T07:00:00.000Z', intoRuleId: r1.ruleId },
    );

    expect(survivingRuleId).toBe(r1.ruleId);
    expect(rows).toHaveLength(2);
    expect(rows[0].times_seen).toBe(5);
    expect(rows[0].scope_tier).toBe('situation');
    expect(rows[1].rule_id).toBe(r2.ruleId);
    expect(rows[1].status).toBe('replaced');
    expect(rows[1].replaced_by).toBe(r1.ruleId);

    const rebuilt = buildRules(workStateWithRows(rows), null);
    const rendered = renderRulesFile(rebuilt.rules);
    expect(rendered.approvedCount).toBe(1);
    expect(rendered.markdown).toContain('## 月度账单');
    expect(rendered.markdown).toContain('When 导出月度账单时');
  });

  it('writes a rule after its condition without respelling the name it starts with', () => {
    const lineFor = (then: string) => {
      const row = ruleRowFields({
        ruleId: 'own_name', scopeTier: 'everywhere', scopeName: 'Everywhere', when: 'the work is done', then,
        setBy: 'owner', status: 'on', source: 'you', timesSeen: 1, latestAt: '2026-12-10T10:00:00.000Z',
        quotes: [], replacedBy: null, replacedAt: null,
      });
      return renderRulesFile(buildRules(workStateWithRows([row]), null).rules).markdown.split('\n').find(line => line.startsWith('- '));
    };
    for (const then of ['PRs stay in draft.', 'README.md gets the change too.', 'TypeScript must pass.', 'S3 holds the copy.', 'I merge it myself.', 'I’ll merge it myself.']) {
      expect(lineFor(then)).toBe(`- When the work is done: ${then}`);
    }
    expect(lineFor('Open a PR.')).toBe('- When the work is done: open a PR.');
    expect(lineFor('A PR is enough.')).toBe('- When the work is done: a PR is enough.');
  });

  it('attaches similarTo hints for active rules that overlap moderately', () => {
    const r1 = ruleRowFields({
      ruleId: 'pref_rc1',
      scopeTier: 'everywhere',
      scopeName: 'Everywhere',
      when: '',
      then: '导出每月账单时要核对总金额，区分税前价格和折扣后的实付价格。',
      setBy: 'approved',
      status: 'on',
      source: 'request-progress',
      timesSeen: 3,
      latestAt: '2026-12-10T10:00:00.000Z',
      quotes: [],
      replacedBy: null,
      replacedAt: null,
    });
    const r2 = ruleRowFields({
      ruleId: 'pref_rc2',
      scopeTier: 'everywhere',
      scopeName: 'Everywhere',
      when: '',
      then: '导出每月账单时要核对总金额，列出退款流水和退款日期，不计入待审核的项目。',
      setBy: 'approved',
      status: 'on',
      source: 'request-progress',
      timesSeen: 2,
      latestAt: '2026-12-11T04:00:00.000Z',
      quotes: [],
      replacedBy: null,
      replacedAt: null,
    });

    const built = buildRules(workStateWithRows([r1, r2]), null);
    const first = built.rules.find((r) => r.ruleId === 'pref_rc1')!;
    expect(first.similarTo).toBeDefined();
    expect(first.similarTo![0].ruleId).toBe('pref_rc2');
    expect(first.similarTo![0].score).toBeGreaterThanOrEqual(SIMILAR_HINT_MIN_SIMILARITY);
    expect(first.similarTo![0].score).toBeLessThan(AUTO_SUPPRESS_DISMISSED_SIMILARITY);
  });
});

// The pairs the three similarity limits were measured on (my-rules.mjs).
const REWORDED = [
  ['Always run unit tests before opening a pull request.', 'Run unit tests before opening a pull request.'],
  ['Write commit messages in plain English.', 'Write all commit messages in plain English.'],
  ['Keep the changelog in the docs folder.', 'Keep the changelog inside the docs folder.'],
  ['Ask before deleting files in the repository.', 'Ask me before deleting any files in the repository.'],
  ['Use tabs for indentation in Go files.', 'Use tabs for indenting Go files.'],
  ['Explain each change in one short paragraph.', 'Explain every change in one short paragraph.'],
  ['批量导出时使用 UTF-8 编码，保留原有列名和行号。', '批量导出使用 UTF-8 编码，保留原有列名和行号。'],
  ['提交翻译或更新旧译文前，先核对术语表的最新版本，再检查标点。', '提交翻译或修改旧译文前，先核对术语表的最新版本再检查标点。'],
  ['预览报表时先只加载当天的数据，不必等待整月的统计结束。', '预览报表时先加载当天的数据，不必等待整月的统计结束。'],
  ['コミットメッセージは日本語で短く書く。', 'コミットメッセージは短く日本語で書く。'],
  ['커밋 메시지는 짧고 쉬운 말로 작성한다.', '커밋 메시지는 짧고 쉬운 말로 쓴다.'],
  ['Toujours lancer les tests avant de publier.', 'Lancer les tests avant de publier.'],
];
const SAME_TOPIC = [
  ['Run unit tests before opening a pull request.', 'Add a screenshot before opening a pull request.'],
  ['Run unit tests before opening a pull request.', 'Run the browser tests before opening a pull request.'],
  ['Write commit messages in plain English.', 'Write release notes in plain English.'],
  ['Keep the changelog in the docs folder.', 'Keep the screenshots in the docs folder.'],
  ['Ask before deleting files in the repository.', 'Ask before renaming files in the repository.'],
  ['Explain each change in one short paragraph.', 'Explain each failure in one short paragraph.'],
  ['导出每月账单时要核对总金额，区分税前价格和折扣后的实付价格。', '导出每月账单时要核对总金额，列出退款流水和退款日期，不计入待审核的项目。'],
  ['提交翻译前先核对术语表的最新版本。', '提交翻译前先检查标点和数字格式。'],
  ['コミットメッセージは日本語で短く書く。', 'プルリクエストの説明は日本語で詳しく書く。'],
  ['커밋 메시지는 짧고 쉬운 말로 작성한다.', '릴리스 노트는 짧고 쉬운 말로 작성한다.'],
];
const UNRELATED = [
  ['Run unit tests before opening a pull request.', 'Use tabs for indentation in Go files.'],
  ['Write commit messages in plain English.', 'Never store passwords in the settings file.'],
  ['Keep the changelog in the docs folder.', 'Answer questions before starting new work.'],
  ['Ask before deleting files in the repository.', 'Reply in the language I wrote in.'],
  ['Use short variable names in examples.', 'Show the result before the explanation.'],
  ['批量导出时使用 UTF-8 编码，保留原有列名和行号。', '图标应沿网格对齐并带有文字说明。'],
  ['提交翻译前先核对术语表的最新版本。', '回答问题时先给结论再解释原因。'],
  ['コミットメッセージは日本語で短く書く。', '本番環境には直接変更を加えない。'],
];

describe('the similarity limits', () => {
  const scores = (pairs: string[][]) => pairs.map(([a, b]) => ruleTextSimilarity(a, b));

  it('hold back no different instruction, hint at every related one, and never at an unrelated one', () => {
    expect(Math.max(...scores(SAME_TOPIC))).toBeLessThan(AUTO_SUPPRESS_DISMISSED_SIMILARITY);
    expect(Math.min(...scores([...SAME_TOPIC, ...REWORDED]))).toBeGreaterThanOrEqual(SIMILAR_HINT_MIN_SIMILARITY);
    expect(Math.max(...scores(UNRELATED))).toBeLessThan(0.05);
    expect(scores(REWORDED).filter(score => score >= CLOSE_WORDING_SIMILARITY).length).toBe(REWORDED.length - 1);
  });
});

describe('what folding duplicates does to saved rules', () => {
  const saved = (ruleId: string, then: string, changes: Partial<SavedRule> = {}) => ruleRowFields({
    ruleId, scopeTier: 'everywhere', scopeName: 'Everywhere', when: '', then, setBy: 'approved', status: 'on', source: 'request-progress',
    timesSeen: 1, latestAt: null, quotes: [], replacedBy: null, replacedAt: null, ...changes,
  });
  const read = (rows: Array<Record<string, unknown>>, preferences: unknown[] = []) => buildRules(workStateWithRows(rows), { story: { preferences } });
  const lines = (rules: SavedRule[]) => renderRulesFile(rules).markdown.split('\n').filter(line => line.startsWith('- '));

  it('writes the same words once in MY-RULES.md, the owner\'s own wording first, and keeps every saved rule', () => {
    const rows = [saved('pref_a', 'Verify  links'), saved('own_b', 'Verify links.', { setBy: 'owner', source: 'you' })];
    for (const order of [rows, [...rows].reverse()]) {
      const { rules } = read(order);
      expect(rules.map(rule => [rule.ruleId, rule.status, rule.then]).sort()).toEqual([['own_b', 'on', 'Verify links.'], ['pref_a', 'on', 'Verify  links']]);
      expect(lines(rules)).toEqual(['- Verify links.']);
    }
    // Turning the written one off leaves the other in force.
    expect(lines(read([rows[0], { ...rows[1], status: 'off' }]).rules)).toEqual(['- Verify  links']);
  });

  it('keeps rules that differ by a word, letter case, scope or trigger', () => {
    const rows = [saved('a', 'Check NAME.'), saved('b', 'Check name.'), saved('c', 'Check name twice.'), saved('d', 'Check name.', { when: 'releasing' }),
      saved('e', 'Check name.', { scopeTier: 'project', scopeName: 'org/a' })];
    expect(lines(read(rows).rules)).toHaveLength(5);
  });

  it('shows a suggestion close to a rejected rule as held back, with both wordings, until the rejection is undone', () => {
    const rejected = saved('pref_no', 'Write all commit messages in plain English.', { setBy: 'learned', status: 'dismissed' });
    const preferences = ['Write commit messages in plain English.', 'Write release notes in plain English.', 'Never write commit messages in plain English.']
      .map(preference => ({ preference, supportCount: 1, quotes: [{ quote: preference }] }));
    const { rules, rulesLearning } = read([rejected], preferences);
    expect(rules.filter(rule => rule.status === 'suggested').map(rule => rule.then)).toEqual(preferences.slice(1).map(item => item.preference));
    expect(rulesLearning?.closeToRejected).toEqual([{ ruleId: ruleIdForPreference(preferences[0].preference), when: '', then: preferences[0].preference,
      rejectedRuleId: 'pref_no', rejectedThen: 'Write all commit messages in plain English.' }]);
    const undone = read([{ ...rejected, status: 'suggested' }], preferences);
    expect(undone.rules.filter(rule => rule.status === 'suggested')).toHaveLength(4);
    expect(undone.rulesLearning?.closeToRejected).toEqual([]);
  });

  it('does not switch a rule on by merging rules that are all off', () => {
    const { rules } = read([saved('a', 'Check links.', { status: 'off' }), saved('b', 'Check every link.', { status: 'off' })]);
    expect(mergeRuleRows(rules, rules[0], { intoRuleId: 'a' }).rows.map(row => row.status)).toEqual(['off', 'replaced']);
    expect(mergeRuleRows([rules[0], { ...rules[1], status: 'on' }], rules[0], { intoRuleId: 'a' }).rows[0].status).toBe('on');
  });
});

describe('rule boundaries and suggestion evidence', () => {
  const sentence = 'Always verify the worker before opening a pull request.';
  const sample = { preference: sentence, kind: 'directive', supportCount: 2, quotes: [{ quote: 'verify the worker' }] };
  const scoped = (name: string, when = '') => ({ ...sample, scopeTier: 'project', scopeName: name, when });
  function read(preferences: unknown[], rows: Array<Record<string, unknown>> = []) {
    return buildRules(workStateWithRows(rows), { story: { preferences } }).rules;
  }

  it('never offers or accepts merges across projects or file conditions', () => {
    for (const pair of [[scoped('org/a'), scoped('org/b')],
      [scoped('org/a', 'files: src/**'), scoped('org/a', 'files: tests/**')]]) {
      const rules = read(pair);
      expect(rules.every(rule => !rule.similarTo)).toBe(true);
      expect(() => mergeRuleRows(rules, rules[0])).toThrow(/scope/);
    }
  });

  it('does not add the same quote twice across miners or when saving and reloading', () => {
    const fromGoals = { ...sample, source: 'owner-goals' };
    const [rule] = read([sample, fromGoals]);
    expect(rule.timesSeen).toBe(2);
    expect(rule.quotes).toHaveLength(1);
    const saved = ruleRowFields({ ...rule, status: 'on', setBy: 'approved' });
    const reworded = { ...sample, preference: sentence.slice(0, -1) };
    expect(read([reworded], [saved])[0].timesSeen).toBe(2);
  });
});

describe('semantic merge review', () => {
  const scope = { scopeTier: 'project' as const, scopeName: 'team/web', when: 'files: docs/**' };
  const candidate = (then: string) => ({ preference: then, ...scope, supportCount: 2, quotes: [{ quote: then }] });
  const pair = (left: string, right: string) => ruleMergePair({ ...scope, then: left }, { ...scope, then: right });
  const left = '文档里的命令要在干净环境跑通。';
  const right = 'Verify every documented command on a fresh installation.';

  it('offers a translation with zero word overlap and invalidates it after a change', () => {
    const ruleMergePairs = [pair(left, right)];
    const story = { preferences: [candidate(left), candidate(right)], ruleMergePairs };
    const state = workStateWithRows([]);
    const result = buildRules(state, { story });
    expect(result.rules).toHaveLength(2);
    expect(result.rules.every(r => r.status === 'suggested')).toBe(true);
    expect(result.rules[0].similarTo?.[0]).toMatchObject({ ruleId: result.rules[1].ruleId, semantic: true, score: 0 });
    expect(buildRules(state, { story }, { includeHints: false }).rules[0].similarTo).toBeUndefined();
    for (const other of [candidate('Check spelling.'), { ...candidate(right), when: '' }, { ...candidate(right), scopeName: 'other/web' }]) {
      const changed = { ...story, preferences: [candidate(left), other] };
      expect(buildRules(state, { story: changed }).rules[0].similarTo).toBeUndefined();
    }
  });

  it('vetoes model hints for opposing actions, changed paths and incompatible limits', () => {
    for (const [a, b] of [['Enable caching.', 'Disable caching.'], ['Retry 3 times.', 'Retry 5 times.'],
      ['Run examples twice.', 'Run examples three times.'], ['做两次独立检查。', '做三次独立检查。'],
      ['Delete logs.', 'Keep logs.'], ['Upload logs.', 'Never upload logs.'], ['Check src/a.ts', 'Check src/b.ts']]) {
      const story = { preferences: [candidate(a), candidate(b)], ruleMergePairs: [pair(a, b)] };
      expect(buildRules(workStateWithRows([]), { story }).rules[0].similarTo).toBeUndefined();
    }
  });
});
