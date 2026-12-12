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

// A semantic match is a review hint, never a dismissal, edit or instruction.
// Bind it to both original actions and their scope. An edit invalidates it.
export function ruleMergePair(left, right) {
  return [left, right].map(rule => ruleIdForPreference(rule.then, rule)).sort().join(':');
}

const standingIntent = /以后|今后|往后|每次|一律|始终|记住|默认|长期|所有项目|统一要求|\b(?:always|never|remember|every time|from now on|by default)\b/i;

// Apply this only to new local candidates. Legacy rows without an evidence
// schema, restored decisions and hosted setup snapshots retain their contract.
function unsupportedSuggestion(rule) {
  if (!rule.quotes.length) return true;
  // Explaining a plan and waiting for permission are different commitments.
  // Do not promote a model-added approval step without words to support it.
  const gate = /(?:等|待|经|得到|获得)(?:我|用户|本人|人工|我的|用户的)?(?:确认|批准|同意|许可)|(?:确认|批准|同意)后再|\b(?:wait for (?:my |user )?(?:approval|confirmation|permission)|ask (?:me )?before|require (?:my )?approval)\b/i;
  const consent = /确认|批准|同意|许可|先问|问我|点头|授权|\b(?:ask|approv\w*|confirm\w*|permission|consent)\b/i;
  if (gate.test(rule.then) && !rule.quotes.some(item => consent.test(item.quote))) return true;
  if (rule.timesSeen > 1 || rule.kind === 'correction') return false;
  return !rule.quotes.some(item => standingIntent.test(item.quote));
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

function suggestionsFromStory(story, evidenceChecked) {
  const preferences = Array.isArray(story?.preferences) ? story.preferences : [];
  return preferences.filter((preference) => {
    if (!text(preference?.preference)) return false;
    const tier = preference.scopeTier ?? 'everywhere';
    if (!RULE_SCOPE_TIERS.includes(tier) || (tier !== 'everywhere' && !text(preference.scopeName))) return false;
    const patterns = filePatterns(text(preference.when));
    return !patterns || (tier === 'project' && patterns.length > 0);
  }).map((preference) => {
    const ruleId = ruleIdForPreference(preference.preference, preference);
    // A legacy shared snapshot without a write date can contain only the
    // decision text. Current writers always verify and date their evidence.
    const legacy = !story.writtenAt && !preference.quotes?.length;
    if (!legacy && preference.supportCount != null && story.source !== 'hosted-intent') evidenceChecked.add(ruleId);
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
export function buildRules(state, ledger) {
  const evidenceChecked = new Set();
  const storySuggestions = suggestionsFromStory(ledger?.story, evidenceChecked);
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
      if (same && !savedById.has(rule.ruleId)) rule.ruleId = legacyId;
      else if (!same && rule.ruleId === legacyId && saved.then === rule.then && saved.scope_tier === 'project') {
        // A scoped legacy decision already occupies the global text hash.
        rule.ruleId = ruleIdForPreference(JSON.stringify([rule.then, boundary(rule)]));
        if (evidenceChecked.has(legacyId)) evidenceChecked.add(rule.ruleId);
      }
    }
    rules.set(rule.ruleId, rule);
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

  // Restored suggestions are explicit decisions, even after the original story expired.
  for (const [id, rule] of rules) {
    if (!savedRuleIds.has(id) && evidenceChecked.has(id) && unsupportedSuggestion(rule)) rules.delete(id);
  }

  // An owner-written rule that was taken back (dismissed) is gone, not "rejected".
  const shown = [...rules.values()].filter((rule) => rule.then && !(rule.setBy === 'owner' && rule.status === 'dismissed'));
  const scopes = new Map([['everywhere', { id: 'everywhere', tier: 'everywhere', name: 'Everywhere' }]]);
  for (const rule of shown) {
    const id = ruleScopeId(rule.scopeTier, rule.scopeName);
    if (!scopes.has(id)) scopes.set(id, { id, tier: rule.scopeTier, name: rule.scopeName });
  }
  const story = ledger?.story ?? null;
  return {
    rules: shown.map((rule) => ({ ...rule, scopeId: ruleScopeId(rule.scopeTier, rule.scopeName) })),
    ruleScopes: [...scopes.values()].sort((a, b) => RULE_SCOPE_TIERS.indexOf(a.tier) - RULE_SCOPE_TIERS.indexOf(b.tier) || a.name.localeCompare(b.name)),
    rulesLearning: story ? {
      preferencesFound: Array.isArray(story.preferences) ? story.preferences.length : 0,
      newSuggestions: shown.filter((rule) => rule.status === 'suggested').length,
      reviewsRead: Object.keys(ledger.progress ?? {}).length,
      writtenAt: story.writtenAt ?? null,
    } : null,
  };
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
  const loaded = rules.filter((rule) => rule.status === 'on' && (rule.setBy === 'owner' || rule.setBy === 'approved'));
  const scopes = new Map();
  for (const rule of loaded) {
    const id = ruleScopeId(rule.scopeTier, rule.scopeName);
    if (!scopes.has(id)) scopes.set(id, { tier: rule.scopeTier, name: rule.scopeName, rules: [] });
    scopes.get(id).rules.push(rule);
  }
  const ordered = [...scopes.values()].sort((a, b) => RULE_SCOPE_TIERS.indexOf(a.tier) - RULE_SCOPE_TIERS.indexOf(b.tier) || a.name.localeCompare(b.name));
  const lines = ['# My Rules', '', 'How I want agents to work. Written by claude-mem from the rules I set or approved in My Rules.'];
  for (const scope of ordered) {
    lines.push('', `## ${scope.tier === 'project' ? `In ${scope.name}` : scope.tier === 'situation' ? scope.name : 'Everywhere'}`, '');
    scope.rules.sort((a, b) => SET_BY_ORDER[a.setBy] - SET_BY_ORDER[b.setBy] || strength(b, now) - strength(a, now));
    for (const rule of scope.rules) lines.push(rule.when ? `- When ${rule.when}: ${lowerFirst(rule.then)}` : `- ${rule.then}`);
  }
  if (importLine) lines.push('', importLine);
  return { markdown: `${lines.join('\n')}\n`, approvedCount: loaded.length };
}
