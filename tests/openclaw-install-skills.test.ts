import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = join(import.meta.dir, '..');
const installer = readFileSync(join(root, 'openclaw/install.sh'), 'utf8');
const main = installer.lastIndexOf('\nmain "$@"');
if (main < 0) throw new Error('Cannot isolate the OpenClaw installer functions');
const manifest = JSON.parse(readFileSync(join(root, 'openclaw/openclaw.plugin.json'), 'utf8'));

describe.skipIf(process.platform === 'win32')('OpenClaw shell installer skills', () => {
  let home: string, checkout: string, source: string, extension: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'cmem OpenClaw '));
    checkout = join(home, 'checkout');
    source = join(checkout, 'openclaw');
    extension = join(home, '.openclaw/extensions/claude-mem');
    mkdirSync(join(source, 'dist'), { recursive: true });
    writeFileSync(join(source, 'dist/index.js'), 'export default {}');
    writeFileSync(join(source, 'openclaw.plugin.json'), JSON.stringify(manifest));
    // Reproduce the checkout's relative links, including the two shared skills.
    for (const skill of manifest.skills) {
      const from = join(root, 'openclaw', skill);
      cpSync(from, join(source, skill), { recursive: true, verbatimSymlinks: true });
      if (lstatSync(join(from, 'SKILL.md')).isSymbolicLink()) {
        const target = join(checkout, 'plugin', skill);
        mkdirSync(target, { recursive: true });
        writeFileSync(join(target, 'SKILL.md'), readFileSync(join(from, 'SKILL.md')));
      }
    }
    mkdirSync(join(source, 'skills/unlisted'));
  });

  afterEach(() => rmSync(home, { recursive: true, force: true }));

  function run(body: string) {
    return spawnSync('bash', ['-c', installer.slice(0, main) + '\n' + body], {
      encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home, SOURCE: source, EXT: extension },
    });
  }

  const stage = 'stage_openclaw_plugin "$SOURCE" "$EXT"';
  const upgrade = [
    'UPGRADE_MODE=true',
    'install_plugin() { echo repair; }',
    'install_or_upgrade_plugin',
  ].join('\n');

  it('keeps every advertised wrapper readable after the temporary checkout is deleted', () => {
    const result = run(stage);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    rmSync(checkout, { recursive: true });
    expect(existsSync(join(extension, 'skills/unlisted'))).toBe(false);
    expect(manifest.skills).toContain('skills/2026');
    for (const skill of manifest.skills) {
      const file = join(extension, skill, 'SKILL.md');
      expect(lstatSync(file).isFile()).toBe(true);
      expect(readFileSync(file, 'utf8')).toBe(readFileSync(join(root, 'openclaw', skill, 'SKILL.md'), 'utf8'));
    }
    expect(readFileSync(join(extension, 'skills/2026/SKILL.md'), 'utf8')).toContain('npx claude-mem@latest 2026');
  });

  it('repairs a skills-only omission in place and skips complete installs', () => {
    const worker = join(extension, 'plugin/scripts');
    mkdirSync(worker, { recursive: true });
    writeFileSync(join(worker, 'worker-service.cjs'), 'original worker');
    cpSync(join(source, 'openclaw.plugin.json'), join(extension, 'openclaw.plugin.json'));
    expect(run(upgrade).stdout).toContain('repair');
    const repaired = run([
      'UPGRADE_MODE=true',
      'git() { cp -R "$(dirname "$SOURCE")" "${!#}"; }',
      'npm() { :; }',
      'npx() { :; }',
      'run_openclaw() { exit 99; }',
      'install_or_upgrade_plugin',
    ].join('\n'));
    expect(repaired.status).toBe(0);
    expect(repaired.stdout).toContain('Restored missing OpenClaw skills');
    expect(readFileSync(join(worker, 'worker-service.cjs'), 'utf8')).toBe('original worker');
    const healthy = run(upgrade);
    expect(healthy.status).toBe(0);
    expect(healthy.stdout).toContain('skipping clone');
    rmSync(join(extension, 'skills/do/SKILL.md'));
    expect(run(upgrade).stdout).toContain('repair');
  });

  it('rejects invalid entries or a missing wrapper before installation', () => {
    writeFileSync(join(source, 'openclaw.plugin.json'), JSON.stringify({ ...manifest, skills: ['../plugin/skills/do'] }));
    expect(run(stage).status).not.toBe(0);
    writeFileSync(join(source, 'openclaw.plugin.json'), JSON.stringify(manifest));
    rmSync(join(source, 'skills/2026/SKILL.md'));
    expect(run(stage).status).not.toBe(0);
  });

  it('will not copy a linked file from outside the checkout', () => {
    const outside = join(home, 'private');
    writeFileSync(outside, 'do not package');
    symlinkSync(outside, join(source, 'skills/2026/unexpected'));
    const result = run(stage);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('outside checkout');
    expect(existsSync(join(extension, 'skills/2026/unexpected'))).toBe(false);
  });
});
