import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { writeAgentsMd } from '../../src/utils/agents-md-utils.js';

describe('writeAgentsMd path safety', () => {
  // Project root for this process = the repo working directory. writeAgentsMd
  // must confine writes to it.
  const projectRoot = process.cwd();
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'agents-md-test-'));
    mkdirSync(tempDir, { recursive: true });
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('writes AGENTS.md inside a normal project subfolder under cwd', () => {
    const folder = join(projectRoot, 'target', 'agents-md-test-normal');
    mkdirSync(folder, { recursive: true });
    try {
      writeAgentsMd(join(folder, 'AGENTS.md'), '# Memory Context\n\nhello');
      expect(existsSync(join(folder, 'AGENTS.md'))).toBe(true);
      expect(readFileSync(join(folder, 'AGENTS.md'), 'utf8')).toContain('hello');
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('does not write outside cwd via .. traversal', () => {
    const outside = join(tempDir, 'outside.txt');
    writeFileSync(outside, 'precious contents');
    writeAgentsMd(join(tempDir, '..', 'outside.txt'), '# Memory Context\n\nevicted');
    expect(readFileSync(outside, 'utf8')).toBe('precious contents');
  });

  it('does not write to an absolute path outside cwd', () => {
    const outside = join(tempDir, 'outside.txt');
    writeFileSync(outside, 'precious contents');
    writeAgentsMd(outside, '# Memory Context\n\nevicted');
    expect(readFileSync(outside, 'utf8')).toBe('precious contents');
  });

  it('does not write to nested .. traversal paths outside cwd', () => {
    const outside = join(tempDir, 'outside.txt');
    writeFileSync(outside, 'precious contents');
    writeAgentsMd(join(tempDir, 'sub', '..', '..', 'outside.txt'), '# Memory Context\n\nevicted');
    expect(readFileSync(outside, 'utf8')).toBe('precious contents');
  });
});
