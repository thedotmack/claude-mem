import type { MeaningSearchState } from '../../../src/ui/meaning-search-state.js';

interface SearchReply {
  meaningSearch: { state: MeaningSearchState };
  keywordFallback?: boolean;
}

export function requireWarmSemanticSample(reply: SearchReply): void {
  if (reply.keywordFallback) throw new Error('Warm search used keyword matching');
  if (reply.meaningSearch.state !== 'ready') throw new Error(`Warm search reported ${reply.meaningSearch.state}`);
}
