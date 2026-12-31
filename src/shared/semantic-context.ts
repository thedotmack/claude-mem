import { retainTextHeadTail } from './text-truncation.js';

/** Prompts shorter than this get no injection: too little to search on. */
export const SEMANTIC_CONTEXT_MIN_QUERY_CHARS = 20;
/** Most observations one prompt's injection returns. */
export const SEMANTIC_CONTEXT_MAX_LIMIT = 20;
/**
 * Longest text one injection returns. Claude Code replaces a prompt hook's whole
 * output past 10,000 characters with a short stub, so this leaves room for the
 * saved rules and access requests that share it.
 */
export const SEMANTIC_CONTEXT_MAX_CHARS = 8_000;
const SHORTENED = '… (shortened)';

/**
 * Longest query one semantic inject searches on (#7399). A Claude Code subagent
 * hand-back arrives as a multi-kilobyte <agent-message> report, and the reader's
 * keyword search costs grow with the query long past any signal the tail of a
 * report adds: on the store from that report, a 10,000-character prompt searched
 * for 92 s while the same prompt capped to 1,500 characters finished in 14 s.
 * The head of the prompt carries the match, so the cap is generous.
 */
export const SEMANTIC_CONTEXT_MAX_QUERY_CHARS = 1500;

// `[^<>]` stops an unclosed tag at the next `<`, so a malformed prompt costs linear time.
const AGENT_MESSAGE_TAG = /<\/?agent-message\b[^<>]*>/g;

/**
 * What the worker searches a semantic-inject prompt on: a subagent hand-back
 * contributes its report text, not the <agent-message> wrapper tags (#7399),
 * and no query runs past SEMANTIC_CONTEXT_MAX_QUERY_CHARS. The prompt is still
 * searched: only its terms are bounded, so a long prompt never becomes a
 * skipped one.
 */
export function prepareSemanticInjectQuery(query: string): string {
  const unwrapped = query.replace(AGENT_MESSAGE_TAG, ' ');
  return unwrapped.length > SEMANTIC_CONTEXT_MAX_QUERY_CHARS
    ? unwrapped.slice(0, SEMANTIC_CONTEXT_MAX_QUERY_CHARS)
    : unwrapped;
}

/** One observation as per-prompt semantic injection shows it. */
export interface SemanticContextItem {
  title?: string | null;
  narrative?: string | null;
  /** YYYY-MM-DD, or '' when unknown. */
  date: string;
}

function escapeRegExpLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Remove one model echo of the emitting field's own label from the head of a
 * value: the complete wrapper `[**title**: X]` always, the partial form
 * `**title**: X` only when `allowPartial` is set. Matching runs on the
 * `trimStart`ed value (case-sensitive); with no match, or an empty interior
 * after trimming, the original value is returned unchanged. Another field's
 * label, bare brackets and mid-text mentions never match. Nullish becomes ''.
 * This is the single implementation shared by the parser (storage) and the
 * render sites (healing rows stored before the parser unwrapped the echo).
 */
export function unwrapLeadingFieldLabel(
  value: string | null | undefined,
  field: string,
  allowPartial: boolean,
): string {
  if (value === null || value === undefined) return '';
  const label = escapeRegExpLiteral(field);
  const candidate = value.trimStart();
  const complete = new RegExp(`^\\[\\*\\*${label}\\*\\*:\\s*([\\s\\S]+?)\\s*\\]$`).exec(candidate);
  const partial = allowPartial
    ? new RegExp(`^\\*\\*${label}\\*\\*:\\s*([\\s\\S]+)$`).exec(candidate)
    : null;
  const inner = (complete ?? partial)?.[1].trim();
  return inner ? inner : value;
}

/**
 * The injected context for observations near a prompt: a header, then each
 * observation's title, date and narrative. The worker's /api/context/semantic
 * and the server's /v1/context/semantic both render through this, so the
 * session-init hook sees the same text from either runtime. '' for no items.
 * Narratives that do not fit in SEMANTIC_CONTEXT_MAX_CHARS are cut or left out.
 */
export function renderSemanticContext(items: SemanticContextItem[]): string {
  if (items.length === 0) return '';
  const lines: string[] = ['## Relevant Past Work (semantic match)\n'];
  const headings = items.map(item => `### ${unwrapLeadingFieldLabel(item.title, 'title', true) || 'Observation'} (${item.date})`);
  // Every title stays. Narratives take the room that is left, best match first.
  let room = SEMANTIC_CONTEXT_MAX_CHARS - [...lines, ...headings.map(heading => heading + '\n')].join('\n').length;
  items.forEach(({ narrative }, index) => {
    lines.push(headings[index]);
    if (narrative && narrative.length < room) {
      lines.push(narrative);
      room -= narrative.length + 1;
    } else if (narrative) {
      const { head } = retainTextHeadTail(narrative, room - SHORTENED.length - 1, 0);
      if (head) lines.push(head + SHORTENED);
      room = 0;
    }
    lines.push('');
  });
  return lines.join('\n');
}

// Match references to shared history, not standalone time words or verbs
// like "continue". The caller supplies only public, human-submitted text.
const conversationCues = [
  /\b(?:we|you and i) (?:previously |already |last )?(?:discussed|agreed|decided|chose|picked|selected|talked about|settled on|left off|planned|said)\b/i,
  /\b(?:what|which|where|how|why) did (?:we|you|i) (?:decide|agree|choose|pick|select|discuss|say|leave|plan|do|handle|implement|set up)\b/i,
  /\b(?:last|previous|earlier|prior) (?:chat|conversation|discussion|session|thread)\b/i,
  /\b(?:you|i) (?:mentioned|said|suggested|asked) (?:before|earlier|yesterday|last time)\b/i,
  /\bremember (?:when|how|what|why|where) (?:we|i|you)\b/i,
  /\b(?:same as last time|pick up from last time|as discussed (?:earlier|before|yesterday))\b/i,
  // Unfinished work with an implied selection, e.g. "finish moving the files I want".
  /\b(?:finish|resume|continue|complete)\b[^.!?\n]{1,100}\b(?:i|we) (?:want(?:ed)?|requested|listed|asked for|had chosen)\b/i,
];

export function referencesPastConversation(prompt: string): boolean {
  return conversationCues.some(cue => cue.test(prompt));
}
