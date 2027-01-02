import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { spawnSync } from 'child_process';
import { tmpdir } from 'os';
import { join } from 'path';

const skill = readFileSync(join(import.meta.dir, '../../plugin/skills/backup-setup/SKILL.md'), 'utf8').replaceAll('\r\n', '\n');
const script = skill.match(/```bash\nnode - <<'EOF'\n([\s\S]*?)\nEOF\n```/)![1]
  .replace('PASTE_INTERVAL_HOURS_HERE', '12').replace('PASTE_RETAIN_COUNT_HERE', '5');
const homes: string[] = [];

afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function makeHome(settings: string): string {
  const home = mkdtempSync(join(tmpdir(), 'claude-mem-backup-skill-'));
  homes.push(home);
  mkdirSync(join(home, '.claude-mem'));
  writeFileSync(join(home, '.claude-mem', 'settings.json'), settings);
  return home;
}

function enableBackups(home: string, env: Record<string, string> = {}): void {
  const { CLAUDE_MEM_DATA_DIR: _, ...inherited } = process.env;
  const result = spawnSync('node', ['-'], { input: script, encoding: 'utf8', env: { ...inherited, HOME: home, USERPROFILE: home, ...env } });
  expect(result.stderr).toBe('');
  expect(result.stdout.trim()).toBe('backups enabled: every 12h, keeping 5');
}

const readSettings = (dir: string) => JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'));

describe('backup-setup skill', () => {
  it('turns backups on in the data directory the worker uses', () => {
    const home = makeHome(JSON.stringify({ CLAUDE_MEM_DATA_DIR: '~/memory' }));
    enableBackups(home);
    expect(readSettings(join(home, 'memory')).CLAUDE_MEM_BACKUP_ENABLED).toBe('true');
    expect(readSettings(join(home, '.claude-mem')).CLAUDE_MEM_BACKUP_ENABLED).toBeUndefined();

    enableBackups(home, { CLAUDE_MEM_DATA_DIR: join(home, 'other') });
    expect(readSettings(join(home, 'other')).CLAUDE_MEM_BACKUP_RETAIN_COUNT).toBe('5');
  });

  it('keeps the other settings in force when env holds none of them', () => {
    const home = makeHome(JSON.stringify({ CLAUDE_MEM_PROVIDER: 'gemini', env: { HTTP_PROXY: 'http://proxy' } }));
    enableBackups(home);
    expect(readSettings(join(home, '.claude-mem'))).toEqual({
      CLAUDE_MEM_PROVIDER: 'gemini', env: { HTTP_PROXY: 'http://proxy' },
      CLAUDE_MEM_BACKUP_ENABLED: 'true', CLAUDE_MEM_BACKUP_INTERVAL_HOURS: '12', CLAUDE_MEM_BACKUP_RETAIN_COUNT: '5',
    });
  });

  it('reads a settings file saved with a byte-order mark', () => {
    const home = makeHome(`\uFEFF${JSON.stringify({ CLAUDE_MEM_PROVIDER: 'gemini' })}`);
    enableBackups(home);
    expect(readSettings(join(home, '.claude-mem')).CLAUDE_MEM_PROVIDER).toBe('gemini');
  });
});
