import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

// This workflow fires on events any commenter can trigger (`@claude` in an
// issue or review comment) and it holds CLAUDE_CODE_OAUTH_TOKEN, so every
// action it runs is pinned to a commit (#6719): the third-party one and
// actions/checkout alike (#7031).
const source = readFileSync(new URL('../../.github/workflows/claude.yml', import.meta.url), 'utf8');

const usesLines = source
  .split('\n')
  .map(line => line.trim())
  .filter(line => line.startsWith('uses:'));

const actionRefs = usesLines.map(line => line.slice('uses:'.length).trim().split(/\s+#/)[0].trim());

describe('the Claude workflow pins every action it runs', () => {
  test('it uses a third-party action', () => {
    expect(actionRefs.filter(ref => !ref.startsWith('actions/')).length).toBeGreaterThan(0);
  });

  test('every action is pinned to a full commit SHA', () => {
    expect(actionRefs.length).toBeGreaterThan(0);
    for (const ref of actionRefs) {
      expect({ ref, pinned: /^[^@\s]+@[0-9a-f]{40}$/.test(ref) }).toEqual({ ref, pinned: true });
    }
  });

  test('every pin names the tag it came from in a comment', () => {
    for (const line of usesLines) {
      expect(line).toMatch(/#\s*v\d/);
    }
  });
});
