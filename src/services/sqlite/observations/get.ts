
import { CONCEPT_ARRAY_JSON_SQL } from '../concept-array-sql.js';
import { hasSupersededByColumn } from './supersede.js';
import { Database } from 'bun:sqlite';
import { projectReadKeys, projectScopeSql } from '../project-read-keys.js';
import { asMs } from '../../telemetry/common.js';
import { branchScopeSql, type BranchScope } from '../../git/branch-visibility.js';
import type { ObservationRecord } from '../../../types/database.js';
import { DEFAULT_PLATFORM_SOURCE, normalizePlatformSource } from '../../../shared/platform-source.js';
import { projectObservationProvenance } from '../../../shared/observation-provenance.js';
import { logger } from '../../../utils/logger.js';

/** Project only supported labels. A manual session's legacy routing default is not evidence of its source. */
export function withObservationAttribution<T extends { platform_source?: string }>(row: T) {
  const labels = projectObservationProvenance(row);
  const { platform_source, ...rest } = row;
  const source = labels.provenance?.platformSource;
  return { ...rest, ...(source && { platform_source: source }), ...labels };
}

export function getObservationsByFilePath(
  db: Database,
  filePath: string | string[],
  options?: { projects?: string[]; limit?: number; platformSource?: string; branchScope?: BranchScope | null; activeGuardOnly?: boolean }
): ObservationRecord[] {
  const rawLimit = options?.limit;
  const limit = Number.isInteger(rawLimit) && (rawLimit as number) > 0
    ? Math.min(rawLimit as number, 100)
    : 15;

  // #2691 — PreToolUse:Read and PostToolUse can disagree on the stored path
  // form (absolute vs project-root-relative vs cwd-relative). Accept multiple
  // candidate path forms and match observations whose files_read/files_modified
  // contain ANY of them, so context injection keyed on path is consistent
  // across the two events. De-duplicate to keep the IN() clause minimal.
  // A Windows tool input is stored as written (`C:\proj\src\a.ts`) while
  // callers send forward-slashed forms, so each candidate also matches its
  // backslashed spelling, as folder lookups already do.
  const paths = (Array.isArray(filePath) ? filePath : [filePath])
    .filter(p => typeof p === 'string' && p.length > 0);
  // An absolute POSIX filename also determines how its relative candidates read.
  const literalBackslashes = paths.some(p => p.startsWith('/') && !p.startsWith('//') && p.includes('\\'));
  const candidatePaths = Array.from(
    new Set(paths
      .flatMap(p => {
        const forward = (literalBackslashes ? p : p.replaceAll('\\', '/')).replace(/^(\.\/)+/, '');
        const forms = [p, forward];
        // Read resolves away ./, but captured tool evidence keeps it verbatim.
        // Only relative paths have this equivalent current-directory spelling.
        if (forward && !/^(\/|[A-Za-z]:|~\/)/.test(forward)) forms.push(`./${forward}`);
        // Hosts disagree on the drive letter's case (VS Code records `c:\\…`).
        if (/^[A-Za-z]:/.test(forward)) {
          forms.push(forward[0].toUpperCase() + forward.slice(1), forward[0].toLowerCase() + forward.slice(1));
        }
        return literalBackslashes ? forms : forms.flatMap(form => [form, form.replaceAll('/', '\\')]);
      }))
  );
  if (candidatePaths.length === 0) {
    logger.debug('DB', 'Skipping observation file lookup with no candidate paths');
    return [];
  }

  const pathPlaceholders = candidatePaths.map(() => '?').join(',');
  // The path is bound once: observation_files indexes both files_read and files_modified.
  const params: (string | number)[] = [...candidatePaths];

  let projectClause = '';
  if (options?.projects?.length) {
    const projects = projectReadKeys(db, options.projects);
    const scope = projectScopeSql('o', projects, { includeMerged: true });
    projectClause = `AND ${scope.sql}`;
    params.push(...scope.params);
  }

  let platformClause = '';
  if (options?.platformSource) {
    platformClause = `AND COALESCE(NULLIF(s.platform_source, ''), '${DEFAULT_PLATFORM_SOURCE}') = ?`;
    params.push(normalizePlatformSource(options.platformSource));
  }

  const branchFilter = branchScopeSql('o.commit_sha', options?.branchScope);
  if (branchFilter) params.push(...branchFilter.params);
  params.push(limit);

  // Filter before ranking, so a busy file's ordinary history cannot hide a constraint.
  // Keep the path index on the outside of the guard join. Otherwise SQLite
  // can evaluate json_each for every observation in the project first.
  const join = options?.activeGuardOnly ? 'CROSS JOIN' : 'JOIN';
  const supersededFilter = hasSupersededByColumn(db) ? 'AND o.superseded_by IS NULL' : '';
  const guardClause = options?.activeGuardOnly ? `
    AND (o.type IN ('decision', 'security_alert', 'security_note')
      OR EXISTS (SELECT 1 FROM json_each(${CONCEPT_ARRAY_JSON_SQL})
                 WHERE type = 'text' AND value IN ('gotcha', 'trade-off')))` : '';

  // Several path aliases can match the same observation. Deduplicate and
  // rank just IDs and timestamps, then load bodies for the selected rows.
  const stmt = db.prepare(`
    WITH recent AS (
      SELECT DISTINCT o.id, ${asMs('o.created_at_epoch')} AS created_ms, s.platform_source
      FROM observation_files f
      ${join} observations o ON o.id = f.observation_id
      LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
      WHERE f.path IN (${pathPlaceholders})
      ${supersededFilter}
      ${guardClause}
      ${projectClause}
      ${platformClause}
      ${branchFilter ? `AND ${branchFilter.sql}` : ''}
      ORDER BY created_ms DESC, o.id DESC
      LIMIT ?
    )
    SELECT o.*, recent.platform_source FROM recent JOIN observations o ON o.id = recent.id
    ORDER BY recent.created_ms DESC, recent.id DESC
  `);

  return (stmt.all(...params) as ObservationRecord[]).map(withObservationAttribution);
}
