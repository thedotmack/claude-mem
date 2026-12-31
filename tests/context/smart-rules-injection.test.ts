import { describe, expect, it } from 'bun:test';
import {
  MAX_TRACKED_RULE_SESSIONS,
  projectMatchesRuleScope,
  ruleLine,
  selectMatchingRules,
  selectStandingRules,
  SessionRuleStore,
} from '../../src/services/context/RulesContextRenderer.js';
import { ruleFiles } from '../../src/services/context/RuleFileMatcher.js';
import { fitRuleSection } from '../../src/services/context/RuleSection.js';
import { renderContextFromRows } from '../../src/services/context/ContextBuilder.js';
import { loadContextConfig } from '../../src/services/context/ContextConfigLoader.js';
import { CONTEXT_OUTPUT_LIMIT } from '../../src/services/context/ContextBudget.js';
import { ModeManager } from '../../src/services/domain/ModeManager.js';
import type { SavedRule } from '../../src/services/work-view/my-rules.mjs';

function makeRule(overrides: Partial<SavedRule> & { ruleId: string; then: string }): SavedRule {
  return {
    scopeId: overrides.scopeTier && overrides.scopeTier !== 'everywhere'
      ? `${overrides.scopeTier}:${overrides.scopeName ?? ''}`
      : 'everywhere',
    scopeTier: 'everywhere',
    scopeName: 'Everywhere',
    when: '',
    setBy: 'approved',
    status: 'on',
    kind: 'directive',
    source: 'request-progress',
    timesSeen: 2,
    latestAt: '2026-12-11T05:00:00.000Z',
    quotes: [],
    replacedBy: null,
    replacedAt: null,
    savedAt: null,
    ...overrides,
  };
}

describe('standing rules at session start, matching rules with a prompt', () => {
  const rules: SavedRule[] = [
    makeRule({
      ruleId: 'r_global_standing',
      scopeTier: 'everywhere',
      scopeName: 'Everywhere',
      when: '',
      then: '批量导出时使用 UTF-8 编码，保留原有列名和行号。',
      setBy: 'owner',
      timesSeen: 5,
    }),
    makeRule({
      ruleId: 'r_project_match',
      scopeTier: 'project',
      scopeName: 'sample-app',
      when: '',
      then: '只在示例项目的临时目录写入缓存。',
      timesSeen: 4,
    }),
    makeRule({
      ruleId: 'r_project_other',
      scopeTier: 'project',
      scopeName: 'unrelated-repo',
      when: '',
      then: 'Never touch production billing migrations without dry-run.',
      timesSeen: 6,
    }),
    makeRule({
      ruleId: 'r_when_weekly',
      scopeTier: 'everywhere',
      scopeName: 'Everywhere',
      when: '写项目周报时',
      then: '按时间顺序列出项目进度和下周计划。',
      timesSeen: 3,
    }),
    makeRule({
      ruleId: 'r_when_ppt',
      scopeTier: 'situation',
      scopeName: '汇报材料',
      when: '制作汇报材料（PPT、周报、HTML 报告）时',
      then: '按日期排序展示项目清单，不显示内部编号和调试字段。',
      timesSeen: 4,
    }),
    makeRule({
      ruleId: 'r_when_bench',
      scopeTier: 'everywhere',
      scopeName: 'Everywhere',
      when: '设计数据导入表单和校验器时',
      then: '表单标记必填字段，校验器显示错误行号。',
      timesSeen: 3,
    }),
    makeRule({
      ruleId: 'r_suggested_not_approved',
      setBy: 'learned',
      status: 'suggested',
      then: 'Unapproved rule must never be injected.',
    }),
  ];

  it('selects only standing everywhere + matching project rules (never other projects or conditional rules)', () => {
    const standing = selectStandingRules(rules, { projects: ['sample-app', 'sample-app/worktree-1'], now: Date.parse('2026-12-11T08:00:00Z') });
    expect(standing.map(rule => rule.ruleId)).toEqual(['r_project_match', 'r_global_standing']);
    expect(ruleLine(standing[0])).toStartWith('- [In sample-app] ');
  });

  it('matches project scopes across worktrees and basenames', () => {
    expect(projectMatchesRuleScope(['claude-mem', 'claude-mem/feat-branch'], 'claude-mem')).toBe(true);
    expect(projectMatchesRuleScope(['/work/example/claude-mem'], 'claude-mem')).toBe(true);
    expect(projectMatchesRuleScope(['other-project'], 'claude-mem')).toBe(false);
  });

  it('matches relevant situation and when rules per prompt, and none for an unrelated prompt', () => {
    const projects = ['sample-app'];
    const deliveredRuleIds = new Set(selectStandingRules(rules, { projects }).map(rule => rule.ruleId));
    const ids = (prompt: string) => selectMatchingRules(rules, prompt, { projects, deliveredRuleIds }).map(rule => rule.ruleId);
    expect(ids('帮我整理并写一下这周的项目周报')).toContain('r_when_weekly');
    expect(ids('把这几个实验结果做成一个 PPT 汇报材料')).toContain('r_when_ppt');
    expect(ids('帮我检查一下 数据导入表单和校验器的验收逻辑')).toContain('r_when_bench');
    expect(ids('Fix a TypeScript syntax error in src/utils/math.ts')).toEqual([]);
    expect(ids('')).toEqual([]);
  });

  it('gives each session a matching rule once', () => {
    const store = new SessionRuleStore();
    const match = (sessionId: string, prompt: string) => {
      const matched = selectMatchingRules(rules, prompt, { projects: ['sample-app'], deliveredRuleIds: store.delivered(sessionId, rules) });
      store.recordPrompt(sessionId, matched);
      return matched.map(rule => rule.ruleId);
    };
    expect(match('sess-1', '帮我写本周项目周报和 PPT 汇报').length).toBeGreaterThanOrEqual(2);
    expect(match('sess-1', '继续完善这份项目周报和 PPT 汇报')).toEqual([]);
    expect(match('sess-2', '帮我写本周项目周报')).toContain('r_when_weekly');
    store.forget('sess-1');
    expect(match('sess-1', '帮我写本周项目周报')).toContain('r_when_weekly');
  });
});

describe('which prompts a trigger applies to', () => {
  const applies = (when: string, prompt: string) => selectMatchingRules([makeRule({ ruleId: 'r', when, then: 'x' })], prompt).length === 1;

  it('needs more than one shared ordinary word', () => {
    expect(applies('when a money call comes after midnight', 'running the tests fails with money formatting off by a cent')).toBe(false);
    expect(applies('when a money call comes after midnight', 'fix the after hook')).toBe(false);
    expect(applies('when faced with a task that needs a tool', 'what does this task do')).toBe(false);
    expect(applies('when running a community sweep or merging', 'start the community sweep')).toBe(true);
    expect(applies('when releasing', 'we are releasing now')).toBe(true);
  });

  it.each([
    ['При написании отчёта', 'помоги при написании отчёта за неделю', 'удали старый отчёт'],
    ['При миграции базы данных', 'напиши миграцию для новой базы', 'почисти базу'],
    ['Перед публикацией сайта', 'подготовь сайт к публикации', 'почини форму на сайте'],
    ['Отчёты для клиентов', 'отправь отчет клиенту', 'позвони клиенту'],
    ['عند كتابة التقرير', 'ساعدني في كتابة تقرير اليوم', 'احذف الملف القديم'],
    ['보고서 작성 시', '주간 보고서를 작성 해줘', '테스트를 고쳐줘'],
    ['報告書を作成するとき', '今週の報告書を作成してください', 'テストを直してください'],
    ['写周报时', '帮我整理一下周报', '帮我修复一下测试'],
    ['เมื่อเขียนรายงาน', 'ช่วยเขียนรายงานประจำสัปดาห์', 'ลบไฟล์เก่า'],
    ['à la création d’une présentation', 'aide-moi pour la création d’une présentation', 'supprime la présentation'],
    ['İade testi yazarken', 'iade testi ekler misin', 'giriş testi ekler misin'],
    ['when writing tests', 'writing a test for the parser', 'writing the changelog'],
  ])('reads %s', (when, matching, unrelated) => {
    expect(applies(when, matching)).toBe(true);
    expect(applies(when, unrelated)).toBe(false);
  });

  it.each([
    ['При правке меню сайта', 'у меня сайт не открывается'],
    ['При отправке почты', 'почти готово, осталась отправка формы'],
    ['Вес страницы', 'прочитай всю страницу и весь код'],
    ['При работе с датами в отчёте', 'можешь дать мне этот отчёт'],
    ['Перед каждым коммитом, который меняет базу', 'каждую кнопку, которую видишь, сделай синей'],
    ['Меню', 'у меня всё сломалось'],
  ])('does not take a short Russian word for another: %s', (when, unrelated) => {
    expect(applies(when, unrelated)).toBe(false);
  });

  it('stays fast on a pasted megabyte', () => {
    const files = makeRule({ ruleId: 'f', scopeTier: 'project', scopeName: 'p', when: 'files: src/**', then: 'x' });
    for (const paste of ['“'.repeat(1e6), '"' + "'a".repeat(250_000) + '"', 'a'.repeat(1e6), '图' + 'a'.repeat(1e6) + '/', '.'.repeat(1e6) + 'x', 'fix src/a.ts 写项目周报时 '.repeat(5e4)]) {
      const startedAt = performance.now();
      selectMatchingRules([files, makeRule({ ruleId: 'w', when: '写项目周报时', then: 'x' })], paste, { projects: ['p'] });
      // Anything quadratic takes minutes here; one linear pass took under 0.3 s.
      expect(performance.now() - startedAt).toBeLessThan(5_000);
    }
  });
});

describe('room for the rules', () => {
  const standing = (count: number) => Array.from({ length: count }, (_, index) => makeRule({
    ruleId: 'r' + index, then: `Rule ${index}: ` + 'carry the task through implementation and verification. '.repeat(3),
  }));
  const offer = (count: number, maxChars?: number) => ({
    heading: '## Rules', lines: standing(count).map(ruleLine), whereToReadTheRest: 'Read them in MY-RULES.md.', ...(maxChars ? { maxChars } : {}),
  });

  it('counts every rule that does not fit and never cuts one', () => {
    const section = offer(40);
    for (const room of [0, 200, 1_000, 5_000, 7_000, 100_000]) {
      const { text, shownLineIndexes } = fitRuleSection(section, room);
      const omitted = 40 - shownLineIndexes.length;
      for (const index of shownLineIndexes) expect(text).toContain(section.lines[index]);
      expect(text.split('\n')).toHaveLength(1 + shownLineIndexes.length + (omitted ? 1 : 0));
      if (omitted) expect(text).toEndWith(`- ${omitted} more saved rules did not fit here. Read them in MY-RULES.md.`);
      if (room >= 200) expect(text.length).toBeLessThanOrEqual(room);
    }
    expect(fitRuleSection(offer(40, 500), 5_000).text.length).toBeLessThanOrEqual(500);
    expect(fitRuleSection(offer(0), 0).text).toBe('');
  });

  it('keeps the session-start block deliverable, with its newest observation, however many rules there are', () => {
    ModeManager.getInstance().loadMode('code');
    const config = loadContextConfig();
    const observations = Array.from({ length: 50 }, (_, index) => ({
      id: 1000 + index, memory_session_id: 'm', type: 'bugfix', title: `Observation ${index} `.padEnd(160, 'x'), subtitle: '', narrative: '',
      facts: '[]', concepts: '[]', files_read: '[]', files_modified: '[]', discovery_tokens: 10, project: 'p',
      created_at: new Date(1765500000000 - index * 6e5).toISOString(), created_at_epoch: 1765500000000 - index * 6e5,
    })) as any;
    const render = (standingRules: ReturnType<typeof offer> | undefined, rows = observations) => renderContextFromRows(
      { observations: rows, summaries: [] }, { session_id: 's', cwd: '/x', includeHealthWarning: false, standingRules, reserveChars: 300 }, false, { config, cwd: '/x' });
    expect(render(undefined)).not.toHaveProperty('shownStandingRuleIndexes');
    for (const count of [1, 40, 400]) {
      const { text, shownStandingRuleIndexes } = render(offer(count));
      expect(text.length).toBeLessThanOrEqual(CONTEXT_OUTPUT_LIMIT - 300);
      expect(text).toContain('Observation 0 ');
      const omitted = count - shownStandingRuleIndexes!.length;
      expect(text.includes('did not fit here')).toBe(omitted > 0);
      if (omitted) expect(text).toContain(`- ${omitted} more saved rules`);
    }
    const empty = render(offer(400), []);
    expect(empty.text.length).toBeLessThanOrEqual(CONTEXT_OUTPUT_LIMIT - 300);
    expect(empty.text).toContain('more saved rules did not fit here');
  });

  it('keeps every line of a multi-line rule inside its list item', () => {
    expect(ruleLine(makeRule({ ruleId: 'r', when: 'releasing', then: 'First.\n\n## Details\r\nLast.' })))
      .toBe('- When releasing: First.\n  \n  ## Details\n  Last.');
  });
});

describe('checkout and file selection', () => {
  const ui = makeRule({ ruleId: 'ui', scopeTier: 'project', scopeName: 'org/web', when: 'files: src/ui/**/*.tsx, src/ui/*.css', then: 'Use accessible components.' });
  const docs = makeRule({ ...ui, ruleId: 'docs', when: 'files: docs/**', then: 'Use Spanish.' });
  const options = { projects: ['org/web'], repoRoot: '/repo', cwd: '/repo' };
  const ids = (q: string, files?: string[]) => selectMatchingRules([ui, docs], q, { ...options, files }).map(rule => rule.ruleId);

  it('requires full keys, with explicit parent aliases for worktrees', () => {
    expect(projectMatchesRuleScope(['other/web'], 'org/web')).toBe(false);
    expect(projectMatchesRuleScope(['org/web'], 'org')).toBe(false);
    expect(projectMatchesRuleScope(['org/web'], 'web')).toBe(false);
    expect(projectMatchesRuleScope(['/tmp/one/web'], '/tmp/two/web')).toBe(false);
    expect(projectMatchesRuleScope(['org/web', 'org/web/feature'], 'org/web')).toBe(true);
    expect(selectMatchingRules([ui], 'src/ui/a.tsx', { projects: ['other/web'] })).toHaveLength(0);
  });

  it('handles multiple prompt paths, nested globs, quotes, tools and switching files', () => {
    expect(selectStandingRules([ui, docs], options)).toEqual([]);
    expect(ids('修改src/ui/card.tsx并测试')).toEqual(['ui']);
    expect(ids("修改'src/ui/my card.tsx'并测试")).toEqual(['ui']);
    // Japanese, Korean, Thai and Chinese attach the next word to the path.
    for (const prompt of ['src/ui/card.tsxを修正して', 'src/ui/card.tsx를 수정해줘', 'แก้src/ui/card.tsxให้', 'src/ui/card.tsx并测试',
      'ファイルsrc/ui/card.tsx:12を修正', 'src/ui/カード.tsxを修正', 'README.mdとsrc/ui/card.tsxを修正',
      'ファイルsrc/ui/カード.tsxを修正']) {
      expect(ids(prompt), prompt).toEqual(['ui']);
    }
    expect(ids('src/日本/ui/card.tsx')).toEqual([]);
    // The end of a real file name is not a path of its own.
    expect(ruleFiles('src/ui/日本card.tsx', options)).toEqual(['src/ui/日本card.tsx']);
    expect(ids('edit `src/ui/nav/item.tsx` and "docs/user guide.md"').sort()).toEqual(['docs', 'ui']);
    expect(ids("I'm updating src/ui/card.tsx and I'll add tests.")).toEqual(['ui']);
    expect(ids("Don't skip 'docs/user guide.md' when it's ready.")).toEqual(['docs']);
    expect(ids(`Fix "can't save" in src/ui/card.tsx so it's fast`)).toEqual(['ui']);
    expect(ids('When `mode="dark"` update src/ui/card.tsx so it\'s clear')).toEqual(['ui']);
    expect(ids('Fix "don\'t retry" in `src/ui/my card.tsx`')).toEqual(['ui']);
    expect(ids(`Check "docs/bob's notes.md"`)).toEqual(['docs']);
    expect(ids('Fix "won’t load" in src/ui/card.tsx so it’s fixed')).toEqual(['ui']);
    expect(ids('The error says "Cannot find `src/ui/card.tsx`"')).toEqual(['ui']);
    expect(ids(`The error says "Cannot find 'docs/user guide.md' or \`src/ui/card.tsx\`"`).sort()).toEqual(['docs', 'ui']);
    expect(ids('The error says “He said "open `src/ui/card.tsx`"”')).toEqual(['ui']);
    const rootGuide = makeRule({ ...ui, ruleId: 'root-guide', when: 'files: guide.md' });
    expect(selectMatchingRules([docs, rootGuide], 'edit "docs/user guide.md"', options).map(rule => rule.ruleId)).toEqual(['docs']);
    expect(ids('edit src/ui/nav/style.css')).toEqual([]);
    expect(ids('edit src/ui/style.css')).toEqual(['ui']);
    expect(ids('src/ui/card.tsx:12:8: error: missing return type')).toEqual(['ui']);
    expect(ids('Can you fix src/ui/card.tsx?')).toEqual(['ui']);
    expect(ids('What broke in src/ui/card.tsx?!')).toEqual(['ui']);
    expect(ids('Look at src/ui/card.tsx…')).toEqual(['ui']);
    expect(ids('edit src/ui/a.tsx', ['/repo/docs/guide.md'])).toEqual(['docs']);
    expect(ids('continue', ['src\\ui\\a.tsx'])).toEqual(['ui']);
    expect(ids('', ['docs/usage.md'])).toEqual(['docs']);
    expect(ids('Use Spanish and accessible components.')).toEqual([]);
    expect(ids('other', ['/other/docs/a.md', '../docs/a.md'])).toEqual([]);
    expect(selectMatchingRules([ui], 'edit ui/a.tsx', { ...options, cwd: '/repo/src' })).toHaveLength(1);
  });

  it('pairs corner quotes around paths with spaces and separates fullwidth punctuation', () => {
    for (const prompt of ['「docs/user guide.md」を確認', '請更新『docs/user guide.md』', '｢docs/user guide.md｣を開く']) {
      expect(ruleFiles(prompt, options), prompt).toEqual(['docs/user guide.md']);
    }
    expect(ids('「src/ui/card.tsx」と『docs/user guide.md』を修正').sort()).toEqual(['docs', 'ui']);
    expect(ids('請修正（src/ui/card.tsx:12）和【docs/guide.md】').sort()).toEqual(['docs', 'ui']);
    expect(ids('The error says “找不到「src/ui/card.tsx」”')).toEqual(['ui']);
    expect(ids('報告『Cannot find 「src/ui/card.tsx」』')).toEqual(['ui']);
    expect(ruleFiles('docs/a.md and 【src/ui/card.tsx】', options)).toEqual(['docs/a.md', 'src/ui/card.tsx']);
    expect(ids('「src/ui/card.tsx」を修正', ['docs/guide.md'])).toEqual(['docs']);
    expect(ids('edit src/ui/概要（旧）.tsx')).toEqual(['ui']);
    expect(ids('edit docs/【重要】readme.md')).toEqual(['docs']);
    expect(ids('「please edit src/ui/card.tsx today」')).toEqual(['ui']);
  });

  it('still finds each path when CJK brackets hold prose or several paths', () => {
    for (const prompt of ['「edit src/ui/card.tsx」', '（see src/ui/card.tsx）', "（don't touch src/ui/card.tsx）", '「修正 src/ui/card.tsx:12」']) {
      expect(ids(prompt), prompt).toEqual(['ui']);
    }
    for (const prompt of ['（src/ui/card.tsx, docs/guide.md）', '（src/ui/card.tsx、docs/guide.md）', '「src/ui/card.tsx:12 と docs/guide.md」', '【src/ui/card.tsx docs/guide.md】']) {
      expect(ids(prompt).sort(), prompt).toEqual(['docs', 'ui']);
    }
  });

  it('matches one Unicode character per ? in prompt and tool paths', () => {
    const glyph = makeRule({ ...ui, ruleId: 'glyph', when: 'files: glyphs/?.svg', then: 'Check glyph widths.' });
    const pair = makeRule({ ...ui, ruleId: 'pair', when: 'files: glyphs/??.svg', then: 'Check pair kerning.' });
    const rules = [glyph, pair];
    expect(selectMatchingRules(rules, 'edit glyphs/𠮷.svg', options)).toEqual([glyph]);
    expect(selectMatchingRules(rules, '', { ...options, files: ['/repo/glyphs/𠮷田.svg'] })).toEqual([pair]);

    const suffix = { ...pair, when: 'files: icons/*??.svg' };
    expect(selectMatchingRules([suffix], 'edit icons/🚀.svg', options)).toEqual([]);
    expect(selectMatchingRules([suffix], 'edit icons/set-🚀🌎.svg', options)).toEqual([suffix]);
  });

  it('keeps route groups and dynamic segments in bare prompt paths', () => {
    expect(ids('edit src/ui/(chat)/layout.tsx')).toEqual(['ui']);
    expect(ids('edit src/ui/chat/[id]/page.tsx')).toEqual(['ui']);
    expect(ids('edit src/ui/(chat)/[[...slug]]/page.tsx:12:8')).toEqual(['ui']);
    expect(ids('edit src/ui/(设置)/[用户]/page.tsx')).toEqual(['ui']);
    expect(ids('edit src/ui/[id].tsx')).toEqual(['ui']);
    expect(ids('see [the page](src/ui/(chat)/chat/[id]/page.tsx)')).toEqual(['ui']);
    expect(ids('see [src/ui/card.tsx] and (docs/guide.md)').sort()).toEqual(['docs', 'ui']);
    expect(ids('edit ../src/ui/[id]/page.tsx')).toEqual([]);
  });

  it('keeps Next.js interception markers attached to the route in bare paths', () => {
    const suffix = makeRule({ ...ui, ruleId: 'suffix', when: 'files: photo/*/page.tsx' });
    for (const marker of ['(.)', '(..)', '(..)(..)', '(...)']) {
      const file = `src/ui/@modal/${marker}photo/[id]/page.tsx`;
      const prompt = `edit ${file}:12:8`;
      expect(ruleFiles(prompt, options)).toEqual([file]);
      expect(selectMatchingRules([ui, suffix], prompt, options)).toEqual([ui]);
    }
    expect(ids('edit src/ui/@modal/(.)[id]/page.tsx')).toEqual(['ui']);
    expect(ruleFiles('edit (..)photo\\[id]\\page.tsx', options)).toEqual(['(..)photo/[id]/page.tsx']);
    expect(ids('see(...)src/ui/card.tsx')).toEqual(['ui']);
  });

  it('treats a period after a bracketed filename as punctuation', () => {
    const readme = makeRule({ ...ui, when: 'files: README.md' });
    expect(selectMatchingRules([readme], 'edit [README.md].', options)).toEqual([readme]);
  });

  it('reads a bare path in Markdown bold or italics', () => {
    for (const prompt of [
      'Change **src/ui/card.tsx** please', 'edit *src/ui/card.tsx*', '**Change src/ui/card.tsx** please',
      '- **src/ui/card.tsx**: rename it', '- **src/ui/card.tsx:** rename it', '**src/ui/card.tsx:12**',
      '**./src/ui/card.tsx**', '*./src/ui/card.tsx*', '**@src/ui/card.tsx**', '**src/ui/card.tsx is broken**',
      `**${options.repoRoot}/src/ui/card.tsx**`, '**Change src/ui/card.tsx.**',
      '*Change src/ui/card.tsx* please', '*src/ui/card.tsx is broken*, fix it', '(*see src/ui/card.tsx*)',
      '**Change *src/ui/card.tsx* now**', '**Two lines:\nsrc/ui/card.tsx**', 'Move src/* here, then *fix src/ui/card.tsx*.',
      '>**src/ui/card.tsx** is broken', '> *Change\n> src/ui/card.tsx* please',
    ]) expect(ids(prompt), prompt).toEqual(['ui']);
    expect(ruleFiles('fix **.github/ci.yml**', options)).toEqual(['.github/ci.yml']);
  });

  it('keeps the asterisks of a glob typed in the prompt', () => {
    const globs = ['src/ui/*', 'src/**/*.ts', '**/card.tsx', '**/ui/**', 'src/ui/card*', 'src/ui/card.tsx*', '*.test*', '*card.tsx'];
    expect(ruleFiles(`search ${globs.join(' ')}`, options)).toEqual(globs);
  });

  it('drops a line range or a GitHub line anchor after the path', () => {
    for (const lines of [':12-20', '#L12', '#L12-L20', '#L12-20', '#L12C3-L20C8']) {
      expect(ids(`fix src/ui/card.tsx${lines}`), lines).toEqual(['ui']);
    }
  });

  it('finds every file, not only the first ones', () => {
    const files = Array.from({ length: 40 }, (_, index) => `src/other${index}.ts`);
    expect(ids('', [...files, 'docs/last.md'])).toEqual(['docs']);
    expect(ids([...files, 'docs/last.md'].join(' '))).toEqual(['docs']);
    expect(ids('x '.repeat(40_000) + 'docs/late.md')).toEqual(['docs']);
  });

  it('applies a file condition saved for everywhere in any checkout', () => {
    const css = makeRule({ ruleId: 'css', when: 'files: **/*.css', then: 'Use tokens.' });
    expect(selectMatchingRules([css], 'edit src/ui/a.css', { projects: ['any'] })).toEqual([css]);
    expect(selectMatchingRules([{ ...css, when: 'files: ../x' }], 'edit ../x', { projects: ['any'] })).toEqual([]);
  });

  it('requires the trigger even if the requested action matches word for word', () => {
    const special = makeRule({ ruleId: 'special', when: 'invoice reconciliation', then: 'Export summary as JSON.' });
    expect(selectMatchingRules([special], special.then, options)).toHaveLength(0);
    expect(selectMatchingRules([special], 'invoice reconciliation', options)).toHaveLength(1);
  });
});

it('injects an applicable action once, without suppressing a later independent file trigger', () => {
  const then = 'Check keyboard navigation.';
  const project = { scopeTier: 'project' as const, scopeName: 'org/web', then };
  const rules = [
    makeRule({ ruleId: 'global', then }),
    makeRule({ ruleId: 'local', ...project }),
    makeRule({ ruleId: 'ui', ...project, when: 'files: src/**' }),
    makeRule({ ruleId: 'css', ...project, when: 'files: **/*.css' }),
  ];
  const projects = ['org/web'];
  const files = ['src/theme.css'];
  const match = (...delivered: string[]) => selectMatchingRules(rules, '', { projects, files, deliveredRuleIds: new Set(delivered) }).map(rule => rule.ruleId);
  expect(selectStandingRules(rules, { projects }).map(rule => rule.ruleId)).toEqual(['local']);
  expect(match('local')).toEqual([]);
  expect(match()).toHaveLength(1);
  expect(match('ui')).toEqual(['css']);
});

it('sends an edited action or trigger once per revision in the same session', () => {
  const store = new SessionRuleStore();
  const original = makeRule({ ruleId: 'same', when: 'files: src/**', then: 'Check formatting.' });
  const edit = { ...original, then: 'Check types.' };
  const moved = { ...edit, when: 'files: lib/**' };
  const has = (rule: SavedRule) => store.delivered('session', [rule]).has('same');
  store.recordPrompt('session', [original]);
  expect(has(original)).toBe(true);
  expect(has(edit)).toBe(false);
  store.recordPrompt('session', [edit]);
  expect(has(moved)).toBe(false);
  expect(has(original)).toBe(false);
  expect(has(edit)).toBe(true);
});

it('forgets the session unused longest first', () => {
  const store = new SessionRuleStore();
  const rule = makeRule({ ruleId: 'r', then: 'x' });
  for (let index = 0; index < MAX_TRACKED_RULE_SESSIONS; index++) store.recordPrompt('s' + index, [rule]);
  store.delivered('s0', [rule]);
  store.recordPrompt('new', [rule]);
  expect(store.delivered('s0', [rule]).size).toBe(1);
  expect(store.delivered('s1', [rule]).size).toBe(0);
});

it('preserves remote checkout keys and file roots without overriding local checkout isolation', async () => {
  const { Database } = await import('bun:sqlite');
  const { default: express } = await import('express');
  const { SearchRoutes } = await import('../../src/services/worker/http/routes/SearchRoutes.js');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { getProjectContext } = await import('../../src/utils/project-name.js');
  const local = mkdtempSync(join(tmpdir(), 'rule-worker-'));
  const root = join(local, 'client-only', 'web');
  const cwd = join(root, 'src');
  const db = new Database(':memory:');
  const app = express();
  app.use(express.json());
  new SearchRoutes({ getSessionStore: () => ({ db, getLocalSyncDeviceId: () => '' }) } as any).setupRoutes(app);
  const server = app.listen(0, '127.0.0.1');
  process.env.CLAUDE_MEM_RULES_INJECT_MODE = 'smart';
  try {
    await new Promise<void>(resolve => server.once('listening', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing test port');
    const lookup = async (body: object) => {
      const response = await fetch('http://127.0.0.1:' + address.port + '/api/context/rules', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      expect(response.status).toBe(200);
      return (await response.json()).matchedRuleIds.sort();
    };
    db.exec('CREATE TABLE work_state_entries (id INTEGER PRIMARY KEY, project TEXT, list_name TEXT, fields TEXT, created_at_epoch INTEGER)');
    for (const [key, name, when] of [
      ['web', 'org/web', 'files: **'], ['alias', 'old/web', 'files: src/**'],
      ['wrong', 'src', 'files: **'], ['local', getProjectContext(local).primary, 'files: **'],
    ]) {
      db.prepare("INSERT INTO work_state_entries(project,list_name,fields,created_at_epoch) VALUES ('home','my-rules',?,1)").run(JSON.stringify({
        task: 'Rule: own_' + key, rule_id: 'own_' + key, status: 'on', set_by: 'owner', scope_tier: 'project',
        scope_name: name, when, then: 'Check ' + key,
      }));
    }
    const client = { cwd, project: 'org/web', projects: ['old/web', 'org/web'], files: ['card.ts'] };
    expect(await lookup({ cwd, project: 'org/web', q: 'Review card.ts' })).toEqual(['own_web']);
    expect(await lookup({ ...client, repoRoot: root })).toEqual(['own_alias', 'own_web']);
    expect(await lookup({ cwd, projects: ['org/web'], files: ['card.ts'] })).toEqual(['own_web']);
    expect(await lookup({ cwd, projects: ['org/web', 'unrelated'], files: ['card.ts'] })).toEqual([]);
    expect(await lookup({ ...client, repoRoot: join(local, 'elsewhere') })).toEqual(['own_web']);
    expect(await lookup({ ...client, cwd: local, repoRoot: root })).toEqual(['own_local']);
    expect(await lookup({ ...client, repoRoot: root, files: ['../../outside.ts'] })).toEqual([]);
  } finally {
    delete process.env.CLAUDE_MEM_RULES_INJECT_MODE;
    server.close();
    db.close();
    rmSync(local, { recursive: true, force: true });
  }
});
