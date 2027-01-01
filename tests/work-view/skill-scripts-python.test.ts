import { describe, expect, it } from 'bun:test';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolvePythonCommand } from '../../src/services/work-view/python.js';
import { buildRules } from '../../src/services/work-view/my-rules.mjs';
import { fakeOwnerGoalsWorker } from '../helpers/fake-owner-goals-worker.js';
import { scratchDir } from '../helpers/scratch-dir.js';
import { promptMinute, writeOwnerPromptsFile } from '../../src/services/prompt-import/owner-prompts-file.js';
import type { OwnerPrompt } from '../../src/services/prompt-import/index.js';

const SKILLS = join(import.meta.dir, '..', '..', 'plugin', 'skills');
const python = await resolvePythonCommand();
const spawnPython = (args: string[], options: { env?: NodeJS.ProcessEnv } = {}) => Bun.spawnSync([python.command, ...python.args, ...args], { ...options, env: { ...process.env, CODEX_HOME: '', ...options.env, PYTHONUTF8: '1' } });

// Skill scripts run on the user's Python 3, which can be 3.9-3.11.
// Those versions reject a backslash inside an f-string expression; 3.12+ accepts it,
// so on a newer interpreter the tokenizer is used to find the same construct.
const CHECK = String.raw`
import sys, tokenize
for path in sys.argv[1:]:
    if sys.version_info < (3, 12):
        compile(open(path, encoding="utf-8").read(), path, "exec")
        continue
    depth = 0
    with open(path, "rb") as handle:
        for token in tokenize.tokenize(handle.readline):
            if token.type == tokenize.FSTRING_START: depth += 1
            elif token.type == tokenize.FSTRING_END: depth -= 1
            elif depth and token.type != tokenize.FSTRING_MIDDLE and "\\" in token.string:
                print(f"{path}:{token.start[0]}: backslash in an f-string expression")
                sys.exit(1)
`;

function pythonScripts(): string[] {
  return readdirSync(SKILLS, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.py'))
    .map((file) => join(SKILLS, file));
}

describe('skill Python scripts', () => {
  it('finds the scripts to check', () => {
    expect(pythonScripts().some((file) => file.endsWith('save_goals.py'))).toBe(true);
  });

  it('all scripts parse on Python 3.9-3.11', () => {
    const result = spawnPython(['-c', CHECK, ...pythonScripts()]);
    expect(result.stdout.toString() + result.stderr.toString()).toBe('');
    expect(result.exitCode).toBe(0);
  });
});

describe('save_goals.py', () => {
  it('verifies an in-budget owner quote after supplementary characters in the generated export', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'save-goals-owner-budget-'));
    try {
      const now = Date.UTC(2026, 10, 14, 12);
      const quote = 'Preserve deploy signatures';
      const prompt: OwnerPrompt = {
        agent: 'codex', sessionId: 'owner-session', nativePromptId: 'typed-1', at: now,
        cwd: '/work/release', project: 'release', platformSource: 'codex', text: '😀'.repeat(1500) + ' ' + quote,
      };
      const exported = await writeOwnerPromptsFile({ folder: dir, now, sinceMinute: promptMinute(now),
        scan: async () => ({ agents: [], ownerPrompts: [prompt], agentWritten: [],
          ownerMemoryPromptIds: new Set<number>(), skippedSources: [] }),
      });
      const result = spawnPython(['-c',
        'import json,runpy,sys; script=runpy.run_path(sys.argv[1]); prompts=script["prompts_by_minute"](sys.argv[2]); print(json.dumps(script["unverified_quotes"]({"asks":[{"title":"release","evidence":[{"at":sys.argv[3],"quote":sys.argv[4]}]}]},prompts)))',
        join(SKILLS, 'owner-goals', 'scripts', 'save_goals.py'), exported.path, promptMinute(now), quote]);
      expect(result.stderr.toString()).toBe('');
      expect(result.exitCode).toBe(0);
      expect(JSON.parse(result.stdout.toString())).toEqual([]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('validates UTF-8 quotes and titles on every platform', () => {
    const dir = mkdtempSync(join(tmpdir(), 'save-goals-utf8-'));
    try {
      writeFileSync(join(dir, 'owner-prompts.md'), '# Owner prompts\n\n## 2026-10-20 10:00 · claude · repo\nsession `a`\n\nİstanbul 🚀\n');
      writeFileSync(join(dir, 'goals.json'), JSON.stringify({ focus_areas: [{ rank: 1, title: 'İstanbul 🚀', goal: 'Gezi.', matches: null, evidence: [{ at: '2026-10-20 10:00', quote: 'İstanbul 🚀' }] }] }));
      const result = spawnPython([join(SKILLS, 'owner-goals', 'scripts', 'save_goals.py'), '--goals', join(dir, 'goals.json'), '--prompts', join(dir, 'owner-prompts.md'), '--dry-run']);
      expect(result.stderr.toString()).toBe('');
      expect(result.exitCode).toBe(0);
      expect(JSON.parse(result.stdout.toString()).writes[1]).toMatchObject({ title: 'İstanbul 🚀', evidence: '2026-10-20 10:00 | İstanbul 🚀' });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('keeps as many quotes in Russian or Japanese as the worker accepts, and still trims a row over its limit', () => {
    const dir = mkdtempSync(join(tmpdir(), 'save-goals-length-'));
    try {
      const save = (title: string, quote: string) => {
        const evidence = [0, 1, 2, 3].map(minute => ({ at: `2026-10-20 10:0${minute}`, quote }));
        writeFileSync(join(dir, 'owner-prompts.md'), '# Owner prompts\n\n' + evidence.map(({ at }) => `## ${at} · claude · repo\nsession \`a\`\n\n${quote}\n`).join('\n'));
        writeFileSync(join(dir, 'goals.json'), JSON.stringify({ asks: [{ rank: 1, title, focus_area: null, evidence }] }));
        const result = spawnPython([join(SKILLS, 'owner-goals', 'scripts', 'save_goals.py'), '--goals', join(dir, 'goals.json'), '--prompts', join(dir, 'owner-prompts.md'), '--dry-run']);
        expect(result.stderr.toString()).toBe('');
        const row = JSON.parse(result.stdout.toString()).writes.find((write: { title?: string }) => write.title === title);
        // The worker refuses a row whose JSON.stringify length is over 2,000.
        expect(JSON.stringify(row).length).toBeLessThanOrEqual(2000);
        return row.evidence.split('\n').length;
      };
      expect(save('Отчёт', 'сделай так, чтобы отчёт по продажам открывался быстрее и показывал итоги за каждую неделю, а не только общую сумму за весь месяц')).toBe(4);
      expect(save('売上レポート', '売上レポートをもっと速く開けるようにして、月の合計だけでなく毎週の合計も表示してください。グラフの色も見やすくしてください。')).toBe(4);
      expect(save('Long', '😀'.repeat(239))).toBe(3);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('drops quotes that aged out of the prompts window, and items left without one, but still refuses invented quotes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'save-goals-'));
    try {
      writeFileSync(join(dir, 'owner-prompts.md'), '# Owner prompts\n\n## 2026-10-20 10:00 · claude · repo\nsession `a`\n\nship the cards today\n');
      const save = (goals: unknown) => {
        writeFileSync(join(dir, 'goals.json'), JSON.stringify(goals));
        return spawnPython([join(SKILLS, 'owner-goals', 'scripts', 'save_goals.py'), '--goals', join(dir, 'goals.json'), '--prompts', join(dir, 'owner-prompts.md'), '--dry-run']);
      };
      const result = save({ asks: [
        { rank: 1, title: 'Cards', focus_area: null, evidence: [{ at: '2026-10-20 10:00', quote: 'ship the cards' }, { at: '2026-09-01 09:00', quote: 'aged out' }] },
        { rank: 2, title: 'Old', focus_area: null, evidence: [{ at: '2026-09-02 09:00', quote: 'older words' }] },
      ] });
      expect(result.exitCode).toBe(0);
      const writes = JSON.parse(result.stdout.toString()).writes;
      expect(writes.slice(1).map((write: { task: string; evidence: string }) => [write.task, write.evidence])).toEqual([['Ask: Cards', '2026-10-20 10:00 | ship the cards']]);
      expect(save({ asks: [{ title: 'Made up', focus_area: null, evidence: [{ at: '2026-10-20 10:00', quote: 'never typed' }] }] }).exitCode).not.toBe(0);
      // Invented quotes are refused on rules and focus areas too.
      expect(save({ rules: [{ when: '', then: 'Ship daily.', evidence: [{ at: '2026-10-20 10:00', quote: 'never typed' }] }] }).exitCode).not.toBe(0);
      expect(save({ focus_areas: [{ title: 'Cards', goal: 'The cards.', matches: null, evidence: [{ at: '2026-10-20 10:00', quote: 'never typed' }] }] }).exitCode).not.toBe(0);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('accepts a quote under 3 characters when it is a whole word of the prompt (Oct 26: "hi" failed every refresh)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'save-goals-short-'));
    try {
      const save = (prompt: string, quote: string) => {
        writeFileSync(join(dir, 'owner-prompts.md'), `# Owner prompts\n\n## 2026-10-25 16:13 · codex · yiddish-ai-kit\nsession \`01a174b2\`\n\n${prompt}\n`);
        writeFileSync(join(dir, 'goals.json'), JSON.stringify({ focus_areas: [{ rank: 1, title: 'Greeting only', goal: 'Say hello.', matches: null, evidence: [{ at: '2026-10-25 16:13', quote }] }] }));
        return spawnPython([join(SKILLS, 'owner-goals', 'scripts', 'save_goals.py'), '--goals', join(dir, 'goals.json'), '--prompts', join(dir, 'owner-prompts.md'), '--dry-run']);
      };
      expect(save('hi', 'hi').exitCode).toBe(0);
      expect(save('ok, go', 'ok').exitCode).toBe(0);
      // Still a whole word, never part of one, and still refused when it was not typed.
      expect(save('this works', 'hi').exitCode).not.toBe(0);
      expect(save('hi', 'ok').exitCode).not.toBe(0);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('clears the goals when every saved quote has aged out, instead of refusing to save forever', () => {
    const dir = mkdtempSync(join(tmpdir(), 'save-goals-'));
    try {
      const save = (prompts: string, goals: unknown) => {
        writeFileSync(join(dir, 'owner-prompts.md'), prompts);
        writeFileSync(join(dir, 'goals.json'), JSON.stringify(goals));
        return spawnPython([join(SKILLS, 'owner-goals', 'scripts', 'save_goals.py'), '--goals', join(dir, 'goals.json'), '--prompts', join(dir, 'owner-prompts.md'), '--dry-run']);
      };
      const aged = { generated_at: '2026-10-20T10:00:00Z', focus_areas: [{ rank: 1, title: 'Old', goal: 'Old work.', matches: null, evidence: [{ at: '2026-09-02 09:00', quote: 'older words' }] }] };
      // Newer prompts exist, but none was quoted: the saved goal's only quote is older than the window.
      const later = save('# Owner prompts\n\n## 2026-10-20 10:00 · claude · repo\nsession `a`\n\nunrelated words\n', aged);
      expect(later.stderr.toString()).toBe('');
      expect(later.exitCode).toBe(0);
      const output = JSON.parse(later.stdout.toString());
      expect(output.writes).toHaveLength(1);
      expect(output.writes[0]).toMatchObject({ generated_at: '2026-10-20T10:00:00Z', status: 'open' });
      // No prompts in the window at all: every quote is outside it.
      expect(save('# Owner prompts\n', aged).exitCode).toBe(0);
      expect(save('# Owner prompts\n', { focus_areas: [], asks: [], rules: [] }).exitCode).toBe(0);
      // An answer with no goals at all, while prompts exist, is still refused.
      expect(save('# Owner prompts\n\n## 2026-10-20 10:00 · claude · repo\nsession `a`\n\nunrelated words\n', { focus_areas: [], asks: [], rules: [] }).exitCode).not.toBe(0);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('drops a carried-forward quote that no longer matches, but still refuses a new one', () => {
    const dir = mkdtempSync(join(tmpdir(), 'save-goals-'));
    try {
      writeFileSync(join(dir, 'owner-prompts.md'), '# Owner prompts\n\n## 2026-10-20 10:00 · claude · repo\nsession `a`\n\nship the cards  today\n\n---\n\n## 2026-10-21 09:00 · claude · repo\nsession `a`\n\nfix the login\n');
      const save = (goals: unknown) => {
        writeFileSync(join(dir, 'goals.json'), JSON.stringify(goals));
        return spawnPython([join(SKILLS, 'owner-goals', 'scripts', 'save_goals.py'), '--goals', join(dir, 'goals.json'), '--prompts', join(dir, 'owner-prompts.md'), '--carried-before', '2026-10-21 00:00', '--dry-run']);
      };
      // Saved before the export stripped <private>: the quote held the private words.
      const result = save({ asks: [
        { rank: 1, title: 'Cards', focus_area: null, evidence: [{ at: '2026-10-20 10:00', quote: 'ship the cards key sk-123 today' }] },
        { rank: 2, title: 'Login', focus_area: null, evidence: [{ at: '2026-10-21 09:00', quote: 'fix the login' }] },
      ] });
      expect(result.stderr.toString()).toBe('');
      expect(result.exitCode).toBe(0);
      expect(JSON.parse(result.stdout.toString()).writes.slice(1).map((write: { task: string }) => write.task)).toEqual(['Ask: Login']);
      expect(save({ asks: [{ title: 'Made up', focus_area: null, evidence: [{ at: '2026-10-21 09:00', quote: 'never typed' }] }] }).exitCode).not.toBe(0);
      // An update stays strict for its new quotes: one bad new quote beside a good one still refuses the save.
      expect(save({ asks: [
        { rank: 1, title: 'Login', focus_area: null, evidence: [{ at: '2026-10-21 09:00', quote: 'fix the login' }] },
        { rank: 2, title: 'Made up', focus_area: null, evidence: [{ at: '2026-10-21 09:00', quote: 'never typed' }] },
      ] }).exitCode).not.toBe(0);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('drops unverifiable quotes from a fresh answer, and items left without one, but refuses when none verify', () => {
    const dir = mkdtempSync(join(tmpdir(), 'save-goals-'));
    try {
      writeFileSync(join(dir, 'owner-prompts.md'), '# Owner prompts\n\n## 2026-10-20 10:00 · claude · repo\nsession `a`\n\nship the cards today\n\n---\n\n## 2026-10-21 09:00 · claude · repo\nsession `a`\n\nfix the login\n');
      const save = (goals: unknown) => {
        writeFileSync(join(dir, 'goals.json'), JSON.stringify(goals));
        return spawnPython([join(SKILLS, 'owner-goals', 'scripts', 'save_goals.py'), '--goals', join(dir, 'goals.json'), '--prompts', join(dir, 'owner-prompts.md'), '--dry-run']);
      };
      const result = save({
        focus_areas: [{ rank: 1, title: 'Cards', goal: 'Ship the cards.', matches: null, evidence: [{ at: '2026-10-20 10:00', quote: 'ship the cards' }, { at: '2026-10-20 10:00', quote: 'never typed' }] }],
        asks: [
          { rank: 1, title: 'Login', focus_area: null, evidence: [{ at: '2026-10-21 09:00', quote: 'fix the login' }, { at: '2026-10-21 09:00', quote: 'never typed' }] },
          { rank: 2, title: 'Made up', focus_area: null, evidence: [{ at: '2026-10-20 10:00', quote: 'never typed' }] },
        ],
        rules: [{ when: '', then: 'Fix login first.', evidence: [{ at: '2026-10-21 09:00', quote: 'fix the login' }, { at: '2026-10-21 09:00', quote: 'never typed' }] }],
      });
      expect(result.stderr.toString()).toBe('');
      expect(result.exitCode).toBe(0);
      const output = JSON.parse(result.stdout.toString());
      expect(output.writes.slice(1).map((write: { task: string; evidence: string }) => [write.task, write.evidence])).toEqual([
        ['Focus area: Cards', '2026-10-20 10:00 | ship the cards'],
        ['Ask: Login', '2026-10-21 09:00 | fix the login'],
      ]);
      expect(output.rules[0].quotes).toEqual([{ quote: 'fix the login', at: expect.any(String) }]);
      expect(output.dropped_unverified_quotes).toEqual([
        'Cards: 2026-10-20 10:00', 'Login: 2026-10-21 09:00', 'Made up: 2026-10-20 10:00', 'Fix login first.: 2026-10-21 09:00',
      ]);
      const refused = save({ asks: [{ title: 'Made up', focus_area: null, evidence: [{ at: '2026-10-20 10:00', quote: 'never typed' }] }] });
      expect(refused.exitCode).not.toBe(0);
      expect(refused.stderr.toString()).toContain('every item was dropped with them');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('save_goals.py: focus areas, asks and rules', () => {
  const PROMPTS = '# Owner prompts\n\n## 2026-10-20 10:00 · claude · repo\nsession `a`\n\nship the viewer cards and keep it live\n\n---\n\n## 2026-10-21 09:00 · claude · repo\nsession `a`\n\nnever make me publish anything myself\n';
  const quote = (at: string, words: string) => [{ at, quote: words }];
  const answer = {
    generated_at: '2026-10-21T09:30:00-07:00', human_summary: 'Viewer work.',
    focus_areas: [{ rank: 1, title: 'Viewer', goal: 'A live view of my work.', matches: null, latest_at: '2026-10-20 10:00', times_asked: 2, evidence: quote('2026-10-20 10:00', 'keep it live') }],
    asks: [{ rank: 1, title: 'Viewer cards', focus_area: 'Viewer', latest_at: '2026-10-20 10:00', times_asked: 1, evidence: quote('2026-10-20 10:00', 'ship the viewer cards') }],
    rules: [{ when: 'work is approved', then: 'Carry it through release without the owner publishing.', latest_at: '2026-10-21 09:00', times_asked: 1, evidence: quote('2026-10-21 09:00', 'never make me publish anything myself') }],
  };
  const withDir = async (work: (dir: string) => Promise<void> | void) => {
    const dir = scratchDir('save-goals-kinds');
    try { writeFileSync(join(dir, 'owner-prompts.md'), PROMPTS); await work(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
  };
  const dryRun = (dir: string, goals: unknown) => {
    writeFileSync(join(dir, 'goals.json'), JSON.stringify(goals));
    return spawnPython([join(SKILLS, 'owner-goals', 'scripts', 'save_goals.py'), '--goals', join(dir, 'goals.json'), '--prompts', join(dir, 'owner-prompts.md'), '--dry-run']);
  };

  it('writes goal_kind focus-area and ask only, and hands rules to My Rules instead of owner-goals', () => withDir((dir) => {
    const result = dryRun(dir, answer);
    expect(result.stderr.toString()).toBe('');
    const output = JSON.parse(result.stdout.toString());
    expect(output.writes.slice(1).map((write: Record<string, unknown>) => [write.task, write.goal_kind])).toEqual([['Focus area: Viewer', 'focus-area'], ['Ask: Viewer cards', 'ask']]);
    expect(output.writes[1]).toMatchObject({ goal: 'A live view of my work.' });
    expect(output.writes[2]).toMatchObject({ focus_area: 'Viewer' });
    expect(output.focus_areas).toEqual({ areas: [{ name: 'Viewer', goal: 'A live view of my work.', rank: 1, matches: null, evidence: 'From your prompts: asked 2 times, latest 2026-10-20 10:00.' }] });
    expect(output.rules).toMatchObject([{ preference: 'Carry it through release without the owner publishing.', when: 'work is approved', source: 'owner-goals', quotes: [{ quote: 'never make me publish anything myself' }] }]);
  }));

  it('retains exact project and file conditions and refuses malformed rules before saving', () => withDir((dir) => {
    const scope = { scopeTier: 'project', scopeName: 'repo', when: 'files: src/foo/**, tests/*.ts' };
    const run = (fields: object) => dryRun(dir, { ...answer, rules: [{ ...answer.rules[0], ...scope, ...fields }] });
    const checked = JSON.parse(run({}).stdout.toString());
    expect(checked.rules[0]).toMatchObject(scope);
    const repeated = JSON.parse(run({ times_asked: 42, evidence: [...answer.rules[0].evidence, ...answer.rules[0].evidence] }).stdout.toString());
    expect(repeated.rules[0].supportCount).toBe(1);
    expect(checked.goals.rules[0]).toMatchObject(scope);
    for (const fields of [{ scopeTier: 'typo' }, { scopeTier: undefined }, { scopeTier: null }, { scopeName: ' ' },
      { scopeName: 'Everywhere' }, { scopeName: 'a'.repeat(81) }, { scopeTier: 'situation' }, { when: 'files: /src/**' },
      { when: 'files: ../src/**' }, { when: 'files: src/** when editing' }, { when: 'files: src/**, ' }]) {
      const result = run(fields);
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr.toString()).toContain('rule ');
    }
  }));

  it('saves a rule from before rules had a scope exactly as it was', () => withDir((dir) => {
    const when = 'files: are renamed, moved or deleted, ' + 'or anything else in the repository changes its path '.repeat(5);
    const result = dryRun(dir, { ...answer, rules: [{ ...answer.rules[0], when }] });
    expect(result.stderr.toString()).toBe('');
    expect(JSON.parse(result.stdout.toString()).rules[0]).toMatchObject({ when: when.trim() });
    expect(JSON.parse(result.stdout.toString()).rules[0].scopeTier).toBeUndefined();
  }));

  it('cannot use a quote from another project in the same minute', () => withDir((dir) => {
    writeFileSync(join(dir, 'owner-prompts.md'), PROMPTS + '\n## 2026-10-21 09:00 · codex · other\nsession `b`\n\nAlways run checks.\n');
    const run = (scopeName: string) => dryRun(dir, { rules: [{ ...answer.rules[0], scopeTier: 'project', scopeName }] });
    expect(run('repo').exitCode).toBe(0);
    expect(run('other').exitCode).not.toBe(0);
    expect(run('invented').exitCode).not.toBe(0);
  }));

  it('refuses the old priorities shape, an area without matches or goal, and an ask under an area the answer does not have', () => withDir((dir) => {
    const refused = (goals: unknown, reason: string) => {
      const result = dryRun(dir, goals);
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr.toString()).toContain(reason);
    };
    refused({ priorities: answer.focus_areas, open_asks: [] }, 'the old shape');
    refused({ ...answer, focus_areas: [{ ...answer.focus_areas[0], matches: undefined }] }, '"matches" must be');
    refused({ ...answer, focus_areas: [{ ...answer.focus_areas[0], goal: '' }] }, 'one-sentence "goal"');
    refused({ ...answer, asks: [{ ...answer.asks[0], focus_area: 'Releases' }] }, "focus_area 'Releases' is not a title");
    refused({ ...answer, rules: [{ ...answer.rules[0], then: 'x'.repeat(201) }] }, 'a "then" of 1-200');
  }));

  it('saves: a new area as a My Focus suggestion, asks under its id, and rules as My Rules suggestions beside the story\'s own', () => withDir(async (dir) => {
    const worker = fakeOwnerGoalsWorker(join(dir, 'data'));
    try {
      const ledgerDir = join(dir, 'ledger');
      mkdirSync(ledgerDir);
      const storyOwn = { preference: 'Keep the existing design.', kind: 'directive', supportCount: 2, quotes: [] };
      writeFileSync(join(ledgerDir, 'story.json'), JSON.stringify({ narrative: 'The story.', writtenAt: '2026-10-20T00:00:00Z', preferences: [storyOwn, { preference: 'An old owner-goals rule.', source: 'owner-goals', quotes: [] }] }));
      writeFileSync(join(dir, 'goals.json'), JSON.stringify(answer));
      const result = await worker.run(['--goals', join(dir, 'goals.json'), '--prompts', join(dir, 'owner-prompts.md'), '--ledger-dir', ledgerDir]);
      expect(result.stderr).toBe('');
      expect(result.exitCode).toBe(0);
      const [area] = worker.focusAreas();
      expect(area).toMatchObject({ name: 'Viewer', goal: 'A live view of my work.', status: 'suggested', source: 'owner-goals', decidedBy: 'system', priorityRank: 1 });
      expect(area.focusAreaId).toMatch(/^fa_[0-9a-f]{12}$/);
      const goals = worker.state().lists.find((list: { name: string }) => list.name === 'owner-goals').tasks;
      expect(goals.map((task: { name: string; fields: Record<string, unknown> }) => [task.name, task.fields.goal_kind, task.fields.focus_area_id]))
        .toEqual([['Focus area: Viewer', 'focus-area', area.focusAreaId], ['Ask: Viewer cards', 'ask', area.focusAreaId]]);
      const story = JSON.parse(readFileSync(join(ledgerDir, 'story.json'), 'utf8'));
      expect(story.narrative).toBe('The story.');
      expect(story.preferences.map((preference: { preference: string }) => preference.preference)).toEqual(['Keep the existing design.', 'Carry it through release without the owner publishing.']);
      // My Rules shows it as a suggested rule with its own when.
      const rules = buildRules({ lists: [] }, { story, progress: {} }).rules;
      expect(rules.find((rule: { then: string }) => rule.then.startsWith('Carry'))).toMatchObject({ when: 'work is approved', status: 'suggested', setBy: 'learned', source: 'owner-goals' });
    } finally { worker.stop(); }
  }));

  it.each(['local', 'shared'])('saves %s rules into the data directory named in home settings', (mode) => withDir(async (home) => {
    const base = join(home, '.claude-mem');
    const active = join(home, 'memory data');
    const homeStory = join(base, 'work-view', 'story.json');
    const activeStory = join(active, 'work-view', 'story.json');
    const stale = JSON.stringify({ narrative: 'Stale home story.' });
    mkdirSync(join(base, 'work-view'), { recursive: true });
    mkdirSync(join(active, 'work-view'), { recursive: true });
    writeFileSync(homeStory, stale);
    writeFileSync(activeStory, JSON.stringify({ narrative: 'Active story.' }));
    writeFileSync(join(home, 'goals.json'), JSON.stringify(answer));
    const sharedWrites: unknown[] = [];
    const worker = fakeOwnerGoalsWorker(active, {
      shared: mode === 'shared',
      afterWrite: (phase, value) => { if (phase === 'rules') sharedWrites.push(value); },
    });
    try {
      writeFileSync(join(base, 'settings.json'), '\uFEFF' + JSON.stringify({ env: {
        CLAUDE_MEM_DATA_DIR: process.platform === 'win32' ? '~\\memory data' : '~/memory data',
        CLAUDE_MEM_WORKER_PORT: Number(worker.env.CLAUDE_MEM_WORKER_PORT),
      } }));
      writeFileSync(join(active, 'settings.json'), JSON.stringify({ CLAUDE_MEM_WORKER_PORT: 1 }));
      const result = await worker.run(['--goals', join(home, 'goals.json'), '--prompts', join(home, 'owner-prompts.md')], {
        HOME: home, USERPROFILE: home, CLAUDE_MEM_DATA_DIR: '', CLAUDE_MEM_WORKER_HOST: '', CLAUDE_MEM_WORKER_PORT: '',
      });
      expect(result.stderr).toBe('');
      expect(result.exitCode).toBe(0);
      expect(JSON.parse(result.stdout).rules_file).toBe(activeStory);
      expect(readFileSync(homeStory, 'utf8')).toBe(stale);
      const story = JSON.parse(readFileSync(activeStory, 'utf8'));
      expect(story).toMatchObject({ narrative: 'Active story.', preferences: [{ source: 'owner-goals' }] });
      expect(sharedWrites).toEqual(mode === 'shared' ? [story] : []);
      const rules = buildRules({ lists: [] }, { story, progress: {} }).rules;
      expect(rules).toContainEqual(expect.objectContaining({ then: answer.rules[0].then, status: 'suggested' }));
    } finally { worker.stop(); }
  }));

  it('refuses before writing anything: an oversized ask, an over-long area evidence line, an unknown match', () => withDir(async (dir) => {
    const worker = fakeOwnerGoalsWorker(join(dir, 'data'));
    try {
      const args = ['--goals', join(dir, 'goals.json'), '--prompts', join(dir, 'owner-prompts.md'), '--ledger-dir', join(dir, 'ledger')];
      for (const [goals, reason] of [
        [{ ...answer, asks: [{ ...answer.asks[0], title: 'x'.repeat(241) }] }, 'a title of at most 240'],
        [{ ...answer, focus_areas: [{ ...answer.focus_areas[0], latest_at: 'y'.repeat(300) }] }, 'longer than 300 characters'],
        [{ ...answer, focus_areas: [{ ...answer.focus_areas[0], matches: 'fa_000000000000' }] }, 'not a saved focus area'],
      ] as const) {
        writeFileSync(join(dir, 'goals.json'), JSON.stringify(goals));
        const result = await worker.run(args);
        // Exit 1: a refusal the model can fix, with nothing written.
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain(reason);
        expect(worker.rows).toEqual([]);
      }
    } finally { worker.stop(); }
  }));

  it('a failure after the first write exits 3, so the refresh never asks again and writes the areas twice', () => withDir(async (dir) => {
    const worker = fakeOwnerGoalsWorker(join(dir, 'data'), { refuseOwnerGoalsWrites: true });
    try {
      writeFileSync(join(dir, 'goals.json'), JSON.stringify(answer));
      const result = await worker.run(['--goals', join(dir, 'goals.json'), '--prompts', join(dir, 'owner-prompts.md'), '--ledger-dir', join(dir, 'ledger')]);
      expect(result.exitCode).toBe(3);
      expect(result.stderr).toContain('503');
      expect(worker.focusAreas()).toHaveLength(1);
    } finally { worker.stop(); }
  }));
});

describe('export_owner_prompts.py', () => {
  it.each([
    ['a nested folder', 'docs/goals', '/docs/goals/\n'],
    ['a folder with brackets in its name', 'docs/goals[2026]', '/docs/goals\\[2026\\]/\n'],
    ['the repository root', '.', ''],
  ])('keeps only the prompts out of git, never other project files, when --out is %s', (_where, out, ignored) => {
    const home = scratchDir('export-owner-exclude');
    try {
      Bun.spawnSync(['git', 'init', '-q', home]);
      const exclude = join(home, '.git', 'info', 'exclude');
      mkdirSync(join(home, '.git', 'info'), { recursive: true });
      writeFileSync(exclude, '');
      const result = spawnPython([join(SKILLS, 'owner-goals', 'scripts', 'export_owner_prompts.py'), '--out', join(home, out), '--days', '1'], { env: { HOME: home, USERPROFILE: home } });
      expect(result.exitCode).toBe(0);
      expect(readFileSync(exclude, 'utf8').trimStart()).toBe(ignored);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('leaves text the owner marked private out of the exported prompts', () => {
    const home = mkdtempSync(join(tmpdir(), 'export-owner-home-'));
    try {
      const projectDir = join(home, '.claude', 'projects', '-repo');
      mkdirSync(projectDir, { recursive: true });
      const typed = (uuid: string, text: string) => JSON.stringify({ type: 'user', uuid, sessionId: 'session-1', timestamp: new Date().toISOString(), entrypoint: 'cli', origin: { kind: 'human' }, message: { content: text } });
      writeFileSync(join(projectDir, 'session-1.jsonl'), [
        typed('u1', 'ship the cards <private>key sk-123</private> today · İstanbul 🚀'),
        typed('u2', '<private>only a secret</private>'),
        typed('u3', 'explain how <private> works'),
      ].join('\n') + '\n');
      const out = join(home, 'out');
      const result = spawnPython([join(SKILLS, 'owner-goals', 'scripts', 'export_owner_prompts.py'), '--out', out, '--days', '1'], { env: { ...process.env, HOME: home, USERPROFILE: home, CODEX_HOME: '' } });
      expect(result.exitCode).toBe(0);
      const exported = readFileSync(join(out, 'owner-prompts.md'), 'utf8');
      expect(exported).not.toContain('sk-123');
      expect(exported).not.toContain('only a secret');
      expect(exported).toContain('ship the cards  today · İstanbul 🚀');
      expect(exported).toContain('explain how <private> works');
      expect(JSON.parse(result.stdout.toString().trim().split('\n').pop()!).owner_prompts).toBe(2);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it.each([
    ['uppercase', 'ship it <PRIVATE>key sk-123</PRIVATE> today', 'ship it  today'],
    ['capitalized', 'ship it <Private>key sk-123</Private> today', 'ship it  today'],
    ['mismatched-case', 'ship it <PRIVATE>key sk-123</private> today', 'ship it  today'],
    ['unclosed capitalized', 'explain how <Private> works', 'explain how <Private> works'],
  ])('treats a private tag like its lowercase form: %s', (_label, text, kept) => {
    const home = mkdtempSync(join(tmpdir(), 'export-owner-home-'));
    try {
      const projectDir = join(home, '.claude', 'projects', '-repo');
      mkdirSync(projectDir, { recursive: true });
      writeFileSync(join(projectDir, 'session-1.jsonl'), JSON.stringify({ type: 'user', uuid: 'u1', sessionId: 'session-1', timestamp: new Date().toISOString(), entrypoint: 'cli', origin: { kind: 'human' }, message: { content: text } }) + '\n');
      const out = join(home, 'out');
      const result = spawnPython([join(SKILLS, 'owner-goals', 'scripts', 'export_owner_prompts.py'), '--out', out, '--days', '1'], { env: { ...process.env, HOME: home, USERPROFILE: home, CODEX_HOME: '' } });
      expect(result.exitCode).toBe(0);
      expect(readFileSync(join(out, 'owner-prompts.md'), 'utf8')).toContain(kept);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('keeps distinct Codex turns that share a timestamp and opening', () => {
    const home = mkdtempSync(join(tmpdir(), 'export-owner-home-'));
    try {
      const sessionDir = join(home, '.codex', 'sessions', '2026', '10', '01');
      mkdirSync(sessionDir, { recursive: true });
      const timestamp = new Date().toISOString();
      const sharedOpening = 'a shared prompt opening '.repeat(10);
      const turn = (id: string, text: string) => JSON.stringify({ type: 'response_item', timestamp, payload: { type: 'message', role: 'user', id, content: [{ type: 'input_text', text }] } });
      writeFileSync(join(sessionDir, 'rollout-a.jsonl'), [
        JSON.stringify({ type: 'session_meta', payload: { id: 'session-a', source: 'cli', cwd: '/repo' } }),
        turn('first', `${sharedOpening}first ending`),
        turn('second', `${sharedOpening}second ending`),
      ].join('\n') + '\n');
      const result = spawnPython([join(SKILLS, 'owner-goals', 'scripts', 'export_owner_prompts.py'), '--out', join(home, 'out'), '--days', '1'], { env: { ...process.env, HOME: home, USERPROFILE: home, CODEX_HOME: '' } });
      expect(result.exitCode).toBe(0);
      expect(JSON.parse(result.stdout.toString().trim().split('\n').pop()!).owner_prompts).toBe(2);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('reads Claude Code and Codex records with whitespace in their JSON', () => {
    const home = mkdtempSync(join(tmpdir(), 'export-owner-home-'));
    try {
      const timestamp = new Date().toISOString();
      const projectDir = join(home, '.claude', 'projects', '-repo');
      mkdirSync(projectDir, { recursive: true });
      writeFileSync(join(projectDir, 'session-1.jsonl'), JSON.stringify({ type: 'user', uuid: 'u1', sessionId: 'session-1', timestamp, entrypoint: 'cli', origin: { kind: 'human' }, message: { content: 'claude spaced prompt' } }).replace('"type":"user"', '"type" :\t"user"') + '\n');
      const sessionDir = join(home, '.codex', 'sessions', '2026', '10', '01');
      mkdirSync(sessionDir, { recursive: true });
      writeFileSync(join(sessionDir, 'rollout-a.jsonl'), [
        JSON.stringify({ type: 'session_meta', payload: { id: 'session-a', source: 'cli', cwd: '/repo' } }),
        JSON.stringify({ type: 'response_item', timestamp, payload: { type: 'message', role: 'user', id: 'first', content: [{ type: 'input_text', text: 'codex tabbed prompt' }] } }).replace('"role":"user"', '"role" :\t"user"'),
      ].join('\n') + '\n');
      const out = join(home, 'out');
      const result = spawnPython([join(SKILLS, 'owner-goals', 'scripts', 'export_owner_prompts.py'), '--out', out, '--days', '1'], { env: { ...process.env, HOME: home, USERPROFILE: home, CODEX_HOME: '', CLAUDE_CONFIG_DIR: '' } });
      expect(result.exitCode).toBe(0);
      const exported = readFileSync(join(out, 'owner-prompts.md'), 'utf8');
      expect(exported).toContain('claude spaced prompt');
      expect(exported).toContain('codex tabbed prompt');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('reads transcripts from CLAUDE_CONFIG_DIR and dates them in local time across daylight saving', () => {
    const home = mkdtempSync(join(tmpdir(), 'export-owner-home-'));
    try {
      const projectDir = join(home, 'custom-claude', 'projects', '-repo');
      mkdirSync(projectDir, { recursive: true });
      writeFileSync(join(projectDir, 'session-1.jsonl'), JSON.stringify({ type: 'user', uuid: 'u1', sessionId: 'session-1', timestamp: '2026-07-15T12:00:00.000Z', entrypoint: 'cli', origin: { kind: 'human' }, message: { content: 'summer prompt' } }) + '\n');
      const out = join(home, 'out');
      const result = spawnPython([join(SKILLS, 'owner-goals', 'scripts', 'export_owner_prompts.py'), '--out', out, '--start', '2026-07-14', '--end', '2026-07-16'], {
        env: { ...process.env, HOME: home, USERPROFILE: home, CODEX_HOME: '', CLAUDE_CONFIG_DIR: join(home, 'custom-claude'), TZ: 'America/New_York' },
      });
      expect(result.stderr.toString()).toBe('');
      // 12:00 UTC is 08:00 in New York during daylight saving time (EDT, UTC-4).
      expect(readFileSync(join(out, 'owner-prompts.md'), 'utf8')).toContain('## 2026-07-15 08:00 · claude · -repo');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('leaves out messages Codex sends as the user', () => {
    const home = mkdtempSync(join(tmpdir(), 'export-owner-home-'));
    try {
      const sessionDir = join(home, '.codex', 'sessions', '2026', '10', '01');
      mkdirSync(sessionDir, { recursive: true });
      const timestamp = new Date().toISOString();
      const turn = (id: string, ...texts: string[]) => JSON.stringify({ type: 'response_item', timestamp, payload: { type: 'message', role: 'user', id, content: texts.map(text => ({ type: 'input_text', text })) } });
      writeFileSync(join(sessionDir, 'rollout-a.jsonl'), [
        JSON.stringify({ type: 'session_meta', timestamp, payload: { id: 'a', source: 'vscode', cwd: '/repo' } }),
        turn('1', '<recommended_plugins>\nplugin list\n</recommended_plugins>', '# AGENTS.md instructions\n\n<INSTRUCTIONS>\nproject rules\n</INSTRUCTIONS>'),
        turn('2', '<heartbeat>\n<instructions>\nscheduled check\n</instructions>\n</heartbeat>'),
        turn('3', '<codex_internal_context source="goal">\ngoal reminder\n</codex_internal_context>'),
        turn('4', '<external_codex_apps_open_page>{"page_id":null}</external_codex_apps_open_page>'),
        turn('5', '<codex_delegation>\n<input>delegated task</input>\n</codex_delegation>'),
        turn('6', '<heartbeat>\npasted check\n</heartbeat>\nwhy did this run twice?'),
      ].join('\n') + '\n');
      const out = join(home, 'out');
      const result = spawnPython([join(SKILLS, 'owner-goals', 'scripts', 'export_owner_prompts.py'), '--out', out, '--days', '1'], { env: { ...process.env, HOME: home, USERPROFILE: home, CODEX_HOME: '', CLAUDE_CONFIG_DIR: '' } });
      expect(result.stderr.toString()).toBe('');
      expect(JSON.parse(result.stdout.toString().trim().split('\n').pop()!).owner_prompts).toBe(1);
      expect(readFileSync(join(out, 'owner-prompts.md'), 'utf8')).toContain('why did this run twice?');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('leaves out the prompts a forked Codex thread copied from its parent', () => {
    const home = mkdtempSync(join(tmpdir(), 'export-owner-home-'));
    try {
      const sessionDir = join(home, '.codex', 'sessions', '2026', '10', '01');
      mkdirSync(sessionDir, { recursive: true });
      const timestamp = new Date().toISOString();
      const meta = (id: string, version: string) => JSON.stringify({ type: 'session_meta', timestamp, payload: { id, forked_from_id: 'parent', cli_version: version, source: 'cli', cwd: '/repo' } });
      const settings = (id: string) => JSON.stringify({ type: 'event_msg', timestamp, payload: { type: 'thread_settings_applied', thread_id: id } });
      const turn = (id: string, text: string) => JSON.stringify({ type: 'response_item', timestamp, payload: { type: 'message', role: 'user', id, content: [{ type: 'input_text', text }] } });
      writeFileSync(join(sessionDir, 'rollout-a.jsonl'), [
        meta('child', '0.160.0'), settings('parent'), turn('old', 'the old parent task'), settings('child'), turn('new', 'the new child task'),
      ].join('\n') + '\n');
      // Codex before 0.154.0 wrote no settings event to end the copy, so every prompt stays.
      writeFileSync(join(sessionDir, 'rollout-b.jsonl'), [meta('legacy', '0.153.0'), turn('kept', 'a prompt from an older Codex')].join('\n') + '\n');
      const out = join(home, 'out');
      const result = spawnPython([join(SKILLS, 'owner-goals', 'scripts', 'export_owner_prompts.py'), '--out', out, '--days', '1'], { env: { ...process.env, HOME: home, USERPROFILE: home, CODEX_HOME: '', CLAUDE_CONFIG_DIR: '' } });
      expect(result.stderr.toString()).toBe('');
      const exported = readFileSync(join(out, 'owner-prompts.md'), 'utf8');
      expect(exported).not.toContain('the old parent task');
      expect(exported).toContain('the new child task');
      expect(exported).toContain('a prompt from an older Codex');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('reads Codex sessions from CODEX_HOME', () => {
    const home = mkdtempSync(join(tmpdir(), 'export-owner-home-'));
    try {
      const sessionDir = join(home, 'custom-codex[1]', 'sessions', '2026', '10', '01');
      mkdirSync(sessionDir, { recursive: true });
      writeFileSync(join(sessionDir, 'rollout-a.jsonl'), [
        JSON.stringify({ type: 'session_meta', payload: { id: 'session-a', source: 'cli', cwd: '/repo' } }),
        JSON.stringify({ type: 'response_item', timestamp: new Date().toISOString(), payload: { type: 'message', role: 'user', id: 'first', content: [{ type: 'input_text', text: 'codex home prompt' }] } }),
      ].join('\n') + '\n');
      const out = join(home, 'out');
      const result = spawnPython([join(SKILLS, 'owner-goals', 'scripts', 'export_owner_prompts.py'), '--out', out, '--days', '1'], {
        env: { HOME: home, USERPROFILE: home, CODEX_HOME: join(home, 'custom-codex[1]') },
      });
      expect(result.stderr.toString()).toBe('');
      expect(readFileSync(join(out, 'owner-prompts.md'), 'utf8')).toContain('codex home prompt');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('exports the same prompts after a Codex session is archived', () => {
    const home = scratchDir('export-owner-archived');
    try {
      const live = join(home, '.codex', 'sessions', '2026', '10', '01');
      const archive = join(home, '.codex', 'archived_sessions');
      mkdirSync(live, { recursive: true });
      mkdirSync(archive, { recursive: true });
      const agentText = 'Implement the repository change with complete verification, then explain the exact outcome and the remaining limitations. '.repeat(3).trim();
      const message = (secondsAgo: number, role: 'user' | 'assistant', text: string) => ({
        type: 'response_item', timestamp: new Date(Date.now() - secondsAgo * 1000).toISOString(),
        payload: { type: 'message', role, id: `${role}-${secondsAgo}`, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] },
      });
      const session = (id: string, records: object[]) => writeFileSync(join(live, `rollout-${id}.jsonl`),
        [{ type: 'session_meta', payload: { id, source: 'cli', cwd: '/repo' } }, ...records].map(record => JSON.stringify(record)).join('\n') + '\n');
      session('planning', [message(120, 'user', 'plan the release'), message(60, 'assistant', agentText)]);
      session('working', [message(30, 'user', agentText)]);

      const exported = () => {
        const out = join(home, 'out');
        const result = spawnPython([join(SKILLS, 'owner-goals', 'scripts', 'export_owner_prompts.py'), '--out', out, '--days', '1'], { env: { HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: '' } });
        expect(result.stderr.toString()).toBe('');
        return ['owner-prompts.md', 'excluded-agent-written-prompts.md'].map(file => readFileSync(join(out, file), 'utf8'));
      };
      const before = exported();
      expect(before[0]).toContain('plan the release');
      expect(before[0]).not.toContain(agentText);
      expect(before[1]).toContain(agentText);

      const [from, to] = [join(live, 'rollout-planning.jsonl'), join(archive, 'rollout-planning.jsonl')];
      renameSync(from, to);
      expect(exported()).toEqual(before);
      copyFileSync(to, from); // in both folders: read once
      expect(exported()).toEqual(before);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  // The same cases as tests/services/prompt-import/tool-input-encoding.test.ts, for the setup import's port of this script.
  describe('prompts an agent wrote in a tool call', () => {
    const WINDOWS = String.raw`Review C:\new\tasks\report.txt, keep the exact file name, verify the outcome and record every remaining limitation. `.repeat(3).trim();
    const TAB = 'Implement the\trepository change with complete verification, then explain the exact outcome and remaining limitations. '.repeat(3).trim();
    const QUOTED = 'Fix the "Save" button.\nVerify the exact requested outcome and explain each remaining limitation for the reviewer. '.repeat(3).trim();
    const LITERAL = String.raw`Keep \n and \" as literal characters in the output, then verify the exact requested outcome and remaining limitations. `.repeat(3).trim();
    const escapeNonAscii = (json: string) => json.replace(/[^\x00-\x7f]/g, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);

    const exportCounts = (agent: 'claude' | 'codex', toolCall: object, prompt: string) => {
      const home = scratchDir('export-owner-tool-input');
      try {
        const wrote = new Date(Date.now() - 60_000).toISOString(), typed = new Date().toISOString();
        const [folder, records] = agent === 'claude' ? [['.claude', 'projects', '-repo'], [
          { type: 'assistant', timestamp: wrote, message: { content: [{ type: 'tool_use', name: 'Write', ...toolCall }] } },
          { type: 'user', uuid: 'u1', sessionId: 'session-1', timestamp: typed, entrypoint: 'cli', origin: { kind: 'human' }, message: { content: prompt } },
        ]] : [['.codex', 'sessions', '2026', '10', '01'], [
          { type: 'session_meta', payload: { id: 'session-a', source: 'cli', cwd: '/repo' } },
          { type: 'response_item', timestamp: wrote, payload: toolCall },
          { type: 'response_item', timestamp: typed, payload: { type: 'message', role: 'user', id: 'u1', content: [{ type: 'input_text', text: prompt }] } },
        ]];
        mkdirSync(join(home, ...folder), { recursive: true });
        writeFileSync(join(home, ...folder, 'session.jsonl'), records.map(record => JSON.stringify(record)).join('\n') + '\n');
        const result = spawnPython([join(SKILLS, 'owner-goals', 'scripts', 'export_owner_prompts.py'), '--out', join(home, 'out'), '--days', '1'], { env: { HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: '' } });
        expect(result.stderr.toString()).toBe('');
        const { owner_prompts: owner, excluded_agent_written: agentWritten } = JSON.parse(result.stdout.toString().trim().split('\n').pop()!);
        return { owner, agentWritten };
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    };

    describe.each([
      ['a Windows path', WINDOWS],
      ['a tab', TAB],
      ['quotes and a new line', QUOTED],
      ['literal backslashes', LITERAL],
    ])('with %s', (_what, prompt) => {
      const input = { path: 'task.md', content: prompt };
      it.each([
        ['a Claude Code tool', 'claude', { input }],
        ['a Codex function', 'codex', { type: 'function_call', arguments: JSON.stringify(input) }],
        ['a Codex custom tool', 'codex', { type: 'custom_tool_call', input: prompt }],
      ] as const)('are left out when it was %s', (_tool, agent, toolCall) => {
        expect(exportCounts(agent, toolCall, prompt)).toEqual({ owner: 0, agentWritten: 1 });
      });
    });

    it('are left out when Codex stored Unicode escapes', () => {
      const prompt = TAB.replaceAll('repository', 'r\u00e9pertoire');
      expect(exportCounts('codex', { type: 'function_call', arguments: escapeNonAscii(JSON.stringify({ content: prompt })) }, prompt)).toEqual({ owner: 0, agentWritten: 1 });
    });

    it('are not confused with a prompt that matches a custom tool input only once its literal backslashes are rewritten', () => {
      const prompt = LITERAL.replaceAll('\\n', '\n').replaceAll('\\"', '"');
      expect(exportCounts('codex', { type: 'custom_tool_call', input: LITERAL }, prompt)).toEqual({ owner: 1, agentWritten: 0 });
    });
  });
});

// The /owner-goals skill runs these scripts with plain `python3`, so Python picks the locale codec
// (cp1252 on Windows) unless each open names UTF-8. The other tests here and the worker set PYTHONUTF8.
describe('owner-goals scripts without PYTHONUTF8', () => {
  const run = (script: string, args: string[], home: string) => Bun.spawnSync([python.command, ...python.args, join(SKILLS, 'owner-goals', 'scripts', script), ...args], {
    env: { ...process.env, HOME: home, USERPROFILE: home, CODEX_HOME: '', CLAUDE_CONFIG_DIR: '', CLAUDE_MEM_DATA_DIR: join(home, 'data'), PYTHONUTF8: '0', PYTHONCOERCECLOCALE: '0', LC_ALL: 'C' },
  });
  const PROMPT = 'make the \u201cCaf\u00e9\u201d page show na\u00efve totals \u2713';

  it('exports non-ASCII prompts as UTF-8 and saves goals quoted from them', () => {
    const home = mkdtempSync(join(tmpdir(), 'owner-goals-utf8-'));
    try {
      const projectDir = join(home, '.claude', 'projects', '-repo');
      mkdirSync(projectDir, { recursive: true });
      writeFileSync(join(projectDir, 'session-1.jsonl'), JSON.stringify({ type: 'user', uuid: 'u1', sessionId: 'session-1', timestamp: new Date().toISOString(), entrypoint: 'cli', origin: { kind: 'human' }, message: { content: PROMPT } }) + '\n');
      const out = join(home, 'out');
      const exported = run('export_owner_prompts.py', ['--out', out, '--days', '1'], home);
      expect(exported.stderr.toString()).toBe('');
      const markdown = readFileSync(join(out, 'owner-prompts.md'), 'utf8');
      expect(markdown).toContain(PROMPT);
      const minute = /## (\S+ \S+) \u00b7 claude \u00b7 -repo/.exec(markdown)?.[1];
      expect(minute).toBeDefined();

      const ask = { rank: 1, title: 'Caf\u00e9 page', focus_area: null, evidence: [{ at: minute, quote: PROMPT }] };
      writeFileSync(join(out, 'owner-goals.json'), JSON.stringify({ asks: [ask] }));
      const saved = run('save_goals.py', ['--goals', join(out, 'owner-goals.json'), '--prompts', join(out, 'owner-prompts.md'), '--dry-run'], home);
      expect(saved.stderr.toString()).toBe('');
      expect(JSON.parse(saved.stdout.toString()).goals.asks).toMatchObject([ask]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('refuses a quote the owner never typed when the prompts file is UTF-8', () => {
    const home = mkdtempSync(join(tmpdir(), 'owner-goals-utf8-'));
    try {
      writeFileSync(join(home, 'owner-prompts.md'), `# Owner prompts\n\n## 2026-07-15 08:00 \u00b7 claude \u00b7 -repo\nsession \`session-\`\n\n${PROMPT}\n`);
      writeFileSync(join(home, 'owner-goals.json'), JSON.stringify({ asks: [{ rank: 1, title: 'Invented', focus_area: null, evidence: [{ at: '2026-07-15 08:00', quote: 'words the owner never typed' }] }] }));
      const saved = run('save_goals.py', ['--goals', join(home, 'owner-goals.json'), '--prompts', join(home, 'owner-prompts.md'), '--dry-run'], home);
      expect(saved.exitCode).toBe(1);
      expect(saved.stderr.toString()).toContain("not the owner's words");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

// Local API token mode (#5141): the worker refuses save_goals.py's requests without the token.
describe('save_goals.py local API token', () => {
  const SCRIPTS = join(SKILLS, 'owner-goals', 'scripts');
  const headersFor = (settings: Record<string, string>, env: Record<string, string> = {}) => {
    const dataDir = mkdtempSync(join(tmpdir(), 'save-goals-token-'));
    try {
      writeFileSync(join(dataDir, 'settings.json'), JSON.stringify(settings));
      const run = spawnPython(['-c', 'import json, save_goals; print(json.dumps(save_goals.local_api_token_headers()))'], {
        env: { CLAUDE_MEM_DATA_DIR: dataDir, PYTHONPATH: SCRIPTS, CLAUDE_MEM_WORKER_HOST: '', CLAUDE_MEM_WORKER_PORT: '', ...env },
      });
      expect(run.exitCode).toBe(0);
      return JSON.parse(run.stdout.toString());
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  };

  it('sends the settings.json token, trimmed, and nothing when there is none', () => {
    expect(headersFor({ CLAUDE_MEM_LOCAL_API_TOKEN: ' goals-secret ' })).toEqual({ 'X-Claude-Mem-Token': 'goals-secret' });
    expect(headersFor({})).toEqual({});
  });

  it('ignores the environment, as the worker does', () => {
    expect(headersFor({}, { CLAUDE_MEM_LOCAL_API_TOKEN: 'from-the-environment' })).toEqual({});
  });

  it('uses the local API token in the redirected settings', () => {
    const home = scratchDir('save-goals-redirected-token');
    try {
      const active = join(home, 'active');
      mkdirSync(join(home, '.claude-mem'));
      mkdirSync(active);
      writeFileSync(join(home, '.claude-mem', 'settings.json'), JSON.stringify({
        CLAUDE_MEM_DATA_DIR: active, CLAUDE_MEM_LOCAL_API_TOKEN: 'stale-home-token',
      }));
      writeFileSync(join(active, 'settings.json'), JSON.stringify({ env: { CLAUDE_MEM_LOCAL_API_TOKEN: 'active-token' } }));
      const run = spawnPython(['-c', 'import json, save_goals; print(json.dumps(save_goals.local_api_token_headers()))'], {
        env: { HOME: home, USERPROFILE: home, CLAUDE_MEM_DATA_DIR: '', PYTHONPATH: SCRIPTS, CLAUDE_MEM_WORKER_HOST: '', CLAUDE_MEM_WORKER_PORT: '' },
      });
      expect(run.exitCode).toBe(0);
      expect(JSON.parse(run.stdout.toString())).toEqual({ 'X-Claude-Mem-Token': 'active-token' });
    } finally { rmSync(home, { recursive: true, force: true }); }
  });

  it('never sends it to a worker host on another machine', () => {
    expect(headersFor({ CLAUDE_MEM_LOCAL_API_TOKEN: 'goals-secret', CLAUDE_MEM_WORKER_HOST: 'worker.example.com' })).toEqual({});
  });
});
