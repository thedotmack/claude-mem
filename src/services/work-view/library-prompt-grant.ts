import type { Database } from 'bun:sqlite';
import { publishSharedRecords } from './shared-record-store.mjs';
import { SHARED_WORK_MAX_UPDATES } from './shared-records.mjs';
import { isSharedProjectionValue } from './shared-projection.mjs';

/** A late or same-time boundary invalidates the original prompt on both the owner and replicas. */
export function libraryPromptCoversEvent(db: Database, promptId: number, eventAt: number, sessionId?: number): boolean {
  return !!db.query(`SELECT 1 FROM user_prompts p WHERE p.id=? AND p.session_db_id IS NOT NULL
    AND (? IS NULL OR p.session_db_id=?) AND p.created_at_epoch<=?
    AND NOT EXISTS (SELECT 1 FROM user_prompts n WHERE n.session_db_id=p.session_db_id AND n.id!=p.id
      AND n.created_at_epoch BETWEEN p.created_at_epoch AND ?)
    AND NOT EXISTS (SELECT 1 FROM private_prompt_turns t WHERE t.session_db_id=p.session_db_id
      AND t.created_at_epoch BETWEEN p.created_at_epoch AND ?)
    AND NOT EXISTS (SELECT 1 FROM library_erased_turns e WHERE e.session_db_id=p.session_db_id
      AND e.created_at_epoch BETWEEN p.created_at_epoch AND ?)`)
    .get(promptId,sessionId ?? null,sessionId ?? null,eventAt,eventAt,eventAt,eventAt);
}

interface SharedAsset {
  key: string;
  writer: string;
}

function withdrawSharedAssets(db: Database, rows: SharedAsset[]): void {
  for (let start = 0; start < rows.length; start += SHARED_WORK_MAX_UPDATES) {
    publishSharedRecords(db, {
      deviceId: rows[start].writer,
      project: '__my_work__',
      validateValue: isSharedProjectionValue,
      updates: rows.slice(start, start + SHARED_WORK_MAX_UPDATES).map(({key}) => ({kind:'feed-asset', key, deleted:true})),
    });
  }
}

/** Private boundaries never sync. Withdraw the already-published asset in the
 * same transaction as the new boundary so its replicas receive the decision. */
export function withdrawLibraryAtBoundary(db: Database, sessionId: number | null, at: number, boundaryPromptId?: number) {
  if (sessionId === null) return;
  const rows = db.query<SharedAsset,[number,number,number,number|null]>(`
    SELECT h.key,h.writer FROM sdk_sessions s JOIN deliverables d
      ON d.content_session_id=s.content_session_id AND d.platform_source=s.platform_source
    JOIN library_source_refs r ON r.deliverable_id=d.id
    JOIN library_output_details o ON o.deliverable_id=d.id
    JOIN user_prompts p ON p.id=o.prompt_id
    JOIN work_feed_heads h ON h.key=r.asset_id AND h.kind='feed-asset' AND h.deleted=0
    JOIN library_local_identity l ON l.singleton=1 AND l.device_id=h.writer
    WHERE s.id=? AND d.occurred_at_epoch>=? AND p.created_at_epoch<=? AND p.id IS NOT ?
  `).all(sessionId,at,at,boundaryPromptId ?? null);
  withdrawSharedAssets(db, rows);
}

/** Older workers kept a published head after a late private boundary. On
 * upgrade, recheck that writer's saved registrations once, before sync starts. */
export function withdrawStaleLibraryHeads(db: Database): void {
  const device = db.query<{device_id:string},[]>('SELECT device_id FROM library_local_identity WHERE singleton=1').get()!;
  const checked = db.query('SELECT 1 FROM library_prompt_grant_checks WHERE device_id=?');
  if (checked.get(device.device_id)) return;
  db.transaction(() => {
    if (checked.get(device.device_id)) return;
    const page = db.query<SharedAsset & {id:number; prompt:number; at:number; session:number},[string,number,number]>(`
      SELECT h.key,h.writer,d.id,o.prompt_id AS prompt,r.event_at AS at,s.id AS session
      FROM library_output_details o JOIN deliverables d ON d.id=o.deliverable_id
      JOIN sdk_sessions s ON s.content_session_id=d.content_session_id AND s.platform_source=d.platform_source
      JOIN library_source_refs r ON r.deliverable_id=d.id
      JOIN work_feed_heads h ON h.kind='feed-asset' AND h.key=r.asset_id AND h.deleted=0 AND h.writer=?
      WHERE d.id>? ORDER BY d.id LIMIT ?`);
    let cursor = 0;
    for (;;) {
      const rows = page.all(device.device_id, cursor, SHARED_WORK_MAX_UPDATES);
      if (!rows.length) break;
      withdrawSharedAssets(db,rows.filter(row => !libraryPromptCoversEvent(db,row.prompt,row.at,row.session)));
      cursor = rows[rows.length - 1].id;
    }
    db.query('INSERT INTO library_prompt_grant_checks(device_id) VALUES (?)').run(device.device_id);
  }).immediate();
}
