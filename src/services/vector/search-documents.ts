import { createHash } from 'node:crypto';
import type { DocKind } from './doc-kind.js';

/** Paid indexes survive local model upgrades and switches back to local search. */
export const REMOTE_INDEX_PREFIX = 'openai-compatible:';

export const SEARCH_DOCUMENT_FIELDS = {
  observation: ['title', 'subtitle', 'narrative', 'text', 'facts'],
  summary: ['request', 'investigated', 'learned', 'completed', 'next_steps', 'notes'],
  prompt: ['prompt_text'],
} as const satisfies Record<DocKind, readonly string[]>;

export type SearchDocumentFields<Kind extends DocKind> = Record<
  typeof SEARCH_DOCUMENT_FIELDS[Kind][number], string | null
>;

function joinFields(fields: Array<string | null>): string {
  return fields.map(field => field?.trim()).filter(Boolean).join('\n');
}

function parseFacts(value: string | null): string[] {
  if (!value) return [];
  try {
    const facts: unknown = JSON.parse(value);
    if (Array.isArray(facts)) return facts.filter((fact): fact is string => typeof fact === 'string');
    return [typeof facts === 'string' ? facts : value];
  } catch {
    // Older observations can store their facts as plain text.
    return [value];
  }
}

export function observationSearchText(row: SearchDocumentFields<'observation'>): string {
  return joinFields(SEARCH_DOCUMENT_FIELDS.observation.flatMap(field =>
    field === 'facts' ? parseFacts(row.facts) : [row[field]],
  ));
}

export function summarySearchText(row: SearchDocumentFields<'summary'>): string {
  return joinFields(SEARCH_DOCUMENT_FIELDS.summary.map(field => row[field]));
}

export function promptSearchText(row: SearchDocumentFields<'prompt'>): string {
  return row.prompt_text?.trim() ?? '';
}

export function textHash(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}
