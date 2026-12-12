/**
 * Code-point ranges of the scripts FTS5's unicode61 tokenizer cannot segment: Thai and Lao,
 * Myanmar, Khmer, Hiragana/Katakana, Bopomofo and Hangul jamo, the CJK
 * ideograph blocks, and Hangul syllables. Shared by distilled-memory and raw-tool search.
 */
const UNSEGMENTED_SCRIPT_RANGES =
  // Script properties include supplementary Kana, decomposed/extended jamo and
  // Myanmar extension blocks outside the original ranges. Detection and run splitting must agree.
  '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}\\p{Script=Myanmar}\\u31F0-\\u31FF\\uFF66-\\uFF9F\\u0E00-\\u0EFF\\u1000-\\u109F\\u1780-\\u17FF\\u3040-\\u30FF\\u3100-\\u318F\\u3400-\\u4DBF\\u4E00-\\u9FFF\\uAC00-\\uD7AF\\uF900-\\uFAFF';

export const UNSEGMENTED_SCRIPT = new RegExp(`[${UNSEGMENTED_SCRIPT_RANGES}]`, 'u');
const UNSEGMENTED_RUN = new RegExp(`[${UNSEGMENTED_SCRIPT_RANGES}]+|[^\\s${UNSEGMENTED_SCRIPT_RANGES}]+`, 'gu');
export const MAX_SUBSTRING_TERMS = 500;
export function substringTerms(query: string, limit = MAX_SUBSTRING_TERMS): string[] {
  const terms = new Set<string>();
  for (const match of query.matchAll(UNSEGMENTED_RUN)) {
    terms.add(match[0]);
    if (limit >= 0 && terms.size >= limit) break;
  }
  return [...terms].slice(0, limit);
}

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
