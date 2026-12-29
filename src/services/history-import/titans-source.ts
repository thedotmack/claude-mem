import { createHash } from 'node:crypto';
import type { SessionStore } from '../sqlite/SessionStore.js';
import { readArchivedTurnEvents } from '../sqlite/transcript-archive.js';
import { getTranscriptChunks } from '../sqlite/transcript-segments.js';
import { MEDIA_PROMPT_PLACEHOLDER, normalizeStoredPromptText } from '../sqlite/prompt-storage.js';
import { CONVERSATION_OBSERVATION_TYPE_IDS } from '../../shared/conversation-observation-types.js';
import { isProjectExcluded } from '../../utils/project-filter.js';
import { stripMemoryTags } from '../../utils/tag-stripping.js';
import { nativeTitansTurns } from './titans-native.js';

/** The scan runs on the worker's main thread, so it lets waiting requests in this often.
 * Half of the 100 ms in which a reply still feels immediate, leaving the rest for the request. */
const MAX_SCAN_SLICE_MS = 50;

export interface Candidate {
  promptId: number;
  missing?: Set<number>;
  native?: { userText: string; assistantText: string; valid(): boolean };
}

interface Anchor {
  sessionDbId: number; promptNumber: number; contentSessionId: string;
  memoryId: string | null; project: string; platformSource: string; cwd: string | null;
  at: number; prompt: string; nativeId: string | null; grantAccount: string | null;
}

export function lastPrompt(store: SessionStore): number {
  return store.db.query<{ id: number }, []>('SELECT coalesce(max(id),0) AS id FROM user_prompts').get()!.id;
}

/** Never retain a SQLite cursor or a read transaction across a model call. */
export async function* candidates(store: SessionStore, through: number, excluded: string, stop: () => boolean,
  home?: string): AsyncGenerator<Candidate> {
  const missing = new Set<number>();
  let cursor = 0;
  const page = store.db.query<{ id: number }, [number, number]>(
    'SELECT id FROM user_prompts WHERE id > ? AND id <= ? ORDER BY id LIMIT 128');
  let sliceStartedAt = performance.now();
  while (cursor < through && !stop()) {
    const rows = page.all(cursor, through);
    if (!rows.length) break;
    for (const { id } of rows) {
      // Turns differ a lot in size, so this goes by time and not by a number of turns.
      if (performance.now() - sliceStartedAt >= MAX_SCAN_SLICE_MS) {
        await new Promise<void>(resolve => setImmediate(resolve));
        sliceStartedAt = performance.now();
      }
      yield { promptId: id, missing };
    }
    cursor = rows[rows.length - 1].id;
  }
  if (missing.size && !stop()) {
    for await (const native of nativeTitansTurns(store, excluded, home, missing, stop)) {
      if (stop()) return;
      if (native.promptId <= through) yield { promptId: native.promptId, native };
    }
  }
}

// Join fragments without inserting characters. Keep intermediate assistant
// messages in speaking order. Tool input and output are not speakers.
function words(store: SessionStore, a: Anchor, candidate: Candidate) {
  const { sessionDbId, promptNumber, project } = a;
  const chunks = getTranscriptChunks(store.db, sessionDbId, promptNumber);
  const side = (role: 'user' | 'assistant') => chunks.filter(c => c.role === role).map(c => c.text).join('');
  let userText = '', assistantText = '', cursor = 0;
  let previous = 0, parts = 0;
  do {
    const page = readArchivedTurnEvents(store.db, { projects: [project], sessionDbId, promptNumber, cursor, limit: 64 });
    for (const e of page.events) {
      if (e.part !== previous || (e.part && e.parts !== parts)) return;
      parts = e.parts;
      previous = e.part + 1 === parts ? 0 : e.part + 1;
      if (e.role === 'user') {
        if (!e.part && userText) return;
        userText += e.text;
      }
      if (e.role === 'assistant') assistantText += (!e.part && assistantText ? '\n' : '') + e.text;
    }
    cursor = page.nextCursor ?? 0;
  } while (cursor);
  if (previous) return;
  userText ||= side('user');
  assistantText ||= side('assistant');
  if (candidate.native) {
    if (assistantText || !candidate.native.valid()) return;
    userText = candidate.native.userText;
    assistantText = candidate.native.assistantText;
  }
  userText = stripMemoryTags(userText || a.prompt).trim();
  assistantText = stripMemoryTags(assistantText).trim();
  // valid() already matched a native turn to the stored prompt.
  if (!userText || (!candidate.native && normalizeStoredPromptText(userText) !== a.prompt)) return;
  if (!assistantText) {
    if (a.platformSource === 'claude' || a.platformSource === 'codex') candidate.missing?.add(sessionDbId);
    return;
  }
  return { userText, assistantText, promptNumber };
}

const types = CONVERSATION_OBSERVATION_TYPE_IDS;
export function readCandidate(store: SessionStore, candidate: Candidate, excluded: string,
  account: string | undefined, automatic: boolean) {
  const { db } = store;
  const a = db.query<Anchor, [number]>(`
    SELECT s.id sessionDbId, s.content_session_id contentSessionId, s.memory_session_id memoryId,
           s.project, s.platform_source platformSource, s.cwd, p.created_at_epoch AS at,
           p.prompt_number promptNumber, p.prompt_text prompt, p.native_prompt_id nativeId, p.workspace_sync_account grantAccount
      FROM user_prompts p JOIN sdk_sessions s ON s.id=p.session_db_id AND s.content_session_id=p.content_session_id
     WHERE p.id=? AND p.origin_device_id IS NULL AND coalesce(p.submitted_by_agent_id,'')=''
       AND p.prompt_number>0 AND NOT EXISTS (
         SELECT 1 FROM private_prompt_turns t WHERE t.session_db_id=s.id AND t.prompt_number=p.prompt_number)
       AND NOT EXISTS (SELECT 1 FROM user_prompts other WHERE other.session_db_id=s.id
         AND other.prompt_number=p.prompt_number AND other.id<>p.id)`).get(candidate.promptId);
  if (!a?.project || !a.prompt.trim() || a.prompt === MEDIA_PROMPT_PLACEHOLDER || !Number.isSafeInteger(a.at)
      || isProjectExcluded(a.project, excluded) || (a.cwd && isProjectExcluded(a.cwd, excluded))
      || store.isBeforeSessionDeletion(a.platformSource, a.contentSessionId, a.at)) return;
  // Setup-only imports can be local to an account or device. Do not turn
  // them into syncable memories unattended without their workspace grant.
  if (a.grantAccount && a.grantAccount !== account) return;
  if (automatic && a.nativeId?.startsWith('transcript:') && !a.grantAccount) return;
  const key = 'titans:v1:' + createHash('sha256').update(JSON.stringify([
    a.platformSource, a.contentSessionId, a.promptNumber, a.at,
  ])).digest('hex');
  if (db.query('SELECT 1 FROM history_replay_receipts WHERE source_key=?').get(key)
      || (a.memoryId && db.query(`SELECT 1 FROM observations WHERE memory_session_id=? AND prompt_number=?
          AND type IN (${types.map(() => '?').join(',')}) LIMIT 1`).get(a.memoryId, a.promptNumber, ...types))) {
    return 'existing' as const;
  }
  const exchange = words(store, a, candidate);
  if (!exchange) return;
  const digest = createHash('sha256').update(JSON.stringify([a, exchange])).digest('hex');
  return { ...a, exchange, digest, key };
}
