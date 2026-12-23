import type { Database } from 'bun:sqlite';
import { asMs } from '../telemetry/common.js';

type Evidence = { id: number; createdAtEpoch: number };

interface CaptureSession {
  id: number;
  contentSessionId: string;
  memorySessionId: string | null;
  startedAtEpoch: number;
}

/** Evidence for one local session. A prompt, tool event and generated note are independent. */
export function readHarnessCaptureReceipt(
  db: Database,
  project: string,
  platformSource: string,
  since: number,
  contentSessionId?: string,
) {
  const session = db.query<CaptureSession, [string, string, number, string | null, string | null]>(`
    SELECT s.id, s.content_session_id AS contentSessionId, s.memory_session_id AS memorySessionId,
           ${asMs('s.started_at_epoch')} AS startedAtEpoch
    FROM sdk_sessions s
    WHERE s.project = ? AND s.platform_source = ? AND ${asMs('s.started_at_epoch')} >= ?
      AND s.content_session_id NOT GLOB 'manual-content-*'
      AND (? IS NULL OR s.content_session_id = ?)
    ORDER BY startedAtEpoch DESC, s.id DESC LIMIT 1
  `).get(project, platformSource, since, contentSessionId ?? null, contentSessionId ?? null);

  if (!session) return { session: null, prompt: null, tool: null, observation: null };

  const prompt = db.query<Evidence, [number]>(`
    SELECT id, ${asMs('created_at_epoch')} AS createdAtEpoch FROM user_prompts
    WHERE session_db_id = ? ORDER BY createdAtEpoch DESC, id DESC LIMIT 1
  `).get(session.id);

  const tool = db.query<Evidence, [number, string, string]>(`
    SELECT id, ${asMs('created_at_epoch')} AS createdAtEpoch FROM tool_uses
    WHERE session_db_id = ? AND project = ? AND platform_source = ?
    ORDER BY createdAtEpoch DESC, id DESC LIMIT 1
  `).get(session.id, project, platformSource);

  const observation = session.memorySessionId === null ? null : db.query<Evidence, [string, string]>(`
    SELECT id, ${asMs('created_at_epoch')} AS createdAtEpoch FROM observations
    WHERE memory_session_id = ? AND project = ?
    ORDER BY createdAtEpoch DESC, id DESC LIMIT 1
  `).get(session.memorySessionId, project);

  return {
    session: { id: session.id, contentSessionId: session.contentSessionId, startedAtEpoch: session.startedAtEpoch },
    prompt,
    tool,
    observation,
  };
}
