import { expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const STANDUP = join(import.meta.dir, '../../plugin/skills/standup/standup.mjs');

it('standup keeps a "### title — word" heading inside the message that holds it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'standup-heading-'));
  const standup = (...args: string[]) => {
    const result = spawnSync('node', [STANDUP, ...args, '--file', join(dir, 'STANDUP.md')], { encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
    return result.stdout;
  };
  try {
    standup('open', '--agent', 'main', '--goal', 'g', '--prompt', 'p');
    standup('post', '--agent', 'main', '--message', '### Plan — done\n\nShip it.', '--agree', 'one branch');
    const status = standup('status');
    expect(status).toContain('turns   : 2');
    expect(status).toContain('- main  ✓ AGREE: one branch');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
