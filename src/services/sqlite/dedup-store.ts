/**
 * Per-project IDF model maintenance for near-duplicate dedup (#3038).
 *
 * `token_df` is the document-frequency table (one row per project+token), and
 * `dedup_meta.doc_count` is the per-project document count. Together they define
 * IDF. Maintained FORWARD on each real observation insert (NOT on a Tier-0 merge,
 * which adds no new document) and (re)built by the opt-in dedup-scan command.
 *
 * Kept as plain functions over a Database so they're unit-testable and keep the
 * already-large SessionStore lean.
 */
import { createHash } from 'crypto';
import type { Database } from 'bun:sqlite';
import { exactTitleMatch, normalizeTitle, tokenizeWs } from '../dedup/normalize.js';
import { streamRows } from './stream-rows.js';
import { asMs, MILLIS_EPOCH_FLOOR } from '../telemetry/common.js';
import { epochMs } from '../../shared/epoch-ms.js';
import { buildIdfFn, idf } from '../dedup/idf.js';
import type { ClassifyThresholds, PairClassification } from '../dedup/nearDuplicate.js';
import { logger } from '../../utils/logger.js';
import { normalizePlatformSource } from '../../shared/platform-source.js';
import { isSubagentEvent } from '../../shared/subagent-predicate.js';

/** Values allowed by the `observation_dedup_candidates.status` CHECK constraint (v56). */
export const DEDUP_CANDIDATE_STATUSES = ['pending', 'merged', 'distinct', 'dismissed'] as const;
export type DedupCandidateStatus = typeof DEDUP_CANDIDATE_STATUSES[number];

/** Verdicts a reviewer can record without rewriting observation rows. */
export const DEDUP_CANDIDATE_VERDICTS = ['distinct', 'dismissed'] as const;
export type DedupCandidateVerdict = typeof DEDUP_CANDIDATE_VERDICTS[number];

/** Runtime dedup knobs resolved from settings. */
export interface DedupRuntimeConfig {
  cosineThreshold: number;
  idfVetoDf: number;
  minSharedTokens: number;
  maxScan: number;
  maxBackfillRows: number;
}

/**
 * Project-, platform- and agent-scoped exact-normalized-title key for O(1) Tier-0
 * lookup (#3038). Platform is part of the key because context is platform-scoped:
 * a Codex observation merged into a Claude row would disappear from Codex
 * context. The agent scope (subagent or main agent, by the shared #3310
 * predicate) is part of it for the same reason: SessionStart leaves subagent rows
 * out, so a main-agent observation merged into a subagent row would vanish.
 * SQLite cannot express `\p{L}`-aware normalization itself (ASCII-only lower(),
 * no regexp_replace, no bun:sqlite custom functions), so we precompute the key
 * in app code and store it in an indexed column — the same pattern as content_hash.
 *
 * Returns null when the title normalizes to empty (null/punctuation/emoji-only):
 * those must NOT collapse into each other (data-loss guard), and a NULL key never
 * matches via `title_norm_key IN (…)`.
 */
export function computeTitleNormKey(
  project: string,
  platformSource: string | null | undefined,
  title: string | null | undefined,
  fromSubagent: boolean = false,
  fold?: (text: string) => string,
): string | null {
  const norm = normalizeTitle(title, fold);
  if (norm === '') return null;
  const platform = normalizePlatformSource(platformSource);
  const agentScope = fromSubagent ? 'subagent' : 'main';
  return createHash('sha256').update(`${project}\x00${platform}\x00${agentScope}\x00${norm}`).digest('hex').slice(0, 32);
}

/**
 * The key rows got before titles were compared through foldCase, which also folds
 * İ and final ς. Lookups try it too, so those rows keep matching their own title
 * without a schema version or a startup rewrite; the dedup scan stores the new key.
 */
export function computePreFoldCaseTitleNormKey(
  project: string,
  platformSource: string | null | undefined,
  title: string | null | undefined,
  fromSubagent: boolean = false,
): string | null {
  return computeTitleNormKey(project, platformSource, title, fromSubagent, text => text.normalize('NFC').toLowerCase());
}

/** Indexed Tier-0 lookup, with a raw-title check before accepting a lossy normalized key. */
export function findTier0Canonical(
  db: Database,
  project: string,
  normKey: string | null,
  title: string | null | undefined,
  preFoldCaseNormKey: string | null = normKey,
): { id: number; occurrence_count: number; created_at_epoch: number } | null {
  if (normKey === null) return null;
  const statement = db.prepare(
    'SELECT id, title, occurrence_count, created_at_epoch FROM observations ' +
    'WHERE project = ? AND title_norm_key IN (?, ?) ' +
    // A legacy seconds row is about a thousand times smaller than any millisecond row, so a raw
    // ASC would file a 2025 row as older than a 2023 one and hand every later duplicate to it.
    // The index narrows to this project and title key first, so ordering the instant costs nothing.
    `ORDER BY ${asMs('created_at_epoch')} ASC, id ASC`
  );
  try {
    for (const value of streamRows(statement, project, normKey, preFoldCaseNormKey)) {
      const row = value as { id: number; title: string | null; occurrence_count: number; created_at_epoch: number };
      if (exactTitleMatch(title, row.title)) {
        return { id: row.id, occurrence_count: row.occurrence_count, created_at_epoch: row.created_at_epoch };
      }
    }
    return null;
  } finally { statement.finalize(); }
}

/** Record one new document: +1 df for each UNIQUE title token, +1 project doc_count. */
export function bumpTokenDf(db: Database, project: string, title: string | null | undefined): void {
  const tokens = [...new Set(tokenizeWs(title))];
  const dfStmt = db.prepare(
    'INSERT INTO token_df (project, token, df) VALUES (?, ?, 1) ' +
    'ON CONFLICT(project, token) DO UPDATE SET df = df + 1'
  );
  for (const t of tokens) dfStmt.run(project, t);
  db.prepare(
    'INSERT INTO dedup_meta (project, doc_count) VALUES (?, 1) ' +
    'ON CONFLICT(project) DO UPDATE SET doc_count = doc_count + 1'
  ).run(project);
}

/**
 * The IDF cutoff above which a symmetric-difference token vetoes a near-dup
 * (see {@link vetoFires}). The documented contract of `idfVetoDf` is that a
 * token appearing in **<=** `idfVetoDf` records is discriminating. `vetoFires`
 * uses a strict `idf(t) > theta`, and `idf` is monotonically decreasing in df,
 * so the cutoff must be the idf of `idfVetoDf + 1` for df == idfVetoDf to still
 * fire (df <= idfVetoDf  <=>  df < idfVetoDf + 1  <=>  idf(df) > idf(idfVetoDf + 1)).
 */
function vetoThetaFor(idfVetoDf: number, docCount: number): number {
  return idf(idfVetoDf + 1, docCount);
}

interface PreparedTitle {
  readonly raw: string;
  readonly norm: string;
  readonly tokens: string[];
  readonly weights: Float64Array;
  readonly tokenMap: Map<string, number>;
  readonly normSq: number;
  readonly vetoTokens: string[];
}

function prepareTitle(
  raw: string,
  idfFn: (t: string) => number,
  vetoThetaIdf: number,
  uniqueTokens: Iterable<string>,
): PreparedTitle {
  const norm = normalizeTitle(raw);
  const tokenMap = new Map<string, number>();
  const tokens: string[] = [];
  for (const token of uniqueTokens) {
    if (tokenMap.has(token)) continue;
    const weight = idfFn(token);
    tokenMap.set(token, weight);
    tokens.push(token);
  }
  const weights = new Float64Array(tokens.length);
  let normSq = 0;
  const vetoTokens: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const weight = tokenMap.get(token)!;
    weights[i] = weight;
    normSq += weight * weight;
    if (weight > vetoThetaIdf) vetoTokens.push(token);
  }
  return { raw, norm, tokens, weights, tokenMap, normSq, vetoTokens };
}

function classifyPreparedPair(
  a: PreparedTitle,
  b: PreparedTitle,
  thresholds: ClassifyThresholds,
): PairClassification {
  if (a.norm !== '' && a.norm === b.norm && exactTitleMatch(a.raw, b.raw)) {
    return { tier: 'exact', method: 'exact', score: 1 };
  }
  const minShared = thresholds.minSharedTokens ?? 2;
  const aTokens = a.tokens;
  const bMap = b.tokenMap;
  if (aTokens.length < minShared || bMap.size < minShared) {
    return { tier: 'none', method: 'none', score: 0 };
  }
  // A discriminating symmetric-difference token always forces 'none' regardless of cosine.
  const aVeto = a.vetoTokens;
  for (let i = 0; i < aVeto.length; i++) {
    if (!bMap.has(aVeto[i])) return { tier: 'none', method: 'none', score: 0 };
  }
  const aMap = a.tokenMap;
  const bVeto = b.vetoTokens;
  for (let i = 0; i < bVeto.length; i++) {
    if (!aMap.has(bVeto[i])) return { tier: 'none', method: 'none', score: 0 };
  }
  const aWeights = a.weights;
  let shared = 0;
  let dot = 0;
  for (let i = 0; i < aTokens.length; i++) {
    const wb = bMap.get(aTokens[i]);
    if (wb !== undefined) {
      shared++;
      dot += aWeights[i] * wb;
    }
  }
  if (shared < minShared) {
    return { tier: 'none', method: 'none', score: 0 };
  }
  const score = (a.normSq === 0 || b.normSq === 0) ? 0 : dot / Math.sqrt(a.normSq * b.normSq);
  if (score >= thresholds.cosineThreshold) {
    return { tier: 'candidate', method: 'idf_cosine', score };
  }
  return { tier: 'none', method: 'none', score: 0 };
}

/** Project document count (0 if the project has no dedup_meta row yet). */
export function getProjectDocCount(db: Database, project: string): number {
  const row = db.prepare('SELECT doc_count FROM dedup_meta WHERE project = ?').get(project) as { doc_count: number } | undefined;
  return row?.doc_count ?? 0;
}

/**
 * Build a project-scoped `token -> idf` function plus the corpus size, from token_df.
 * Loads the requested token frequencies in one query, or the whole project
 * model for a full sweep. Live scans only need tokens in their bounded set
 * of titles, not every token ever written by the project.
 */
export function buildProjectIdf(db: Database, project: string, tokens?: Iterable<string>): { idfFn: (t: string) => number; docCount: number } {
  const docCount = getProjectDocCount(db, project);
  // One JSON binding avoids SQLite's host-parameter limit for long titles or
  // large MAX_SCAN settings; (project, token) remains an indexed lookup.
  const dfRows = (tokens === undefined
    ? db.prepare('SELECT token, df FROM token_df WHERE project = ?').all(project)
    : db.prepare('SELECT token, df FROM token_df WHERE project = ? AND token IN (SELECT value FROM json_each(?))')
      .all(project, JSON.stringify([...new Set(tokens)]))) as { token: string; df: number }[];
  const dfMap = new Map<string, number>(dfRows.map(r => [r.token, r.df]));
  return { idfFn: buildIdfFn((token: string) => dfMap.get(token) ?? 0, docCount), docCount };
}

/** Shared prepared-statement factory for persisting a review-only candidate (DRY). */
function candidateInsert(db: Database) {
  return db.prepare(
    'INSERT OR IGNORE INTO observation_dedup_candidates ' +
    '(observation_id, duplicate_of_id, project, method, score, status, created_at, created_at_epoch) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  );
}

/** Cold-start gate: fuzzy Tier-1 is only trustworthy once the corpus is large enough. */
export function isFuzzyReady(db: Database, project: string, minDocs: number): boolean {
  return getProjectDocCount(db, project) >= minDocs;
}

/**
 * Idempotent backfill = the canonical "rebuild" for a project's IDF model (#3038,
 * research Q-A/Q-C). Recomputes title_norm_key for every row (SQLite can't), then
 * DELETE+INSERT rebuilds token_df and resets dedup_meta — all in one transaction,
 * safe to re-run. This is how an EXISTING DB starts participating in dedup, and how
 * post-deletion DF drift is reclaimed. Returns the project doc count.
 */
export function backfillProjectDedup(db: Database, project: string, maxRows: number = Number.POSITIVE_INFINITY): number {
  // Reserve the writer before reading the snapshot. A live observer can update
  // both observations and token_df; a snapshot taken outside this transaction
  // would overwrite that writer's increments with an older model.
  return db.transaction(() => {
    const total = (db.prepare('SELECT COUNT(*) c FROM observations WHERE project = ?').get(project) as { c: number }).c;
    if (total > maxRows) {
      logger.warn('DEDUP', `Skipping dedup backfill for project ${project}: ${total} rows exceeds cap ${maxRows} (CLAUDE_MEM_DEDUP_MAX_BACKFILL_ROWS)`);
      return 0;
    }
    // NOTE: dedup_meta.deleted_since_rebuild / last_rebuild_doc_count are reset here and are
    // RESERVED for a future delete-hook-driven auto-rebuild; today the scan always does a full
    // rebuild, so nothing increments deleted_since_rebuild (no runtime observation-delete path).
    const rows = db.prepare(
      'SELECT o.id, o.title, o.agent_id, o.agent_type, s.platform_source FROM observations o ' +
      'LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id WHERE o.project = ?'
    ).all(project) as {
      id: number;
      title: string | null;
      agent_id: string | null;
      agent_type: string | null;
      platform_source: string | null;
    }[];
    const updKey = db.prepare('UPDATE observations SET title_norm_key = ? WHERE id = ?');
    const insDf = db.prepare('INSERT INTO token_df (project, token, df) VALUES (?, ?, ?)');
    const dfMap = new Map<string, number>();
    for (const r of rows) {
      updKey.run(computeTitleNormKey(project, r.platform_source, r.title, isSubagentEvent(r.agent_id, r.agent_type)), r.id);
      for (const t of new Set(tokenizeWs(r.title))) dfMap.set(t, (dfMap.get(t) ?? 0) + 1);
    }
    db.prepare('DELETE FROM token_df WHERE project = ?').run(project);
    for (const [t, df] of dfMap) insDf.run(project, t, df);
    db.prepare(
      'INSERT INTO dedup_meta (project, doc_count, last_rebuild_doc_count, deleted_since_rebuild) VALUES (?, ?, ?, 0) ' +
      'ON CONFLICT(project) DO UPDATE SET doc_count = excluded.doc_count, last_rebuild_doc_count = excluded.last_rebuild_doc_count, deleted_since_rebuild = 0'
    ).run(project, rows.length, rows.length);
    return rows.length;
  }).immediate();
}

/**
 * Full-corpus Tier-1 candidate sweep for an EXISTING project, via a bounded
 * inverted index (research Q-C — NOT O(N^2)): only tokens appearing in 2..maxPostingDf
 * rows form postings; pairs sharing >= minSharedTokens of them are classified.
 * Persists review-only candidates (INSERT OR IGNORE). Returns the count persisted.
 */
export function sweepProjectCandidates(db: Database, project: string, cfg: DedupRuntimeConfig): number {
  // Read one extra row to detect an oversized corpus without materializing
  // it first. Explicitly unbounded callers retain the previous behavior.
  const cap = Math.trunc(cfg.maxBackfillRows);
  const rowLimit = Number.isSafeInteger(cap) && cap < Number.MAX_SAFE_INTEGER
    ? Math.max(0, cap) + 1
    : -1;
  const rows = db.prepare(
    'SELECT id, title FROM observations WHERE project = ? AND title IS NOT NULL ORDER BY id ASC LIMIT ?'
  ).all(project, rowLimit) as { id: number; title: string }[];
  if (rows.length < 2) return 0;
  if (rows.length > cfg.maxBackfillRows) {
    logger.warn('DEDUP', `Skipping dedup sweep for project ${project}: more than ${cfg.maxBackfillRows} rows`);
    return 0;
  }
  const { idfFn, docCount } = buildProjectIdf(db, project);
  const thresholds: ClassifyThresholds = {
    cosineThreshold: cfg.cosineThreshold,
    vetoThetaIdf: vetoThetaFor(cfg.idfVetoDf, docCount),
    minSharedTokens: cfg.minSharedTokens,
  };
  const tokensPerRow = rows.map(r => new Set(tokenizeWs(r.title)));
  const df = new Map<string, number>();
  for (const set of tokensPerRow) for (const t of set) df.set(t, (df.get(t) ?? 0) + 1);
  const maxPostingDf = Math.max(2, Math.ceil(Math.sqrt(rows.length)) * 4); // bound postings (skip ultra-common tokens)
  const postings = new Map<string, { ids: number[]; cursor: number }>();
  tokensPerRow.forEach((set, i) => {
    for (const t of set) {
      const d = df.get(t)!;
      if (d < 2 || d > maxPostingDf) continue;
      let entry = postings.get(t);
      if (!entry) { entry = { ids: [], cursor: 0 }; postings.set(t, entry); }
      entry.ids.push(i);
    }
  });
  const ins = candidateInsert(db);
  const nowIso = new Date().toISOString();
  const nowEpoch = Date.now();
  let count = 0;
  // Bound the working pair counts to one title, rather than retaining every
  // pair in the corpus until classification begins. Posting lists remain
  // sorted by row index, so a per-posting cursor skips earlier rows in O(1)
  // amortized time as `i` advances monotonically.
  const sharedCounts = new Uint32Array(rows.length);
  const touched: number[] = [];
  const prepared = new Array<PreparedTitle | undefined>(rows.length);
  for (let i = 0; i < rows.length; i++) {
    for (const token of tokensPerRow[i]) {
      const entry = postings.get(token);
      if (!entry) continue;
      const { ids } = entry;
      while (entry.cursor < ids.length && ids[entry.cursor] <= i) entry.cursor++;
      for (let k = entry.cursor; k < ids.length; k++) {
        const j = ids[k];
        const prev = sharedCounts[j];
        if (prev === 0) touched.push(j);
        sharedCounts[j] = prev + 1;
      }
    }
    if (touched.length === 0) continue;
    let prepI: PreparedTitle | undefined;
    for (let t = 0; t < touched.length; t++) {
      const j = touched[t];
      const sh = sharedCounts[j];
      sharedCounts[j] = 0;
      if (sh < cfg.minSharedTokens) continue;
      prepI ??= (prepared[i] ??= prepareTitle(rows[i].title, idfFn, thresholds.vetoThetaIdf, tokensPerRow[i]));
      const prepJ = (prepared[j] ??= prepareTitle(rows[j].title, idfFn, thresholds.vetoThetaIdf, tokensPerRow[j]));
      const c = classifyPreparedPair(prepI, prepJ, thresholds);
      if (c.tier === 'candidate') {
        // Count only rows actually persisted — INSERT OR IGNORE returns changes=0 on a
        // UNIQUE conflict (already-flagged pair), so re-runs report 0, not a phantom count.
        count += ins.run(rows[j].id, rows[i].id, project, c.method, c.score, 'pending', nowIso, nowEpoch).changes;
      }
    }
    touched.length = 0;
  }
  return count;
}

/** Run a full dedup-scan (backfill + sweep) over every project. Idempotent. */
export function runDedupScan(db: Database, cfg: DedupRuntimeConfig): { project: string; docs: number; candidates: number }[] {
  const projects = (db.prepare('SELECT DISTINCT project FROM observations').all() as { project: string }[]).map(r => r.project);
  return projects.map(project => {
    const docs = backfillProjectDedup(db, project, cfg.maxBackfillRows);
    const candidates = sweepProjectCandidates(db, project, cfg);
    return { project, docs, candidates };
  });
}

/**
 * Tier-1 (review-only) near-duplicate scan for a freshly-inserted observation.
 * Compares its title against up to `maxScan` recent same-project titles — read
 * as one bounded window per epoch unit — and persists any 'candidate' verdicts
 * into observation_dedup_candidates
 * (INSERT OR IGNORE — UNIQUE(observation_id,duplicate_of_id) dedups). NEVER
 * merges. The full-corpus sweep is the offline dedup-scan command. Returns the
 * number of candidates persisted.
 */
export function recordTier1Candidates(
  db: Database,
  project: string,
  newObsId: number,
  title: string | null | undefined,
  cfg: DedupRuntimeConfig
): number {
  if (!title) return 0;
  // One raw DESC window pushes the newest legacy rows past the limit — a seconds value is about a
  // thousand times smaller than every millisecond one — so read each unit through its own index
  // seek and keep the newest `maxScan` of the union.
  const window = (range: '<' | '>=') => db.prepare(
    'SELECT id, title, created_at_epoch FROM observations ' +
    'WHERE project = ? AND id != ? AND title IS NOT NULL ' +
    `AND created_at_epoch ${range} ${MILLIS_EPOCH_FLOOR} ` +
    'ORDER BY created_at_epoch DESC, id DESC LIMIT ?'
  ).all(project, newObsId, cfg.maxScan) as { id: number; title: string; created_at_epoch: number }[];
  const recent = window('>=');
  const legacy = window('<');
  const rows = [...recent, ...legacy]
    .sort((a, b) => epochMs(b.created_at_epoch) - epochMs(a.created_at_epoch) || b.id - a.id)
    .slice(0, cfg.maxScan);
  if (rows.length === 0) return 0;
  const newTokens = tokenizeWs(title);
  const tokens = new Set(newTokens);
  const rowTokens = rows.map(row => {
    const rt = tokenizeWs(row.title);
    for (const token of rt) tokens.add(token);
    return rt;
  });
  const { idfFn, docCount } = buildProjectIdf(db, project, tokens);
  const thresholds: ClassifyThresholds = {
    cosineThreshold: cfg.cosineThreshold,
    vetoThetaIdf: vetoThetaFor(cfg.idfVetoDf, docCount),
    minSharedTokens: cfg.minSharedTokens,
  };
  if (rows.length === cfg.maxScan) {
    logger.debug('DEDUP', `Tier-1 scan hit MAX_SCAN=${cfg.maxScan} for project ${project}; older rows covered by dedup-scan`);
  }
  const ins = candidateInsert(db);
  const nowIso = new Date().toISOString();
  const nowEpoch = Date.now();
  const prepNew = prepareTitle(title, idfFn, thresholds.vetoThetaIdf, newTokens);
  let count = 0;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const prepRow = prepareTitle(r.title, idfFn, thresholds.vetoThetaIdf, rowTokens[i]);
    const c = classifyPreparedPair(prepNew, prepRow, thresholds);
    if (c.tier === 'candidate') {
      // Count only newly-persisted rows (INSERT OR IGNORE → changes=0 on a UNIQUE conflict).
      count += ins.run(newObsId, r.id, project, c.method, c.score, 'pending', nowIso, nowEpoch).changes;
    }
  }

  return count;
}
