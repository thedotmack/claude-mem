import { foldSearchText, substringTerms } from '../../shared/search-terms.js';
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
  const foldedQuery = foldSearchText(query);
  const terms = substringTerms(foldedQuery);
  if (terms.length === 0) {
    terms.push(foldedQuery);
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
    return `(${columns.map(column => `casefold(${column}) LIKE ? ESCAPE '\\'`).join(' OR ')})`;
  });
  return { clause: `(${groups.join(' AND ')})`, params };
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
