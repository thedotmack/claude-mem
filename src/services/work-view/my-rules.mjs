// My Rules: how the owner wants agents to work, as if-then rules (spec §13.3, §14).
// Suggested rules come from the build story's preferences (request-progress skill).
// The owner's decisions are work-state rows in the "my-rules" list under the home
// project, one task per rule ("Rule: <ruleId>"). Rows are append-only and the
// latest write wins, so they sync like any other work state. No new table.
import { createHash } from 'node:crypto';
import { filePatterns, ruleActionKey } from './rule-files.mjs';

export const MY_RULES_LIST = 'my-rules';
export const RULE_TASK_PREFIX = 'Rule: ';
export const RULE_SCOPE_TIERS = ['everywhere', 'project', 'situation'];
export const RULE_SET_BY = ['owner', 'approved', 'learned'];
export const SAVED_RULE_STATUSES = ['on', 'off', 'replaced', 'dismissed', 'suggested'];
// One work-state write is at most 2000 characters of JSON (WorkStateRoutes).
const MAX_QUOTES = 3;
const MAX_QUOTE_CHARS = 200;
const DAY_MS = 86400000;

// Scores measured on the labelled pairs in tests/work-view/my-rules-dedup-and-merge.test.ts (English, French, Chinese,
// Japanese, Korean): the same instruction reworded scores 0.71 to 1.00, a different instruction on the same topic 0.36
// to 0.89, and unrelated instructions at most 0.04.
/** Near-identical words: one changed word is then the whole difference, so every limit, name and "not" must match. */
export const CLOSE_WORDING_SIMILARITY = 0.78;
/** Above every different instruction measured, so a new idea is not held back as a rejected one. */
export const AUTO_SUPPRESS_DISMISSED_SIMILARITY = 0.9;
/** The lowest score of two instructions on one topic. A hint only: the owner compares and decides. */
export const SIMILAR_HINT_MIN_SIMILARITY = 0.36;
/** The page draws the best match, and reads the rest from either side of a pair; three keep each rule's payload small. */
const MAX_SIMILAR_HINTS = 3;

const CJK_RUN_RE = /[\u3400-\u4dbf\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]+/g;
const LATIN_WORD_RE = /[a-z0-9]+/g;
const CJK_STOP_CHARS = new Set([...'的了是在和与及要不把给用按只先再从对为到也都有就这那会让时中里上下来去并或而被将很更最']);
const LATIN_STOP_WORDS = new Set(['the', 'a', 'an', 'to', 'of', 'in', 'on', 'for', 'with', 'by', 'is', 'are', 'be', 'it', 'this', 'that', 'when', 'then', 'and', 'or', 'not', 'do', 'always', 'never', 'use', 'make']);

function ruleFeatureWeights(raw) {
  const normalized = text(raw).toLowerCase();
  const weights = new Map();
  const add = (key, weight) => weights.set(key, Math.max(weights.get(key) ?? 0, weight));
  for (const match of normalized.matchAll(CJK_RUN_RE)) {
    const run = match[0];
    for (let index = 0; index < run.length; index++) {
      const ch = run[index];
      if (!CJK_STOP_CHARS.has(ch)) add(`c1:${ch}`, 0.35);
      if (index + 1 < run.length) {
        const bg = run.slice(index, index + 2);
        add(`c2:${bg}`, 1.0);
      }
    }
  }
  for (const match of normalized.matchAll(LATIN_WORD_RE)) {
    const word = match[0];
    if (word.length < 2 || LATIN_STOP_WORDS.has(word)) continue;
    add(`w:${word}`, 1.0);
    if (word.length >= 5) {
      for (let index = 0; index <= word.length - 3; index++) add(`l3:${word.slice(index, index + 3)}`, 0.3);
    }
  }
  let sum = 0;
  for (const weight of weights.values()) sum += weight;
  return { weights, sum };
}

function weightedFeatureSimilarity({ weights: aWeights, sum: sumA }, { weights: bWeights, sum: sumB }) {
  let overlap = 0;
  if (!sumA || !sumB) return 0;
  const [smaller, larger] = aWeights.size <= bWeights.size ? [aWeights, bWeights] : [bWeights, aWeights];
  for (const [key, weight] of smaller) {
    const other = larger.get(key);
    if (other) overlap += Math.min(weight, other);
  }
  if (!overlap) return 0;
  const dice = (2 * overlap) / (sumA + sumB);
  const containment = overlap / Math.min(sumA, sumB);
  const lenRatio = Math.min(sumA, sumB) / Math.max(sumA, sumB);
  return lenRatio >= 0.45 ? 0.55 * dice + 0.45 * containment : dice;
}

/**
 * Bilingual (CJK + Latin) similarity between two rule statements in [0, 1].
 * Accepts either plain strings or `{ when?, then }` rule objects.
 */
export function ruleTextSimilarity(a, b) {
  const aThen = typeof a === 'string' ? text(a) : text(a?.then);
  const bThen = typeof b === 'string' ? text(b) : text(b?.then);
  const aFull = typeof a === 'string' ? aThen : [text(a?.when), aThen].filter(Boolean).join(' ');
  const bFull = typeof b === 'string' ? bThen : [text(b?.when), bThen].filter(Boolean).join(' ');
  if (!aFull || !bFull) return 0;
  if (aFull.toLowerCase() === bFull.toLowerCase() || (aThen && aThen.toLowerCase() === bThen.toLowerCase())) return 1;
  const fullScore = weightedFeatureSimilarity(ruleFeatureWeights(aFull), ruleFeatureWeights(bFull));
  const thenScore = aThen && bThen && (aFull !== aThen || bFull !== bThen)
    ? weightedFeatureSimilarity(ruleFeatureWeights(aThen), ruleFeatureWeights(bThen)) * 0.96
    : 0;
  return Math.min(1, Math.max(fullScore, thenScore));
}

// Similar wording is only useful inside the same scope and trigger. Do not
// let a longer shared condition outweigh two completely different actions.
function boundary(rule) {
  const patterns = filePatterns(text(rule.when));
  return JSON.stringify([rule.scopeTier, rule.scopeTier === 'everywhere' ? '' : text(rule.scopeName),
    patterns ?? text(rule.when)]);
}

export function sameRuleScope(a, b) {
  return boundary(a) === boundary(b);
}

// Negation and numbers are easy to lose in n-gram overlap. Never auto-fold
// changes to polarity, quantities, identifiers or file paths.
// Counts are safety constraints, even when written as words.
const countWords = new Map([
  ['once', '1'], ['twice', '2'], ['one', '1'], ['two', '2'], ['three', '3'], ['four', '4'], ['five', '5'],
  ['six', '6'], ['seven', '7'], ['eight', '8'], ['nine', '9'], ['ten', '10'],
  ['一', '1'], ['两', '2'], ['二', '2'], ['三', '3'], ['四', '4'], ['五', '5'],
  ['六', '6'], ['七', '7'], ['八', '8'], ['九', '9'], ['十', '10'],
]);
const quantity = /\d+(?:\.\d+)?%?|\b(?:once|twice)\b|\b(?:one|two|three|four|five|six|seven|eight|nine|ten)(?=\s+(?:times?|attempts?|retries|seconds?|minutes?|hours?|days?|steps?|lines?)\b)|(?<!哪|每|这|那|第)[一两二三四五六七八九十](?=次|遍|轮|步|行|秒|分钟|小时|天)/g;

function constraints(raw) {
  const value = raw.normalize('NFKC').toLowerCase();
  const negative = value.match(/不要|不得|不许|禁止|不能|不准|切勿|避免|无需|不必|别|不|勿|严禁|\b(?:no|not|never|without|avoid|forbid|skip)\b|n['’]t/g) ?? [];
  const direction = value.match(/启用|禁用|关闭|开启|允许|拒绝|删除|保留|增加|减少|\b(?:enable|disable|allow|deny|remove|keep|delete|before|after|increase|decrease)\b/g) ?? [];
  const numbers = (value.match(quantity) ?? []).map(n => countWords.get(n) ?? n);
  const names = raw.match(/[\w.-]+(?:\/[\w.-]+)+|[\w-]+\.[a-zA-Z]+|\b[A-Z][A-Z0-9_]{1,}\b/g) ?? [];
  return { negative, direction, numbers, names };
}

// A semantic match is a review hint, never a dismissal, edit or instruction.
// Bind it to both original actions and their scope. An edit invalidates it.
export function ruleMergePair(left, right) {
  return [left, right].map(rule => ruleIdForPreference(rule.then, rule)).sort().join(':');
}

const opposites = [
  [/\b(?:enable|allow)\b|开启|启用|允许/i, /\b(?:disable|deny|forbid)\b|关闭|禁用|禁止/i],
  [/\b(?:delete|remove|discard)\b|删除|移除/i, /\b(?:keep|retain|preserve)\b|保留/i],
  [/\bbefore\b|之前/i, /\bafter\b|之后/i],
  [/\b(?:increase|raise)\b|增加|提高/i, /\b(?:decrease|lower)\b|减少|降低/i],
];
const startsNegative = /^(?:never\b|do not\b|don['’]t\b|不要|不得|禁止|不许|不能|严禁|切勿|避免)/i;

/** What an action commits to, read once per rule for every pair it is in. */
function actionFacts(action) {
  const { negative, direction, numbers, names } = constraints(action);
  return {
    negative: negative.length > 0, startsNegative: startsNegative.test(action),
    limits: JSON.stringify([numbers, names]), all: JSON.stringify([negative, direction, numbers, names]),
    sides: opposites.map(([up, down]) => [up.test(action), down.test(action)]),
  };
}

function conflictingActions(left, right, semantic, close) {
  if (left.sides.some(([up, down], i) => (up && right.sides[i][1]) || (down && right.sides[i][0]))) return true;
  if (left.limits !== right.limits) return true;
  if (semantic) return left.negative !== right.negative;
  if (close) return left.all !== right.all;
  // A trailing caveat can be complementary. A reversed instruction cannot.
  return left.negative !== right.negative && (left.startsNegative || right.startsNegative);
}

function comparableScore(left, right) {
  if (!sameRuleScope(left, right) || actionFacts(left.then).all !== actionFacts(right.then).all) return 0;
  return ruleTextSimilarity(left.then, right.then);
}

function ruleWordingKey(rule) {
  return JSON.stringify([boundary(rule), ruleActionKey(rule)]);
}

const quoteKey = value => text(value).replace(/\s+/g, ' ').toLowerCase();

function combinedCount(rules) {
  const seen = new Set();
  let count = 0;
  for (const rule of rules) {
    const keys = new Set(rule.quotes.map(item => quoteKey(item.quote)).filter(Boolean));
    const overlap = [...keys].filter(key => seen.has(key)).length;
    // Both miners can summarize the same prompts. Their reported support
    // counts are not additive when the only evidence is the same quote.
    const n = Math.max(1, rule.timesSeen || 1);
    count = keys.size && overlap === keys.size ? Math.max(count, n) : count + Math.max(0, n - overlap);
    for (const key of keys) seen.add(key);
  }
  return count;
}

function mergeQuotes(lists) {
  const byKey = new Map();
  for (const list of lists) {
    for (const quote of list ?? []) {
      const cleaned = text(quote?.quote);
      if (!cleaned) continue;
      const key = quoteKey(cleaned);
      const existing = byKey.get(key);
      const ts = Date.parse(quote.at ?? '');
      const existingTs = Date.parse(existing?.at ?? '');
      if (!existing || (Number.isFinite(ts) && (!Number.isFinite(existingTs) || ts > existingTs))) {
        byKey.set(key, { at: quote.at ?? null, quote: shortQuote(cleaned), kind: quote.kind ?? 'directive' });
      }
    }
  }
  const all = [...byKey.values()].sort((a, b) => (Date.parse(b.at ?? '') || 0) - (Date.parse(a.at ?? '') || 0));
  return { quotes: all.slice(0, MAX_QUOTES), total: all.length };
}

function maxLatestAt(values) {
  const parsed = values.map((value) => Date.parse(value ?? '')).filter(Number.isFinite);
  return parsed.length ? new Date(Math.max(...parsed)).toISOString() : null;
}

function foldIntoRule(target, incoming) {
  const merged = mergeQuotes([target.quotes, incoming.quotes]);
  const totalQuotes = Math.max(merged.total, target.quotesTotal ?? 0, incoming.quotesTotal ?? 0);
  const latestAt = maxLatestAt([target.latestAt, incoming.latestAt]);
  return {
    ...target,
    timesSeen: combinedCount([target, incoming]),
    latestAt: latestAt ?? target.latestAt,
    quotes: merged.quotes,
    quotesTotal: totalQuotes,
    quotesOmitted: Math.max(0, totalQuotes - merged.quotes.length),
  };
}

export const isMyRulesList = (name) => name === MY_RULES_LIST;
export function ruleIdForPreference(preference, scope = {}) {
  const { scopeTier = 'everywhere', scopeName = '', when = '' } = scope;
  const key = scopeTier === 'everywhere' && !text(when)
    ? String(preference) : JSON.stringify([preference, boundary({ scopeTier, scopeName, when })]);
  return `pref_${createHash('sha256').update(key).digest('hex').slice(0, 12)}`;
}
export const ruleTaskName = (ruleId) => `${RULE_TASK_PREFIX}${ruleId}`;

const text = (value) => typeof value === 'string' ? value.trim() : '';
const count = (value) => typeof value === 'number' && Number.isFinite(value) ? value : null;
const quoteCount = (value) => Number.isSafeInteger(value) && value >= 0 ? value : null;
const shortQuote = (quote) => {
  if (quote.length <= MAX_QUOTE_CHARS) return quote;
  // Step back one code unit when the cut would split a surrogate pair: the
  // quote is stored in a work-state row and syncs, and half an emoji is not a
  // character. request-groups.mjs and work-product.mjs cut the same way.
  let end = MAX_QUOTE_CHARS - 1;
  if (/[\uD800-\uDBFF]/.test(quote[end - 1]) && /[\uDC00-\uDFFF]/.test(quote[end])) end -= 1;
  return `${quote.slice(0, end)}…`;
};

/** "YYYY-MM-DD HH:MM | quote" lines, the same format owner-goals uses for evidence. */
export function quoteLines(quotes) {
  return quotes.slice(0, MAX_QUOTES).map((quote) => {
    const at = quote.at && Number.isFinite(Date.parse(quote.at)) ? new Date(quote.at).toISOString().slice(0, 16).replace('T', ' ') : '';
    return `${at} | ${shortQuote(String(quote.quote).replace(/\s+/g, ' ').trim())}`;
  }).join('\n');
}

function parseQuoteLines(value, kind) {
  if (typeof value !== 'string') return [];
  return value.split('\n').flatMap((line) => {
    const match = /^(\d{4}-\d{2}-\d{2}(?: \d{2}:\d{2})?)?\s*\|\s*(.+)$/.exec(line.trim());
    if (!match) return [];
    return [{ at: match[1] ? `${match[1].replace(' ', 'T')}${match[1].length > 10 ? ':00Z' : ''}` : null, quote: match[2], kind }];
  });
}

/** A rule's scope as one id: "everywhere", or "<tier>:<name>". */
export const ruleScopeId = (tier, name) => tier === 'everywhere' ? 'everywhere' : `${tier}:${name}`;

function suggestionsFromStory(story) {
  const preferences = Array.isArray(story?.preferences) ? story.preferences : [];
  return preferences.filter((preference) => {
    if (!text(preference?.preference)) return false;
    // Saved before suggestions had a scope: it stays everywhere, with its trigger as written.
    if (preference.scopeTier === undefined) return true;
    const tier = preference.scopeTier;
    if (!RULE_SCOPE_TIERS.includes(tier) || (tier !== 'everywhere' && !text(preference.scopeName))) return false;
    const patterns = filePatterns(text(preference.when));
    return !patterns || (tier === 'project' && patterns.length > 0);
  }).map((preference) => {
    const ruleId = ruleIdForPreference(preference.preference, preference);
    const originalQuotes = (Array.isArray(preference.quotes) ? preference.quotes : []).filter((quote) => text(quote?.quote));
    // Cloud already validates its quote budget; retain that evidence in full in the setup snapshot.
    const quotes = (story.source === 'hosted-intent' ? originalQuotes : originalQuotes.slice(0, MAX_QUOTES))
      .map((quote) => ({ at: quote.at ?? null, quote: story.source === 'hosted-intent' ? String(quote.quote) : shortQuote(text(quote.quote)), kind: preference.kind ?? 'directive' }));
    const latest = quotes.map((quote) => Date.parse(quote.at ?? '')).filter(Number.isFinite);
    const scopeTier = RULE_SCOPE_TIERS.includes(preference.scopeTier) ? preference.scopeTier : 'everywhere';
    const scopeName = scopeTier === 'everywhere' ? 'Everywhere' : text(preference.scopeName) || 'Everywhere';
    return {
      ruleId,
      scopeTier, scopeName,
      // Preferences are single sentences: the whole preference is the "then". Splitting a when out of it
      // would need a model call, which this view never makes; owner-goals' rules already carry their own.
      when: text(preference.when), then: story.source === 'hosted-intent' ? String(preference.preference) : text(preference.preference),
      setBy: 'learned', status: 'suggested', kind: preference.kind ?? 'directive', source: preference.source === 'owner-goals' ? 'owner-goals' : 'request-progress',
      timesSeen: Number.isInteger(preference.supportCount) && preference.supportCount > 0 ? preference.supportCount : 1,
      latestAt: latest.length ? new Date(Math.max(...latest)).toISOString() : story.writtenAt ?? null,
      quotes, replacedBy: null, replacedAt: null, savedAt: null,
    };
  });
}

/** Story suggestions with the saved my-rules rows laid over them; owner-written rules added. */
export function buildRules(state, ledger, { includeHints = true } = {}) {
  const storySuggestions = suggestionsFromStory(ledger?.story);
  const rules = new Map();
  // Every row saves the whole rule. Two computers with different home folders save under different
  // projects, so after sync one rule can sit in several lists: apply them oldest first, the latest wins.
  // Events are newest first in canonical write order. Local row IDs only identify each task's
  // latest event; their allocation order changes when another device's rows arrive through sync.
  const writeOrder = new Map((state.events ?? []).map((event, index) => [event.id, index]));
  const ruleTasks = state.lists.filter((list) => isMyRulesList(list.name)).flatMap((list) => list.tasks)
    .filter((task) => task.name.startsWith(RULE_TASK_PREFIX))
    .sort((a, b) => (a.updatedAtEpoch ?? 0) - (b.updatedAtEpoch ?? 0)
      || (writeOrder.get(b.latestEntryId) ?? 0) - (writeOrder.get(a.latestEntryId) ?? 0));
  // Older versions hashed only the action. Reuse a saved ID only in its
  // original scope, so a decision in project A never mutates project B.
  const savedById = new Map(ruleTasks.map(({ fields }) => [fields.rule_id, fields]));
  for (const rule of storySuggestions) {
    const legacyId = ruleIdForPreference(rule.then);
    const saved = savedById.get(legacyId);
    if (saved) {
      const same = sameRuleScope(rule, {
        scopeTier: saved.scope_tier ?? 'everywhere', scopeName: saved.scope_name, when: saved.when,
      });
      // The owner already decided these exact words for everywhere and always, so a narrower copy is not a new question.
      if (!same && saved.then === rule.then && (saved.scope_tier ?? 'everywhere') === 'everywhere' && !text(saved.when)) continue;
      if (same && !savedById.has(rule.ruleId)) rule.ruleId = legacyId;
      else if (!same && saved.status === 'dismissed' && rule.ruleId === legacyId && saved.then === rule.then) {
        // A rejection in one scope already occupies the global text hash. Any other saved row there is this very
        // suggestion, approved with a scope or trigger the owner gave it, so it stays decided.
        rule.ruleId = ruleIdForPreference(JSON.stringify([rule.then, boundary(rule)]));
      }
    }
    const existing = rules.get(rule.ruleId);
    rules.set(rule.ruleId, existing ? foldIntoRule(existing, rule) : rule);
  }
  const savedRuleIds = new Set();
  for (const task of ruleTasks) {
    const fields = task.fields;
    const ruleId = text(fields.rule_id) || task.name.slice(RULE_TASK_PREFIX.length);
    savedRuleIds.add(ruleId);
    const base = rules.get(ruleId) ?? {
      ruleId, scopeTier: 'everywhere', scopeName: 'Everywhere', when: '', then: '', setBy: 'owner', status: 'on',
      kind: 'directive', source: 'you', timesSeen: 1, latestAt: null, quotes: [], replacedBy: null, replacedAt: null, savedAt: null,
    };
    const scopeTier = RULE_SCOPE_TIERS.includes(fields.scope_tier) ? fields.scope_tier : base.scopeTier;
    const savedQuotes = parseQuoteLines(fields.quotes, base.kind);
    const quotesTotal = quoteCount(fields.quotes_total);
    rules.set(ruleId, {
      ...base,
      scopeTier,
      scopeName: scopeTier === 'everywhere' ? 'Everywhere' : text(fields.scope_name) || base.scopeName,
      when: typeof fields.when === 'string' ? fields.when.trim() : base.when,
      then: text(fields.then) || base.then,
      setBy: RULE_SET_BY.includes(fields.set_by) ? fields.set_by : base.setBy,
      status: SAVED_RULE_STATUSES.includes(fields.status) ? fields.status : base.status,
      source: text(fields.source) || base.source,
      timesSeen: count(fields.times_seen) ?? base.timesSeen,
      latestAt: text(fields.latest_at) || base.latestAt,
      quotes: savedQuotes.length && !(quotesTotal > savedQuotes.length && base.quotes.length > savedQuotes.length)
        ? savedQuotes : base.quotes,
      // The local story may still supply quotes that did not fit in the synced row.
      quotesTotal: quotesTotal ?? (savedQuotes.length || base.quotes.length),
      quotesOmitted: quotesTotal === null ? 0 : Math.max(0, quotesTotal - savedQuotes.length),
      replacedBy: text(fields.replaced_by) || null,
      replacedAt: text(fields.replaced_at) || null,
      savedAt: task.updatedAt,
    });
  }

  const representatives = new Map();
  const rejected = [];
  // Suggestions held back because they read like a rule the owner rejected. My Rules shows them with that rule.
  const closeToRejected = [];
  for (const rule of rules.values()) {
    if (!rule.then) continue;
    if (rule.status === 'on' || rule.status === 'off') representatives.set(ruleWordingKey(rule), rule.ruleId);
    if (rule.status === 'dismissed' && rule.setBy !== 'owner') rejected.push(rule);
  }
  for (const [id, rule] of rules) {
    if (savedRuleIds.has(id) || rule.status !== 'suggested') continue;
    const near = rejected.find(other => comparableScore(rule, other) >= AUTO_SUPPRESS_DISMISSED_SIMILARITY);
    if (near) {
      closeToRejected.push({ ruleId: id, when: rule.when, then: rule.then, rejectedRuleId: near.ruleId, rejectedThen: near.then });
      rules.delete(id);
      continue;
    }
    const key = ruleWordingKey(rule);
    const prior = representatives.get(key);
    if (prior) {
      rules.set(prior, foldIntoRule(rules.get(prior), rule));
      rules.delete(id);
    } else representatives.set(key, id);
  }

  // An owner-written rule that was taken back (dismissed) is gone, not "rejected".
  const shown = [...rules.values()].filter((rule) => rule.then && !(rule.setBy === 'owner' && rule.status === 'dismissed'));
  const comparePool = shown.filter((rule) => rule.status === 'on' || rule.status === 'off' || rule.status === 'suggested');
  const similarById = new Map();
  const semanticPairs = new Set(includeHints && Array.isArray(ledger?.story?.ruleMergePairs) ? ledger.story.ruleMergePairs : []);
  const fingerprints = semanticPairs.size ? comparePool.map(rule => ruleIdForPreference(rule.then, rule)) : [];
  // Every pair is compared each time the rules are read, so read each rule's scope and words once, not once per pair.
  const boundaries = includeHints ? comparePool.map(boundary) : [];
  const features = includeHints ? comparePool.map(rule => ruleFeatureWeights(rule.then)) : [];
  const facts = includeHints ? comparePool.map(rule => actionFacts(rule.then)) : [];
  for (let i = 0; includeHints && i < comparePool.length; i++) {
    const left = comparePool[i];
    for (let j = i + 1; j < comparePool.length; j++) {
      const right = comparePool[j];
      if (boundaries[i] !== boundaries[j]) continue;
      const semantic = semanticPairs.size > 0 && semanticPairs.has([fingerprints[i], fingerprints[j]].sort().join(':'));
      const score = left.then.toLowerCase() === right.then.toLowerCase() ? 1 : weightedFeatureSimilarity(features[i], features[j]);
      if (!semantic && score < SIMILAR_HINT_MIN_SIMILARITY) continue;
      if (conflictingActions(facts[i], facts[j], semantic, score >= CLOSE_WORDING_SIMILARITY)) continue;
      const rounded = Math.round(score * 100) / 100;
      const pushHint = (ownerId, other) => {
        const list = similarById.get(ownerId) ?? [];
        list.push({ ruleId: other.ruleId, score: rounded, ...(semantic ? { semantic: true } : {}), status: other.status, when: other.when, then: other.then });
        similarById.set(ownerId, list);
      };
      pushHint(left.ruleId, right);
      pushHint(right.ruleId, left);
    }
  }
  for (const list of similarById.values()) {
    // Active rules first among close matches, then highest similarity.
    list.sort((a, b) => Number(a.status !== 'on') - Number(b.status !== 'on') || Number(!!b.semantic) - Number(!!a.semantic) || b.score - a.score);
  }
  const scopes = new Map([['everywhere', { id: 'everywhere', tier: 'everywhere', name: 'Everywhere' }]]);
  for (const rule of shown) {
    const id = ruleScopeId(rule.scopeTier, rule.scopeName);
    if (!scopes.has(id)) scopes.set(id, { id, tier: rule.scopeTier, name: rule.scopeName });
  }
  const story = ledger?.story ?? null;
  return {
    rules: shown.map((rule) => {
      const similarTo = similarById.get(rule.ruleId)?.slice(0, MAX_SIMILAR_HINTS);
      return {
        ...rule,
        // Fingerprint the source before adding hints or local display metadata.
        mergeVersion: createHash('sha256').update(JSON.stringify(rule)).digest('hex'),
        scopeId: ruleScopeId(rule.scopeTier, rule.scopeName),
        ...(similarTo?.length ? { similarTo } : {}),
      };
    }),
    ruleScopes: [...scopes.values()].sort((a, b) => RULE_SCOPE_TIERS.indexOf(a.tier) - RULE_SCOPE_TIERS.indexOf(b.tier) || a.name.localeCompare(b.name)),
    rulesLearning: story ? {
      preferencesFound: Array.isArray(story.preferences) ? story.preferences.length : 0,
      newSuggestions: shown.filter((rule) => rule.status === 'suggested').length,
      reviewsRead: Object.keys(ledger.progress ?? {}).length,
      writtenAt: story.writtenAt ?? null,
      closeToRejected,
    } : null,
  };
}

/**
 * Build append-only work-state rows that merge two or more rules into one surviving rule.
 * Evidence (quotes, timesSeen, latestAt) is aggregated onto the surviving rule; every other
 * source rule is marked `replaced` pointing at the surviving rule so history stays visible.
 */
export function mergeRuleRows(sourceRules, mergedDraft, { now = new Date().toISOString(), intoRuleId = null, newRuleId = null } = {}) {
  if (!Array.isArray(sourceRules) || sourceRules.length < 2) {
    throw new RangeError('Select at least two rules to merge.');
  }
  if (new Set(sourceRules.map(rule => rule.ruleId)).size !== sourceRules.length ||
      sourceRules.some(rule => !['on', 'off', 'suggested'].includes(rule.status) || !sameRuleScope(rule, sourceRules[0]))) {
    throw new RangeError('Select distinct current rules with the same scope and trigger.');
  }
  const target = intoRuleId ? sourceRules.find((rule) => rule.ruleId === intoRuleId) : null;
  if (intoRuleId && !target) throw new RangeError('Target rule must be one of the merged rules.');
  const survivingId = target ? target.ruleId : (newRuleId || `own_${createHash('sha256').update(`${now}:${sourceRules.map((r) => r.ruleId).join(',')}`).digest('hex').slice(0, 12)}`);
  const mergedQuotes = mergeQuotes(sourceRules.map((rule) => rule.quotes));
  const totalQuotes = Math.max(mergedQuotes.total, ...sourceRules.map((rule) => rule.quotesTotal ?? 0));
  const timesSeen = combinedCount(sourceRules);
  const latestAt = maxLatestAt(sourceRules.map((rule) => rule.latestAt)) ?? now;
  const scopeTier = RULE_SCOPE_TIERS.includes(mergedDraft.scopeTier) ? mergedDraft.scopeTier : 'everywhere';
  const scopeName = scopeTier === 'everywhere' ? 'Everywhere' : text(mergedDraft.scopeName) || 'Everywhere';
  const surviving = {
    ruleId: survivingId,
    scopeTier,
    scopeName,
    when: text(mergedDraft.when),
    then: text(mergedDraft.then),
    setBy: target ? (target.setBy === 'learned' ? 'approved' : target.setBy) : 'owner',
    // Merging rules that are all off does not switch one on.
    status: sourceRules.every((rule) => rule.status === 'off') ? 'off' : 'on',
    kind: target?.kind ?? 'directive',
    source: target?.source ?? 'you',
    timesSeen,
    latestAt,
    quotes: mergedQuotes.quotes,
    quotesTotal: totalQuotes,
    replacedBy: null,
    replacedAt: null,
  };
  const rows = [ruleRowFields(surviving)];
  for (const rule of sourceRules) {
    if (rule.ruleId === survivingId) continue;
    rows.push(ruleRowFields({ ...rule, status: 'replaced', replacedBy: survivingId, replacedAt: now }));
  }
  return { survivingRuleId: survivingId, rows };
}

/** The fields one my-rules row saves: the whole rule, so the row reads on its own on every device. */
export function ruleRowFields(rule) {
  const fields = {
    task: ruleTaskName(rule.ruleId), rule_id: rule.ruleId,
    scope_tier: rule.scopeTier, scope_name: rule.scopeTier === 'everywhere' ? 'Everywhere' : rule.scopeName,
    when: rule.when ?? '', then: rule.then, set_by: rule.setBy, status: rule.status, source: rule.source,
    replaced_by: rule.replacedBy ?? null, replaced_at: rule.replacedAt ?? null,
    quotes: quoteLines(rule.quotes ?? []), times_seen: rule.timesSeen ?? 1, latest_at: rule.latestAt ?? null,
  };
  // Keep within one work-state write: drop quotes one at a time until it fits.
  let quotes = (rule.quotes ?? []).slice(0, MAX_QUOTES);
  // Preserve the known total when a device can only re-save the surviving quotes.
  // Complete saves need no extra field; the count is included in the budget when evidence is omitted.
  const quotesTotal = Math.max(rule.quotes?.length ?? 0, quoteCount(rule.quotesTotal) ?? 0);
  if (quotesTotal > quotes.length) fields.quotes_total = quotesTotal;
  while (JSON.stringify(fields).length > 2000 && quotes.length) {
    quotes = quotes.slice(0, -1);
    fields.quotes = quoteLines(quotes);
    fields.quotes_total = quotesTotal;
  }
  if (JSON.stringify(fields).length > 2000) throw new RangeError('This rule is too long to save. Shorten it.');
  return fields;
}

/**
 * The row that puts a learned rule back in Suggestions (My Rules' restore-suggestion: Undo on Dismissed, Undo of a
 * decision): the rule as its saved row has it (its words, when, scope and source), learned and suggested again, so it
 * comes back with its words even when the story no longer lists it (the story step and owner-goals are told to leave a
 * rejected rule out). Only its evidence is cleared (count, latest time, quotes and their total): a story preference
 * with the same id supplies them again (buildRules); without one it reads as said once, with no quotes.
 */
export function restoredSuggestionRowFields(rule) {
  const fields = {
    task: ruleTaskName(rule.ruleId), rule_id: rule.ruleId,
    scope_tier: rule.scopeTier, scope_name: rule.scopeTier === 'everywhere' ? 'Everywhere' : rule.scopeName,
    when: rule.when ?? '', then: rule.then, set_by: 'learned', status: 'suggested', source: rule.source,
    replaced_by: rule.replacedBy ?? null, replaced_at: rule.replacedAt ?? null,
    times_seen: null, latest_at: null, quotes: null, quotes_total: null,
  };
  // One work-state write is at most 2000 characters of JSON (WorkStateRoutes), as ruleRowFields keeps it.
  if (JSON.stringify(fields).length > 2000) throw new RangeError('This rule is too long to save. Shorten it.');
  return fields;
}

/** Strength (§14): times seen × how recent. */
function strength(rule, now) {
  const latest = Date.parse(rule.latestAt ?? '');
  const daysAgo = Number.isFinite(latest) ? Math.max(0, (now - latest) / DAY_MS) : 365;
  return rule.timesSeen / (1 + daysAgo / 7);
}

const SET_BY_ORDER = { owner: 0, approved: 1 };
const lowerFirst = (value) => value.charAt(0).toLowerCase() + value.slice(1);

/**
 * Rules the owner set or approved that are on, as the Markdown file Claude Code imports.
 * `importLine` (the RULES-AND-TOOLS.md import) goes last, so the rules and how to use
 * claude-mem's tools arrive together through the one line in the user's CLAUDE.md.
 */
export function renderRulesFile(rules, now = Date.now(), { importLine } = {}) {
  const unique = new Map();
  for (const rule of rules) {
    if (rule.status !== 'on' || !['owner', 'approved'].includes(rule.setBy)) continue;
    // The same words saved twice are written once, as the owner wrote them. The saved rows stay as they are.
    const key = ruleWordingKey(rule);
    const kept = unique.get(key);
    if (!kept || (rule.setBy === 'owner' && kept.setBy !== 'owner')) unique.set(key, rule);
  }
  const loaded = [...unique.values()];
  const scopes = new Map();
  for (const rule of loaded) {
    const id = ruleScopeId(rule.scopeTier, rule.scopeName);
    if (!scopes.has(id)) scopes.set(id, { tier: rule.scopeTier, name: rule.scopeName, rules: [] });
    scopes.get(id).rules.push(rule);
  }
  const ordered = [...scopes.values()].sort((a, b) => RULE_SCOPE_TIERS.indexOf(a.tier) - RULE_SCOPE_TIERS.indexOf(b.tier) || a.name.localeCompare(b.name));
  const lines = ['# My Rules', '', 'How I want agents to work. Written by claude-mem from the rules I set or approved in My Rules.'];
  for (const scope of ordered) {
    // "Situation: " keeps a situation named "In ..." from reading as a project section (the wire header filters on "## In ").
    lines.push('', `## ${scope.tier === 'project' ? `In ${scope.name}` : scope.tier === 'situation' ? `Situation: ${scope.name}` : 'Everywhere'}`, '');
    scope.rules.sort((a, b) => SET_BY_ORDER[a.setBy] - SET_BY_ORDER[b.setBy] || strength(b, now) - strength(a, now));
    for (const rule of scope.rules) lines.push(rule.when ? `- When ${rule.when}: ${lowerFirst(rule.then)}` : `- ${rule.then}`);
  }
  if (importLine) lines.push('', importLine);
  return { markdown: `${lines.join('\n')}\n`, approvedCount: loaded.length };
}
