
import { Database } from 'bun:sqlite';
import { asMs, MILLIS_EPOCH_FLOOR } from '../../telemetry/common.js';

export function getFirstObservationCreatedAt(db: Database): string | null {
  // Read the first index entry in each unit before comparing the two dates.
  const stmt = db.prepare(`
    SELECT created_at
    FROM observations
    WHERE id IN (
      (SELECT id FROM observations WHERE created_at_epoch < ${MILLIS_EPOCH_FLOOR} ORDER BY created_at_epoch LIMIT 1),
      (SELECT id FROM observations WHERE created_at_epoch >= ${MILLIS_EPOCH_FLOOR} ORDER BY created_at_epoch LIMIT 1)
    )
    ORDER BY ${asMs('created_at_epoch')}
    LIMIT 1
  `);

  const row = stmt.get() as { created_at: string } | undefined;
  return row ? row.created_at : null;
}
