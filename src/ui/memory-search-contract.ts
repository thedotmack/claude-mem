/** Observation types shown individually by the viewer. All other types are grouped under Other. */
export const KNOWN_OBSERVATION_TYPES = new Set([
  'bugfix', 'feature', 'refactor', 'discovery', 'change', 'decision', 'security_alert', 'security_note', 'sensitive',
]);

export const MEMORY_SEARCH_MATCHES = ['keyword', 'meaning'] as const;
export type MemorySearchMatch = typeof MEMORY_SEARCH_MATCHES[number];
