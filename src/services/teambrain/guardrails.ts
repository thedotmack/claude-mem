// A member's source choices stay on this computer. They never grant membership,
// select destinations, or replace the connected-app or project exclusion gates.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { writeJsonFileAtomic } from '../../shared/atomic-json.js';
import { paths } from '../../shared/paths.js';
import type { TeamBrainConnection } from '../../shared/teambrain.js';

export const gitHosts = new Set([
  'github.com', 'gitlab.com', 'bitbucket.org', 'dev.azure.com', 'ssh.dev.azure.com', 'codeberg.org',
]);

const name = z.string().trim().min(1).max(200).regex(/^[\p{L}\p{N}_.][\p{L}\p{N}_. /+-]*$/u);
const repository = z.string().trim().max(300).refine(value => {
  const [host, ...parts] = value.split('/');
  return gitHosts.has(host) && parts.length >= 2 && !value.endsWith('.git')
    && parts.every((part, i) => (part === '*' && i === parts.length - 1)
      || (/^[\p{L}\p{N}_.-][\p{L}\p{N}_. -]*$/u.test(part) && part.trim() === part && !/^\.{1,2}$/.test(part)));
}, 'Use host/owner/repository or host/owner/* with the full owner path.');

export const ruleSchema = z.object({
  projects: z.array(name).max(32),
  repositories: z.array(repository).max(32),
}).strict();
export type SourceRule = z.infer<typeof ruleSchema>;
const savedSchema = z.object({ since: z.number().int().positive(), rule: ruleSchema }).strict();
type Saved = z.infer<typeof savedSchema>;

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const scope = (c: TeamBrainConnection, id: string) => digest([c.teambrainUrl, c.syncUserId, id]);
const file = (c: TeamBrainConnection, id: string) => join(paths.dataDir(), 'teambrain-guardrails', scope(c, id) + '.json');

export function readGuardrails(c: TeamBrainConnection, id: string): Saved | null {
  try {
    return savedSchema.parse(JSON.parse(readFileSync(file(c, id), 'utf8')));
  } catch {
    // Absent or unreadable rules never fall back to matching a team by name.
    return null;
  }
}

export function previewId(c: TeamBrainConnection, id: string, rule: SourceRule): string {
  return digest([scope(c, id), readGuardrails(c, id), rule]);
}

export function saveGuardrails(c: TeamBrainConnection, id: string, rule: SourceRule, preview: string): boolean {
  if (preview !== previewId(c, id, rule)) return false;
  writeJsonFileAtomic(file(c, id), { since: Date.now(), rule }, { mode: 0o600 });
  return true;
}

export function matchesGuardrails(rule: SourceRule, project: string | null, repo: string | null): boolean {
  if (!rule.projects.length && !rule.repositories.length) return false;
  if (rule.projects.length && (!project || !rule.projects.includes(project))) return false;
  if (!rule.repositories.length) return true;
  if (!repo || !repository.safeParse(repo).success || repo.includes('*')) return false;
  return rule.repositories.includes(repo) || rule.repositories.includes(repo.slice(0, repo.lastIndexOf('/')) + '/*');
}
