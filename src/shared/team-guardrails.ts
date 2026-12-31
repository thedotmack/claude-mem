// Shared by the TeamBrain client and the host's copy-time filter.
// A repository is an origin captured with the record, never inferred from text.
import { z } from 'zod';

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

export const savedRuleSchema = z.object({
  revision: z.number().int().positive().safe(),
  since: z.number().int().positive().safe(),
  rule: ruleSchema,
}).strict();
export type SavedRule = z.infer<typeof savedRuleSchema>;

export function activeRule(saved: SavedRule | null | undefined): saved is SavedRule {
  return !!saved && !!(saved.rule.projects.length || saved.rule.repositories.length);
}

export function matchesGuardrails(rule: SourceRule, project: string | null, repo: string | null): boolean {
  if (!rule.projects.length && !rule.repositories.length) return false;
  if (rule.projects.length && (!project || !rule.projects.includes(project))) return false;
  if (!rule.repositories.length) return true;
  if (!repo || !repository.safeParse(repo).success || repo.includes('*')) return false;
  return rule.repositories.includes(repo) || rule.repositories.includes(repo.slice(0, repo.lastIndexOf('/')) + '/*');
}

/** Apply inside the same transaction as the host's existing membership,
 * folder/app consent and deduplication checks, on every page of a backfill.
 * Caller supplies the authenticated seat's current rule and trusted capture
 * metadata. The request may only narrow the window, never supply evidence. */
export function permitsHistoricalSource(saved: SavedRule | null, expectedRevision: number,
  captured: { environment: string | null; repository: string | null } | null): boolean {
  return activeRule(saved) && saved.revision === expectedRevision && !!captured
    && matchesGuardrails(saved.rule, captured.environment, captured.repository);
}
