/**
 * After the plugin tree is copied into the cache or the marketplace, drop skill
 * directories that are not part of the public install. The git repo is not touched.
 */
import { lstatSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { isBundledInstallSkill } from '../../shared/public-skills.js';

export function pruneUnbundledSkills(pluginRoot: string): void {
  const skills = join(pluginRoot, 'skills');
  let entries;
  try {
    entries = readdirSync(skills, { withFileTypes: true });
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
    if (isBundledInstallSkill(entry.name)) continue;
    const target = join(skills, entry.name);
    const stat = lstatSync(target);
    if (stat.isSymbolicLink() || !stat.isDirectory()) continue;
    rmSync(target, { recursive: true, force: true });
  }
}
