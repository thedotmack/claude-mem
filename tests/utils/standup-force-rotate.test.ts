import { expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const STANDUP = join(import.meta.dir, '../../plugin/skills/standup/standup.mjs');

it.each(['room', 'room.md'])('standup open --force keeps the old chat when the file is named %s', (name) => {
  const dir = mkdtempSync(join(tmpdir(), 'standup-rotate-'));
  try {
    for (const goal of ['first goal', 'second goal']) {
      const result = spawnSync('node', [STANDUP, 'open', '--force', '--agent', 'main', '--goal', goal, '--prompt', 'p', '--file', join(dir, name)], { encoding: 'utf8' });
      expect(result.status, result.stderr).toBe(0);
    }
    const archived = readdirSync(dir).filter(file => file !== name);
    expect(archived).toHaveLength(1);
    expect(readFileSync(join(dir, archived[0]), 'utf8')).toContain('first goal');
    expect(readFileSync(join(dir, name), 'utf8')).toContain('second goal');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
