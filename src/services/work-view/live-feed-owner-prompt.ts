import type { FeedEntry, FeedEvidenceRef } from '../../shared/work-feed.js';
import type { Database } from 'bun:sqlite';
import { opensWithRoleAssignment } from '../prompt-import/owner-prompt-filter.js';
import { isInternalProtocolPayload } from '../../utils/tag-stripping.js';
import { MAIN_THREAD_AGENT_ID, MEDIA_PROMPT_PLACEHOLDER } from '../sqlite/prompt-storage.js';

// Text alone never grants authorship. This additional exclusion applies after the host check.
export function plausibleLiveOwnerPrompt(text: string): boolean {
  return !!text.trim() && text !== MEDIA_PROMPT_PLACEHOLDER && !isInternalProtocolPayload(text)
    && !opensWithRoleAssignment(text);
}

export interface OwnerTurn { id: number; sessionId: number; text: string; at: number }
export const liveOwnerColumns = 'p.id,p.session_db_id AS sessionId,p.prompt_text AS text,p.created_at_epoch AS at';
export const liveOwnerWhere = `p.live_owner_input=1 AND p.origin_device_id IS NULL
  AND p.submitted_by_agent_id='${MAIN_THREAD_AGENT_ID}' AND (p.native_prompt_id IS NULL OR p.native_prompt_id GLOB 'live-claude:*')`;

export function trustedLiveOwnerPrompt(db: Database, rowId: number): OwnerTurn | null {
  const turn = db.query<OwnerTurn,[number]>(`SELECT ${liveOwnerColumns} FROM user_prompts p
    WHERE p.id=? AND ${liveOwnerWhere}`).get(rowId);
  return turn && plausibleLiveOwnerPrompt(turn.text) ? turn : null;
}

// Older replicas have no explicit prompt provenance. A feed entry may attest a
// bounded subset of its own authorized evidence when its writer is the origin.
export function attestedDirections(db:Database,device:string,refs:FeedEvidenceRef[]):Pick<FeedEntry,'ownerDirections'> {
  const ownerDirections:NonNullable<FeedEntry['ownerDirections']> = [];
  for (const ref of refs) {
    if (ref.kind !== 'prompt' || ref.device !== device || !trustedLiveOwnerPrompt(db,Number(ref.row))) continue;
    const row = db.query<{sync_rev:string},[number]>('SELECT sync_rev FROM user_prompts WHERE id=?').get(Number(ref.row));
    if (row) ownerDirections.push({source:{kind:'prompt',device,row:ref.row},revision:row.sync_rev});
    if (ownerDirections.length===12) break;
  }
  return ownerDirections.length ? {ownerDirections} : {};
}
