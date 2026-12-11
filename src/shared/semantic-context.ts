/** Prompts shorter than this get no injection: too little to search on. */
export const SEMANTIC_CONTEXT_MIN_QUERY_CHARS = 20;
/** Most observations one prompt's injection returns. */
export const SEMANTIC_CONTEXT_MAX_LIMIT = 20;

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
 */
export function renderSemanticContext(items: SemanticContextItem[]): string {
  if (items.length === 0) return '';
  const lines: string[] = ['## Relevant Past Work (semantic match)\n'];
  for (const item of items) {
    const title = unwrapLeadingFieldLabel(item.title, 'title', true);
    lines.push(`### ${title || 'Observation'} (${item.date})`);
    if (item.narrative) lines.push(item.narrative);
    lines.push('');
  }
  return lines.join('\n');
}
