import test from 'node:test';
import { mkdirSync, readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { attachRuleEvidence } from '../../../src/services/work-view/rule-evidence.mjs';
import { buildRules, ruleRowFields, renderRulesFile } from '../../../src/services/work-view/my-rules.mjs';

const at = '2026-12-11T00:00:00.000Z';
const session = { id: 1, content_session_id: 'example-session', cwd: '/work/web', project: 'org/web' };
const prompt = { id: 11, session_db_id: 1, created_at_epoch: Date.parse(at) + 2000, prompt_text: 'Please always  verify changes.' };
function review(prompts, excluded, date = at) {
  const preference = { kind: 'directive', preference: 'Verify changes.', supportCount: 2, quotes: [{ quote: 'always verify changes', at: date }] };
  const { rules } = buildRules({ lists: [] }, { story: { preferences: [preference] } });
  attachRuleEvidence(rules, { sessions: [session], prompts }, excluded);
  return rules[0];
}

test('review identifies one real local prompt without copying its paths or IDs into synced rows or instructions', () => {
  const rule = review([prompt]);
  assert.deepEqual(rule.quotes[0], { at, kind: 'directive', quote: 'always verify changes', promptId: 11,
    folder: '/work/web', project: 'org/web', conversationId: 'example-session' });
  const approved = { ...rule, status: 'on', setBy: 'approved' };
  assert.doesNotMatch(JSON.stringify(ruleRowFields(approved)), /example-session|work\/web/);
  assert.doesNotMatch(renderRulesFile([approved]).markdown, /example-session|work\/web/);
});

test('missing, ambiguous, mismatching and agent-written quotes receive no inferred provenance', () => {
  for (const rule of [review([]), review([prompt, { ...prompt, id: 12 }]),
    review([{ ...prompt, prompt_text: 'other words' }]), review([prompt], new Set([11])),
    review([prompt], undefined, '2026-12-11T00:00:03.000Z')]) {
    assert.equal(rule.quotes[0].folder, undefined);
    assert.equal(rule.quotes[0].promptId, undefined);
  }
});

test('an archived owner prompt supplies its folder label and short session ID, never a guessed path', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rule-archive-'));
  try {
    const day = join(dir, 'owner-goals', '2026-12-11');
    mkdirSync(day, { recursive: true });
    const block = '## 2026-12-11 08:00 · Claude · org/web\nsession `1234abcd`\n\nAlways run tests';
    const quote = { at: new Date(2026, 11, 11, 8).toISOString(), quote: 'Always run tests' };
    const load = content => {
      writeFileSync(join(day, 'owner-prompts.md'), content);
      const rule = { source: 'owner-goals', quotes: [{ ...quote }] };
      attachRuleEvidence([rule], { prompts: [], sessions: [] }, undefined, dir);
      return rule.quotes[0];
    };
    assert.deepEqual(load(block), { ...quote, project: 'org/web', conversationId: '1234abcd' });
    assert.deepEqual(load(block + '\n---\n\n' + block), quote);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('refresh recovers full paths locally, separates same-minute projects, and ignores stale indexes', async () => {
  const { writeOwnerPromptsFile } = await import('../../../src/services/prompt-import/owner-prompts-file.ts');
  const dir = mkdtempSync(join(tmpdir(), 'origin-'));
  try {
    const folder = join(dir, 'owner-goals', '2026-12-11');
    const ownerPrompts = ['a', 'b'].map(org => ({ agent: 'codex', sessionId: 'same-id-' + org,
      cwd: '/work/' + org + '/web', project: org + '/web', text: 'Always run a clean build.', at: Date.parse(at) }));
    const { path } = await writeOwnerPromptsFile({ folder, scan: async () => ({ ownerPrompts, agentWritten: [] }) });
    const markdown = readFileSync(path, 'utf8');
    assert.doesNotMatch(markdown, /\/work\/|same-id-a/);
    const load = scopeName => {
      const rule = { source: 'owner-goals', scopeTier: scopeName ? 'project' : 'everywhere', scopeName,
        quotes: [{ at, quote: 'Always run a clean build.' }] };
      attachRuleEvidence([rule], { sessions: [], prompts: [] }, undefined, dir);
      return rule.quotes[0];
    };
    assert.equal(load('a/web').folder, '/work/a/web');
    assert.equal(load('b/web').conversationId, 'same-id-b');
    assert.equal(load().folder, undefined);
    writeFileSync(path, markdown.replaceAll('clean build.', 'clean build. Then check the log.'));
    assert.equal(load('a/web').folder, undefined);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
