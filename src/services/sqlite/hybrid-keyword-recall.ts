// SPDX-License-Identifier: Apache-2.0

/**
 * Pure SQLite/FTS5 hybrid keyword recall helpers:
 * - Stopword and workspace-boilerplate token filtering (wsCommon)
 * - Lightweight morphological stemming and technical concept-cluster matching
 * - Topic-overlap abstention floor (rejecting unmatching chatter/noise)
 * - Decision/revision subject-chain extraction and prior-decision pair selection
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

function foldDiacritics(token: string): string {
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

export function expandFtsTerms(
  topicTokens: readonly string[],
  options: { allowClusterExpansion: boolean; maxTerms?: number },
): string[] {
  const maxTerms = options.maxTerms ?? 48;
  const clauses: string[] = [];
  const seen = new Set<string>();
  const addClause = (clause: string) => {
    if (clauses.length >= maxTerms || seen.has(clause)) return;
    seen.add(clause);
    clauses.push(clause);
  };

  for (const tok of topicTokens) {
    const safe = tok.replace(/"/g, '""');
    addClause(`"${safe}"`);
    const stem = stemToken(tok);
    if (stem.length >= 4 && /^[a-z0-9]+$/i.test(stem)) {
      addClause(`"${stem}"*`);
    } else if (stem.length >= 3 && stem !== tok) {
      addClause(`"${stem.replace(/"/g, '""')}"`);
    }
  }

  if (options.allowClusterExpansion) {
    for (const tok of topicTokens) {
      const stem = stemToken(tok);
      const siblings = CLUSTER_TERMS_BY_KEY.get(tok) ?? CLUSTER_TERMS_BY_KEY.get(stem);
      if (!siblings) continue;
      for (const sibling of siblings) {
        addClause(`"${sibling.replace(/"/g, '""')}"`);
        if (clauses.length >= maxTerms) break;
      }
      if (clauses.length >= maxTerms) break;
    }
  }

  return clauses;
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

const PRIOR_QUERY_RE =
  /\b(previous|previously|prior|prior to|before|earlier|former|formerly|replaced|original|originally|first|initial|initially|history|timeline|sequence|reverting)\b/i;

const FIRST_DECISION_QUERY_RE =
  /\b(original|originally|first|initial|initially)\b/i;

const HISTORY_DECISION_QUERY_RE =
  /\b(history|timeline|sequence)\b/i;

const BEFORE_ANCHOR_RE =
  /\b(?:before|prior to|reverting to)\s+(?:(?:switching|reverting|migrating|moving|changing|updating|falling back)\s+to\s+)?([a-z0-9._-]+(?:\s+[a-z0-9._-]+){0,2})/i;

const GENERIC_ANCHORS = new Set([
  'that', 'this', 'the', 'latest', 'last', 'recent', 'current',
  'switching', 'migrating', 'moving', 'changing', 'updating', 'reverting', 'falling',
]);

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function anchorMatchesText(anchor: string, text: string): boolean {
  const pat = new RegExp(
    `(?<![a-z0-9_-])(?<!\\d\\.)${escapeRegExp(anchor)}(?![a-z0-9_-])(?!\\.[a-z0-9])`,
    'i',
  );
  return pat.test(text);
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

export function selectDecisionChainRows<T extends { text: string }>(
  chain: readonly T[],
  query: string,
): T[] {
  if (chain.length === 0) return [];
  if (!isPriorDecisionQuery(query)) {
    return chain.slice(-1);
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
      const valueTexts = chain.map(entry => extractDecisionParts(entry.text)?.value || entry.text);
      for (const anchor of candidates) {
        for (let idx = chain.length - 1; idx >= 1; idx--) {
          if (anchorMatchesText(anchor, valueTexts[idx]!)) {
            return [chain[idx - 1]!, chain[idx]!];
          }
        }
        // If the anchor explicitly matches the very first revision value, there is no prior value.
        if (anchorMatchesText(anchor, valueTexts[0]!)) {
          return [];
        }
      }
    }
  }
  if (HISTORY_DECISION_QUERY_RE.test(query)) {
    return [...chain];
  }
  if (FIRST_DECISION_QUERY_RE.test(query)) {
    return chain.slice(0, 1);
  }
  return chain.slice(-2);
}

export interface KeywordCandidateRow {
  id: number;
  title?: string | null;
  subtitle?: string | null;
  narrative?: string | null;
  text?: string | null;
  facts?: string | null;
  concepts?: string | null;
  created_at_epoch: number;
  fts_rank?: number;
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

export function subjectMatchesQueryTopic(
  subject: string,
  qTopicToks: readonly string[],
  wsCommon: ReadonlySet<string>,
): boolean {
  const subjTokens = tokenizeTopicTerms(subject).filter(t => !wsCommon.has(t));
  if (subjTokens.length === 0) return false;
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

export function scoreAndFilterCandidates<T extends KeywordCandidateRow>(
  rows: readonly T[],
  qTopicToks: readonly string[],
  options: { rankByRelevance: boolean },
): T[] {
  if (rows.length === 0 || qTopicToks.length === 0) return [];
  const qFolded = qTopicToks.map(foldDiacritics);
  const qStems = qFolded.map(stemToken);
  const qClusters = qFolded
    .map(qt => CLUSTER_TERMS_BY_KEY.get(qt) ?? CLUSTER_TERMS_BY_KEY.get(stemToken(qt)))
    .filter((set): set is Set<string> => set !== undefined);

  const scored: Array<{ row: T; score: number; ftsIdx: number }> = [];
  for (let idx = 0; idx < rows.length; idx++) {
    const row = rows[idx]!;
    const haystack = [row.title, row.subtitle, row.narrative, row.text, row.facts, row.concepts]
      .filter((v): v is string => typeof v === 'string' && v.length > 0)
      .join(' ');
    const rTokens = tokenizeTopicTerms(haystack);
    const rFolded = rTokens.map(foldDiacritics);
    const rSet = new Set([...rTokens, ...rFolded]);
    const rStems = new Set(rFolded.map(stemToken));

    let exactOv = 0;
    let stemOv = 0;
    for (let i = 0; i < qTopicToks.length; i++) {
      const qt = qTopicToks[i]!;
      const qf = qFolded[i]!;
      const qs = qStems[i]!;
      if (rSet.has(qt) || rSet.has(qf)) {
        exactOv++;
        stemOv++;
      } else if (rStems.has(qs)) {
        stemOv++;
      }
    }

    let conceptOv = 0;
    for (const cluster of qClusters) {
      if (rFolded.some(rt => cluster.has(rt) || cluster.has(stemToken(rt)))) {
        conceptOv++;
      }
    }

    if (stemOv === 0 && conceptOv === 0) {
      continue;
    }

    const absRank = typeof row.fts_rank === 'number' ? Math.abs(row.fts_rank) : 0;
    const bm25Norm = absRank / (1 + absRank);
    const exactCov = exactOv / qTopicToks.length;
    const stemCov = stemOv / qTopicToks.length;
    const conceptCov = conceptOv / qTopicToks.length;
    const score = 0.30 * bm25Norm + 0.10 * exactCov + 0.45 * stemCov + 0.15 * conceptCov;
    scored.push({ row, score: Number(score.toFixed(6)), ftsIdx: idx });
  }

  if (!options.rankByRelevance) {
    return scored.map(item => item.row);
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.ftsIdx - b.ftsIdx;
  });
  return scored.map(item => item.row);
}
