/**
 * The context half of `claude-mem teambrain join|share`: for each folder about
 * to be shared, whether its sessions start with the team brief, and whether
 * claude-mem keeps CLAUDE.md files of recent work in it
 * (shared/folder-context.ts). The terminal saves the answers in settings.json
 * itself, so they work with a running worker that predates them.
 */
import * as p from '@clack/prompts';
import { folderContextOf } from '../../shared/folder-context.js';
import { relayedLine } from '../../shared/relayed-text.js';
import type { SettingsDefaults } from '../../shared/SettingsDefaultsManager.js';
import type { FolderContextAnswer, TeamSharingContext } from '../../shared/team-sharing.js';
import { singleSegmentProjects, teamProjectFolderKey } from '../../shared/teambrain.js';

export type FolderContextAnswers = Record<string, FolderContextAnswer>;

/** One row per folder; a repository's worktrees are one folder. */
function foldersOf(projects: string[]): Array<{ key: string; label: string }> {
  const knownSingles = singleSegmentProjects(projects);
  const folders = new Map<string, string>();
  for (const project of projects) {
    const key = teamProjectFolderKey(project, knownSingles);
    if (key && !folders.has(key)) folders.set(key, relayedLine(project));
  }
  return [...folders].map(([key, label]) => ({ key, label }));
}

/** TTY only. Null when cancelled; empty when there is no folder to ask about. */
export async function promptFolderContext(
  teamName: string,
  projects: string[],
  settings: Partial<SettingsDefaults>,
): Promise<FolderContextAnswers | null> {
  const folders = foldersOf(projects);
  if (folders.length === 0) return {};
  const current = folderContextOf(settings);
  const options = folders.map(({ key, label }) => ({ value: key, label }));
  const brief = await p.multiselect<string>({
    message: `Start agent sessions in these folders with the ${teamName} brief? A folder you uncheck starts without it.`,
    options,
    initialValues: folders.filter(({ key }) => !current.briefLeftOut.includes(key)).map(({ key }) => key),
    required: false,
    maxItems: 12,
  });
  if (p.isCancel(brief)) return null;

  let files = current.folderFiles;
  if (current.folderFilesEverywhere) {
    p.log.info('claude-mem already keeps CLAUDE.md files of recent work in every folder (CLAUDE_MEM_FOLDER_CLAUDEMD_ENABLED is on).');
  } else {
    const picked = await p.multiselect<string>({
      message: 'Add context to these folders automatically? claude-mem keeps a CLAUDE.md of recent work in their subfolders, '
        + 'not the top folder of a git repository, and updates it as you work.',
      options,
      initialValues: folders.filter(({ key }) => current.folderFiles.includes(key)).map(({ key }) => key),
      required: false,
      maxItems: 12,
    });
    if (p.isCancel(picked)) return null;
    files = picked;
  }
  return Object.fromEntries(folders.map(({ key }) => [key, { brief: brief.includes(key), files: files.includes(key) }]));
}

function folderList(keys: string[]): string {
  return keys.map(relayedLine).join(', ');
}

/** What was just answered, in two lines. The global switch keeps files on whatever a folder's own answer is. */
export function describeAnswers(teamName: string, answers: FolderContextAnswers, filesEverywhere: boolean): string[] {
  const folders = Object.entries(answers);
  const brief = folders.filter(([, answer]) => answer.brief).map(([key]) => key);
  const files = folders.filter(([, answer]) => answer.files).map(([key]) => key);
  const filesLine = files.length > 0
    ? `claude-mem keeps CLAUDE.md files of recent work in ${folderList(files)}.`
    : 'claude-mem adds no CLAUDE.md files to these folders.';
  return [
    brief.length > 0 ? `Sessions in ${folderList(brief)} start with the ${teamName} brief.` : `Sessions in these folders start without the ${teamName} brief.`,
    filesEverywhere ? 'claude-mem keeps CLAUDE.md files of recent work in every folder.' : filesLine,
  ];
}

/** One line for `teambrain status`, or null when every folder has the defaults. */
export function describeFolderContext(context: TeamSharingContext): string | null {
  const parts: string[] = [];
  if (context.briefLeftOut.length > 0) parts.push(`sessions in ${folderList(context.briefLeftOut)} start without the team brief`);
  if (context.folderFilesEverywhere) parts.push('CLAUDE.md files of recent work in every folder');
  else if (context.folderFiles.length > 0) parts.push(`CLAUDE.md files of recent work in ${folderList(context.folderFiles)}`);
  return parts.length > 0 ? `  Context: ${parts.join('; ')}.` : null;
}
