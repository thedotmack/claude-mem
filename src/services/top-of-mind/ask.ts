// SPDX-License-Identifier: Apache-2.0
/**
 * The question on every prompt: does anything in top of mind apply to it?
 * One model call over the short ranked list, with the user's own model
 * setting, answered as JSON. Nothing in top of mind, or an empty prompt, asks
 * nothing. A late or failed answer shows nothing: the prompt is never held.
 *
 * The system text, the question's layout, the fit threshold and the output
 * lines are the shared contract with cmem.ai, word for word.
 */
import { retainTextHeadTail } from '../../shared/text-truncation.js';
import { topOfMindLine, type RankedTopOfMindItem, type TopOfMindKind } from './top-of-mind.js';

export const TOP_OF_MIND_SYSTEM_PROMPT = "You check a short list of the user's standing rules and tools against their new prompt. Reply with JSON only, in this shape: {\"matches\":[{\"id\":\"<item id>\",\"fit\":<0-100>}]}. Include an item only if it clearly applies to this prompt. For a rule, fit is how sure you are it applies. For a tool, fit is how sure you are it is the right tool for this job. If nothing applies, reply {\"matches\":[]}.";

/** The prompt goes in up to this many characters. */
export const TOP_OF_MIND_PROMPT_MAX_CHARS = 4_000;
/** A match shows only at this fit or above. */
export const TOP_OF_MIND_MIN_FIT = 60;
/** At most this many lines are shown for one prompt. */
export const TOP_OF_MIND_MAX_SHOWN = 3;
export const TOP_OF_MIND_NOTHING_FITS = 'Nothing in top of mind fits this prompt.';
/** No answer is not "nothing fits": an agent that asked before briefing a helper has to know the difference. */
export const TOP_OF_MIND_NOT_CHECKED = 'Top of mind was not checked: it is off, or the model gave no usable answer in time. Call top_of_mind without a prompt to read the whole list.';

/**
 * CLAUDE_MEM_TOP_OF_MIND, read one way by the prompt hook and the worker. The
 * settings loader merges the shipped default ('true'), so an install that never
 * touched it is on; only 'true' is on, so an unreadable value asks nothing.
 */
export function isTopOfMindEnabled(value: unknown): boolean {
  return String(value ?? '').trim().toLowerCase() === 'true';
}

/** The answer's JSON Schema, for providers that take one. */
export const TOP_OF_MIND_ANSWER_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    matches: {
      type: 'array',
      items: {
        type: 'object',
        properties: { id: { type: 'string' }, fit: { type: 'number' } },
        required: ['id', 'fit'],
      },
    },
  },
  required: ['matches'],
};

export function topOfMindQuestion(prompt: string, items: readonly Pick<RankedTopOfMindItem, 'itemId' | 'kind' | 'text'>[]): string {
  return `Prompt:\n${retainTextHeadTail(prompt, TOP_OF_MIND_PROMPT_MAX_CHARS, 0).head}\n\nTop of mind:\n${items.map(item => `- ${item.itemId} [${item.kind}] ${item.text}`).join('\n')}`;
}

export interface TopOfMindMatch<T> {
  item: T;
  fit: number;
}

/**
 * The matches worth showing: known ids only, fit at least 60, highest fit
 * first, at most 3. Null when the answer is not the JSON asked for: that is
 * no answer, not "nothing fits".
 * A model may wrap the JSON in a code fence or a sentence, so the outermost
 * object in the text is read.
 */
export function parseTopOfMindAnswer<T extends { itemId: string }>(answer: string, items: readonly T[]): TopOfMindMatch<T>[] | null {
  const start = answer.indexOf('{');
  const end = answer.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(answer.slice(start, end + 1)); }
  catch { return null; }
  const matches = (parsed as { matches?: unknown })?.matches;
  if (!Array.isArray(matches)) return null;
  const byId = new Map(items.map(item => [item.itemId, item]));
  const best = new Map<string, number>();
  for (const match of matches) {
    const id = typeof match?.id === 'string' ? match.id.trim() : '';
    const raw = typeof match?.fit === 'number' ? match.fit : typeof match?.fit === 'string' ? Number(match.fit) : NaN;
    if (!byId.has(id) || !Number.isFinite(raw)) continue;
    const fit = Math.round(Math.min(100, Math.max(0, raw)));
    if (fit >= TOP_OF_MIND_MIN_FIT && fit > (best.get(id) ?? -1)) best.set(id, fit);
  }
  return [...best.entries()]
    .map(([id, fit]) => ({ item: byId.get(id)!, fit }))
    .sort((a, b) => b.fit - a.fit)
    .slice(0, TOP_OF_MIND_MAX_SHOWN);
}

/** How each kind is worded for the agent. */
const MATCH_LINE: Record<TopOfMindKind, (text: string, fit: number) => string> = {
  rule: text => `- Rule: ${text}`,
  tool: (text, fit) => `- Tool (${fit}% fit): ${text}`,
  how: (text, fit) => `- How to (${fit}% fit): ${text}`,
};

/** The lines the agent sees, or '' when nothing matched. `Steps:` follows only an item with steps. */
export function formatTopOfMindMatches(matches: readonly TopOfMindMatch<Pick<RankedTopOfMindItem, 'kind' | 'text' | 'skill'>>[]): string {
  if (matches.length === 0) return '';
  return ['Top of mind for this prompt:', ...matches.map(({ item, fit }) => {
    const head = MATCH_LINE[item.kind](topOfMindLine(item.text), fit);
    // One line per item, also for a row synced from another device: a line break here would read as another rule.
    return item.skill ? `${head} Steps: ${item.skill.replace(/\s+/g, ' ')}` : head;
  })].join('\n');
}
