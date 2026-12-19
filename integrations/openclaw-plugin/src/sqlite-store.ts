import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { normalizeActiveProjectKeys, normalizeProjectKey, projectKeysMatch } from "./project-key.js";
import { assessProvenance, normalizeAgentId } from "./provenance.js";
import { detectTopic, extractSlot, isHistoricalQuery } from "./supersede.js";
import type { MemoryOriginClass } from "./types.js";

export type ObservationRow = {
  id: string;
  agent_id: string;
  session_id: string | null;
  session_key: string | null;
  project_key: string | null;
  source: "memory" | "sessions";
  kind: string;
  title: string | null;
  subject: string | null;
  text: string;
  excerpt: string | null;
  tags: string; // JSON string[]
  triggers: string | null;
  importance: number;
  origin_class: MemoryOriginClass;
  attribution: string | null;
  network_tainted: number;
  quarantined: number;
  quarantine_reason: string | null;
  slot_key: string | null;
  superseded_by: string | null;
  superseded_at: number | null;
  observed_at: number;
  created_at: number;
  revision: number;
};

export type StoreObservationInput = {
  agentId: string;
  text: string;
  title?: string;
  excerpt?: string;
  kind?: string;
  subject?: string;
  tags?: readonly string[];
  triggers?: string;
  projectKey?: string | null;
  source?: "memory" | "sessions";
  sessionId?: string | null;
  sessionKey?: string | null;
  importance?: number;
  attribution?: string;
  originClass?: MemoryOriginClass;
  networkTainted?: boolean;
  observedAt?: number;
  quarantineUntrusted?: boolean;
};

export type StoreObservationOutput =
  | {
      status: "stored";
      id: string;
      revision: number;
      supersededIds: string[];
      quarantined: false;
    }
  | {
      status: "quarantined";
      id: string;
      reason: string;
      quarantined: true;
    };

export type SearchObservationsInput = {
  agentId: string;
  query: string;
  maxResults: number;
  minScore?: number;
  offset?: number;
  sources?: readonly ("memory" | "sessions")[];
  activeProjectKeys?: readonly string[];
  strictProjectIsolation?: boolean;
  conversationScope?: { sessionKey: string; sessionId: string };
  includeQuarantined?: boolean;
  nowMs?: number;
};

export type ScoredObservation = {
  row: ObservationRow;
  score: number;
  superseded: boolean;
};

const STOP_WORDS = new Set([
  "a", "an", "the", "is", "are", "was", "were", "be", "been", "being",
  "what", "which", "who", "whom", "where", "when", "why", "how",
  "do", "does", "did", "we", "our", "us", "i", "my", "me", "you", "your",
  "in", "on", "at", "to", "for", "of", "with", "by", "from", "about",
  "as", "into", "through", "during", "this", "that", "these", "those",
  "and", "or", "but", "if", "then", "so", "it", "its", "currently", "now",
  "use", "using", "used", "have", "has", "had", "can", "could", "should",
]);

function tokenizeQueryTerms(query: string): string[] {
  const matches = query.toLowerCase().match(/[a-z0-9][a-z0-9._/-]*/g) ?? [];
  const terms: string[] = [];
  const seen = new Set<string>();
  for (const raw of matches) {
    // Split slash/dot tokens too for FTS5 unicode61 compatibility
    const subtokens = raw.split(/[./-]+/).filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
    for (const token of subtokens) {
      if (!seen.has(token)) {
        seen.add(token);
        terms.push(token);
      }
    }
  }
  return terms;
}

function buildFtsMatchExpression(terms: string[]): string | null {
  if (terms.length === 0) {
    return null;
  }
  return terms
    .slice(0, 16)
    .map((term) => `"${term.replaceAll('"', '""')}"`)
    .join(" OR ");
}

export class ClaudeMemSqliteStore {
  private db: DatabaseSync;
  private closed = false;
  readonly dbPath: string;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    if (dbPath !== ":memory:") {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA synchronous = NORMAL;");
    this.db.exec("PRAGMA busy_timeout = 1500;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.initializeSchema();
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new Error("openclaw-claude-mem: SQLite store is closed");
    }
  }

  private initializeSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS observations (
        id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL,
        session_id TEXT,
        session_key TEXT,
        project_key TEXT,
        source TEXT NOT NULL DEFAULT 'memory',
        kind TEXT NOT NULL DEFAULT 'fact',
        title TEXT,
        subject TEXT,
        text TEXT NOT NULL,
        excerpt TEXT,
        tags TEXT NOT NULL DEFAULT '[]',
        triggers TEXT,
        importance REAL NOT NULL DEFAULT 0.7,
        origin_class TEXT NOT NULL DEFAULT 'agent',
        attribution TEXT,
        network_tainted INTEGER NOT NULL DEFAULT 0,
        quarantined INTEGER NOT NULL DEFAULT 0,
        quarantine_reason TEXT,
        slot_key TEXT,
        superseded_by TEXT,
        superseded_at INTEGER,
        observed_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1
      );

      CREATE INDEX IF NOT EXISTS idx_obs_agent_project
        ON observations(agent_id, project_key, quarantined, superseded_by);

      CREATE INDEX IF NOT EXISTS idx_obs_slot
        ON observations(agent_id, slot_key, superseded_by);

      CREATE INDEX IF NOT EXISTS idx_obs_session
        ON observations(agent_id, session_key, session_id);

      CREATE VIRTUAL TABLE IF NOT EXISTS observations_fts USING fts5(
        id UNINDEXED,
        title,
        subject,
        text,
        tags,
        project_key,
        tokenize = 'unicode61'
      );

      CREATE TABLE IF NOT EXISTS session_summaries (
        session_id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL,
        session_key TEXT,
        project_key TEXT,
        summary TEXT NOT NULL,
        message_count INTEGER NOT NULL DEFAULT 0,
        drained_ms INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS quarantine_log (
        id TEXT PRIMARY KEY,
        observation_id TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        reason TEXT NOT NULL,
        origin_class TEXT NOT NULL,
        network_tainted INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );
    `);
  }

  store(input: StoreObservationInput): StoreObservationOutput {
    this.assertOpen();
    const agentId = normalizeAgentId(input.agentId);
    const now = Date.now();
    const observedAt = input.observedAt ?? now;
    const projectKey = normalizeProjectKey(input.projectKey ?? null);
    const tags = [...(input.tags ?? [])];
    const quarantineUntrusted = input.quarantineUntrusted ?? true;

    const provenance = assessProvenance({
      text: input.text,
      attribution: input.attribution,
      tags,
      originClass: input.originClass,
      networkTainted: input.networkTainted,
      quarantineUntrusted,
    });

    const id = randomUUID();
    const slot = !provenance.quarantined
      ? extractSlot({
          text: input.text,
          title: input.title,
          subject: input.subject,
          kind: input.kind,
          projectKey,
        })
      : null;

    const supersededIds: string[] = [];

    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (
        !provenance.quarantined &&
        slot &&
        (provenance.originClass === "owner" || provenance.originClass === "agent")
      ) {
        const existingRows = this.db
          .prepare(
            `SELECT id, observed_at, origin_class FROM observations
             WHERE agent_id = ?
               AND slot_key = ?
               AND quarantined = 0
               AND superseded_by IS NULL`,
          )
          .all(agentId, slot.slotKey) as Array<{
          id: string;
          observed_at: number;
          origin_class: MemoryOriginClass;
        }>;

        for (const existing of existingRows) {
          // Owner facts cannot be silently superseded by lower-trust agent inferences if older,
          // but a newer observation with equal or higher trust supersedes the stale one.
          const canSupersede =
            observedAt >= existing.observed_at &&
            !(existing.origin_class === "owner" && provenance.originClass !== "owner" && observedAt === existing.observed_at);
          if (canSupersede) {
            this.db
              .prepare(
                `UPDATE observations
                 SET superseded_by = ?, superseded_at = ?, revision = revision + 1
                 WHERE id = ?`,
              )
              .run(id, observedAt, existing.id);
            supersededIds.push(existing.id);
          }
        }
      }

      const importance = Math.max(0, Math.min(1, input.importance ?? (provenance.originClass === "owner" ? 0.85 : 0.7)));
      const tagsJson = JSON.stringify(tags);

      this.db
        .prepare(
          `INSERT INTO observations (
            id, agent_id, session_id, session_key, project_key, source, kind,
            title, subject, text, excerpt, tags, triggers, importance,
            origin_class, attribution, network_tainted, quarantined, quarantine_reason,
            slot_key, superseded_by, superseded_at, observed_at, created_at, revision
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, 1)`,
        )
        .run(
          id,
          agentId,
          input.sessionId ?? null,
          input.sessionKey ?? null,
          projectKey,
          input.source ?? "memory",
          input.kind ?? "fact",
          input.title ?? null,
          input.subject ?? null,
          input.text,
          input.excerpt ?? null,
          tagsJson,
          input.triggers ?? null,
          importance,
          provenance.originClass,
          input.attribution ?? null,
          provenance.networkTainted ? 1 : 0,
          provenance.quarantined ? 1 : 0,
          provenance.quarantineReason ?? null,
          slot?.slotKey ?? null,
          observedAt,
          now,
        );

      if (!provenance.quarantined) {
        this.db
          .prepare(
            `INSERT INTO observations_fts (id, title, subject, text, tags, project_key)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run(
            id,
            input.title ?? "",
            input.subject ?? "",
            input.text,
            tags.join(" "),
            projectKey ?? "",
          );
      } else {
        this.db
          .prepare(
            `INSERT INTO quarantine_log (id, observation_id, agent_id, reason, origin_class, network_tainted, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            randomUUID(),
            id,
            agentId,
            provenance.quarantineReason ?? "untrusted_origin",
            provenance.originClass,
            provenance.networkTainted ? 1 : 0,
            now,
          );
      }

      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }

    if (provenance.quarantined) {
      return {
        status: "quarantined",
        id,
        reason: provenance.quarantineReason ?? "untrusted_origin",
        quarantined: true,
      };
    }

    return {
      status: "stored",
      id,
      revision: 1,
      supersededIds,
      quarantined: false,
    };
  }

  search(input: SearchObservationsInput): { items: ScoredObservation[]; totalMatches: number } {
    this.assertOpen();
    const agentId = normalizeAgentId(input.agentId);
    const activeProjectKeys = normalizeActiveProjectKeys(input.activeProjectKeys);
    const strictProjectIsolation = input.strictProjectIsolation ?? true;
    const historical = isHistoricalQuery(input.query);
    const queryTopic = detectTopic(input.query);
    const terms = tokenizeQueryTerms(input.query);
    const ftsExpr = buildFtsMatchExpression(terms);
    const nowMs = input.nowMs ?? Date.now();

    const sources = input.sources && input.sources.length > 0 ? input.sources : ["memory", "sessions"];
    const sourcePlaceholders = sources.map(() => "?").join(", ");

    let rows: Array<ObservationRow & { bm25_rank?: number }>;

    if (ftsExpr) {
      const sql = `
        SELECT o.*, bm25(observations_fts, 1.5, 1.2, 1.0, 0.8, 0.6) AS bm25_rank
        FROM observations_fts f
        JOIN observations o ON o.id = f.id
        WHERE observations_fts MATCH ?
          AND o.agent_id = ?
          AND o.source IN (${sourcePlaceholders})
          ${input.includeQuarantined ? "" : "AND o.quarantined = 0 AND o.origin_class != 'untrusted'"}
          ${historical ? "" : "AND o.superseded_by IS NULL"}
          ${input.conversationScope ? "AND o.session_key = ? AND o.session_id = ?" : ""}
        LIMIT 200
      `;
      const params: Array<string | number> = [ftsExpr, agentId, ...sources];
      if (input.conversationScope) {
        params.push(input.conversationScope.sessionKey, input.conversationScope.sessionId);
      }
      rows = this.db.prepare(sql).all(...params) as Array<ObservationRow & { bm25_rank?: number }>;
    } else {
      rows = [];
    }

    // If topic detected and FTS returned few matches (e.g. semantic paraphrase like "where do we store data"),
    // supplement with slot/topic matches for the active project.
    if (queryTopic && rows.length < input.maxResults) {
      const existingIds = new Set(rows.map((r) => r.id));
      const topicSql = `
        SELECT o.*
        FROM observations o
        WHERE o.agent_id = ?
          AND o.source IN (${sourcePlaceholders})
          AND o.slot_key LIKE ?
          ${input.includeQuarantined ? "" : "AND o.quarantined = 0 AND o.origin_class != 'untrusted'"}
          ${historical ? "" : "AND o.superseded_by IS NULL"}
          ${input.conversationScope ? "AND o.session_key = ? AND o.session_id = ?" : ""}
        ORDER BY o.observed_at DESC
        LIMIT 50
      `;
      const params: Array<string | number> = [agentId, ...sources, `%::${queryTopic}::%`];
      if (input.conversationScope) {
        params.push(input.conversationScope.sessionKey, input.conversationScope.sessionId);
      }
      const topicRows = this.db.prepare(topicSql).all(...params) as ObservationRow[];
      for (const tr of topicRows) {
        if (!existingIds.has(tr.id)) {
          rows.push({ ...tr, bm25_rank: -0.5 });
        }
      }
    }

    const scored: ScoredObservation[] = [];

    for (const row of rows) {
      const matchKind = projectKeysMatch(row.project_key, activeProjectKeys);
      if (strictProjectIsolation && activeProjectKeys.length > 0 && matchKind === "mismatch") {
        continue;
      }

      // SQLite bm25() returns negative numbers where more negative = better match.
      const rawBm25 = typeof row.bm25_rank === "number" ? Math.abs(row.bm25_rank) : 0.25;
      const bm25Norm = rawBm25 / (1 + rawBm25);

      // Exact term overlap boost
      const haystack = `${row.title ?? ""} ${row.subject ?? ""} ${row.text} ${row.tags}`.toLowerCase();
      let termHits = 0;
      for (const term of terms) {
        if (haystack.includes(term)) {
          termHits++;
        }
      }
      const coverage = terms.length > 0 ? termHits / terms.length : 0.5;

      // Project relevance multiplier
      const projectBoost =
        activeProjectKeys.length > 0
          ? matchKind === "exact"
            ? 1.25
            : matchKind === "global"
              ? 1.0
              : 0.5
          : 1.0;

      // Topic match boost
      const topicBoost =
        queryTopic && row.slot_key && row.slot_key.includes(`::${queryTopic}::`) ? 1.2 : 1.0;

      // Provenance trust multiplier
      const trustBoost = row.origin_class === "owner" ? 1.12 : row.origin_class === "agent" ? 1.0 : 0.85;

      // Recency factor (gentle decay for non-historical queries; historical queries prioritize timeline evidence)
      const ageDays = Math.max(0, (nowMs - row.observed_at) / (24 * 60 * 60 * 1000));
      const recencyFactor = historical ? 1.0 : 0.85 + 0.15 * Math.exp(-(Math.LN2 / 60) * ageDays);

      // For historical queries asking about prior/original state, prioritize superseded records
      const historicalBoost = historical
        ? row.superseded_by !== null
          ? 1.65
          : 0.85
        : 1.0;

      const baseScore = 0.55 * bm25Norm + 0.35 * coverage + 0.1 * row.importance;
      const rawScore =
        baseScore * projectBoost * topicBoost * trustBoost * recencyFactor * historicalBoost;
      const finalScore = Math.min(1, rawScore);

      if (input.minScore !== undefined && finalScore < input.minScore) {
        continue;
      }

      scored.push({
        row,
        score: Number(rawScore.toFixed(6)),
        superseded: row.superseded_by !== null,
      });
    }

    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return b.row.observed_at - a.row.observed_at;
    });

    const normalized = scored.map((item) => ({
      ...item,
      score: Number(Math.min(1, item.score).toFixed(6)),
    }));

    const offset = Math.max(0, input.offset ?? 0);
    return {
      items: normalized.slice(offset, offset + input.maxResults),
      totalMatches: normalized.length,
    };
  }

  candidates(params: {
    agentId: string;
    kind: "trigger" | "project";
    limit: number;
    activeProjectKeys?: readonly string[];
    conversationScope?: { sessionKey: string; sessionId: string };
  }): ObservationRow[] {
    this.assertOpen();
    const agentId = normalizeAgentId(params.agentId);
    const activeProjectKeys = normalizeActiveProjectKeys(params.activeProjectKeys);

    const sql = `
      SELECT * FROM observations
      WHERE agent_id = ?
        AND quarantined = 0
        AND origin_class != 'untrusted'
        AND superseded_by IS NULL
        ${params.kind === "trigger" ? "AND triggers IS NOT NULL AND triggers != ''" : ""}
        ${params.conversationScope ? "AND session_key = ? AND session_id = ?" : ""}
      ORDER BY importance DESC, observed_at DESC
      LIMIT 100
    `;
    const sqlParams: Array<string | number> = [agentId];
    if (params.conversationScope) {
      sqlParams.push(params.conversationScope.sessionKey, params.conversationScope.sessionId);
    }
    const rows = this.db.prepare(sql).all(...sqlParams) as ObservationRow[];

    const filtered = rows.filter((row) => {
      if (params.kind === "project" && activeProjectKeys.length > 0) {
        return projectKeysMatch(row.project_key, activeProjectKeys) === "exact";
      }
      if (activeProjectKeys.length > 0) {
        return projectKeysMatch(row.project_key, activeProjectKeys) !== "mismatch";
      }
      return true;
    });

    return filtered.slice(0, params.limit);
  }

  getById(params: {
    agentId: string;
    id: string;
    conversationScope?: { sessionKey: string; sessionId: string };
    includeQuarantined?: boolean;
  }): ObservationRow | null {
    this.assertOpen();
    const agentId = normalizeAgentId(params.agentId);
    const sql = `
      SELECT * FROM observations
      WHERE id = ?
        AND agent_id = ?
        ${params.includeQuarantined ? "" : "AND quarantined = 0 AND origin_class != 'untrusted'"}
        ${params.conversationScope ? "AND session_key = ? AND session_id = ?" : ""}
      LIMIT 1
    `;
    const sqlParams: Array<string> = [params.id, agentId];
    if (params.conversationScope) {
      sqlParams.push(params.conversationScope.sessionKey, params.conversationScope.sessionId);
    }
    const row = this.db.prepare(sql).get(...sqlParams) as ObservationRow | undefined;
    return row ?? null;
  }

  forget(agentId: string, id: string): boolean {
    this.assertOpen();
    const normalized = normalizeAgentId(agentId);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const deleted = this.db
        .prepare("DELETE FROM observations WHERE id = ? AND agent_id = ?")
        .run(id, normalized);
      this.db.prepare("DELETE FROM observations_fts WHERE id = ?").run(id);
      this.db.exec("COMMIT");
      return Number(deleted.changes) > 0;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  recordSessionSummary(params: {
    sessionId: string;
    agentId: string;
    sessionKey?: string;
    projectKey?: string | null;
    summary: string;
    messageCount: number;
    drainedMs: number;
  }): void {
    this.assertOpen();
    this.db
      .prepare(
        `INSERT OR REPLACE INTO session_summaries
          (session_id, agent_id, session_key, project_key, summary, message_count, drained_ms, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        params.sessionId,
        normalizeAgentId(params.agentId),
        params.sessionKey ?? null,
        normalizeProjectKey(params.projectKey ?? null),
        params.summary,
        params.messageCount,
        params.drainedMs,
        Date.now(),
      );
  }

  stats(agentId: string): {
    activeObservations: number;
    supersededObservations: number;
    quarantinedObservations: number;
    sessionSummaries: number;
  } {
    this.assertOpen();
    const normalized = normalizeAgentId(agentId);
    const active = this.db
      .prepare(
        "SELECT COUNT(*) as c FROM observations WHERE agent_id = ? AND quarantined = 0 AND superseded_by IS NULL",
      )
      .get(normalized) as { c: number };
    const superseded = this.db
      .prepare(
        "SELECT COUNT(*) as c FROM observations WHERE agent_id = ? AND quarantined = 0 AND superseded_by IS NOT NULL",
      )
      .get(normalized) as { c: number };
    const quarantined = this.db
      .prepare("SELECT COUNT(*) as c FROM observations WHERE agent_id = ? AND quarantined = 1")
      .get(normalized) as { c: number };
    const summaries = this.db
      .prepare("SELECT COUNT(*) as c FROM session_summaries WHERE agent_id = ?")
      .get(normalized) as { c: number };

    return {
      activeObservations: Number(active.c),
      supersededObservations: Number(superseded.c),
      quarantinedObservations: Number(quarantined.c),
      sessionSummaries: Number(summaries.c),
    };
  }

  isOpen(): boolean {
    return !this.closed;
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    try {
      this.db.exec("PRAGMA optimize;");
    } catch {
      // Ignore optimize errors during shutdown
    }
    this.db.close();
  }
}
