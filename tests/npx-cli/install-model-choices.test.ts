import { describe, it, expect } from 'bun:test';

import { CLAUDE_MODEL_CHOICES } from '../../src/npx-cli/commands/install.js';

describe('installer model choices (CLAUDE.md model policy)', () => {
  it('offers only the Claude Code aliases, never dated ids', () => {
    expect([...CLAUDE_MODEL_CHOICES].sort()).toEqual(['haiku', 'opus', 'sonnet']);
  });
});
