import { expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { pruneUnbundledSkills } from '../../src/npx-cli/install/bundle-skills.js';
import { visibleInstallSkill } from '../../src/shared/public-skills.js';

it('offers the short public list and refuses a description that is only a fold marker', () => {
  expect(visibleInstallSkill('mem-search', 'Search your memory.')).toBe(true);
  expect(visibleInstallSkill('ccs-align', 'Internal.')).toBe(false);
  expect(visibleInstallSkill('wowerpoint', 'Internal.')).toBe(false);
  expect(visibleInstallSkill('childhood', 'Internal.')).toBe(false);
  expect(visibleInstallSkill('agent-cost-report', '>-')).toBe(false);
  expect(visibleInstallSkill('learn-codebase', '>-')).toBe(false);
});

it('removes internal skills from an installed copy and leaves the runtime skills', () => {
  const root = mkdtempSync(join(tmpdir(), 'public-skills-'));
  const skills = join(root, 'skills');
  try {
    for (const name of ['ccs-align', 'wowerpoint', 'childhood', 'agent-cost-report', 'mem-search', 'request-progress', 'owner-goals']) {
      mkdirSync(join(skills, name), { recursive: true });
      writeFileSync(join(skills, name, 'SKILL.md'), `---\nname: ${name}\n---\n`);
    }
    symlinkSync(join(skills, 'mem-search'), join(skills, 'linked-skill'));
    pruneUnbundledSkills(root);
    expect(existsSync(join(skills, 'ccs-align'))).toBe(false);
    expect(existsSync(join(skills, 'wowerpoint'))).toBe(false);
    expect(existsSync(join(skills, 'childhood'))).toBe(false);
    expect(existsSync(join(skills, 'agent-cost-report'))).toBe(false);
    expect(existsSync(join(skills, 'mem-search', 'SKILL.md'))).toBe(true);
    expect(existsSync(join(skills, 'request-progress', 'SKILL.md'))).toBe(true);
    expect(existsSync(join(skills, 'owner-goals', 'SKILL.md'))).toBe(true);
    expect(existsSync(join(skills, 'linked-skill'))).toBe(true);
    expect(existsSync(join(import.meta.dir, '..', '..', 'plugin', 'skills', 'ccs-align', 'SKILL.md'))).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('does nothing when the installed plugin has no skills directory', () => {
  const root = mkdtempSync(join(tmpdir(), 'public-skills-empty-'));
  try {
    pruneUnbundledSkills(root);
    expect(existsSync(join(root, 'skills'))).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
