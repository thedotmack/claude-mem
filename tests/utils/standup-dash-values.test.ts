import { expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const STANDUP = join(import.meta.dir, '../../plugin/skills/standup/standup.mjs');

it('standup posts a message that starts with "--"', () => {
  const dir = mkdtempSync(join(tmpdir(), 'standup-dash-'));
  const standup = (...args: string[]) => {
    const result = spawnSync('node', [STANDUP, ...args, '--file', join(dir, 'STANDUP.md')], { encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
    return result.stdout;
  };
  try {
    standup('open', '--force', '--agent', 'main', '--goal', 'g', '--prompt', 'p');
    standup('post', '--message', '--no-verify is still in the deploy script', '--agent', 'main');
    expect(standup('read', '--tail', '1')).toContain('--no-verify is still in the deploy script');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
