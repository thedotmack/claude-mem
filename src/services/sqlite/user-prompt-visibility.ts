import { USER_PROMPT_DEDUPE_WINDOW_MS } from '../../shared/user-prompts.js';
import { asMs, MILLIS_EPOCH_FLOOR } from '../telemetry/common.js';

const promptMs = asMs('up.created_at_epoch');
const endMs = `(${promptMs} + ${USER_PROMPT_DEDUPE_WINDOW_MS})`;

// Probe each stored unit separately so SQLite can seek both ends of the existing
// (session_db_id, created_at_epoch) index. Real division preserves partial seconds.
function retryInUnit(unit: 'seconds' | 'milliseconds'): string {
  const seconds = unit === 'seconds';
  const start = seconds ? `(${promptMs} / 1000.0)` : promptMs;
  const end = seconds ? `(${endMs} / 1000.0)` : endMs;
  return `
    SELECT 1
    FROM user_prompts duplicate
    WHERE duplicate.native_prompt_id IS NULL
      AND duplicate.session_db_id = up.session_db_id
      AND duplicate.prompt_text = up.prompt_text
      AND duplicate.created_at_epoch ${seconds ? '<' : '>='} ${MILLIS_EPOCH_FLOOR}
      AND duplicate.created_at_epoch BETWEEN ${start} AND ${end}
      AND (duplicate.created_at_epoch > ${start} OR duplicate.id > up.id)`;
}

// With user_prompts aliased as up, keep the newest capture of a retried legacy prompt.
export const VISIBLE_USER_PROMPT_SQL = `
  (up.native_prompt_id IS NOT NULL OR NOT EXISTS (
    ${retryInUnit('milliseconds')}
    UNION ALL
    ${retryInUnit('seconds')}
  ))
`;
