export const DOC_KINDS = ['observation', 'summary', 'prompt'] as const;
export type DocKind = typeof DOC_KINDS[number];
