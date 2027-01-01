import test from 'node:test';
import assert from 'node:assert/strict';
import { attachRuleEvidence } from '../../../src/services/work-view/rule-evidence.mjs';

function evidence(createdBody) {
  const quote = { quote: 'always verify changes', at: '2026-12-11T00:00:02.000Z' };
  const rule = { quotes: [quote] };
  const session = { id: 1, content_session_id: 'example-session', cwd: '/work/web', project: 'org/web' };
  const prompt = { id: 11, session_db_id: 1, created_at_epoch: createdBody, prompt_text: 'Please always  verify changes.' };
  attachRuleEvidence([rule], { sessions: [session], prompts: [prompt] }, undefined);
  return quote;
}

test('a prompt stored in legacy epoch seconds still attaches its source to a review quote', () => {
  const milliseconds = Date.parse('2026-12-11T00:00:02.000Z');
  assert.deepEqual(evidence(milliseconds), { quote: 'always verify changes', at: '2026-12-11T00:00:02.000Z',
    promptId: 11, conversationId: 'example-session', folder: '/work/web', project: 'org/web' });
  assert.deepEqual(evidence(Math.floor(milliseconds / 1000)), { quote: 'always verify changes', at: '2026-12-11T00:00:02.000Z',
    promptId: 11, conversationId: 'example-session', folder: '/work/web', project: 'org/web' });
});

test('an excluded prompt stored in legacy epoch seconds stays excluded', () => {
  const milliseconds = Date.parse('2026-12-11T00:00:02.000Z');
  const quote = { quote: 'always verify changes', at: '2026-12-11T00:00:02.000Z' };
  const rule = { quotes: [quote] };
  const session = { id: 1, content_session_id: 'example-session', cwd: '/work/web', project: 'org/web' };
  const prompt = { id: 11, session_db_id: 1, created_at_epoch: Math.floor(milliseconds / 1000), prompt_text: 'Please always  verify changes.' };
  attachRuleEvidence([rule], { sessions: [session], prompts: [prompt] }, new Set([11]));
  assert.deepEqual(quote, { quote: 'always verify changes', at: '2026-12-11T00:00:02.000Z' });
});
