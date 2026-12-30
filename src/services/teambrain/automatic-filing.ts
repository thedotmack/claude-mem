import type { ParsedObservation } from '../../sdk/parser.js';
import { teamCategories } from '../../shared/team-categories.js';
import { starterFolders, type FolderCatalog } from '../../shared/team-folder-catalog.js';
import { isTeamProject, readTeamApps } from '../../shared/team-apps.js';
import { fetchTeamBrainStatus, teamBrainConnection } from '../../shared/teambrain.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import { mcpAppFromTool } from '../../shared/mcp-app.js';
import { findSecretSpans, hasRedactionMarker } from '../../utils/redaction.js';
import { isProjectExcluded } from '../../utils/project-filter.js';
import type { DatabaseManager } from '../worker/DatabaseManager.js';
import type { PendingMessageWithId } from '../worker-types.js';

const words = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const settings = () => SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH, true, { readOnly: true });
const sensitive = /[\r\n]|[<>@/\\]|\d{7}|\b(private|personal|restricted|confidential|secret|password|credentials?|tokens?|transcript|meeting|medical|payroll|salary|passport|ssn|bank|api[ _-]?key)\b/i;

// Only the bounded, generated title and subtitle may leave the source project. Folder
// names and phrases are data, never extra instructions to the observer.
export function matchFolder(note: ParsedObservation, folders: FolderCatalog['folders']): number {
  const title = note.title?.trim();
  const subtitle = note.subtitle?.trim() ?? '';
  if (!title || title.length > 160 || subtitle.length > 240 ||
      [title, subtitle].some(field => sensitive.test(field) || hasRedactionMarker(field) || findSecretSpans(field).length)
      || !['decision', 'feature', 'bugfix', 'refactor', 'discovery', 'change'].includes(note.type)) return -1;
  const text = ' ' + words(title) + ' ';
  const detail = ' ' + words(subtitle) + ' ';
  let best = -1, score = 0;
  folders.forEach((folder, i) => {
    const phrases = [...new Set([folder.name, ...folder.terms].map(words))];
    const points = phrases.reduce((total, term) =>
      total + (term && [text, detail].some(field => field.includes(' ' + term + ' ')) ? term.split(' ').length : 0), 0);
    if (points > score) { best = i; score = points; }
    else if (points === score) best = -1;
  });
  if (score) return best;
  const fallback = { decision: 'decisions', feature: 'product', bugfix: 'engineering', refactor: 'engineering' };
  return folders.findIndex(f => Object.hasOwn(fallback, note.type)
    && f.id === fallback[note.type as keyof typeof fallback] && f.name.toLowerCase() === f.id);
}

/** Only new, committed observations from an enrolled workspace. No provider
 * call, replay, history scan or full transcript on this path. */
export async function fileTeamOutcomes(
  db: DatabaseManager, source: string, platform: string,
  batch: PendingMessageWithId[], notes: ParsedObservation[],
): Promise<void> {
  if (!notes.length || !batch.length || batch.some(m => m.type !== 'observation' || !m.tool_name
    || (m.captureProject && m.captureProject !== source) || m.mediaRefs?.length
    || m.mcpToolName || mcpAppFromTool(m.tool_name, undefined, platform))) return;
  const local = readTeamApps();
  if (!local?.categoryEnrollment || !local.checkedAt) return;
  const start = settings();
  const connection = teamBrainConnection(start);
  if (!connection || isProjectExcluded(source, start.CLAUDE_MEM_EXCLUDED_PROJECTS)) return;
  const org = words(source.split('/')[0]);
  if (!org || ['private', 'personal', 'unknown', 'unknown project', 'home', 'default'].includes(org)) return;
  const eligible = Object.entries(local.categoryEnrollment).filter(([, e]) =>
    e.origin === connection.teambrainUrl && e.user === connection.syncUserId && words(e.name) === org);
  if (eligible.length !== 1) return;
  const [id, enrollment] = eligible[0];
  if (!local.teamProjects?.[id]?.length || batch.some(m => !(m._originalTimestamp >= enrollment.since))) return;
  const status = await fetchTeamBrainStatus(connection, 3000, true);
  if (!status.ok) return;
  const finish = settings();
  const current = teamBrainConnection(finish);
  const latest = readTeamApps();
  if (!current || current.syncToken !== connection.syncToken || current.syncUserId !== connection.syncUserId
    || current.teambrainUrl !== connection.teambrainUrl || isProjectExcluded(source, finish.CLAUDE_MEM_EXCLUDED_PROJECTS) || !latest?.checkedAt
    || latest.categoryEnrollment?.[id]?.since !== enrollment.since || !latest.teamProjects?.[id]?.length) return;
  const matches = status.value.filter(t => words(t.name) === org);
  const [team] = matches;
  if (matches.length !== 1 || team.id !== id || !team.broadcasting || !team.projects?.length
    || status.value.some(t => t.broadcasting && isTeamProject(t.projects, source))) return;

  const folders = team.folderCatalog?.folders ?? starterFolders;
  const keys = teamCategories(connection.teambrainUrl, team);
  for (const note of notes) {
    const key = keys[matchFolder(note, folders)];
    if (!key || !team.projects.includes(key) || isProjectExcluded(key, finish.CLAUDE_MEM_EXCLUDED_PROJECTS)
      || status.value.some(t => t.id !== id && t.broadcasting && isTeamProject(t.projects, key))) continue;
    const store = db.getSessionStore();
    const session = store.getOrCreateManualSession(key, platform);
    const saved = store.storeObservation(session, key, {
      title: note.title!.trim(), type: note.type, subtitle: note.subtitle?.trim() || null, narrative: null,
      facts: [], concepts: [], files_read: [], files_modified: [],
    });
    if (saved.inserted) db.getCloudSync()?.notify();
  }
}
