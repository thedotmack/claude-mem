// SPDX-License-Identifier: Apache-2.0

import { epochMs } from '../../shared/epoch-ms.js';

/**
 * Pure SQLite/FTS5 stopword, workspace-boilerplate, morphological stem,
 * vendor-free engineering concept fallback, and non-destructive per-project
 * decision-chain ordering helpers.
 */

export const SEARCH_STOP_WORDS = new Set([
  'a', 'an', 'the', 'of', 'for', 'in', 'on', 'at', 'to', 'is', 'are', 'was', 'were',
  'be', 'been', 'being', 'am', 'our', 'my', 'we', 'us', 'i', 'me', 'you', 'your',
  'do', 'did', 'does', 'what', 'which', 'who', 'whom', 'whose', 'when', 'where',
  'how', 'why', 'all', 'any', 'both', 'each', 'some', 'no', 'not', 'nor',
  'and', 'or', 'but', 'if', 'then', 'so', 'as', 'it', 'its', 'than',
  'after', 'before', 'now', 'currently', 'right', 'current', 'active', 'latest', 'last',
  'previous', 'previously', 'prior', 'earlier', 'former', 'formerly', 'original', 'originally', 'first',
  'immediately', 'switching', 'reverting', 'migrating', 'moving', 'changing', 'updating', 'falling', 'back',
  'about', 'from', 'with', 'into', 'over', 'by', 'per', 'through', 'during', 'that', 'this', 'these', 'those',
  'use', 'uses', 'used', 'using', 'pick', 'picked', 'chose', 'choose', 'selected', 'select',
  'set', 'made', 'make', 'have', 'has', 'had', 'can', 'could', 'should', 'would', 'will',
  'get', 'got', 'give', 'tell', 'explain', 'find', 'show', 'list', 'please',
]);

const PROJECT_NOISE_TOKENS = new Set([
  'ws', 'project', 'workspace', 'repo', 'app', 'src', 'api', 'service', 'server', 'client',
  'http', 'https', 'git', 'github', 'gitlab', 'bitbucket', 'com', 'org', 'net', 'io', 'path',
]);

const PHRASE_ALIASES: readonly (readonly [RegExp, string])[] = [
  [/\bsoftware\s+bill\s+of\s+materials\b/i, 'sbom'],
];

// Domain-general engineering concept synonyms (intentionally free of product/vendor names
// and ambiguous everyday words so clusters stay general across arbitrary codebases).
export const CONCEPT_CLUSTERS: readonly ReadonlySet<string>[] = [
  new Set(['database', 'databases', 'datastore', 'relational', 'sql', 'transactional', 'transactions', 'db']),
  new Set(['log', 'logs', 'logging', 'aggregation']),
  new Set(['telemetry', 'observability', 'monitoring', 'metrics']),
  new Set(['error', 'errors', 'crash', 'trace', 'traces', 'tracing', 'span', 'spans']),
  new Set(['image', 'images', 'picture', 'pictures', 'thumbnail', 'thumbnails']),
  new Set(['deploy', 'deployed', 'deploys', 'deployment', 'region', 'hosting', 'cloud']),
  new Set(['retry', 'retries', 'backoff', 'timeout', 'timeouts', 'deadline']),
  new Set(['auth', 'authentication', 'authenticates', 'authenticate', 'signature', 'sign', 'signed', 'signing', 'hmac', 'mtls', 'passkey']),
  new Set(['oauth', 'oidc', 'jwt', 'sso', 'saml', 'credential', 'credentials', 'secret', 'secrets', 'vault', 'identity', 'idp']),
  new Set(['sbom', 'provenance', 'manifest', 'manifests', 'attestation']),
  new Set(['backup', 'backups', 'snapshot', 'snapshots', 'archive', 'encrypt', 'encryption', 'compression']),
  new Set(['proxy', 'ingress', 'gateway', 'throttle', 'throttles', 'throttling', 'ratelimit']),
  new Set(['serialization', 'serialize', 'encoding', 'wire']),
];

export function foldDiacritics(token: string): string {
  return token.normalize('NFD').replace(/\p{Mn}/gu, '');
}

export function stemToken(raw: string): string {
  let t = raw.toLowerCase();
  if (t.length <= 3) return t;
  if (t.length > 4 && t.endsWith('ies')) {
    t = `${t.slice(0, -3)}y`;
  } else if (t.length > 4 && /(?:sses|xes|zes|shes)$/.test(t)) {
    t = t.slice(0, -2);
  } else if (t.length > 3 && t.endsWith('s') && !t.endsWith('ss') && !t.endsWith('us') && !t.endsWith('is')) {
    t = t.slice(0, -1);
  }

  if (t.length >= 6) {
    if (t.endsWith('ational')) {
      t = t.slice(0, -5);
    } else if (t.endsWith('tional') && t.length >= 9) {
      t = t.slice(0, -5);
    } else if (t.endsWith('ation')) {
      t = t.slice(0, -5);
    } else if (t.endsWith('ssion') && t.length >= 8) {
      t = t.slice(0, -3);
    } else if (t.endsWith('tion') && t.length >= 7) {
      t = t.slice(0, -3);
    } else if (t.endsWith('ment') && t.length >= 7) {
      t = t.slice(0, -4);
    } else if (t.endsWith('ing')) {
      t = t.slice(0, -3);
      if (/(.)\1$/.test(t) && !/(?:ss|ll|ff|zz)$/.test(t)) t = t.slice(0, -1);
    } else if (t.endsWith('ed')) {
      t = t.slice(0, -2);
      if (/(.)\1$/.test(t) && !/(?:ss|ll|ff|zz)$/.test(t)) t = t.slice(0, -1);
    } else if (t.endsWith('al') && t.length >= 7) {
      t = t.slice(0, -2);
    }
  } else if (t.length === 5 && t.endsWith('ed')) {
    t = t.slice(0, -2);
  }

  if (t.length >= 5 && t.endsWith('e') && !/(?:ee|ie|oe|ue)$/.test(t)) {
    t = t.slice(0, -1);
  }
  return t;
}

const CLUSTER_TERMS_BY_KEY = new Map<string, Set<string>>();
for (const cluster of CONCEPT_CLUSTERS) {
  for (const term of cluster) {
    for (const key of [term, stemToken(term)]) {
      let group = CLUSTER_TERMS_BY_KEY.get(key);
      if (!group) {
        group = new Set<string>();
        CLUSTER_TERMS_BY_KEY.set(key, group);
      }
      for (const sibling of cluster) {
        group.add(sibling);
      }
    }
  }
}

export function tokenizeTopicTerms(text: string): string[] {
  const lowered = text.toLowerCase();
  const matches = lowered.match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];
  const terms: string[] = [];
  const seen = new Set<string>();
  for (const token of matches) {
    if (Array.from(token).length >= 2 && !SEARCH_STOP_WORDS.has(token) && !seen.has(token)) {
      seen.add(token);
      terms.push(token);
    }
  }
  for (const [pattern, alias] of PHRASE_ALIASES) {
    if (pattern.test(lowered) && !seen.has(alias)) {
      seen.add(alias);
      terms.push(alias);
    }
  }
  return terms;
}

/**
 * The query's topic terms. An identifier or hyphenated word (DB_CONN_1042, rate-limit) stays one term, which FTS5
 * matches as a phrase: its pieces alone would match unrelated notes.
 */
export function queryTopicTerms(query: string): string[] {
  const terms = new Set<string>();
  for (const raw of query.toLowerCase().match(/\S+/g) ?? []) {
    const token = raw.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}\p{M}]+$/gu, '').replace(/['’]\p{L}{1,2}$/u, '');
    const isCompound = (token.match(/[\p{L}\p{N}\p{M}]+/gu) ?? []).length > 1;
    // A one-letter word ("compiler C") is as required as any other keyword.
    const isWhole = isCompound || (Array.from(token).length === 1 && !SEARCH_STOP_WORDS.has(token));
    for (const term of isWhole ? [token] : tokenizeTopicTerms(token)) terms.add(term);
  }
  for (const [pattern, alias] of PHRASE_ALIASES) {
    if (pattern.test(query)) terms.add(alias);
  }
  return [...terms];
}

export function computeWorkspaceCommonTokens(
  projectKeys: readonly string[],
  scopedDocs: ReadonlyArray<{ title?: string | null; narrative?: string | null; text?: string | null }>,
): Set<string> {
  const wsCommon = new Set<string>();
  for (const key of projectKeys) {
    const lowered = key.toLowerCase();
    for (const tok of lowered.match(/[\p{L}\p{N}\p{M}]+/gu) ?? []) {
      if (Array.from(tok).length >= 2 && !SEARCH_STOP_WORDS.has(tok) && !PROJECT_NOISE_TOKENS.has(tok)) {
        wsCommon.add(tok);
      }
    }
  }

  // Only treat high-frequency boilerplate (>= 50% of scoped records) as wsCommon on stores with >= 12 records.
  if (scopedDocs.length >= 12) {
    const docFreq = new Map<string, number>();
    for (const doc of scopedDocs) {
      const toks = new Set(tokenizeTopicTerms(`${doc.title ?? ''} ${doc.narrative ?? ''} ${doc.text ?? ''}`));
      for (const tok of toks) {
        docFreq.set(tok, (docFreq.get(tok) ?? 0) + 1);
      }
    }
    const threshold = Math.max(3, Math.floor(scopedDocs.length / 2));
    for (const [tok, count] of docFreq.entries()) {
      if (count >= threshold) {
        wsCommon.add(tok);
      }
    }
  }

  return wsCommon;
}

/** Related engineering terms for the tokens, without the tokens themselves. */
export function conceptSiblings(topicTokens: readonly string[]): string[] {
  const siblings = new Set<string>();
  for (const token of topicTokens) {
    for (const sibling of CLUSTER_TERMS_BY_KEY.get(token) ?? CLUSTER_TERMS_BY_KEY.get(stemToken(token)) ?? []) {
      siblings.add(sibling);
    }
  }
  return [...siblings].filter(sibling => !topicTokens.includes(sibling));
}

/**
 * The prefix every word with this stem starts with, for a vocabulary range read. "retries" stems to "retry", so a
 * final y is dropped. Null for stems too short, or not Latin, for stemToken to group safely.
 */
export function stemLookupPrefix(stem: string): string | null {
  const prefix = stem.replace(/y$/, '');
  return prefix.length >= 3 && /^[a-z0-9]+$/.test(prefix) ? prefix : null;
}

export interface KeywordCandidateRow {
  id: number;
  project?: string;
  title?: string | null;
  subtitle?: string | null;
  narrative?: string | null;
  text?: string | null;
  facts?: string | null;
  concepts?: string | null;
  created_at_epoch: number;
}

const REV_PATTERNS: readonly RegExp[] = [
  /^(?<det>our|the|my)\s+(?<subj>[a-z0-9][a-z0-9 _.-]{1,60}?)\s+is\s+(?:(?<hasNow>now)\s+)?(?<val>.+?)\.?$/i,
  /^for\s+(?<subj>[a-z0-9][a-z0-9 _.-]{1,60}?),\s+we\s+(?:chose|switched to|migrated to|picked|selected|use|moved to|went with|standardized on)\s+(?<val>.+?)\.?$/i,
  /^(?<subj>[a-z0-9][a-z0-9 _.-]{1,60}?)\s+(?:now uses|was changed to|has changed to|switched to|has switched to|migrated to|has migrated to|is now set to|was set to|moved to)\s+(?<val>.+?)\.?$/i,
];

const DESCRIPTIVE_VALUE_PREFIX_RE =
  /^(?:a|an|not|no|never|still|already|currently|very|too|quite|just|only|able|unable|ready|available|unavailable|enabled|disabled|configured|installed|mounted|bound|connected|located|hosted|served|written|implemented|used|needed|required|expected|supposed|broken|down|up|slow|fast|warm|cold|empty|full|open|closed|healthy|unhealthy|deprecated|active|inactive)\b/i;

const DESCRIPTIVE_PROSE_LINK_RE =
  /\b(?:on|in|at|to|from|for|with|by|into|under|over|through|because|when|while|where|that|which|and|or|but|if|as|of|than)\b/i;

const PRIOR_QUERY_RE =
  /\b(previous|previously|prior|prior to|before|earlier|former|formerly|replaced|original|originally|first|initial|initially|history|timeline|sequence|reverting)\b/i;

const FIRST_DECISION_QUERY_RE =
  /\b(original|originally|first|initial|initially)\b/i;

const HISTORY_DECISION_QUERY_RE =
  /\b(history|timeline|sequence)\b/i;

const BEFORE_ANCHOR_RE =
  /\b(?:before|prior to|reverting to)\s+(?:(?:switching|reverting|migrating|moving|changing|updating|falling back)\s+to\s+)?([a-z0-9._+#-]+(?:\s+[a-z0-9._+#-]+){0,2})/i;

const GENERIC_ANCHORS = new Set([
  'that', 'this', 'the', 'latest', 'last', 'recent', 'current',
  'switching', 'migrating', 'moving', 'changing', 'updating', 'reverting', 'falling',
]);

const CHAIN_QUERY_MODIFIERS = new Set([
  'history', 'timeline', 'sequence', 'initial', 'initially', 'replaced', 'decision', 'decisions',
]);

function isValidDecisionValue(val: string, det?: string, hasNow?: string): boolean {
  const trimmed = val.trim();
  if (!trimmed) return false;
  const words = trimmed.split(/\s+/);
  if (words.length > 3) return false;
  if (/^[a-z]{3,}ing\b/.test(trimmed)) return false;
  if (DESCRIPTIVE_VALUE_PREFIX_RE.test(trimmed)) return false;
  if (DESCRIPTIVE_PROSE_LINK_RE.test(trimmed)) return false;
  if (det?.toLowerCase() === 'the' && !hasNow && words.length > 1) return false;
  return true;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function anchorMatchesText(anchor: string, text: string): boolean {
  const pat = new RegExp(
    `(?<![a-z0-9_-])(?<!\\d\\.)${escapeRegExp(anchor)}(?![a-z0-9_-]|\\+\\+|#)(?!\\.[a-z0-9])`,
    'i',
  );
  return pat.test(text);
}

export function observationPrimaryText(row: {
  narrative?: string | null;
  text?: string | null;
  title?: string | null;
}): string {
  const narrative = typeof row.narrative === 'string' ? row.narrative.trim() : '';
  if (narrative) return narrative;
  const text = typeof row.text === 'string' ? row.text.trim() : '';
  if (text) return text;
  return typeof row.title === 'string' ? row.title.trim() : '';
}

export function extractDecisionParts(text: string): { subject: string; value: string } | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  for (const pat of REV_PATTERNS) {
    const match = pat.exec(trimmed);
    if (match?.groups?.subj) {
      const value = (match.groups.val ?? '').trim();
      if (match.groups.det && !isValidDecisionValue(value, match.groups.det, match.groups.hasNow)) {
        continue;
      }
      const subject = match.groups.subj
        .trim()
        .toLowerCase()
        .replace(/^(?:the|our|my)\s+/, '')
        .replace(/\s+/g, ' ');
      if (subject) return { subject, value };
    }
  }
  return null;
}

export function extractDecisionSubject(text: string): string | null {
  return extractDecisionParts(text)?.subject ?? null;
}

export function isPriorDecisionQuery(query: string): boolean {
  return PRIOR_QUERY_RE.test(query);
}

function compareRowEpochAsc(
  a: { created_at_epoch: number; id: number },
  b: { created_at_epoch: number; id: number },
): number {
  const diff = epochMs(a.created_at_epoch) - epochMs(b.created_at_epoch);
  if (diff !== 0) return diff;
  return a.id - b.id;
}

function orderChainNonDestructively<T extends { text: string; value: string }>(
  chronological: readonly T[],
  query: string,
): T[] {
  if (chronological.length <= 1) return [...chronological];

  if (!isPriorDecisionQuery(query)) {
    return [...chronological].reverse();
  }

  const match = BEFORE_ANCHOR_RE.exec(query.toLowerCase());
  if (match?.[1]) {
    const rawWords = match[1]
      .split(/\s+/)
      .map(w => w.replace(/[?.!,]+$/, ''))
      .filter(Boolean);
    if (rawWords.length > 0 && !GENERIC_ANCHORS.has(rawWords[0]!)) {
      const candidates: string[] = [];
      for (let len = rawWords.length; len >= 1; len--) {
        candidates.push(rawWords.slice(0, len).join(' '));
      }
      const valueTexts = chronological.map(entry => entry.value || entry.text);
      for (const anchor of candidates) {
        for (let idx = chronological.length - 1; idx >= 1; idx--) {
          if (anchorMatchesText(anchor, valueTexts[idx]!)) {
            let priorIdx = idx - 1;
            while (priorIdx > 0 && valueTexts[priorIdx] === valueTexts[idx]) {
              priorIdx--;
            }
            if (valueTexts[priorIdx] !== valueTexts[idx]) {
              const priority = [chronological[priorIdx]!, chronological[idx]!];
              const prioritySet = new Set(priority);
              const rest = chronological.filter(item => !prioritySet.has(item)).reverse();
              return [...priority, ...rest];
            }
          }
        }
        if (anchorMatchesText(anchor, valueTexts[0]!)) {
          return [...chronological];
        }
      }
    }
  }

  if (HISTORY_DECISION_QUERY_RE.test(query) || FIRST_DECISION_QUERY_RE.test(query)) {
    return [...chronological];
  }

  const last = chronological[chronological.length - 1]!;
  let prevIdx = chronological.length - 2;
  while (prevIdx > 0 && chronological[prevIdx]!.value === last.value) {
    prevIdx--;
  }
  const prev = chronological[prevIdx]!;
  const priority = prev === last ? [last] : [prev, last];
  const prioritySet = new Set(priority);
  const rest = chronological.filter(item => !prioritySet.has(item)).reverse();
  return [...priority, ...rest];
}

function isExactSubjectChainQuery(
  query: string,
  subject: string,
): boolean {
  const subjectTerms = new Set(tokenizeTopicTerms(subject));
  if (subjectTerms.size === 0) return false;
  const subjectStems = new Set([...subjectTerms].map(stemToken));
  // Topic terms drop single letters, but one in the subject's own name ("C compiler") is not a value.
  for (const tok of subject.toLowerCase().match(/[\p{L}\p{N}\p{M}]+/gu) ?? []) subjectTerms.add(tok);
  const anchorTerms = new Set<string>();
  if (isPriorDecisionQuery(query)) {
    const match = BEFORE_ANCHOR_RE.exec(query.toLowerCase());
    if (match?.[1]) {
      for (const w of match[1].match(/[\p{L}\p{N}\p{M}]+/gu) ?? []) anchorTerms.add(w);
    }
  }

  // Reject any literal/value lookup (e.g. "cache Redis-7.2") so exact matches stay untouched.
  // Never exempt project-slug tokens so a project like "redis-service" cannot mask a literal value.
  // Contraction endings ("what's") are dropped first; any other single letter is a value ("language C").
  const rawTokens = query.toLowerCase().replace(/(?<=\p{L})['’]\p{L}{1,2}(?!\p{L})/gu, '').match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];
  for (const tok of rawTokens) {
    if (SEARCH_STOP_WORDS.has(tok) || CHAIN_QUERY_MODIFIERS.has(tok)) continue;
    if (subjectTerms.has(tok) || subjectStems.has(stemToken(tok))) continue;
    if (anchorTerms.has(tok)) continue;
    return false;
  }
  return true;
}

function observationSearchableText(row: KeywordCandidateRow): string {
  const parts: string[] = [];
  for (const field of [row.title, row.subtitle, row.narrative, row.text]) {
    if (typeof field === 'string' && field.length > 0) parts.push(field);
  }
  for (const field of [row.facts, row.concepts]) {
    if (typeof field !== 'string' || field.length === 0) continue;
    try {
      const parsed = JSON.parse(field);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (typeof item === 'string' && item.length > 0) parts.push(item);
        }
        continue;
      }
    } catch {
      // Fall back to raw text when field is not a JSON array.
    }
    parts.push(field);
  }
  return parts.join(' ');
}

function noteMentionsSubject(
  row: KeywordCandidateRow,
  subject: string,
  wsCommon: ReadonlySet<string>,
): boolean {
  const allSubjTokens = tokenizeTopicTerms(subject);
  if (allSubjTokens.length === 0) return false;
  const filtered = allSubjTokens.filter(t => !wsCommon.has(t));
  const requiredTokens = filtered.length > 0 ? filtered : allSubjTokens;

  const haystack = observationSearchableText(row);
  const noteTokens = tokenizeTopicTerms(haystack);
  if (noteTokens.length === 0) return false;
  const noteFolded = new Set(noteTokens.map(foldDiacritics));
  const noteStems = new Set(noteTokens.map(t => stemToken(foldDiacritics(t))));

  return requiredTokens.every(st => {
    const folded = foldDiacritics(st);
    return noteFolded.has(folded) || noteStems.has(stemToken(folded));
  });
}

export function countMatchedTopicTerms(
  row: KeywordCandidateRow,
  topicTokens: readonly string[],
): number {
  if (topicTokens.length === 0) return 0;
  const haystack = observationSearchableText(row);
  const noteTokens = tokenizeTopicTerms(haystack);
  if (noteTokens.length === 0) return 0;
  const noteFolded = new Set(noteTokens.map(foldDiacritics));
  const noteStems = new Set(noteTokens.map(t => stemToken(foldDiacritics(t))));

  let matched = 0;
  for (const qt of topicTokens) {
    const words = tokenizeTopicTerms(qt);
    const checkWords = words.length > 0 ? words : [qt.toLowerCase()];
    const hit = checkWords.every(w => {
      const folded = foldDiacritics(w);
      const stem = stemToken(folded);
      if (noteFolded.has(folded) || noteStems.has(stem)) return true;
      const siblings = CLUSTER_TERMS_BY_KEY.get(folded) ?? CLUSTER_TERMS_BY_KEY.get(stem);
      if (!siblings) return false;
      for (const s of siblings) {
        if (noteFolded.has(s) || noteStems.has(stemToken(s))) return true;
      }
      return false;
    });
    if (hit) matched++;
  }
  return matched;
}

export function subjectMatchesQueryTopic(
  subject: string,
  qTopicToks: readonly string[],
  wsCommon: ReadonlySet<string>,
): boolean {
  const allSubjTokens = tokenizeTopicTerms(subject);
  if (allSubjTokens.length === 0) return false;
  const filtered = allSubjTokens.filter(t => !wsCommon.has(t));
  const subjTokens = filtered.length > 0 ? filtered : allSubjTokens;
  const qSet = new Set(qTopicToks);
  const qStems = new Set(qTopicToks.map(stemToken));
  for (const st of subjTokens) {
    const sStem = stemToken(st);
    if (qSet.has(st) || qStems.has(sStem)) return true;
    const siblings = CLUSTER_TERMS_BY_KEY.get(st) ?? CLUSTER_TERMS_BY_KEY.get(sStem);
    if (siblings && qTopicToks.some(qt => siblings.has(qt) || siblings.has(stemToken(qt)))) {
      return true;
    }
  }
  return false;
}

export interface ScoredCandidateEntry<T extends KeywordCandidateRow> {
  row: T;
  score: number;
}

/**
 * Reorder matching decision-chain revisions in-place across their occupied slots
 * without ever dropping a matching note, merging across projects, altering exact
 * literal lookups, or promoting older regex revisions above newer non-regex matches
 * in the same project.
 */
export function reorderDecisionChains<T extends KeywordCandidateRow>(
  entries: readonly ScoredCandidateEntry<T>[],
  query: string,
  options: {
    isExactMatch: boolean;
    qTopicToks?: readonly string[];
    wsCommon?: ReadonlySet<string>;
    /** Report each independent order, even when the keyword hits already have that order. */
    orderedChains?: number[][];
  },
): ScoredCandidateEntry<T>[] {
  if (entries.length <= 1) return [...entries];

  interface AnnotatedEntry {
    index: number;
    entry: ScoredCandidateEntry<T>;
    project: string;
    text: string;
    parts: { subject: string; value: string } | null;
  }

  const annotated: AnnotatedEntry[] = entries.map((entry, index) => {
    const text = observationPrimaryText(entry.row);
    const parts = extractDecisionParts(text);
    const project = typeof entry.row.project === 'string' ? entry.row.project : '';
    return { index, entry, project, text, parts };
  });

  // Group strictly per logical row.project + normalized decision subject.
  const groups = new Map<string, AnnotatedEntry[]>();
  for (const item of annotated) {
    if (!item.parts) continue;
    const key = `${item.project}\0${item.parts.subject}`;
    let bucket = groups.get(key);
    if (!bucket) {
      bucket = [];
      groups.set(key, bucket);
    }
    bucket.push(item);
  }

  if (groups.size === 0) return [...entries];

  const nonRegexByProject = new Map<string, AnnotatedEntry[]>();
  for (const item of annotated) {
    if (item.parts !== null) continue;
    let bucket = nonRegexByProject.get(item.project);
    if (!bucket) {
      bucket = [];
      nonRegexByProject.set(item.project, bucket);
    }
    bucket.push(item);
  }

  const priorQuery = isPriorDecisionQuery(query);
  const wsCommon = options.wsCommon ?? new Set<string>();
  const qTopicToks = options.qTopicToks ?? [];
  const result: ScoredCandidateEntry<T>[] = [...entries];
  const plans: Array<{ newerNonRegex: AnnotatedEntry[]; orderedChain: AnnotatedEntry[] }> = [];

  for (const group of groups.values()) {
    const sample = group[0]!;
    const project = sample.project;
    const subject = sample.parts!.subject;

    if (options.isExactMatch) {
      if (!isExactSubjectChainQuery(query, subject)) {
        continue;
      }
    } else if (qTopicToks.length > 0 && !subjectMatchesQueryTopic(subject, qTopicToks, wsCommon)) {
      continue;
    }

    const chronological = [...group].sort((a, b) => compareRowEpochAsc(a.entry.row, b.entry.row));
    const newestChain = chronological[chronological.length - 1]!;
    const headScore = newestChain.entry.score;

    // For current-state queries, never promote an older regex-extracted revision above
    // a newer matching non-regex observation on the same subject in the same project,
    // unless that non-regex note has a strictly lower relevance score than the promoted chain head.
    const newerNonRegex = !priorQuery
      ? (nonRegexByProject.get(project) ?? [])
        .filter(item =>
          item.entry.score >= headScore
          && compareRowEpochAsc(item.entry.row, newestChain.entry.row) > 0
          && noteMentionsSubject(item.entry.row, subject, wsCommon),
        )
        .sort((a, b) => compareRowEpochAsc(b.entry.row, a.entry.row))
      : [];

    // Skip single-row regex items unless a newer same-project non-regex match needs protection.
    if (chronological.length < 2 && newerNonRegex.length === 0) {
      continue;
    }

    const orderedChain = orderChainNonDestructively(
      chronological.map(item => ({
        ...item,
        value: item.parts!.value,
      })),
      query,
    );

    plans.push({ newerNonRegex, orderedChain });
  }

  // A newer note can protect more than one subject. Moving it for one chain could drop it below another's
  // older revisions, so chains that share one keep search order.
  const protects = new Map<number, number>();
  for (const { newerNonRegex } of plans) {
    for (const { index } of newerNonRegex) protects.set(index, (protects.get(index) ?? 0) + 1);
  }

  for (const { newerNonRegex, orderedChain } of plans) {
    if (newerNonRegex.some(({ index }) => protects.get(index)! > 1)) continue;
    const replacement = [...newerNonRegex, ...orderedChain];
    options.orderedChains?.push(replacement.map(item => item.entry.row.id));
    const slots = replacement.map(item => item.index).sort((a, b) => a - b);
    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i]!;
      result[slot] = replacement[i]!.entry;
    }
  }

  return result;
}
