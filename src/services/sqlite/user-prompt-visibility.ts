import { USER_PROMPT_DEDUPE_WINDOW_MS } from '../../shared/user-prompts.js';

// With user_prompts aliased as up, keep the newest capture of a retried legacy prompt.
export const VISIBLE_USER_PROMPT_SQL = `
  NOT EXISTS (
    SELECT 1
    FROM user_prompts duplicate
    WHERE up.native_prompt_id IS NULL
      AND duplicate.native_prompt_id IS NULL
      AND duplicate.session_db_id = up.session_db_id
      AND duplicate.prompt_text = up.prompt_text
      AND (
        duplicate.created_at_epoch > up.created_at_epoch
        OR (
          duplicate.created_at_epoch = up.created_at_epoch
          AND duplicate.id > up.id
        )
      )
      AND duplicate.created_at_epoch BETWEEN up.created_at_epoch AND up.created_at_epoch + ${USER_PROMPT_DEDUPE_WINDOW_MS}
  )
`;
