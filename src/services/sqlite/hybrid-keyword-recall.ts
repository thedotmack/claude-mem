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
