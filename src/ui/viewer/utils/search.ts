import { foldCase } from '../../../shared/fold-case.js';

/**
 * The viewer's one search rule, for "Find in loaded memories", "Find in this session", "Find a session" and "Find in
 * logs": true when every word of the query is somewhere in the text, in any case. An empty query matches everything.
 */
export function hasEveryWord(text: string, query: string): boolean {
  return containsWords(text, queryWords(query));
}

function queryWords(query: string): string[] {
  return foldCase(query).split(/\s+/).filter(Boolean);
}

function containsWords(text: string, words: string[]): boolean {
  if (!words.length) return true;
  const haystack = foldCase(text);
  return words.every(word => haystack.includes(word));
}

export function matchesEveryWord(query: string): (text: string) => boolean {
  const words = queryWords(query);
  return text => containsWords(text, words);
}
