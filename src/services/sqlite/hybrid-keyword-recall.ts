// SPDX-License-Identifier: Apache-2.0

/**
 * Pure SQLite/FTS5 stopword, workspace-boilerplate, morphological stem, and
 * vendor-free engineering concept fallback helpers for natural-language queries
 * that return zero exact/substring matches.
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

export interface TopicMatcher {
  score(row: KeywordCandidateRow): number;
  matches(row: KeywordCandidateRow): boolean;
}

export function createTopicMatcher(qTopicToks: readonly string[]): TopicMatcher {
  if (qTopicToks.length === 0) {
    return { score: () => 0, matches: () => false };
  }
  const qFolded = qTopicToks.map(foldDiacritics);
  const qStems = qFolded.map(stemToken);
  const qClusters = qFolded
    .map(qt => CLUSTER_TERMS_BY_KEY.get(qt) ?? CLUSTER_TERMS_BY_KEY.get(stemToken(qt)))
    .filter((set): set is Set<string> => set !== undefined);

  const score = (row: KeywordCandidateRow): number => {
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

    if (stemOv === 0 && conceptOv === 0) return 0;
    return exactOv * 3 + stemOv * 2 + conceptOv * 1.25;
  };

  return {
    score,
    matches: (row: KeywordCandidateRow) => score(row) > 0,
  };
}
