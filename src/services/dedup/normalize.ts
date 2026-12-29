/**
 * Text normalization + tokenization for near-duplicate detection (#3038).
 *
 * Two deliberately-different transforms:
 *  - `normalizeTitle` strips punctuation → used for Tier-0 exact-normalized-title
 *    matching (case/whitespace/punctuation-insensitive equality).
 *  - `tokenizeWs` splits on whitespace ONLY (keeping `rdlp-api`, `ffmpeg-7.1.conf`,
 *    `download.rs` as single tokens) → used for IDF weighting and the IDF-veto,
 *    where a compound identifier must stay one rare token. Splitting it would make
 *    `api` look common and break the discriminating-token veto.
 */

import { foldCase } from '../../shared/fold-case.js';

/** Canonicalize case/Unicode, retain letters, numbers and meaningful marks, collapse punctuation/whitespace. */
export function normalizeTitle(s: string | null | undefined, fold: (text: string) => string = foldCase): string {
  const normalized = fold(s ?? '')
    .replace(/[^\p{L}\p{N}\p{M}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // Marks alone cannot identify a title, just like punctuation alone.
  return /[\p{L}\p{N}]/u.test(normalized) ? normalized : '';
}

/**
 * The indexed normal form is a candidate key, not proof that two technical
 * titles identify the same fact. Keep C/C++/C#, paths, field names and version
 * identifiers apart before a silent merge, while retaining the existing
 * case, prose-hyphenation and surrounding-punctuation equivalence.
 */
export function exactTitleMatch(a: string | null | undefined, b: string | null | undefined): boolean {
  const norm = normalizeTitle(a);
  if (!norm || norm !== normalizeTitle(b)) return false;
  // A prefix ! can move between plain words that the identifier check ignores.
  // Keep the operator between its normalized operands, but ignore prose exclamations.
  const prefixNot = /(?:\(|=>|&&|\|\|)\s*(!+)(?=\s*[\p{L}\p{N}_$(])/u;
  if (prefixNot.test(a ?? '') || prefixNot.test(b ?? '')) {
    const conditions = (value: string | null | undefined) =>
      (value ?? '').split(prefixNot).map((part, i) => i % 2 ? part : normalizeTitle(part));
    if (JSON.stringify(conditions(a)) !== JSON.stringify(conditions(b))) return false;
  }
  const identifiers = (value: string | null | undefined): string[] =>
    (foldCase(value ?? '').trim()
      // Whole-title bold markup spanning words is presentation. Do not strip
      // underscores from a single code token such as Python's __init__.
      .replace(/^__([\s\S]*\s[\s\S]*)__$/u, '$1')
      .match(/!==?|[\p{L}\p{N}\p{M}._/\\:@#=<>+~-]+/gu) ?? [])
      // Keep the whole lexical token, including path roots and hyphens.
      // Matching only an identifier fragment loses the distinguishing suffix
      // in src/foo-bar and the leading separator in /src/config.ts.
      // A prose sentence's final period is outside the identifier: retain the
      // C++ in C++. and the same path with or without sentence punctuation.
      // A dot-only path or final path segment is meaningful (. versus ..,
      // src/. versus src/..); preserve it instead of guessing punctuation.
      .map(token => /^(?:\.+)$|[/\\]\.+$/u.test(token) ? token : token.replace(/\.+$/u, ''))
      // Compare complete symbol-bearing tokens, even when another symbol
      // follows them (C++:). Pure prose hyphens and terminal colons need not
      // become identifiers, but paths, drive letters and code symbols do.
      .filter(token => /^(?:\.+|[<>=]+|!==?)$/u.test(token) || /[/\\]/.test(token) || (
        /[\p{L}\p{N}]/u.test(token) && (
          /[._@#=<>+~]/.test(token)
          || /[\p{L}\p{N}\p{M}]:+[\p{L}\p{N}\p{M}]/u.test(token)
          || /^(?:-\d|--[\p{L}\p{N}])/u.test(token)
          || /^[a-z]:$/u.test(token)
        )
      ));
  return JSON.stringify(identifiers(a)) === JSON.stringify(identifiers(b));
}

/** Whitespace-only split + lowercase; preserves compound identifiers as single tokens. */
export function tokenizeWs(s: string | null | undefined): string[] {
  return foldCase(s ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}
