/**
 * Observer conversation generations (#3800).
 *
 * The observer keeps one long-lived conversation per session and appends every
 * captured tool call to it. Nothing bounded it, so a busy session grew that
 * conversation until the provider refused it with "Prompt is too long" — and
 * because the refusal was never classified, every later tool call re-sent an
 * over-ceiling prompt that could not succeed.
 *
 * The fix is NOT to trim the transcript. claude-mem already has a compressed
 * representation of a session: the observations it has been writing all along.
 * So the conversation runs in bounded *generations* — when one approaches the
 * ceiling it is retired and a fresh one starts, seeded with the session's own
 * observations (see buildSessionSoFar in sdk/prompts.ts). Continuity is carried
 * by the memory the product exists to produce, not by raw turns.
 *
 * This module owns only the "is this generation full?" decision.
 */

import type { ConversationMessage } from '../services/worker-types.js';

/**
 * Character budget for one observer generation.
 *
 * ~4 chars/token puts 100k chars near 25k tokens. The first default, 400k, let a
 * generation reach half of a 200k window, and #5023 measured about 100K tokens
 * per observer turn at 400000 against about 26K at 100000. A narrower-window
 * model still gets half of its own window instead
 * (windowAwareConversationMaxChars); the reactive overflow path, which recycles
 * on the provider's actual refusal, is the net under both.
 *
 * Keep this equal to the CLAUDE_MEM_OBSERVER_MAX_CONVERSATION_CHARS default in
 * SettingsDefaultsManager: it is what an unset or malformed setting resolves to.
 */
export const OBSERVER_CONVERSATION_MAX_CHARS = 1_048_576;

/** ~4 chars per token, the estimate the budget above assumes. */
const CHARS_PER_TOKEN = 4;

/** Share of the model's window one generation may fill before it retires. */
const GENERATION_WINDOW_SHARE = 0.5;

/**
 * The generation budget for a model with this context window: the configured
 * budget, lowered to half the window when the window is narrower than the
 * budget assumes (#3625). A 16k-token local model retires its generation near
 * 32k chars instead of 400k, instead of overflowing on every request long
 * before a recycle could trigger. An unknown window keeps the configured budget.
 */
export function windowAwareConversationMaxChars(
  maxChars: number,
  contextWindowTokens: number | undefined,
): number {
  if (!contextWindowTokens) return maxChars;
  return Math.min(maxChars, Math.floor(contextWindowTokens * GENERATION_WINDOW_SHARE * CHARS_PER_TOKEN));
}

/** Total characters currently held in a session's conversation. */
export function conversationChars(history: ConversationMessage[]): number {
  let sum = 0;
  for (const message of history) {
    sum += message.content.length;
  }
  return sum;
}

/**
 * How much of its budget this generation has used, in chars: the character
 * proxy, or the context the provider measured on the last answered turn
 * (#2957) when that is larger. The proxy misses the system prompt and tool
 * schemas a provider adds, so the measured context is the truer reading.
 */
export function generationUsageChars(
  history: ConversationMessage[],
  lastContextTokens?: number,
): number {
  return Math.max(conversationChars(history), (lastContextTokens ?? 0) * CHARS_PER_TOKEN);
}

/** What filled the generation, for the recycle log line. */
export function describeGenerationUsage(
  history: ConversationMessage[],
  lastContextTokens?: number,
): string {
  const chars = conversationChars(history);
  return lastContextTokens
    ? `conversation reached ${chars} chars; the last turn read ${lastContextTokens} tokens`
    : `conversation reached ${chars} chars`;
}

/**
 * True when this generation has used its budget and should be retired before
 * the next observation is sent.
 *
 * Checked BEFORE sending, so the request that would have crossed the ceiling is
 * never paid for.
 */
export function shouldRecycleConversation(
  history: ConversationMessage[],
  maxChars: number = OBSERVER_CONVERSATION_MAX_CHARS,
  lastContextTokens?: number,
): boolean {
  return generationUsageChars(history, lastContextTokens) >= maxChars;
}

/**
 * Resolve the budget from settings, falling back to the default when unset or
 * malformed. #3800 noted operators had no knob for this among the 102 settings.
 */
export function resolveConversationMaxChars(raw: string | undefined): number {
  const parsed = Number.parseInt(raw ?? '', 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return OBSERVER_CONVERSATION_MAX_CHARS;
  }
  return parsed;
}
