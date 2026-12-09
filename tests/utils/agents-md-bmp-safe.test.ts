import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { writeAgentsMd } from '../../src/utils/agents-md-utils.js';

// AGENTS.md is auto-loaded, and its input is the /api/context/inject render,
// whose observation type markers are emoji (modes/*.json: 🔴 bugfix,
// 🔵 discovery, 🟣 feature). #2787: a host that truncates the auto-loaded block
// on a UTF-16 boundary splits a surrogate pair, the file keeps a lone surrogate,
// and the provider then rejects every request in the project — /clear does not
// help, because the bytes live in the file that is reloaded each session.
// Every other context writer runs toBmpSafe first; this one did not.
const ASTRAL = /[\u{10000}-\u{10FFFF}]/u;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

describe('AGENTS.md context block is BMP-safe', () => {
  let dir: string;
  let agentsPath: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'agents-md-bmp-'));
    agentsPath = path.join(dir, 'AGENTS.md');
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('maps an emoji type marker to its BMP glyph', () => {
    writeAgentsMd(agentsPath, '## Recent\n\n🔴 Fixed the flaky retry');

    const text = readFileSync(agentsPath, 'utf-8');
    expect(text).toContain('● Fixed the flaky retry');
    expect(ASTRAL.test(text)).toBe(false);
  });

  it('degrades an unmapped astral character and drops a lone surrogate', () => {
    writeAgentsMd(agentsPath, 'note 🧑‍🚀 and a stray \uD83D half');

    const text = readFileSync(agentsPath, 'utf-8');
    expect(ASTRAL.test(text)).toBe(false);
    expect(LONE_SURROGATE.test(text)).toBe(false);
    expect(text).toContain('•');
  });

  it('keeps the user\u2019s own content untouched and replaces the block in place', () => {
    writeFileSync(agentsPath, '# My project\n\nInstructions I wrote.\n');
    writeAgentsMd(agentsPath, '🔵 first');
    writeAgentsMd(agentsPath, '🔵 second');

    const text = readFileSync(agentsPath, 'utf-8');
    expect(text).toContain('# My project');
    expect(text).toContain('Instructions I wrote.');
    expect(text).toContain('○ second');
    expect(text).not.toContain('○ first');
    expect(ASTRAL.test(text)).toBe(false);
  });
});
