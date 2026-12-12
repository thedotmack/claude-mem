import { describe, expect, it } from 'bun:test';
import {
  matchDynamicRules,
  projectMatchesRuleScope,
  renderStaticRulesSection,
  scoreRuleForPrompt,
  SessionRuleDedupStore,
} from '../../src/services/context/RulesContextRenderer.js';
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

describe('Smart two-tier rule injection (Layer 1 static + Layer 2 dynamic)', () => {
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

  it('Layer 1 injects only standing everywhere + matching project rules (never other projects or conditional rules)', () => {
    const res = renderStaticRulesSection(rules, ['sample-app', 'sample-app/worktree-1'], { now: Date.parse('2026-12-11T08:00:00Z') });
    expect(res.injectedRuleIds).toEqual(['r_project_match', 'r_global_standing']);
    expect(res.section).toContain('## Active User Rules (standing)');
    expect(res.section).toContain('[In sample-app]');
    expect(res.section).toContain('使用 UTF-8 编码');
    expect(res.section).not.toContain('billing migrations');
    expect(res.section).not.toContain('写项目周报时');
    expect(res.section).not.toContain('Unapproved rule');
  });

  it('matches project scopes across worktrees and basenames', () => {
    expect(projectMatchesRuleScope(['claude-mem', 'claude-mem/feat-branch'], 'claude-mem')).toBe(true);
    expect(projectMatchesRuleScope(['/work/example/claude-mem'], 'claude-mem')).toBe(true);
    expect(projectMatchesRuleScope(['other-project'], 'claude-mem')).toBe(false);
  });

  it('Layer 2 dynamically matches relevant situation/when rules per prompt with zero false positives', () => {
    const staticIds = new Set(renderStaticRulesSection(rules, ['sample-app']).injectedRuleIds);

    const weeklyMatch = matchDynamicRules(rules, '帮我整理并写一下这周的项目周报', {
      projects: ['sample-app'],
      excludeRuleIds: staticIds,
    });
    expect(weeklyMatch.matched.map((m) => m.rule.ruleId)).toContain('r_when_weekly');
    expect(weeklyMatch.section).toContain('## Applicable User Rules (matched for this prompt)');

    const pptMatch = matchDynamicRules(rules, '把这几个实验结果做成一个 PPT 汇报材料', {
      projects: ['sample-app'],
      excludeRuleIds: staticIds,
    });
    expect(pptMatch.matched.map((m) => m.rule.ruleId)).toContain('r_when_ppt');

    const benchMatch = matchDynamicRules(rules, '帮我检查一下 数据导入表单和校验器的验收逻辑', {
      projects: ['sample-app'],
      excludeRuleIds: staticIds,
    });
    expect(benchMatch.matched.map((m) => m.rule.ruleId)).toContain('r_when_bench');

    // Unrelated prompt should not spuriously fire weekly/PPT/benchmark rules.
    const unrelatedMatch = matchDynamicRules(rules, 'Fix a TypeScript syntax error in src/utils/math.ts', {
      projects: ['sample-app'],
      excludeRuleIds: staticIds,
    });
    expect(unrelatedMatch.matched).toHaveLength(0);
    expect(unrelatedMatch.section).toBe('');
  });

  it('deduplicates dynamically injected rules per session via SessionRuleDedupStore', () => {
    const dedup = new SessionRuleDedupStore();
    const staticIds = new Set(renderStaticRulesSection(rules, ['sample-app']).injectedRuleIds);

    const turn1Exclude = new Set([...staticIds, ...dedup.getInjected('sess-1', rules)]);
    const turn1 = matchDynamicRules(rules, '帮我写本周项目周报和 PPT 汇报', {
      projects: ['sample-app'],
      excludeRuleIds: turn1Exclude,
    });
    expect(turn1.matched.length).toBeGreaterThanOrEqual(2);
    dedup.markInjected('sess-1', turn1.matched.map((m) => m.rule));

    // Same prompt in same session must not re-inject the same rules.
    const turn2Exclude = new Set([...staticIds, ...dedup.getInjected('sess-1', rules)]);
    const turn2 = matchDynamicRules(rules, '继续完善这份项目周报和 PPT 汇报', {
      projects: ['sample-app'],
      excludeRuleIds: turn2Exclude,
    });
    expect(turn2.matched).toHaveLength(0);

    // Different session gets the rules fresh.
    const otherSessionExclude = new Set([...staticIds, ...dedup.getInjected('sess-2', rules)]);
    const otherSession = matchDynamicRules(rules, '帮我写本周项目周报', {
      projects: ['sample-app'],
      excludeRuleIds: otherSessionExclude,
    });
    expect(otherSession.matched.map((m) => m.rule.ruleId)).toContain('r_when_weekly');
  });

  it('does not crash on empty or short prompts', () => {
    expect(scoreRuleForPrompt(rules[3], '')).toBe(0);
    expect(matchDynamicRules(rules, 'a').matched).toHaveLength(0);
  });
});

describe('checkout and file selection', () => {
  const ui = makeRule({ ruleId: 'ui', scopeTier: 'project', scopeName: 'org/web', when: 'files: src/ui/**/*.tsx, src/ui/*.css', then: 'Use accessible components.' });
  const docs = makeRule({ ...ui, ruleId: 'docs', when: 'files: docs/**', then: 'Use Spanish.' });
  const options = { projects: ['org/web'], repoRoot: '/repo', cwd: '/repo', minScore: 0 };
  const ids = (q: string, files?: string[]) => matchDynamicRules([ui, docs], q, { ...options, files }).matched.map(m => m.rule.ruleId);

  it('requires full keys, with explicit parent aliases for worktrees', () => {
    expect(projectMatchesRuleScope(['other/web'], 'org/web')).toBe(false);
    expect(projectMatchesRuleScope(['org/web'], 'org')).toBe(false);
    expect(projectMatchesRuleScope(['org/web'], 'web')).toBe(false);
    expect(projectMatchesRuleScope(['/tmp/one/web'], '/tmp/two/web')).toBe(false);
    expect(projectMatchesRuleScope(['org/web', 'org/web/feature'], 'org/web')).toBe(true);
    expect(matchDynamicRules([ui], 'src/ui/a.tsx', { projects: ['other/web'] }).matched).toHaveLength(0);
  });

  it('handles multiple prompt paths, nested globs, quotes, tools and switching files', () => {
    expect(renderStaticRulesSection([ui, docs], options.projects).section).toBe('');
    expect(ids('修改src/ui/card.tsx并测试')).toEqual(['ui']);
    expect(ids('edit `src/ui/nav/item.tsx` and "docs/user guide.md"').sort()).toEqual(['docs', 'ui']);
    expect(ids('edit src/ui/nav/style.css')).toEqual([]);
    expect(ids('edit src/ui/style.css')).toEqual(['ui']);
    expect(ids('edit src/ui/a.tsx', ['/repo/docs/guide.md'])).toEqual(['docs']);
    expect(ids('continue', ['src\\ui\\a.tsx'])).toEqual(['ui']);
    expect(ids('', ['docs/usage.md'])).toEqual(['docs']);
    expect(ids('Use Spanish and accessible components.')).toEqual([]);
    expect(ids('other', ['/other/docs/a.md', '../docs/a.md'])).toEqual([]);
    expect(matchDynamicRules([ui], 'edit ui/a.tsx', { ...options, cwd: '/repo/src' }).matched).toHaveLength(1);
  });

  it('requires the trigger even if the requested action matches word for word', () => {
    const special = makeRule({ ruleId: 'special', when: 'invoice reconciliation', then: 'Export summary as JSON.' });
    expect(matchDynamicRules([special], special.then, options).matched).toHaveLength(0);
    expect(matchDynamicRules([special], 'invoice reconciliation', options).matched).toHaveLength(1);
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
  const { injectedRuleIds } = renderStaticRulesSection(rules, projects);
  expect(injectedRuleIds).toEqual(['local']);
  expect(matchDynamicRules(rules, '', { projects, files, excludeRuleIds: new Set(injectedRuleIds) }).matched).toHaveLength(0);
  expect(matchDynamicRules(rules, '', { projects, files }).matched).toHaveLength(1);
  expect(matchDynamicRules(rules, '', { projects, files, excludeRuleIds: new Set(['ui']) }).matched[0].rule.ruleId).toBe('css');
});

it('reinjects an edited action or trigger once per revision in the same session', () => {
  const store = new SessionRuleDedupStore();
  const original = makeRule({ ruleId: 'same', when: 'files: src/**', then: 'Check formatting.' });
  const edit = { ...original, then: 'Check types.' };
  const moved = { ...edit, when: 'files: lib/**' };
  store.markInjected('session', [original]);
  expect(store.getInjected('session', [original]).has('same')).toBe(true);
  expect(store.getInjected('session', [edit]).has('same')).toBe(false);
  store.markInjected('session', [edit]);
  expect(store.getInjected('session', [moved]).has('same')).toBe(false);
  expect(store.getInjected('session', [original]).has('same')).toBe(false);
  expect(store.getInjected('session', [edit]).has('same')).toBe(true);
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
    server.close();
    db.close();
    rmSync(local, { recursive: true, force: true });
  }
});
