import { substringTerms } from '../../shared/search-terms.js';
export { MAX_SUBSTRING_TERMS, substringTerms, UNSEGMENTED_SCRIPT } from '../../shared/search-terms.js';

export function viewerRecordIdText(query: unknown): string | undefined {
  return typeof query === 'string' ? /^#(\d+)$/u.exec(query.trim())?.[1] : undefined;
}

export function buildSubstringClause(query: string, columns: string[], viewerSearch = false): { clause: string; params: string[] } {
  const id = viewerSearch ? viewerRecordIdText(query) : undefined;
  if (id !== undefined) {
    // The appended space also matches an id at the end of a field.
    const pattern = `*#${id}[^0-9]*`;
    return { clause: `(${columns.map(column => `(${column} || ' ') GLOB ?`).join(' OR ')})`, params: columns.map(() => pattern) };
  }
  const terms = substringTerms(query);
  if (terms.length === 0) {
    terms.push(query);
  }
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


export function buildFTSMatchQuery(query: string): string {
  const tokens = (query.match(/\S+/g) ?? []).filter(token => /[\p{L}\p{N}]/u.test(token));
  if (tokens.length === 0) {
    return `"${query.replace(/"/g, '""')}"`;
  }

  return tokens
    .map(token => `"${token.replace(/"/g, '""')}"`)
    .join(' AND ');
}
