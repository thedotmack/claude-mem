import { substringTerms } from '../../shared/search-terms.js';
import { viewerRecordIdText } from '../../shared/viewer-record-id.js';
export { MAX_SUBSTRING_TERMS, substringTerms, UNSEGMENTED_SCRIPT } from '../../shared/search-terms.js';
export { viewerRecordIdText };

export function buildSubstringClause(query: string, columns: string[], viewerSearch = false): { clause: string; params: string[] } {
  const id = viewerSearch ? viewerRecordIdText(query) : undefined;
  if (id !== undefined) {
    // GLOB stops at NUL. JSON quoting escapes it and supplies a closing
    // non-digit for references at the end. Check for the marker in bytes
    // first so misses need no JSON encoding.
    const marker = `#${id}`;
    const clause = columns.map(column =>
      `CASE WHEN instr(CAST(${column} AS BLOB), CAST(? AS BLOB))
       THEN json_quote(CAST(${column} AS TEXT)) GLOB ? ELSE 0 END`);
    return { clause: `(${clause.join(' OR ')})`, params: columns.flatMap(() => [marker, `*${marker}[^0-9]*`]) };
  }
  const terms = substringTerms(query);
  if (terms.length === 0) {
    terms.push(query);
  }
  // SQLite tests the terms in this order and leaves a row at its first miss. In
  // prompt order, opening words that most long rows hold made it read each row's
  // full text once per word (#7399). Longer words are rarer, so they go first.
  terms.sort((a, b) => b.length - a.length);
  const params: string[] = [];
  const groups = terms.map(term => {
    const pattern = `%${term.replace(/[\\%_]/g, '\\$&')}%`;
    for (let i = 0; i < columns.length; i += 1) {
      params.push(pattern);
    }
    return `(${columns.map(column => `${column} LIKE ? ESCAPE '\\'`).join(' OR ')})`;
  });
  return { clause: `(${groups.join(' AND ')})`, params };
}

// What stands around a file name: quotes, brackets, punctuation, the @ of a mention, a line number (`cart.ts:42:7`).
// The lookbehind lets a match start only where a run of punctuation starts, so that a long run is read once.
const AROUND_FILE_NAME = /^["'`“‘(<@]+|(?<!["'`”’)>.,;:!?])(?::[\d-]+){0,2}["'`”’)>.,;:!?]*$/gu;

// Every name can read all stored paths once. A pasted listing with more names is only looked up in the text.
const MAX_NAMED_FILES = 10;

/**
 * Matches the observations `o` that hold every word of a query that names files (`ci.yml`, `src/cart.ts`). A file name
 * can also be the end of a path that the observation read or changed, which its text often does not mention.
 * `inText` matches words in the text. Null when the query names no file.
 */
export function matchNamedFiles(
  query: string, inText: (words: string) => { clause: string; params: string[] },
): { clause: string; params: string[] } | null {
  const files: { word: string; path: string }[] = [];
  const otherWords: string[] = [];
  // Keep the original word for text search. A line number or anchor can follow the closing quote.
  const words = query.matchAll(/[(@<]*(["'`])(.*?)\1(\S*)|\S+/g);
  for (const [word, quote, quoted, suffix] of words) {
    if (!/[\p{L}\p{N}]/u.test(word)) continue;
    const token = quote ? quoted + suffix : word;
    const name = token.replace(AROUND_FILE_NAME, '').replace(/#L\d+(?:C\d+)?(?:-L?\d+(?:C\d+)?)?$/, '');
    // An extension or a folder makes a file name, the dot of a version (2.1) does not.
    // A leading ./, ../, ~/ or / does not say where the stored path begins.
    const path = /[\\/]|\.\p{L}/u.test(name)
      ? name.replace(/[\\/]+/g, '/').replace(/^(?:(?:~|\.{1,2})?\/)+/, '') : '';
    if (path) files.push({ word, path });
    else otherWords.push(word);
  }
  if (files.length === 0 || files.length > MAX_NAMED_FILES) return null;

  const matches = files.map(({ word, path }) => {
    const mention = inText(word);
    const ending = path.replace(/[%_]/g, '\\$&');
    return {
      // The first LIKE only saves time: it rules out nearly every path before replace() has to copy it.
      clause: `(${mention.clause} OR o.id IN (
        SELECT observation_id FROM observation_files
        WHERE path LIKE ? ESCAPE '\\' AND '/' || replace(path, '\\', '/') LIKE ? ESCAPE '\\'
      ))`,
      params: [...mention.params, `%${ending.slice(ending.lastIndexOf('/') + 1)}`, `%/${ending}`],
    };
  });
  // The other words go first, so that no path is read when no text holds them.
  if (otherWords.length > 0) matches.unshift(inText(otherWords.join(' ')));
  return { clause: matches.map(match => match.clause).join(' AND '), params: matches.flatMap(match => match.params) };
}

export function buildFTSMatchQuery(query: string): string {
  const tokens = (query.match(/\S+/g) ?? []).filter(token => /[\p{L}\p{N}]/u.test(token));
  if (tokens.length === 0) {
    return `"${query.replace(/"/g, '""')}"`;
  }

  return tokens
    .map(token => `"${token.replace(/"/g, '""')}"`)
    .join(' AND ');
}
