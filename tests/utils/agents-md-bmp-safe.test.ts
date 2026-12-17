import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { writeAgentsMd } from '../../src/utils/agents-md-utils.js';

/**
 * #2787: an auto-loaded context file must never carry an astral character.
 * A host that truncates the block at a UTF-16 code-unit boundary can split the
 * pair, leaving a lone surrogate that makes the provider reject every request
 * — and the bad bytes survive /clear because they live in the reloaded file.
 *
 * Every other writer of a claude-mem context block runs `toBmpSafe` first
 * (claude-md-utils, context-injection, cursor-utils, GrokBuildRules); the
 * AGENTS.md writer the Codex transcript watcher calls did not, and its input is
 * /api/context/inject, whose observation type markers are emoji by design.
 */
describe('writeAgentsMd keeps auto-loaded context BMP-safe', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'agents-md-bmp-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const agentsPath = () => path.join(dir, 'AGENTS.md');

  /** Only BMP code points, so no truncation can land between a pair's halves. */
  const hasAstralCodePoint = (text: string): boolean => {
    for (const character of text) {
      if ((character.codePointAt(0) ?? 0) > 0xffff) return true;
    }
    return false;
  };

  it('replaces an emoji type marker with its BMP glyph', () => {
    writeAgentsMd(agentsPath(), '🔴 Fixed the login redirect\n🔵 Found the cache key');

    const text = readFileSync(agentsPath(), 'utf-8');
    expect(hasAstralCodePoint(text)).toBe(false);
    expect(text).toContain('● Fixed the login redirect');
    expect(text).toContain('○ Found the cache key');
    expect(text).not.toContain('\uFFFD');
  });

  it('degrades an unmapped astral character and drops a lone surrogate', () => {
    // 🦄 has no marker mapping; '\ud83d' alone is what a bad cut leaves behind.
    writeAgentsMd(agentsPath(), 'note 🦄 and a stray \ud83d half');

    const text = readFileSync(agentsPath(), 'utf-8');
    expect(hasAstralCodePoint(text)).toBe(false);
    expect(text).toContain('• and a stray');
    expect(text).not.toContain('\uFFFD');
  });

  it('keeps the user\'s own AGENTS.md content untouched', () => {
    writeAgentsMd(agentsPath(), '🔴 first pass');
    writeAgentsMd(agentsPath(), '🔴 second pass');

    const text = readFileSync(agentsPath(), 'utf-8');
    // One block, the newest one, and still no astral character anywhere.
    expect(text.match(/# Memory Context/g)?.length).toBe(1);
    expect(text).toContain('second pass');
    expect(hasAstralCodePoint(text)).toBe(false);
  });
});
