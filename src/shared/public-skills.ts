/**
 * Skills a person can choose at install, and the slightly larger set the
 * installed plugin keeps because the worker reads it. Internal skills stay in
 * the git repo and are removed from the installed copy.
 */
import { RUNTIME_REQUIRED_SKILLS } from './runtime-skills.js';

export const PUBLIC_INSTALL_SKILLS = [
  'mem-search',
  'how-it-works',
  'learn-codebase',
  'cloud-sync',
  'make-plan',
  'do',
] as const;

export type PublicInstallSkill = (typeof PUBLIC_INSTALL_SKILLS)[number];

const PUBLIC_INSTALL_SKILL_SET: ReadonlySet<string> = new Set(PUBLIC_INSTALL_SKILLS);

/** Public choices plus the skills the worker reads. One definition for the catalog and the copy prune. */
export const BUNDLED_INSTALL_SKILLS: ReadonlySet<string> = new Set([
  ...PUBLIC_INSTALL_SKILLS,
  ...RUNTIME_REQUIRED_SKILLS,
]);

export function isPublicInstallSkill(name: string): boolean {
  return PUBLIC_INSTALL_SKILL_SET.has(name);
}

export function isBundledInstallSkill(name: string): boolean {
  return BUNDLED_INSTALL_SKILLS.has(name);
}

/** A folded YAML description (`>-`) is not a sentence. The catalog skips it. */
export function visibleInstallSkill(name: string, description: string): boolean {
  return isPublicInstallSkill(name) && description !== '>-';
}
