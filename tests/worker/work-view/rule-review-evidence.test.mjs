import test from 'node:test';
import { mkdirSync, readFileSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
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

test('a Markdown rule inside a prompt preserves evidence on both sides without absorbing the next prompt', async () => {
  const { writeOwnerPromptsFile } = await import('../../../src/services/prompt-import/owner-prompts-file.ts');
  const dir = mkdtempSync(join(tmpdir(), 'rule-break-'));
  try {
    const folder = join(dir, 'owner-goals', '2026-12-11');
    const ownerPrompts = ['Run lint.\n\n---\n\n## Checks\nAlways run tests.', 'Check the logs.'].map((text, i) => ({
      agent: 'codex', sessionId: 'conversation-' + i, cwd: '/work/web', project: 'web', text, at: Date.parse(at),
    }));
    await writeOwnerPromptsFile({ folder, scan: async () => ({ ownerPrompts, agentWritten: [] }) });
    const quotes = ['Run lint.', 'Always run tests.', 'Check the logs.'].map(quote => ({ at, quote }));
    attachRuleEvidence([{ source: 'owner-goals', quotes }], { prompts: [], sessions: [] }, undefined, dir);
    assert.deepEqual(quotes.map(q => q.conversationId), ['conversation-0', 'conversation-0', 'conversation-1']);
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

test('checks the archive even with a local folder and accepts only unique legacy prefixes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rule-source-'));
  try {
    const day = join(dir, 'owner-goals', '2026-12-11');
    mkdirSync(day, { recursive: true });
    const block = '## 2026-12-11 08:00 · Claude · org/web\nsession `1234abcd`\n\nAlways run tests';
    const epoch = new Date(2026, 11, 11, 8).getTime();
    const load = (archive, cwd) => {
      writeFileSync(join(day, 'owner-prompts.md'), archive);
      const quote = { at: new Date(epoch).toISOString(), quote: 'Always run tests' };
      const sessions = [{ id: 1, cwd, content_session_id: '1234abcd-full' }];
      const prompts = [{ id: 1, session_db_id: 1, created_at_epoch: epoch, prompt_text: quote.quote }];
      attachRuleEvidence([{ quotes: [quote] }], { sessions, prompts }, undefined, dir);
      return quote;
    };
    assert.equal(load(block, null).project, 'org/web');
    assert.equal(load(block, null).conversationId, '1234abcd-full');
    const other = block.replace('1234abcd', '8765dcba');
    for (const archive of [other, block + '\n---\n\n' + other, block + '\n---\n\n' + block]) {
      assert.equal(load(archive, '/work/web').conversationId, undefined);
      assert.equal(load(archive, '/work/web').folder, undefined);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('refreshes a cached source after export changes and respects shared prompt exclusions', async () => {
  const { SessionStore } = await import('../../../src/services/sqlite/SessionStore.ts');
  const { WorkStateSource } = await import('../../../src/services/work-view/data-source.mjs');
  const { publishSharedRecords } = await import('../../../src/services/work-view/shared-record-store.mjs');
  const { stableEvidenceRef, isSharedProjectionValue } = await import('../../../src/services/work-view/shared-projection.mjs');
  const { writeOwnerPromptsFile } = await import('../../../src/services/prompt-import/owner-prompts-file.ts');
  const dir = mkdtempSync(join(tmpdir(), 'cached-rule-source-'));
  const databasePath = join(dir, 'test.db');
  const writer = new SessionStore(databasePath);
  const reader = new WorkStateSource({ databasePath, ledgerDir: dir, localDeviceId: 'a' });
  try {
    const text = 'Always test before release.';
    const sessionId = 'example-native-id';
    const id = writer.createSDKSession(sessionId, 'org/web', text, undefined, 'claude');
    writer.saveUserPrompt(sessionId, 1, text, id);
    const prompt = writer.db.query('SELECT id, created_at_epoch FROM user_prompts').get();
    const quote = { quote: text, at: new Date(prompt.created_at_epoch).toISOString() };
    writeFileSync(join(dir, 'story.json'), JSON.stringify({ preferences: [{ preference: text, supportCount: 2, quotes: [quote] }] }));
    const read = () => reader.read({ maxActivityAgeMs: 60000 }).agentView.rules[0].quotes[0];
    assert.equal(read().conversationId, sessionId);
    const folder = join(dir, 'owner-goals', '2026-12-11');
    await writeOwnerPromptsFile({ folder, scan: async () => ({ agentWritten: [], ownerPrompts: [
      { agent: 'claude-code', cwd: '/work/web', sessionId, project: 'org/web', at: prompt.created_at_epoch, text },
    ] }) });
    assert.equal(read().folder, '/work/web');
    rmSync(join(folder, 'owner-prompt-origins.json'));
    assert.equal(read().folder, undefined);
    const ref = stableEvidenceRef(writer.db, 'prompt', prompt.id, 'a');
    publishSharedRecords(writer.db, { deviceId: 'a', project: 'repo', validateValue: isSharedProjectionValue,
      updates: [{ kind: 'exclusion', key: JSON.stringify(ref), value: { ref, opening: true } }] });
    assert.equal(read().conversationId, undefined);
    rmSync(join(folder, 'owner-prompts.md'));
    assert.equal(read().promptId, undefined);
  } finally {
    reader.close();
    writer.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a same-minute exclusion only blocks the corresponding project and conversation', async () => {
  const { writeOwnerPromptsFile } = await import('../../../src/services/prompt-import/owner-prompts-file.ts');
  const dir = mkdtempSync(join(tmpdir(), 'scoped-source-'));
  try {
    const folder = join(dir, 'owner-goals', '2026-12-11');
    const text = 'Always verify changes.';
    const sessionId = 'verified-session';
    await writeOwnerPromptsFile({ folder, scan: async () => ({ agentWritten: [], ownerPrompts: [
      { agent: 'codex', cwd: '/work/web', sessionId, project: 'org/web', at: Date.parse(at), text },
    ] }) });
    const load = (project, conversation, local = true) => {
      const quote = { quote: text, at };
      const sessions = [{ id: 1, project: 'org/web', content_session_id: sessionId },
        { id: 2, project, content_session_id: conversation }];
      const owner = { id: 11, session_db_id: 1, created_at_epoch: Date.parse(at), prompt_text: text };
      const excluded = { ...owner, id: 12, session_db_id: 2 };
      const prompts = local ? [owner] : [];
      attachRuleEvidence([{ scopeTier: 'project', scopeName: 'org/web', quotes: [quote] }],
        { sessions, prompts }, new Set([12]), dir, [...prompts, excluded]);
      return quote;
    };
    assert.equal(load('other/web', 'other-session').promptId, 11);
    assert.equal(load('org/web', 'another-session').folder, '/work/web');
    assert.equal(load('org/web', 'verified-other', false).conversationId, sessionId);
    assert.equal(load('org/web', sessionId, false).conversationId, undefined);
    rmSync(join(folder, 'owner-prompt-origins.json'));
    assert.equal(load('other/web', 'other-session').conversationId, sessionId);
    assert.equal(load('org/web', sessionId, false).conversationId, undefined);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('an excluded prompt stays excluded when its conversation now has another project name', async () => {
  const { writeOwnerPromptsFile } = await import('../../../src/services/prompt-import/owner-prompts-file.ts');
  const dir = mkdtempSync(join(tmpdir(), 'renamed-source-'));
  try {
    const text = 'Always verify changes.';
    const sessionId = 'excluded-session';
    const folder = join(dir, 'owner-goals', '2026-12-11');
    await writeOwnerPromptsFile({ folder, scan: async () => ({ agentWritten: [], ownerPrompts: [
      { agent: 'codex', cwd: '/work/web', sessionId, project: 'org/web', at: Date.parse(at), text },
    ] }) });
    const load = excludedIds => {
      const quote = { quote: text, at };
      const sessions = [{ id: 1, project: 'derived/elsewhere', storedProject: 'org/web', content_session_id: sessionId }];
      const prompt = { id: 11, session_db_id: 1, created_at_epoch: Date.parse(at), prompt_text: text };
      attachRuleEvidence([{ scopeTier: 'project', scopeName: 'org/web', quotes: [quote] }],
        { sessions, prompts: [] }, new Set(excludedIds), dir, [prompt]);
      return quote;
    };
    assert.equal(load([]).folder, '/work/web');
    assert.deepEqual(load([11]), { quote: text, at });
    rmSync(join(folder, 'owner-prompt-origins.json'));
    assert.deepEqual(load([11]), { quote: text, at });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('an export too large to read is skipped for the next one, and a missing day falls back too', () => {
  const dir = mkdtempSync(join(tmpdir(), 'large-export-'));
  try {
    const block = '## 2026-12-11 08:00 · Claude · org/web\nsession `1234abcd`\n\nAlways run tests';
    const day = name => { const path = join(dir, 'owner-goals', name); mkdirSync(path, { recursive: true }); return path; };
    writeFileSync(join(day('2026-12-11'), 'owner-prompts.md'), block);
    const large = join(day('2026-12-12'), 'owner-prompts.md');
    writeFileSync(large, block);
    truncateSync(large, 16 * 1024 * 1024 + 1);
    day('2026-12-13');
    const quote = { at: new Date(2026, 11, 11, 8).toISOString(), quote: 'Always run tests' };
    attachRuleEvidence([{ quotes: [quote] }], { prompts: [], sessions: [] }, undefined, dir);
    assert.equal(quote.conversationId, '1234abcd');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
