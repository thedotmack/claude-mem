import { expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const STANDUP = join(import.meta.dir, '../../plugin/skills/standup/standup.mjs');

it('standup counts everyone toward consensus after the room is saved with CRLF', () => {
  const dir = mkdtempSync(join(tmpdir(), 'standup-crlf-'));
  const file = join(dir, 'STANDUP.md');
  const standup = (...args: string[]) => {
    const result = spawnSync('node', [STANDUP, ...args, '--file', file], { encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
    return result.stdout;
  };
  try {
    standup('open', '--agent', 'main', '--goal', 'Ship the CLI', '--prompt', 'Choose a branch.');
    writeFileSync(file, readFileSync(file, 'utf8').replace(/\r?\n/g, '\r\n'));
    standup('post', '--agent', 'feature', '--message', 'Ready', '--agree', 'Use main');
    const status = standup('status');
    expect(status).toContain('consensus: not yet');
    expect(status).toContain('participants (2):');
    expect(status).toContain('goal    : Ship the CLI');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
