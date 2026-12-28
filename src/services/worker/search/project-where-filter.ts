import type { SessionStore } from '../../sqlite/SessionStore.js';
import { scopedProjects } from '../../sqlite/project-read-keys.js';
import { parseProjectList } from '../../../shared/project-list.js';

function requestedSearchProjects(project: unknown, projects: unknown): string[] {
  return scopedProjects({ projects: [...(typeof project === 'string' ? [project] : []), ...parseProjectList(projects)] });
}

/**
 * Every key a search for `project` and `projects` reads: the requested keys
 * (a checkout's current key plus the ones it wrote under before a re-key,
 * gate P2-5), their stored spellings, and the full chain of projects merged
 * wholesale into them (gate P2-4). `projects` is a list, or comma-separated
 * from a query string. Empty when the search is not scoped to a project.
 */
export function projectReadKeysFor(
  sessionStore: Pick<SessionStore, 'getProjectReadKeys'>,
  project: unknown,
  projects: unknown
): string[] {
  const requested = requestedSearchProjects(project, projects);
  return requested.length > 0 ? sessionStore.getProjectReadKeys(requested) : [];
}
