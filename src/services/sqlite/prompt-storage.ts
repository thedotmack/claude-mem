import { stripMemoryTags } from '../../utils/tag-stripping.js';
import { retainTextHeadTail } from '../../shared/text-truncation.js';
import { logger } from '../../utils/logger.js';

export const MAX_STORED_PROMPT_CHARS = 2 * 1024 * 1024;

// Stand-in written when a session is initialized with no usable prompt text; later real prompts may replace this durable value.
export const MEDIA_PROMPT_PLACEHOLDER = '[media prompt]';

/** user_prompts.submitted_by_agent_id of a prompt the main thread got; a child thread's holds its agent id, and NULL means not recorded. */
export const MAIN_THREAD_AGENT_ID = '';

export function normalizeStoredPromptText(promptText: string): string {
  // Never fall back to the raw text: a prompt that is entirely <private> (or
  // other memory tags) must not be stored, unstripped and unredacted.
  const preferredPrompt = stripMemoryTags(promptText).trim();

  if (preferredPrompt.length <= MAX_STORED_PROMPT_CHARS) {
    return preferredPrompt;
  }

  // Keep stored prompt history bounded; search/timeline views need the user ask, not the full wrapper blob.
  logger.debug('DB', 'Truncated stored prompt text to the configured cap', {
    originalLength: preferredPrompt.length,
    storedLength: MAX_STORED_PROMPT_CHARS,
  });
  return `${retainTextHeadTail(preferredPrompt, MAX_STORED_PROMPT_CHARS - 1, 0).head}…`;
}

/** Whether normalizeStoredPromptText dropped the end of this stored prompt. One character less than the cap when the cut would have split a surrogate pair. */
export function isStoredPromptTextCut(storedPromptText: string): boolean {
  return storedPromptText.length >= MAX_STORED_PROMPT_CHARS - 1 && storedPromptText.endsWith('…');
}
