import { extname } from 'node:path';
import { createHash } from 'node:crypto';
import type { RemoteDeliverablesPayload } from '../../shared/hook-spool.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import { normalizePlatformSource } from '../../shared/platform-source.js';
import { isProjectExcluded } from '../../utils/project-filter.js';
import { stripMemoryTags } from '../../utils/tag-stripping.js';
import type { SessionStore } from '../sqlite/SessionStore.js';
import type { ReviewStackImportCard } from '../../shared/review-stack.js';
import { publishAutomaticFileCards } from './automatic-deliverable-reviews.js';
import { sharedProjectKey } from './shared-projection.mjs';

/** A remote client's file has no route on this worker. Publish just the name of a confirmed output.
 * Recheck the session and event's actual turn before admitting metadata, including delayed retries. */
export function admitRemoteDeliverables(store: SessionStore, payload: RemoteDeliverablesPayload): {changed: number; awaitingSession: boolean} {
  const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
  const none = {changed: 0, awaitingSession: false};
  if (String(settings.CLAUDE_MEM_DELIVERABLES_ENABLED).toLowerCase() === 'false') return none;
  const platform = normalizePlatformSource(payload.platformSource);
  const session = payload.contentSessionId;
  const db = store.db;
  return db.transaction(() => {
    const sessionId = store.findSessionDbIdByContentSessionId(session, platform);
    if (sessionId === null) return {changed: 0, awaitingSession: !store.isSessionDeleted(platform, session)};
    const row = store.getSessionById(sessionId);
    const { recordedFolder } = store.getRecordedFolderForConversation(platform, session);
    if (!row || isProjectExcluded(recordedFolder ?? row.project, settings.CLAUDE_MEM_EXCLUDED_PROJECTS)
      || isProjectExcluded(row.project, settings.CLAUDE_MEM_EXCLUDED_PROJECTS)) return none;
    const deviceId = store.getLocalSyncDeviceId();
    const inputs = new Map<string, {card: ReviewStackImportCard; at: number}>();
    const deletedAt = store.getSessionDeletedAtEpochMs(platform, session);
    let awaitingSession = !deviceId;
    const project = sharedProjectKey(row.project);
    const focus = project ? stripMemoryTags(project).slice(0, 64).trim() || 'My Work' : 'My Work';
    for (const file of payload.files) {
      if (store.isBeforeSessionDeletion(platform, session, file.occurredAtEpoch)) continue;
      const number = store.getPromptNumberFromUserPrompts(session, sessionId, file.occurredAtEpoch);
      const prompt = store.getUserPrompt(session, number, sessionId);
      // A private turn returns an empty string. An unregistered prompt may still be in flight.
      if (prompt === null) { awaitingSession = true; continue; }
      if (!stripMemoryTags(prompt).trim() || !deviceId) continue;
      const key = 'auto-file:remote_' + createHash('sha256').update(JSON.stringify([platform, session, deletedAt, file.version])).digest('hex');
      if (db.query('SELECT 1 FROM remote_deliverable_reviews WHERE card_key=?').get(key)) continue;
      const name = stripMemoryTags(file.name) === file.name ? file.name : 'File';
      const words = name.slice(0, name.length - extname(name).length).split(/[\s_.-]+/u).filter(Boolean).slice(0, 3).join(' ').slice(0, 64).trim();
      inputs.set(key, {at:file.occurredAtEpoch, card:{
        key, focus, title:`Review ${words || 'agent'} output`, excerpt:name,
        what:'Your agent created this file during a session on another computer.',
        context:'The original file is on the computer where the agent created it.',
      }});
    }
    if (!inputs.size) return {changed:0, awaitingSession};
    const {changed, keys} = publishAutomaticFileCards(db, deviceId, [...inputs.values()]);
    const add = db.prepare('INSERT INTO remote_deliverable_reviews (platform_source,content_session_id,card_key) VALUES (?,?,?)');
    for (const key of keys) add.run(platform, session, key);
    return {changed, awaitingSession};
  }).immediate();
}
