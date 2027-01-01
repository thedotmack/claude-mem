// SPDX-License-Identifier: Apache-2.0

/**
 * Code-point ranges of the scripts word tokenizers cannot segment: Thai and Lao,
 * Myanmar, Khmer, Hiragana/Katakana, Bopomofo and Hangul jamo, the CJK
 * ideograph blocks, and Hangul syllables. Shared by worker SQLite and both server backends.
 */
const UNSEGMENTED_SCRIPT_RANGES =
  // Script properties include supplementary Kana, decomposed/extended jamo and
  // Myanmar extension blocks outside the original ranges. Detection and run splitting must agree.
  '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}\\p{Script=Myanmar}\\p{Script=Bopomofo}\\u31F0-\\u31FF\\uFF66-\\uFF9F\\u0E00-\\u0EFF\\u1000-\\u109F\\u1780-\\u17FF\\u3040-\\u30FF\\u3100-\\u318F\\u3400-\\u4DBF\\u4E00-\\u9FFF\\uAC00-\\uD7AF\\uF900-\\uFAFF';

export const UNSEGMENTED_SCRIPT = new RegExp(`[${UNSEGMENTED_SCRIPT_RANGES}]`, 'u');
const UNSEGMENTED_RUN = new RegExp(`[${UNSEGMENTED_SCRIPT_RANGES}]+|[^\\s${UNSEGMENTED_SCRIPT_RANGES}]+`, 'gu');
const SERVER_TOKEN = /[\p{L}\p{N}\p{S}_][\p{L}\p{N}\p{M}\p{S}_]*/gu;
const SCRIPT_PLUS = new RegExp(`(?<=[${UNSEGMENTED_SCRIPT_RANGES}])\\+(?=[${UNSEGMENTED_SCRIPT_RANGES}])`, 'gu');

// Neither FTS parser guarantees that a word match retains these characters.
export const LIKE_METACHARACTER = /[%_\\]/u;

function* keywordRuns(query: string, pattern: RegExp): Generator<string> {
  if (!UNSEGMENTED_SCRIPT.test(query)) {
    for (const [term] of query.matchAll(pattern)) yield term;
    return;
  }

  // Only a single + between script runs separates keywords. Leave C++ alone.
  for (const [part] of query.replace(SCRIPT_PLUS, ' ').matchAll(/\S+/gu)) {
    // Require the entire literal. A percent elsewhere in the row cannot
    // satisfy 数据%池, and 50% must not match 50 in a mixed query.
    if (LIKE_METACHARACTER.test(part)) {
      yield part;
    } else {
      for (const [term] of part.matchAll(pattern)) yield term;
    }
  }
}

// Quotes, brackets and sentence marks around a word, ASCII or full-width. Other marks can belong to the word:
// .env, --force, @scope, C#, 50%. The lookbehind lets a long run of marks be read once.
const WORD_MARKS = '"\'`,;:!?<>\\p{Ps}\\p{Pe}\\p{Pi}\\p{Pf}、。，．；：！？…·・';
const MARKS_AROUND_WORD = new RegExp(`^[${WORD_MARKS}]+|(?<![.${WORD_MARKS}])[.${WORD_MARKS}]+$`, 'gu');
const ONLY_PUNCTUATION = /^\p{P}*$/u;

/** FTS5 indexes no punctuation, so a word is found with or without it. Match words the same way here. */
function* withoutPunctuation(runs: Iterable<string>): Generator<string> {
  for (const run of runs) {
    const word = run.replace(MARKS_AROUND_WORD, '');
    if (!ONLY_PUNCTUATION.test(word) || LIKE_METACHARACTER.test(word)) yield word;
  }
}

function distinctTerms(runs: Iterable<string>, limit: number): string[] {
  const terms = new Set<string>();
  for (const term of runs) {
    terms.add(term);
    if (limit >= 0 && terms.size >= limit) break;
  }
  return [...terms].slice(0, limit);
}

export function serverSearchTokens(query: string, limit = Infinity) {
  const scriptQuery = UNSEGMENTED_SCRIPT.test(query);
  return distinctTerms(keywordRuns(query, SERVER_TOKEN), limit).map(literal => ({
    literal,
    substring: UNSEGMENTED_SCRIPT.test(literal) || (scriptQuery && LIKE_METACHARACTER.test(literal)),
  }));
}

export const MAX_SUBSTRING_TERMS = 500;
export function substringTerms(query: string, limit = MAX_SUBSTRING_TERMS): string[] {
  const terms = distinctTerms(withoutPunctuation(keywordRuns(query, UNSEGMENTED_RUN)), limit);
  // A query of punctuation alone is matched as it was typed.
  return terms.length > 0 ? terms : distinctTerms(keywordRuns(query, UNSEGMENTED_RUN), limit);
}
