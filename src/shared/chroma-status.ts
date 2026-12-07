/**
 * ChromaRoutes writes one result per GET /api/chroma/status.
 * Probe → healthy | unhealthy | disabled.
 */
export const CHROMA_STATUSES = ['healthy', 'unhealthy', 'disabled'] as const;
export type ChromaStatus = typeof CHROMA_STATUSES[number];
