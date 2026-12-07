import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

// This workflow fires on events any commenter can trigger (`@claude` in an
// issue or review comment) and it holds CLAUDE_CODE_OAUTH_TOKEN, so the
// third-party action it runs must be pinned to a commit. actions/checkout is
// GitHub-owned and keeps its major tag, the same split deploy-install-scripts.yml
// uses (#6719).
const source = readFileSync(new URL('../../.github/workflows/claude.yml', import.meta.url), 'utf8');

const actionRefs = source
  .split('\n')
  .map(line => line.trim())
  .filter(line => line.startsWith('uses:'))
  .map(line => line.slice('uses:'.length).trim().split(/\s+#/)[0].trim());

const thirdPartyRefs = actionRefs.filter(ref => !ref.startsWith('actions/'));

describe('the Claude workflow pins the third-party action it runs', () => {
  test('it uses a third-party action', () => {
    expect(thirdPartyRefs.length).toBeGreaterThan(0);
  });

  test('every third-party action is pinned to a full commit SHA', () => {
    for (const ref of thirdPartyRefs) {
      expect({ ref, pinned: /^[^@\s]+@[0-9a-f]{40}$/.test(ref) }).toEqual({ ref, pinned: true });
    }
  });

  test('every pin names the tag it came from in a comment', () => {
    const pinnedLines = source
      .split('\n')
      .filter(line => /uses:\s*[^@\s]+@[0-9a-f]{40}/.test(line));
    expect(pinnedLines).toHaveLength(thirdPartyRefs.length);
    for (const line of pinnedLines) {
      expect(line).toMatch(/#\s*v\d/);
    }
  });
});