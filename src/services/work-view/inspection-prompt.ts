import type { Database } from 'bun:sqlite';
import { MAIN_THREAD_AGENT_ID } from '../sqlite/prompt-storage.js';
import { liveOwnerColumns, plausibleLiveOwnerPrompt, type OwnerTurn } from './live-feed-owner-prompt.js';
import { requestTextHash } from './delivery-criteria.js';

/** Only registration checks a submitted binding. Reinspection requires the
 * already pinned request revision, hash, asset version and ordinary read grant. */
export function inspectionPrompt(db: Database, id: number, binding?: string): OwnerTurn | null {
  const row = db.query<OwnerTurn & {binding:string;request_hash:string},[number,string]>(
    `SELECT ${liveOwnerColumns},i.binding,i.request_hash FROM user_prompts p JOIN library_inspection_requests i
    ON i.prompt_id=p.id WHERE p.id=? AND p.origin_device_id IS NULL AND (p.submitted_by_agent_id=?
      OR (p.submitted_by_agent_id IS NULL AND p.native_prompt_id GLOB 'hook-turn:*'))`
  ).get(id, MAIN_THREAD_AGENT_ID);
  return row && plausibleLiveOwnerPrompt(row.text) && row.request_hash === requestTextHash(row.text)
    && (binding === undefined || requestTextHash(binding) === row.binding) ? row : null;
}
