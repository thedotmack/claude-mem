import { hiddenDisplayProjectsSql } from '../../shared/hidden-projects.js';
import { TOP_OF_MIND_PROJECT } from '../work-view/top-of-mind-lists.mjs';
import { projectScopeSql, scopedProjects } from './project-read-keys.js';

export interface SearchProjectScope {
  project?: string;
  /** The same expanded read keys for observations, summaries and prompts. */
  projects?: string[];
  viewerSearch?: boolean;
  /**
   * False leaves an unscoped search with no clause at all, for a caller whose
   * criterion check must not count the default exclusion as a criterion.
   */
  defaultExclusion?: boolean;
}

/**
 * Match the viewer timeline's exclusion when the project picker is unscoped.
 * Unscoped search outside the viewer (MCP memory_search, the API) leaves out
 * only top of mind's own records; the observer project stays viewer-only.
 */
export function searchProjectScopeSql(alias: string, scope: SearchProjectScope, options: { includeMerged: boolean }) {
  const projects = scopedProjects(scope);
  if (projects.length > 0) return projectScopeSql(alias, projects, options);
  if (scope.defaultExclusion === false) return undefined;
  if (scope.viewerSearch) return hiddenDisplayProjectsSql(`${alias}.project`);
  return { sql: `${alias}.project != ?`, params: [TOP_OF_MIND_PROJECT] };
}
