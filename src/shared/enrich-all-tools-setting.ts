/**
 * CLAUDE_MEM_ENRICH_ALL_TOOLS: strict opt-in. Only the exact lowercase string
 * 'true' extends #6547's error enrichment to third-party tools; a typo keeps
 * the shipped claude-mem-only scope.
 */
export function isEnrichAllToolsEnabled(value: string | undefined): boolean {
  return value === 'true';
}
