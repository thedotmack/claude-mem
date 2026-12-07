import { OBSERVER_SESSIONS_PROJECT } from '../../shared/paths.js';
import { projectScopeSql, scopedProjects } from './project-read-keys.js';

export interface SearchProjectScope {
  project?: string;
  projects?: string[];
  viewerSearch?: boolean;
}

/** Match the viewer timeline's exclusion when the project picker is unscoped. */
export function searchProjectScopeSql(alias: string, scope: SearchProjectScope, options: { includeMerged: boolean }) {
  const projects = scopedProjects(scope);
  if (projects.length > 0) return projectScopeSql(alias, projects, options);
  if (scope.viewerSearch) return { sql: `${alias}.project != ?`, params: [OBSERVER_SESSIONS_PROJECT] };
  return undefined;
}
