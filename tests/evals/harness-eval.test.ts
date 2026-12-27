import { describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const HARNESS = join(import.meta.dir, '../../scripts/eval/harness');
const TASKS = join(HARNESS, 'tasks');
const python = Bun.which('python3');

/** A fresh checkout of one session, then a script, then the check: does it pass? */
function passes(task: string, session: 1 | 2, script?: string): boolean {
  const box = mkdtempSync(join(tmpdir(), 'harness-task-'));
  try {
    cpSync(join(TASKS, task, `session${session}`), box, { recursive: true });
    if (script) {
      const run = spawnSync('bash', [join(TASKS, task, script)], { cwd: box, encoding: 'utf8' });
      expect(run.status, run.stderr).toBe(0);
    }
    return spawnSync(python!, [join(TASKS, task, `check${session}.py`)], {
      cwd: box, env: { ...process.env, PYTHONPATH: box, PYTHONDONTWRITEBYTECODE: '1' },
    }).status === 0;
  } finally {
    rmSync(box, { recursive: true, force: true });
  }
}

const filesOf = (folder: string): string => readdirSync(folder, { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile()).map(entry => readFileSync(join(entry.parentPath, entry.name), 'utf8')).join('\n');

describe.skipIf(!python || process.platform === 'win32')('the two-session tasks', () => {
  for (const task of readdirSync(TASKS)) {
    it(`${task}: only the fact from session 1 solves session 2`, () => {
      expect(passes(task, 1)).toBe(false);
      expect(passes(task, 1, 'solve1.sh')).toBe(true);
      expect(passes(task, 2)).toBe(false);
      expect(passes(task, 2, 'guess2.sh')).toBe(false);
      expect(passes(task, 2, 'solve2.sh')).toBe(true);
    });

    it(`${task}: nothing in session 2 gives the fact away`, () => {
      const { needs, session2 } = Bun.TOML.parse(readFileSync(join(TASKS, task, 'task.toml'), 'utf8')) as { needs: string[]; session2: { prompt: string } };
      const given = `${session2.prompt}\n${filesOf(join(TASKS, task, 'session2'))}`;
      expect(needs.length).toBeGreaterThan(0);
      expect(needs.every(need => given.includes(need))).toBe(false);
    });
  }
});

describe.skipIf(!python)('the spending limit', () => {
  it('holds, counts every charge, and survives a run that breaks off', () => {
    const run = spawnSync(python!, [join(import.meta.dir, 'harness-meter-check.py'), HARNESS], { encoding: 'utf8', timeout: 30_000 });
    expect(run.stderr).toBe('');
    expect(run.stdout.trim()).toBe('ok');
  });
});
