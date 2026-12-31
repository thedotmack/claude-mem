import type { Database } from 'bun:sqlite';

/**
 * The projects a read is scoped to: the explicit list, else the single project.
 * A checkout reads several keys (its current one, plus the ones it wrote under
 * before a git-remote slug, an environment or a marker re-keyed it), so reads
 * take a list (gate P2-5).
 */
export function scopedProjects(filters: { project?: string; projects?: string[] }): string[] {
  const requested = filters.projects?.length ? filters.projects : filters.project ? [filters.project] : [];
  return [...new Set(requested.filter(project => project.trim().length > 0))];
}

/**
 * SQL matching a row stored under one of `projects`, or (with `includeMerged`)
 * merged into one of them. Case-insensitive, like every project read (#3531).
 */
export function projectScopeSql(
  alias: string,
  projects: string[],
  options: { includeMerged: boolean }
): { sql: string; params: string[] } {
  const placeholders = projects.map(() => '?').join(',');
  if (!options.includeMerged) {
    return { sql: `${alias}.project COLLATE NOCASE IN (${placeholders})`, params: [...projects] };
  }
  return {
    sql: `(${alias}.project COLLATE NOCASE IN (${placeholders}) OR ${alias}.merged_into_project COLLATE NOCASE IN (${placeholders}))`,
    params: [...projects, ...projects],
  };
}

/** Above this many rows a project shows up often enough in date order to find a page there. */
const SMALL_PROJECT_ROWS = 1000;

/** The row ids of a project with few rows, as a JSON array; null for a larger one. */
export function smallProjectRowIds(
  db: Database, table: 'observations' | 'session_summaries', projects: string[],
): string | null {
  // The ids stay in SQL: a row id can exceed what a JavaScript number holds.
  const rows = db.query<{ total: number; ids: string }, [string, number]>(`
    SELECT COUNT(*) AS total, json_group_array(id) AS ids FROM (
      SELECT id FROM ${table} WHERE project COLLATE NOCASE IN (SELECT value FROM json_each(?1))
      UNION ALL
      SELECT id FROM ${table} WHERE merged_into_project COLLATE NOCASE IN (SELECT value FROM json_each(?1))
      LIMIT ?2
    )`).get(JSON.stringify(projects), SMALL_PROJECT_ROWS + 1)!;
  return rows.total > SMALL_PROJECT_ROWS ? null : rows.ids;
}

/**
 * `projectScopeSql` with merged rows, for a read in date order. SQLite walks a
 * date index until the page is full, and for a project with few rows that walk
 * passes the rows of every other project first. Name those few rows by id.
 */
export function projectRowScopeSql(
  db: Database, table: 'observations' | 'session_summaries', alias: string, projects: string[],
): { sql: string; params: string[] } {
  const ids = smallProjectRowIds(db, table, projects);
  if (ids === null) return projectScopeSql(alias, projects, { includeMerged: true });
  return { sql: `${alias}.id IN (SELECT value FROM json_each(?))`, params: [ids] };
}

/** SQLite NOCASE folds ASCII only. */
export function foldSqliteProjectKey(key: string): string {
  return key.replace(/[A-Z]/g, letter => letter.toLowerCase());
}

/**
 * Every stored key a read of `projects` has to match: each project and every
 * other spelling of it stored here (SQLite compares project keys
 * case-insensitively), plus the
 * projects merged wholesale into one of them. Only a whole merge promotes its
 * source to a read key: every row stored under the source (observations and
 * session_summaries alike) carries `merged_into_project` = one of the
 * known keys. Repeat until the whole merge chain is covered: a worktree may
 * have joined a repository before that repository joined an environment
 * which was later merged again. A partial adoption — a hand-picked subset of a large
 * project stamped into a smaller one — must not promote the source: any
 * stamped row would otherwise expose every row the user did not pick
 * (#4782). Each pass uses the v63/v64 covering indexes; nothing loads row
 * bodies. One read transaction keeps every promotion on the same snapshot.
 */
export function projectReadKeys(
  db: Database,
  projects: string[],
  { includeStoredSpellings = true }: { includeStoredSpellings?: boolean } = {},
): string[] {
  const requested = scopedProjects({ projects });
  if (requested.length === 0) return [];
  return db.transaction(() => {
    const keys = new Set(requested);
    // SQLite NOCASE folds ASCII only. Keep every stored spelling,
    // but another spelling of an already queried key needs no extra pass.
    const queried = new Set(requested.map(foldSqliteProjectKey));
    for (;;) {
      let expanded = false;
      for (const key of readProjectKeyPass(db, [...keys], includeStoredSpellings)) {
        const folded = foldSqliteProjectKey(key);
        if (includeStoredSpellings || !queried.has(folded)) keys.add(key);
        if (!queried.has(folded)) {
          queried.add(folded);
          expanded = true;
        }
      }
      if (!expanded) return [...keys];
    }
  })();
}

/**
 * Every distinct (source, target) merge stamp in `table`, plus (source, NULL)
 * for each project that still has a row of its own. Both levels step from one
 * distinct value to the next in the v64 covering index, so the cost follows the
 * number of projects and not the number of rows.
 */
function mergeStamps(db: Database, table: 'observations' | 'session_summaries'): Array<{ source: string; target: string | null }> {
  return db.query<{ source: string; target: string | null }, []>(`
    WITH RECURSIVE targets(target) AS (
      SELECT (SELECT merged_into_project FROM ${table} WHERE merged_into_project COLLATE NOCASE IS NOT NULL
        ORDER BY merged_into_project COLLATE NOCASE LIMIT 1)
      UNION ALL
      SELECT (SELECT merged_into_project FROM ${table} WHERE merged_into_project COLLATE NOCASE > targets.target
        ORDER BY merged_into_project COLLATE NOCASE LIMIT 1)
      FROM targets WHERE target IS NOT NULL
    ), stamps(source, target) AS (
      SELECT (SELECT MIN(project) FROM ${table} WHERE merged_into_project COLLATE NOCASE IS targets.target), target
      FROM targets
      UNION ALL
      SELECT (SELECT MIN(project) FROM ${table}
        WHERE merged_into_project COLLATE NOCASE IS stamps.target AND project > stamps.source), target
      FROM stamps WHERE source IS NOT NULL
    )
    SELECT source, target FROM stamps WHERE source IS NOT NULL
  `).all();
}

/**
 * The project each stored project is read through, for a list people pick
 * from. Same rule as projectReadKeys, read from the source's side: only a whole
 * merge moves a project, chains are followed to the end, and every other
 * project (partly merged, or merged in a circle) is read through itself.
 */
export function projectMergeTargets(db: Database): (project: string) => string {
  const targetsOf = new Map<string, Set<string | null>>();
  const spelling = new Map<string, string>();
  db.transaction(() => {
    for (const { source, target } of [...mergeStamps(db, 'observations'), ...mergeStamps(db, 'session_summaries')]) {
      const key = foldSqliteProjectKey(source);
      const targetKey = target?.trim() ? foldSqliteProjectKey(target) : null;
      // A row merged into another spelling of its own project never left it.
      targetsOf.set(key, (targetsOf.get(key) ?? new Set()).add(targetKey === key ? null : targetKey));
      if (target && targetKey) spelling.set(targetKey, target);
    }
  })();
  const ends = new Map<string, string | null>();
  const follow = (key: string): string | null => {
    const known = ends.get(key);
    if (known !== undefined) return known;
    ends.set(key, null); // Reached again below only through a circle of merges.
    const targets = targetsOf.get(key);
    let end: string | null = key;
    if (targets && !targets.has(null)) {
      const reached = new Set([...targets].map(target => follow(target!)));
      if (reached.has(null)) end = null;
      else if (reached.size === 1) [end] = reached;
    }
    ends.set(key, end);
    return end;
  };
  return project => {
    const key = foldSqliteProjectKey(project);
    const end = follow(key);
    return end === null || end === key ? project : spelling.get(end)!;
  };
}

function readProjectKeyPass(db: Database, requested: string[], includeStoredSpellings: boolean): string[] {
  // Every lookup uses the same list; reuse its bind slots across the compound query.
  const placeholders = requested.map((_, i) => `?${i + 1}`).join(',');
  // DISTINCT in every arm: the compound UNION is evaluated by merge, which
  // sorts each arm's output first. Without it every arm hands the merge one
  // row per observation or summary of the project, and on a large project
  // those sorts spill to SQLite temp files on every call (#7090). A DISTINCT
  // arm keeps only the handful of spellings in its temp b-tree.
  const lookups = includeStoredSpellings ? [
    `SELECT DISTINCT project AS key FROM sdk_sessions WHERE project COLLATE NOCASE IN (${placeholders})`,
    `SELECT DISTINCT project FROM observations WHERE project COLLATE NOCASE IN (${placeholders})`,
    `SELECT DISTINCT merged_into_project FROM observations WHERE merged_into_project COLLATE NOCASE IN (${placeholders})`,
    `SELECT DISTINCT project FROM session_summaries WHERE project COLLATE NOCASE IN (${placeholders})`,
    `SELECT DISTINCT merged_into_project FROM session_summaries WHERE merged_into_project COLLATE NOCASE IN (${placeholders})`,
  ] : [];
  // Projects whose every stored row is stamped into one of `projects`.
  // Both sides use covering indexes. The row-id membership check can stop
  // at the first unadopted row instead of counting every row in a source.
  // Already-known projects need no whole-merge check on later chain passes.
  lookups.push(
    `SELECT candidates.key FROM (
        SELECT DISTINCT project AS key FROM observations WHERE merged_into_project COLLATE NOCASE IN (${placeholders})
        UNION
        SELECT DISTINCT project AS key FROM session_summaries WHERE merged_into_project COLLATE NOCASE IN (${placeholders})
      ) candidates
      WHERE candidates.key COLLATE NOCASE NOT IN (${placeholders})
        AND NOT EXISTS (
        SELECT 1 FROM observations
        WHERE project COLLATE NOCASE = candidates.key AND rowid NOT IN (
          SELECT rowid FROM observations WHERE merged_into_project COLLATE NOCASE IN (${placeholders})
        )
      ) AND NOT EXISTS (
        SELECT 1 FROM session_summaries
        WHERE project COLLATE NOCASE = candidates.key AND rowid NOT IN (
          SELECT rowid FROM session_summaries WHERE merged_into_project COLLATE NOCASE IN (${placeholders})
        )
      )`
  );
  const statement = db.prepare(lookups.join(' UNION '));
  try {
    const rows = statement.all(...requested) as Array<{ key: string }>;
    return rows.map(row => row.key);
  } finally {
    statement.finalize();
  }
}
