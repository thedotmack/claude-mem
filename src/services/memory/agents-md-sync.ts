import { existsSync } from 'fs';
import path from 'path';
import type { DatabaseManager } from '../worker/DatabaseManager.js';
import { SettingsDefaultsManager, type SettingsDefaults } from '../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import { createTimelineDateFormatters, formatTime, groupByDate } from '../../shared/timeline-formatting.js';
import { isProjectExcluded } from '../../utils/project-filter.js';
import { getProjectContextWithRoot, realpathOrSelf } from '../../utils/project-name.js';
import { readProjectModeId } from '../../utils/project-mode-file.js';
import { isExcludedFolder, parseFolderListSetting } from '../../utils/claude-md-utils.js';
import { writeAgentsMd } from '../../utils/agents-md-utils.js';
import { loadContextConfig } from '../context/ContextConfigLoader.js';
import { queryObservationsMulti } from '../context/ObservationCompiler.js';
import type { Observation } from '../context/types.js';
import { ModeManager } from '../domain/ModeManager.js';
import { cutBranchScopeToStamped, resolveBranchScope, stampedCommitShas } from '../git/branch-visibility.js';
import { tableCellText } from '../worker/FormattingService.js';
import { projectReadKeys } from '../sqlite/project-read-keys.js';
import { logger } from '../../utils/logger.js';
import { asMs } from '../telemetry/common.js';

type TimelineRow = Pick<Observation, 'id' | 'title' | 'subtitle' | 'narrative' | 'facts' | 'type' | 'created_at_epoch'>;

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

function estimateTokens(obs: TimelineRow): number {
  const size = (obs.title?.length || 0) +
    (obs.subtitle?.length || 0) +
    (obs.narrative?.length || 0) +
    (obs.facts?.length || 0);
  return Math.ceil(size / 4);
}

/** Formats recent saved observations into a compact markdown timeline for AGENTS.md. */
export function renderProjectAgentsMarkdown(rows: TimelineRow[]): string {
  if (rows.length === 0) return '';

  const { formatDate } = createTimelineDateFormatters();
  const byDate = groupByDate(rows, row => row.created_at_epoch, {
    order: 'desc',
    formatDate: date => formatDate(date),
  });

  const lines: string[] = ['# Recent Activity', ''];
  for (const [day, dayRows] of byDate) {
    lines.push(`### ${day}`, '', '| ID | Time | T | Title | Read |', '|----|------|---|-------|------|');
    let lastTime = '';
    for (const row of dayRows) {
      const time = formatTime(row.created_at_epoch);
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

/** The folder the project's most recent session ran in; it may be a subfolder of the checkout. */
function latestProjectCwd(dbManager: DatabaseManager, project: string): string | undefined {
  const db = dbManager.getSessionStore().db;
  const keys = projectReadKeys(db, [project]);
  if (keys.length === 0) return undefined;
  const row = db.prepare(`
    SELECT cwd FROM sdk_sessions
    WHERE project COLLATE NOCASE IN (${keys.map(() => '?').join(', ')})
      AND cwd IS NOT NULL AND TRIM(cwd) != ''
    ORDER BY ${asMs('started_at_epoch')} DESC, id DESC
    LIMIT 1
  `).get(...keys) as { cwd: string } | null;
  return row?.cwd.trim();
}

function touchesRootAgentsMd(filePaths: readonly string[], projectRoot: string): boolean {
  const resolvedRoot = path.resolve(projectRoot);
  const caseInsensitive = process.platform === 'win32';
  return filePaths.some(filePath => {
    if (!filePath) return false;
    const resolved = path.isAbsolute(filePath) ? path.resolve(filePath) : path.resolve(resolvedRoot, filePath);
    // Git reports the real path of a checkout reached through a symlink.
    if (realpathOrSelf(path.dirname(resolved)) !== realpathOrSelf(resolvedRoot)) return false;
    const base = path.basename(resolved);
    return caseInsensitive ? base.toLowerCase() === 'agents.md' : base === 'AGENTS.md';
  });
}

export interface SyncRootAgentsMdOptions {
  dbManager: DatabaseManager;
  project: string;
  /** Any folder of the checkout; the file is written at its git root. */
  projectRoot?: string;
  filePaths?: string[];
  settings?: SettingsDefaults;
  settingsPath?: string;
}

/**
 * Updates AGENTS.md at the root of a project's git checkout with its recent
 * memories, when `CLAUDE_MEM_AUTO_AGENTS_MD_ENABLED` is explicitly `'true'`.
 *
 * The file is often committed, so it lists only what session start would
 * inject: private notes, other branches' unmerged work and subagent rows stay
 * out. Never rejects: the memory is already saved when this runs.
 */
export async function syncRootAgentsMd(options: SyncRootAgentsMdOptions): Promise<void> {
  const { dbManager, project } = options;
  try {
    const settings = options.settings ?? SettingsDefaultsManager.loadFromFile(options.settingsPath ?? USER_SETTINGS_PATH);
    if (settings.CLAUDE_MEM_AUTO_AGENTS_MD_ENABLED !== 'true') return;

    const cwd = options.projectRoot?.trim() || latestProjectCwd(dbManager, project);
    if (!cwd || !existsSync(cwd)) return;
    const { context, repoRoot } = getProjectContextWithRoot(cwd);
    if (!repoRoot) return;
    // A note can name another project than the checkout it was saved from, and
    // a session can move to another repository. Neither belongs in this file.
    if (!context.allProjects.some(name => name.toLowerCase() === project.toLowerCase())) return;
    // Exclusions may spell the folder as the person opened it or as git resolves it.
    const folders = [cwd, repoRoot];
    if (folders.some(folder => isProjectExcluded(folder, settings.CLAUDE_MEM_EXCLUDED_PROJECTS))) return;
    const excludePaths = parseFolderListSetting(settings, 'CLAUDE_MEM_FOLDER_MD_EXCLUDE');
    if (excludePaths.length > 0 && folders.some(folder => isExcludedFolder(folder, excludePaths))) return;
    if (options.filePaths?.length && touchesRootAgentsMd(options.filePaths, repoRoot)) return;

    const modes = ModeManager.getInstance();
    const config = loadContextConfig(modes.resolveMode(readProjectModeId(repoRoot)), [modes.getActiveMode()]);
    if (config.totalObservationCount === 0) return;
    const branchScope = config.branchScopedMemory === false ? null : await resolveBranchScope(repoRoot);

    const store = dbManager.getSessionStore();
    const rows = queryObservationsMulti(
      store,
      projectReadKeys(store.db, context.allProjects),
      config,
      undefined,
      cutBranchScopeToStamped(branchScope, () => stampedCommitShas(store.db)),
    );
    const markdown = renderProjectAgentsMarkdown(rows);
    if (markdown) writeAgentsMd(path.join(repoRoot, 'AGENTS.md'), markdown);
  } catch (error) {
    logger.warn('AGENTS_MD', 'Root AGENTS.md update failed (non-critical)', { project }, error as Error);
  }
}
