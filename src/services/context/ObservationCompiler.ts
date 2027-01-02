
import path from 'path';
import { existsSync } from 'fs';
import type { Database } from 'bun:sqlite';
import { logger } from '../../utils/logger.js';
import { stripMemoryTags } from '../../utils/tag-stripping.js';
import { isPrivatePromptRow } from '../../shared/deliverables-transcript.js';
import { findLastJsonlEntryBackward } from '../../shared/transcript-parser.js';
import { CLAUDE_CONFIG_DIR } from '../../shared/paths.js';
import { normalizePlatformSource } from '../../shared/platform-source.js';
import { observationsForInjection } from './ManualMemory.js';
import { mainAgentRowSql } from '../../shared/subagent-predicate.js';
import { poolSize, rankByStrength } from '../reinforcement/rank.js';
import type {
  ContextConfig,
  LocalObservation,
  LocalSessionSummary,
  Observation,
  SessionSummary,
  SummaryTimelineItem,
  TimelineItem,
  PriorMessages,
} from './types.js';
import { SUMMARY_LOOKAHEAD } from './types.js';
import { CONCEPT_ARRAY_JSON_SQL } from '../sqlite/concept-array-sql.js';
import { hasSupersededByColumn } from '../sqlite/observations/supersede.js';
import { projectReadKeys } from '../sqlite/project-read-keys.js';
import { asMs, MILLIS_EPOCH_FLOOR } from '../telemetry/common.js';
import { branchScopeSql, type BranchScope } from '../git/branch-visibility.js';

type DatabaseOwner = { db: Database };

const OBSERVATION_SELECT = `
      o.id,
      o.memory_session_id,
      s.content_session_id,
      COALESCE(s.platform_source, 'claude') as platform_source,
      o.type,
      o.title,
      o.subtitle,
      o.narrative,
      o.facts,
      o.concepts,
      o.files_read,
      o.files_modified,
      o.discovery_tokens,
      o.created_at,
      ${asMs('o.created_at_epoch')} AS created_at_epoch,
      o.project
`;

// Each project key can match on `project` or `merged_into_project`. One
// `(project IN … OR merged_into_project IN …) ORDER BY … LIMIT n` makes SQLite
// fetch every matching row and sort them all. Instead take the newest `limit`
// rows per (column, key, epoch unit) from the v63 indexes, and keep the newest
// `limit` ids of the union. Separate seconds/milliseconds ranges retain indexed
// seeks: ordering by a normalization expression inside each key would sort all
// its history, while ordering only the raw value would discard newer seconds
// rows before the global LIMIT. Normalize the returned rows for the timeline.
const PROJECT_KEY_COLUMNS = ['project', 'merged_into_project'] as const;
const EPOCH_RANGES = [`>= ${MILLIS_EPOCH_FLOOR}`, `< ${MILLIS_EPOCH_FLOOR}`] as const;

// SQLite accepts at most 500 terms in a compound SELECT. Each key contributes
// one term per project column and epoch unit, so bound batches accordingly.
const PROJECT_KEYS_PER_QUERY = 125;

function newestUniqueRows<T extends { id: number; created_at_epoch: number }>(batches: T[][], limit: number): T[] {
  const rows = new Map<number, T>();
  for (const batch of batches) for (const row of batch) rows.set(row.id, row);
  return [...rows.values()].sort((a, b) => b.created_at_epoch - a.created_at_epoch || b.id - a.id).slice(0, limit);
}

function newestIdsSql(queries: string[]): string {
  return `
    SELECT id FROM (${queries.map(sql => `SELECT * FROM (${sql})`).join(' UNION ')})
    ORDER BY created_at_epoch DESC, id DESC
    LIMIT ?`;
}

function newestIdsPerProjectKeySql(
  alias: string,
  projectCount: number,
  perKeySql: (keyPredicate: string) => string,
): string {
  const parts: string[] = [];
  for (const column of PROJECT_KEY_COLUMNS) {
    for (let i = 0; i < projectCount; i++) {
      for (const range of EPOCH_RANGES) {
        parts.push(perKeySql(`${alias}.${column} COLLATE NOCASE = ? AND ${alias}.created_at_epoch ${range}`));
      }
    }
  }
  return newestIdsSql(parts);
}

export function queryObservationsMulti(
  db: DatabaseOwner,
  projects: string[],
  config: ContextConfig,
  platformSource?: string,
  branchScope?: BranchScope | null,
): LocalObservation[] {
  // Opt-in ACT-R ranking (CLAUDE_MEM_REINFORCE_ALPHA > 0): fetch a wider
  // recency pool and let re-confirmed older observations climb into the
  // window. With alpha = 0 the pool is exactly the configured count and the
  // rows come back as queried, i.e. the N most recent.
  const alpha = config.reinforcementAlpha ?? 0;
  const wanted = poolSize(config.totalObservationCount, alpha);
  // observationsForInjection drops private-only manual notes after the SQL
  // limit, so those notes must not crowd older public rows out of the window.
  // Widen the window until it is full or the matching rows run out. Doubling
  // bounds the extra queries at log2(matching rows / wanted).
  let limit = wanted;
  let pool: LocalObservation[];
  for (;;) {
    const rows = queryObservationsNewest(db, config, {
      limit,
      platformSource,
      projects,
      includeManualSaves: true,
      excludeSubagents: config.mainAgentOnly,
      withReinforcementDates: alpha > 0,
      branchScope,
    });
    pool = observationsForInjection(rows);
    if (pool.length >= wanted || rows.length < limit) break;
    limit *= 2;
  }
  return rankByStrength(pool.slice(0, wanted), config.totalObservationCount, alpha);
}

/**
 * Newest observations matching the active mode filters.
 *
 * Pass `projects` to stay on the SessionStart / `/api/context/inject` path
 * (strict project scope). Omit `projects` for a house-wide newest feed — used
 * only by the Grok Bot INDEX writer when a seat diary is thin. Do not add a
 * house-fallback query param to `/api/context/inject`.
 *
 * `includeManualSaves: true` lets explicit notes with no concepts pass the
 * concept filter. The Grok Bot seat INDEX historically includes every row
 * in a manual session regardless of mode and requests that with 'all'.
 */
export function queryObservationsNewest(
  db: DatabaseOwner,
  config: ContextConfig,
  options: {
    limit: number;
    platformSource?: string;
    projects?: string[];
    includeManualSaves?: boolean | 'all';
    excludeSubagents?: boolean;
    /** Also select the reinforcement history (only needed while ranking is on). */
    withReinforcementDates?: boolean;
    /** Leave out rows made on another branch's unmerged commits. */
    branchScope?: BranchScope | null;
  }
): LocalObservation[] {
  const typeArray = Array.from(config.observationTypes);
  const typePlaceholders = typeArray.map(() => '?').join(',');
  const conceptArray = Array.from(config.observationConcepts);
  const conceptPlaceholders = conceptArray.map(() => '?').join(',');
  const projects = (options.projects ?? []).filter(project => project.trim().length > 0);
  // Only an omitted project filter requests the house feed. An explicit list
  // that resolves to no keys must not turn a project context into that feed.
  if (options.projects !== undefined && projects.length === 0) return [];
  if (projects.length > PROJECT_KEYS_PER_QUERY) {
    const batches: LocalObservation[][] = [];
    for (let offset = 0; offset < projects.length; offset += PROJECT_KEYS_PER_QUERY) {
      batches.push(queryObservationsNewest(db, config, { ...options, projects: projects.slice(offset, offset + PROJECT_KEYS_PER_QUERY) }));
    }
    return newestUniqueRows(batches, options.limit);
  }

  const manualSession = `substr(o.memory_session_id, 1, 7) = 'manual-'`;
  // MemoryIngestRoutes also writes to manual sessions. Its concept-tagged
  // imports must match the configured concepts like any other observation.
  const manualNote = options.includeManualSaves === true
    ? `(${manualSession} AND o.concepts = '[]' AND o.subtitle = 'Manual memory') OR` : '';
  const allManual = options.includeManualSaves === 'all' ? `${manualSession} OR` : '';

  // #3274: SessionStart injection opts in. The seat INDEX passes `projects`
  // too, and must keep agent-tagged rows. A subagent row carries BOTH agent_id
  // and agent_type: transcript-watch rows (Grok Bot seats) carry agent_id alone
  // and must stay injected, or `session_start_context` returns nothing for them.
  const agentFilter = options.excludeSubagents ? `AND ${mainAgentRowSql('o')}` : '';

  const reinforcementColumn = options.withReinforcementDates ? ',\n      o.reinforcement_dates' : '';

  // Match the keyword reader: legacy concepts can be plain or JSON strings.
  // Normalize before json_each so malformed JSON cannot fail the whole query.
  const branchFilter = branchScopeSql('o.commit_sha', options.branchScope);
  const supersededFilter = hasSupersededByColumn(db.db) ? 'AND o.superseded_by IS NULL' : '';
  const filterSql = `(? IS NULL OR s.platform_source = ?)
      ${supersededFilter}
      ${agentFilter}
      ${branchFilter ? `AND ${branchFilter.sql}` : ''}
      AND (${allManual} (
        o.type IN (${typePlaceholders})
        AND (${manualNote} EXISTS (
          SELECT 1 FROM json_each(${CONCEPT_ARRAY_JSON_SQL})
          WHERE type = 'text' AND value IN (${conceptPlaceholders})
        ))
      ))`;
  const filterParams = [
    options.platformSource ?? null,
    options.platformSource ?? null,
    ...(branchFilter?.params ?? []),
    ...typeArray,
    ...conceptArray,
  ];

  // The house feed needs the same bounded windows. Force the global recency
  // index: without statistics SQLite can prefer the type index and sort every
  // matching observation (including its potentially large narrative).
  const winnersSql = projects.length === 0
    ? newestIdsSql(EPOCH_RANGES.map(range => `
      SELECT o.id, ${asMs('o.created_at_epoch')} AS created_at_epoch
      FROM observations o INDEXED BY idx_observations_created
      LEFT JOIN sdk_sessions s ON o.memory_session_id = s.memory_session_id
      WHERE o.created_at_epoch ${range} AND ${filterSql}
      ORDER BY o.created_at_epoch DESC, o.id DESC
      LIMIT ?`))
    : newestIdsPerProjectKeySql('o', projects.length, keyPredicate => `
      SELECT o.id, ${asMs('o.created_at_epoch')} AS created_at_epoch
      FROM observations o
      LEFT JOIN sdk_sessions s ON o.memory_session_id = s.memory_session_id
      WHERE ${keyPredicate} AND ${filterSql}
      ORDER BY o.created_at_epoch DESC, o.id DESC
      LIMIT ?`);
  const candidateParams = projects.length === 0
    ? EPOCH_RANGES.flatMap(() => [...filterParams, options.limit])
    : PROJECT_KEY_COLUMNS.flatMap(() =>
      projects.flatMap(project => EPOCH_RANGES.flatMap(() => [project, ...filterParams, options.limit])));

  const statement = db.db.prepare(`
    SELECT
      ${OBSERVATION_SELECT}${reinforcementColumn}
    FROM (${winnersSql}) w
    JOIN observations o ON o.id = w.id
    LEFT JOIN sdk_sessions s ON o.memory_session_id = s.memory_session_id
    ORDER BY ${asMs('o.created_at_epoch')} DESC, o.id DESC
  `);
  try {
    return statement.all(...candidateParams, options.limit) as LocalObservation[];
  } finally {
    statement.finalize();
  }
}

/** The welcome hint is for a checkout with neither kind of timeline memory. */
export function hasContextMemory(db: DatabaseOwner, requestedProjects: string[], platformSource?: string): boolean {
  const projects = projectReadKeys(db.db, requestedProjects);
  if (projects.length === 0) return false;
  // Reuse the same bindings in each branch. An all-projects request may have
  // many keys, and the first matching row is enough. CROSS JOIN keeps the keys as
  // the outer loop, so each one is an index seek. With `project IN (…)`, or an OR
  // over both columns, SQLite scans the whole table once the database has planner
  // statistics and the request has more than a few keys.
  const projectKeys = projects.map((_, index) => `(?${index + 1})`).join(',');
  const sourceParam = `?${projects.length + 1}`;
  const branches = ['observations', 'session_summaries'].flatMap(table => PROJECT_KEY_COLUMNS.map(column => `
    SELECT 1 FROM project_keys k
    CROSS JOIN ${table} m ON m.${column} COLLATE NOCASE = k.key
    LEFT JOIN sdk_sessions s ON m.memory_session_id = s.memory_session_id
    WHERE (${sourceParam} IS NULL OR s.platform_source = ${sourceParam})`));
  const statement = db.db.prepare(`
    WITH project_keys(key) AS (VALUES ${projectKeys})
    ${branches.join(' UNION ALL ')} LIMIT 1`);
  try {
    return Boolean(statement.get(...projects, platformSource ?? null));
  } finally {
    statement.finalize();
  }
}

export function querySummariesMulti(
  db: DatabaseOwner,
  projects: string[],
  config: ContextConfig,
  platformSource?: string,
  branchScope?: BranchScope | null,
): LocalSessionSummary[] {
  if (projects.length === 0) return [];
  const limit = config.sessionCount + SUMMARY_LOOKAHEAD;
  if (projects.length > PROJECT_KEYS_PER_QUERY) {
    const batches: LocalSessionSummary[][] = [];
    for (let offset = 0; offset < projects.length; offset += PROJECT_KEYS_PER_QUERY) {
      batches.push(querySummariesMulti(db, projects.slice(offset, offset + PROJECT_KEYS_PER_QUERY), config, platformSource, branchScope));
    }
    return newestUniqueRows(batches, limit);
  }
  const branchFilter = branchScopeSql('ss.commit_sha', branchScope);
  const platformParams = [platformSource ?? null, platformSource ?? null, ...(branchFilter?.params ?? [])];

  const winnersSql = newestIdsPerProjectKeySql('ss', projects.length, keyPredicate => `
      SELECT ss.id, ${asMs('ss.created_at_epoch')} AS created_at_epoch
      FROM session_summaries ss
      LEFT JOIN sdk_sessions s ON ss.memory_session_id = s.memory_session_id
      WHERE ${keyPredicate} AND (? IS NULL OR s.platform_source = ?)
        ${branchFilter ? `AND ${branchFilter.sql}` : ''}
      ORDER BY ss.created_at_epoch DESC, ss.id DESC
      LIMIT ?`);
  const perKeyParams = PROJECT_KEY_COLUMNS.flatMap(() =>
    projects.flatMap(project => EPOCH_RANGES.flatMap(() => [project, ...platformParams, limit])));

  const statement = db.db.prepare(`
    SELECT
      ss.id,
      ss.memory_session_id,
      COALESCE(s.platform_source, 'claude') as platform_source,
      ss.request,
      ss.investigated,
      ss.learned,
      ss.completed,
      ss.next_steps,
      ss.notes,
      ss.created_at,
      ${asMs('ss.created_at_epoch')} AS created_at_epoch,
      ss.project
    FROM (${winnersSql}) w
    JOIN session_summaries ss ON ss.id = w.id
    LEFT JOIN sdk_sessions s ON ss.memory_session_id = s.memory_session_id
    ORDER BY ${asMs('ss.created_at_epoch')} DESC, ss.id DESC
  `);
  try {
    return statement.all(...perKeyParams, limit) as LocalSessionSummary[];
  } finally {
    statement.finalize();
  }
}

/** Claude Code cuts a longer encoded project directory name to this length and appends a hash. */
export const CLAUDE_PROJECT_DIR_NAME_MAX_LENGTH = 200;

/** Claude Code's 32-bit string hash over UTF-16 code units, in base 36: the suffix of a cut name. */
function claudeProjectDirNameHash(cwd: string): string {
  let hash = 0;
  for (let index = 0; index < cwd.length; index++) hash = ((hash << 5) - hash + cwd.charCodeAt(index)) | 0;
  return Math.abs(hash).toString(36);
}

export function cwdToDashed(cwd: string): string {
  // Claude Code encodes a project's transcript directory by replacing EVERY
  // non-alphanumeric character with a dash, one-for-one (e.g.
  // `/Users/john.doe/my_project` -> `-Users-john-doe-my-project`, and a real
  // macOS temp cwd `/var/folders/m8/w_4jf2z.../T` -> `-var-folders-m8-w-4jf2z...-T`).
  // Replacing only `/` and `.` left other characters — underscores, spaces — in
  // the dir name, so the built path never matched the on-disk directory and
  // "Include last message" / memory-dir resolution silently no-opped for those
  // cwds (follow-up to the dot-only #2401 fix).
  // One dash per UTF-16 code unit: no `u` flag, so an emoji becomes two dashes,
  // as in Claude Code. A name longer than 200 characters is cut to 200 and gets
  // `-<hash of the raw cwd>` (Claude Code 2.1.289).
  const dashed = cwd.replace(/[^a-zA-Z0-9]/g, '-');
  if (dashed.length <= CLAUDE_PROJECT_DIR_NAME_MAX_LENGTH) return dashed;
  return `${dashed.slice(0, CLAUDE_PROJECT_DIR_NAME_MAX_LENGTH)}-${claudeProjectDirNameHash(cwd)}`;
}

function assistantTextFromEntry(entry: any): string | undefined {
  if (entry?.type !== 'assistant' || !Array.isArray(entry.message?.content)) return undefined;
  // Claude Code writes its own notices (usage limit, API error) as replies from this model.
  if (entry.message.model === '<synthetic>') return undefined;
  let text = '';
  for (const block of entry.message.content) {
    if (block?.type === 'text' && typeof block.text === 'string') text += block.text;
  }
  // This text bypasses observation storage and comes from the host's raw
  // transcript, so apply the same privacy boundary as captured messages.
  text = stripMemoryTags(text).trim();
  return text || undefined;
}

export function extractPriorMessages(transcriptPath: string): PriorMessages {
  try {
    if (!existsSync(transcriptPath)) return { assistantMessage: '' };
    // SessionStart needs one reply, not an in-memory copy of a long session.
    // Reuse the chunked reader while keeping this path's text-only semantics
    // (no synthetic tool-only reply).
    // Hold the reply until its prompt is in view: a wholly private prompt's
    // turn leaves no memory, so its reply stays out too.
    let reply: string | undefined;
    findLastJsonlEntryBackward(transcriptPath, entry => {
      if (!reply) {
        reply = assistantTextFromEntry(entry);
        return undefined;
      }
      const isPrivate = isPrivatePromptRow(entry);
      if (isPrivate) reply = undefined;
      return isPrivate === false ? true : undefined;
    });
    return { assistantMessage: reply ?? '' };
  } catch (error) {
    if (error instanceof Error) {
      logger.failure('WORKER', 'Failed to extract prior messages from transcript', { transcriptPath }, error);
    } else {
      logger.warn('WORKER', 'Failed to extract prior messages from transcript', { transcriptPath, error: String(error) });
    }
    return { assistantMessage: '' };
  }
}

export function getPriorSessionMessages(
  observations: Observation[],
  config: ContextConfig,
  currentSessionId: string | undefined,
  cwd: string
): PriorMessages {
  if (!config.showLastMessage || observations.length === 0) {
    return { assistantMessage: '' };
  }

  // This reader resolves Claude Code's project JSONL layout. Other platforms'
  // host IDs are a different namespace, even in a mixed-source memory timeline.
  // Manual saves also default to Claude, but their synthetic sessions have no transcript.
  const priorSessionObs = observations.find(obs =>
    normalizePlatformSource(obs.platform_source) === 'claude' &&
    !obs.memory_session_id?.startsWith('manual-') &&
    Boolean(obs.content_session_id || obs.memory_session_id) && // a note on a server has no session
    obs.memory_session_id !== currentSessionId && obs.content_session_id !== currentSessionId);
  if (!priorSessionObs) {
    return { assistantMessage: '' };
  }

  // The session id arrives from host payloads and synced rows and becomes a
  // path segment below, so refuse anything that can leave its directory.
  const priorSessionId = priorSessionObs.content_session_id ?? priorSessionObs.memory_session_id;
  if (typeof priorSessionId !== 'string' || !isSafeTranscriptSessionId(priorSessionId)) {
    return { assistantMessage: '' };
  }
  const dashedCwd = cwdToDashed(cwd);
  const transcriptPath = path.join(CLAUDE_CONFIG_DIR, 'projects', dashedCwd, `${priorSessionId}.jsonl`);
  return extractPriorMessages(transcriptPath);
}

function isSafeTranscriptSessionId(value: string): boolean {
  return value.length > 0
    && value !== '.'
    && value !== '..'
    && !value.includes('/')
    && !value.includes('\\')
    && !value.includes('\0');
}

export function prepareSummariesForTimeline(
  displaySummaries: SessionSummary[],
  allSummaries: SessionSummary[]
): SummaryTimelineItem[] {
  const mostRecentSummaryId = allSummaries[0]?.id;

  return displaySummaries.map((summary, i) => {
    const olderSummary = i === 0 ? null : allSummaries[i + 1];
    return {
      ...summary,
      displayEpoch: olderSummary ? olderSummary.created_at_epoch : summary.created_at_epoch,
      displayTime: olderSummary ? olderSummary.created_at : summary.created_at,
      shouldShowLink: summary.id !== mostRecentSummaryId
    };
  });
}

export function buildTimeline(
  observations: Observation[],
  summaries: SummaryTimelineItem[]
): TimelineItem[] {
  // storeObservations() stamps one turn's rows with a single epoch, so the
  // epoch does not order them. They arrive newest first, or in score order
  // when reinforcement ranking chose them. SQLite ids count up in stored
  // order. A server row's id is a UUID and nothing on the row gives its
  // place in the turn, so those keep the reverse of the order they were read in.
  const oldestFirst = [...observations].reverse().sort((a, b) =>
    a.created_at_epoch - b.created_at_epoch
    || (typeof a.id === 'number' && typeof b.id === 'number' ? a.id - b.id : 0));
  const timeline: TimelineItem[] = [
    ...oldestFirst.map(obs => ({ type: 'observation' as const, data: obs })),
    // Summaries arrive newest first (created_at_epoch DESC, id DESC). The
    // oldest one shown keeps its own time, which the next one borrows, so two
    // can share a display time; oldest first keeps them in stored order and
    // ends on the newest, whose details the context prints after the timeline.
    ...[...summaries].reverse().map(summary => ({ type: 'summary' as const, data: summary }))
  ];

  timeline.sort((a, b) => {
    const aEpoch = a.type === 'observation' ? a.data.created_at_epoch : a.data.displayEpoch;
    const bEpoch = b.type === 'observation' ? b.data.created_at_epoch : b.data.displayEpoch;
    return aEpoch - bEpoch;
  });

  return timeline;
}

export function getFullObservationIds(observations: Observation[], count: number): Set<Observation['id']> {
  return new Set(
    observations
      .slice(0, count)
      .map(obs => obs.id)
  );
}
