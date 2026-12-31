import { existsSync } from 'fs';
import path from 'path';
import type { DatabaseManager } from '../worker/DatabaseManager.js';
import { SettingsDefaultsManager, type SettingsDefaults } from '../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import { parseContextCountValue } from '../../shared/context-count.js';
import { createTimelineDateFormatters, formatTime, groupByDate } from '../../shared/timeline-formatting.js';
import { epochMs } from '../../shared/epoch-ms.js';
import { isProjectExcluded } from '../../utils/project-filter.js';
import { isExcludedFolder, parseFolderListSetting } from '../../utils/claude-md-utils.js';
import { writeAgentsMd } from '../../utils/agents-md-utils.js';
import { tableCellText } from '../worker/FormattingService.js';
import { projectReadKeys } from '../sqlite/project-read-keys.js';
import { MILLIS_EPOCH_FLOOR } from '../telemetry/common.js';
import { logger } from '../../utils/logger.js';

interface ProjectObservationRow {
  id: number;
  title: string | null;
  subtitle: string | null;
  narrative: string | null;
  facts: string | null;
  type: string;
  created_at_epoch: number;
}

const TYPE_ICONS: Record<string, string> = {
  bugfix: '●',
  feature: '◆',
  refactor: '↻',
  change: '✓',
  discovery: '○',
  decision: '⚖',
  session: '◎',
  prompt: '”',
};

function estimateTokens(obs: ProjectObservationRow): number {
  const size = (obs.title?.length || 0) +
    (obs.subtitle?.length || 0) +
    (obs.narrative?.length || 0) +
    (obs.facts?.length || 0);
  return Math.ceil(size / 4);
}

function queryLatestProjectObservations(
  dbManager: DatabaseManager,
  project: string,
  limit: number,
): ProjectObservationRow[] {
  const db = dbManager.getSessionStore().db;
  const keys = projectReadKeys(db, [project]);
  if (keys.length === 0 || limit <= 0) return [];

  const placeholders = keys.map(() => '?').join(', ');
  const sql = `
    SELECT id, title, subtitle, narrative, facts, type, created_at_epoch
    FROM observations
    WHERE project COLLATE NOCASE IN (${placeholders})
       OR merged_into_project COLLATE NOCASE IN (${placeholders})
    ORDER BY
      CASE WHEN created_at_epoch >= ${MILLIS_EPOCH_FLOOR} THEN created_at_epoch ELSE created_at_epoch * 1000 END DESC,
      id DESC
    LIMIT ?
  `;
  return db.prepare(sql).all(...keys, ...keys, limit) as ProjectObservationRow[];
}

/** Formats recent saved observations into a compact markdown timeline for AGENTS.md. */
export function renderProjectAgentsMarkdown(rows: ProjectObservationRow[]): string {
  if (rows.length === 0) return '';

  const { formatDate } = createTimelineDateFormatters();
  const byDate = groupByDate(rows, row => epochMs(row.created_at_epoch), {
    order: 'desc',
    formatDate: date => formatDate(date),
  });

  const lines: string[] = ['# Recent Activity', ''];
  for (const [day, dayRows] of byDate) {
    lines.push(`### ${day}`, '', '| ID | Time | T | Title | Read |', '|----|------|---|-------|------|');
    let lastTime = '';
    for (const row of dayRows) {
      const time = formatTime(epochMs(row.created_at_epoch));
      const timeDisplay = time === lastTime ? '"' : time;
      lastTime = time;
      const icon = TYPE_ICONS[row.type] || '•';
      const title = tableCellText(row.title || 'Untitled');
      const tokens = `~${estimateTokens(row)}`;
      lines.push(`| #${row.id} | ${timeDisplay} | ${icon} | ${title} | ${tokens} |`);
    }
    lines.push('');
  }
  return lines.join('\n').trim();
}

/** Resolves the most recent existing checkout path recorded for a project. */
export function resolveLatestProjectCwd(dbManager: DatabaseManager, project: string): string | undefined {
  try {
    const db = dbManager.getSessionStore().db;
    const keys = projectReadKeys(db, [project]);
    if (keys.length === 0) return undefined;
    const placeholders = keys.map(() => '?').join(', ');
    const row = db.prepare(`
      SELECT cwd FROM sdk_sessions
      WHERE project COLLATE NOCASE IN (${placeholders})
        AND cwd IS NOT NULL AND TRIM(cwd) != ''
      ORDER BY started_at_epoch DESC, id DESC
      LIMIT 1
    `).get(...keys) as { cwd: string } | null;
    const cwd = row?.cwd?.trim();
    return cwd && existsSync(cwd) ? cwd : undefined;
  } catch {
    return undefined;
  }
}

function touchesRootAgentsMd(filePaths: readonly string[], projectRoot: string): boolean {
  const resolvedRoot = path.resolve(projectRoot);
  const caseInsensitive = process.platform === 'win32';
  return filePaths.some(filePath => {
    if (!filePath) return false;
    const resolved = path.isAbsolute(filePath) ? path.resolve(filePath) : path.resolve(resolvedRoot, filePath);
    if (path.dirname(resolved) !== resolvedRoot) return false;
    const base = path.basename(resolved);
    return caseInsensitive ? base.toLowerCase() === 'agents.md' : base === 'AGENTS.md';
  });
}

export interface SyncRootAgentsMdOptions {
  dbManager: DatabaseManager;
  project: string;
  projectRoot?: string;
  filePaths?: string[];
  settings?: SettingsDefaults;
  settingsPath?: string;
}

/**
 * Updates `<projectRoot>/AGENTS.md` from recently saved observations/memories
 * when `CLAUDE_MEM_AUTO_AGENTS_MD_ENABLED` is explicitly `'true'`.
 */
export function syncRootAgentsMd(options: SyncRootAgentsMdOptions): void {
  const settings = options.settings ?? SettingsDefaultsManager.loadFromFile(options.settingsPath ?? USER_SETTINGS_PATH);
  if (settings.CLAUDE_MEM_AUTO_AGENTS_MD_ENABLED !== 'true') return;

  const explicitRoot = options.projectRoot?.trim();
  const projectRoot = (explicitRoot && existsSync(explicitRoot) ? explicitRoot : undefined)
    ?? resolveLatestProjectCwd(options.dbManager, options.project);
  if (!projectRoot || !existsSync(projectRoot)) return;
  if (isProjectExcluded(projectRoot, settings.CLAUDE_MEM_EXCLUDED_PROJECTS)) return;

  const excludePaths = parseFolderListSetting(settings, 'CLAUDE_MEM_FOLDER_MD_EXCLUDE');
  if (excludePaths.length > 0 && isExcludedFolder(projectRoot, excludePaths)) return;
  if (options.filePaths?.length && touchesRootAgentsMd(options.filePaths, projectRoot)) return;

  const limit = parseContextCountValue(settings.CLAUDE_MEM_CONTEXT_OBSERVATIONS) ?? 50;
  if (limit === 0) return;

  const rows = queryLatestProjectObservations(options.dbManager, options.project, limit);
  const markdown = renderProjectAgentsMarkdown(rows);
  if (!markdown) return;

  try {
    writeAgentsMd(path.join(projectRoot, 'AGENTS.md'), markdown);
  } catch (error) {
    logger.warn('AGENTS_MD', 'Root AGENTS.md update failed (non-critical)', { projectRoot }, error as Error);
  }
}
