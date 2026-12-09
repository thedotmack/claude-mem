import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { writeWindsurfContextFile } from '../../src/services/integrations/WindsurfHooksInstaller.js';

// `.windsurf/rules/claude-mem-context.md` is prepended to every prompt Windsurf
// sends, and it is capped at 6000 characters. Cutting the string by code unit
// splits an emoji's surrogate pair, and the writer then encodes a lone half as
// UTF-8 — which has no code point for it and stores U+FFFD.
const NOTE = '*[Truncated — use MCP search for full history]*';

describe('Windsurf rules file truncation', () => {
  let workspace: string;

  beforeEach(() => {
    workspace = mkdtempSync(path.join(tmpdir(), 'windsurf-context-'));
  });

  afterEach(() => {
    rmSync(workspace, { recursive: true, force: true });
  });

  const rulesFile = () => path.join(workspace, '.windsurf', 'rules', 'claude-mem-context.md');

  it('never leaves a replacement character at the cut', () => {
    // With no pad the cut lands on a pair boundary; with one ASCII pad it lands
    // one unit later, inside the pair, which is the case that breaks.
    for (const pad of ['', 'a']) {
      writeWindsurfContextFile(workspace, pad + '😀'.repeat(4000));

      const text = readFileSync(rulesFile(), 'utf-8');
      expect(text.length).toBeLessThanOrEqual(6000);
      expect(text).toContain(NOTE);
      expect(text).not.toContain('\uFFFD');
      // The truncation note is written whole, not cut off by the budget.
      expect(text.endsWith(`${NOTE}\n`)).toBe(true);
    }
  });

  it('still fills the limit with single-unit characters', () => {
    writeWindsurfContextFile(workspace, 'é'.repeat(7000));

    const text = readFileSync(rulesFile(), 'utf-8');
    expect(text.length).toBe(6000);
    expect(text).toContain(NOTE);
    expect(text).not.toContain('\uFFFD');
  });

  it('writes a short context as-is, with no note', () => {
    writeWindsurfContextFile(workspace, 'short context');

    const text = readFileSync(rulesFile(), 'utf-8');
    expect(text).toContain('short context');
    expect(text).not.toContain(NOTE);
  });
});
