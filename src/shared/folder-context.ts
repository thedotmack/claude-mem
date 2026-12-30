/**
 * The context claude-mem adds by itself, folder by folder: the TeamBrain brief
 * at session start (cli/handlers/context.ts), and the CLAUDE.md files of recent
 * work it keeps in a folder's subfolders (utils/claude-md-utils.ts). When
 * `claude-mem teambrain join|share` or the TeamBrain sharing page asks which
 * folders a team gets, it asks about both for each of them.
 *
 * A folder is named by its TeamBrain key (teamProjectKey), so a repository's
 * worktrees answer as the repository. Folders nobody answered for keep the
 * defaults: the brief is added, and folder files follow
 * CLAUDE_MEM_FOLDER_CLAUDEMD_ENABLED (off unless turned on).
 */
import { USER_SETTINGS_PATH } from './paths.js';
import type { SettingsDefaults } from './SettingsDefaultsManager.js';
import { updateSettingsDocument } from './settings-document.js';
import type { FolderContextAnswer, TeamSharingContext } from './team-sharing.js';
import { singleSegmentProjects, teamProjectFolderKey, teamProjectKey } from './teambrain.js';
import { logger } from '../utils/logger.js';

export type FolderContextSettings = Pick<
  SettingsDefaults,
  'CLAUDE_MEM_FOLDER_CLAUDEMD_ENABLED' | 'CLAUDE_MEM_FOLDER_MD_PROJECTS' | 'CLAUDE_MEM_TEAMBRAIN_BRIEF_EXCLUDE'
>;
type FolderListKey = 'CLAUDE_MEM_FOLDER_MD_PROJECTS' | 'CLAUDE_MEM_TEAMBRAIN_BRIEF_EXCLUDE';

/**
 * A folder key list. settings.json is hand-edited, so it may hold a JSON list
 * as well as the JSON text of one (an env override is always text). Anything
 * else is logged and read as no folders, which leaves the defaults in force.
 */
function folderKeys(settings: Partial<FolderContextSettings>, key: FolderListKey): string[] {
  const raw: unknown = settings[key];
  let parsed: unknown = raw;
  if (!Array.isArray(raw)) {
    try {
      parsed = JSON.parse(typeof raw === 'string' && raw.trim() ? raw : '[]');
    } catch {
      parsed = null;
    }
  }
  if (!Array.isArray(parsed)) {
    logger.warn('SETTINGS', `${key} is not a JSON list of folder names; reading it as none`);
    return [];
  }
  return [...new Set(parsed.filter((name): name is string => typeof name === 'string').map(teamProjectKey).filter(Boolean))];
}

function everyFolderHasFiles(settings: Partial<FolderContextSettings>): boolean {
  const value: unknown = settings.CLAUDE_MEM_FOLDER_CLAUDEMD_ENABLED;
  return value === 'true' || value === true;
}

/** Whether claude-mem keeps CLAUDE.md files of recent work in this project's subfolders. */
export function folderFilesOn(settings: Partial<FolderContextSettings>, project: string): boolean {
  if (everyFolderHasFiles(settings)) return true;
  const keys = folderKeys(settings, 'CLAUDE_MEM_FOLDER_MD_PROJECTS');
  const key = teamProjectFolderKey(project, singleSegmentProjects(keys));
  return Boolean(key) && keys.includes(key);
}

/** Whether sessions in this project start with the TeamBrain brief. */
export function teamBriefOn(settings: Partial<FolderContextSettings>, project: string): boolean {
  const keys = folderKeys(settings, 'CLAUDE_MEM_TEAMBRAIN_BRIEF_EXCLUDE');
  const key = teamProjectFolderKey(project, singleSegmentProjects(keys));
  return !key || !keys.includes(key);
}

/** What the sharing page and the terminal show as answered so far. */
export function folderContextOf(settings: Partial<FolderContextSettings>): TeamSharingContext {
  return {
    folderFilesEverywhere: everyFolderHasFiles(settings),
    folderFiles: folderKeys(settings, 'CLAUDE_MEM_FOLDER_MD_PROJECTS'),
    briefLeftOut: folderKeys(settings, 'CLAUDE_MEM_TEAMBRAIN_BRIEF_EXCLUDE'),
  };
}

/** The two settings after these answers. Folders that were not answered keep what they had. */
export function folderContextUpdates(
  settings: Partial<FolderContextSettings>,
  answers: Record<string, FolderContextAnswer>,
): Record<FolderListKey, string> {
  const files = new Set(folderKeys(settings, 'CLAUDE_MEM_FOLDER_MD_PROJECTS'));
  const leftOut = new Set(folderKeys(settings, 'CLAUDE_MEM_TEAMBRAIN_BRIEF_EXCLUDE'));
  const knownSingles = singleSegmentProjects([...files, ...leftOut, ...Object.keys(answers)]);
  for (const [folder, answer] of Object.entries(answers)) {
    const key = teamProjectFolderKey(folder, knownSingles);
    if (!key) continue;
    if (answer.files) files.add(key);
    else files.delete(key);
    if (answer.brief) leftOut.delete(key);
    else leftOut.add(key);
  }
  return {
    CLAUDE_MEM_FOLDER_MD_PROJECTS: JSON.stringify([...files]),
    CLAUDE_MEM_TEAMBRAIN_BRIEF_EXCLUDE: JSON.stringify([...leftOut]),
  };
}

/**
 * Saves the answers in settings.json, which the worker and the session hook
 * read on every use, so they apply from the next observation and session with
 * no restart. A settings file that cannot be read is never written over.
 */
export function saveFolderContext(
  answers: Record<string, FolderContextAnswer>,
  path: string = USER_SETTINGS_PATH,
): { ok: true } | { ok: false; reason: string } {
  const result = updateSettingsDocument(path, {}, {}, target => {
    Object.assign(target, folderContextUpdates(target as Partial<FolderContextSettings>, answers));
  });
  if (result.status !== 'refused') return { ok: true };
  const cause = result.error instanceof Error ? result.error.message : String(result.error);
  return { ok: false, reason: `${path} could not be updated (${cause})` };
}
