// SPDX-License-Identifier: Apache-2.0

import { randomUUID } from 'crypto';
import { Database } from 'bun:sqlite';
import {
  CreateMemoryItemSchema,
  CreateMemorySourceSchema,
  MemoryItemSchema,
  MemorySourceSchema,
  type CreateMemoryItem,
  type CreateMemorySource,
  type MemoryItem,
  type MemoryItemKind,
  type MemorySource,
  type MemorySourceType
} from '../../core/schemas/memory-item.js';
import { LIKE_METACHARACTER, serverSearchTokens, UNSEGMENTED_SCRIPT } from '../../shared/search-terms.js';
import { ensureServerStorageSchema } from './schema.js';
import { parseJsonArray, parseJsonObject, stringifyJson } from './serde.js';
import { stripMemoryTagsFromJsonStrings } from '../../utils/tag-stripping.js';
import { redactJsonStrings } from '../../utils/redaction.js';

/** Sanitize content without rewriting identifiers, categories or omitted PATCH fields. */
export function sanitizeMemoryItemContent<T extends Partial<CreateMemoryItem>>(input: T): T {
  const sanitized = { ...input };
  for (const key of ['title', 'subtitle', 'text', 'narrative', 'facts', 'concepts',
    'filesRead', 'filesModified', 'metadata'] as const) {
    if (!Object.prototype.hasOwnProperty.call(input, key)) continue;
    const value = redactJsonStrings(stripMemoryTagsFromJsonStrings(input[key]));
    // These nullable fields reject empty strings in the public schema. A fully
    // private title has no remaining content, so represent it as absent.
    Object.assign(sanitized, { [key]: (key === 'title' || key === 'subtitle') && value === '' ? null : value });
  }
  return sanitized;
}

interface MemoryItemRow {
  id: string;
  project_id: string;
  server_session_id: string | null;
  platform_source: string | null;
  legacy_observation_id: number | null;
  kind: MemoryItemKind;
  type: string;
  title: string | null;
  subtitle: string | null;
  text: string | null;
  narrative: string | null;
  facts: string;
  concepts: string;
  files_read: string;
  files_modified: string;
  metadata: string;
  created_at_epoch: number;
  updated_at_epoch: number;
}

interface MemorySourceRow {
  id: string;
  memory_item_id: string;
  source_type: MemorySourceType;
  legacy_table: string | null;
  legacy_id: number | null;
  source_uri: string | null;
  metadata: string;
  created_at_epoch: number;
}

function mapMemoryItemRow(row: MemoryItemRow): MemoryItem {
  return MemoryItemSchema.parse({
    id: row.id,
    projectId: row.project_id,
    serverSessionId: row.server_session_id,
    platformSource: row.platform_source,
    legacyObservationId: row.legacy_observation_id,
    kind: row.kind,
    type: row.type,
    title: row.title,
    subtitle: row.subtitle,
    text: row.text,
    narrative: row.narrative,
    facts: parseJsonArray(row.facts),
    concepts: parseJsonArray(row.concepts),
    filesRead: parseJsonArray(row.files_read),
    filesModified: parseJsonArray(row.files_modified),
    metadata: parseJsonObject(row.metadata),
    createdAtEpoch: row.created_at_epoch,
    updatedAtEpoch: row.updated_at_epoch
  });
}

function mapMemorySourceRow(row: MemorySourceRow): MemorySource {
  return MemorySourceSchema.parse({
    id: row.id,
    memoryItemId: row.memory_item_id,
    sourceType: row.source_type,
    legacyTable: row.legacy_table,
    legacyId: row.legacy_id,
    sourceUri: row.source_uri,
    metadata: parseJsonObject(row.metadata),
    createdAtEpoch: row.created_at_epoch
  });
}

export const MAX_MEMORY_SEARCH_TERMS = 64;

function searchTokens(query: string) {
  return serverSearchTokens(query, MAX_MEMORY_SEARCH_TERMS + 1);
}

export function isMemorySearchQueryWithinLimit(query: string): boolean {
  return searchTokens(query).length <= MAX_MEMORY_SEARCH_TERMS;
}

function buildSearchQuery(query: string) {
  const tokenQuery = (text: string): string => text
    .trim()
    .split(/\s+/)
    .flatMap(token => token.split(/[^\p{L}\p{N}\p{M}_]+/gu))
    .filter(Boolean)
    .map(token => `"${token}"`)
    .join(' ');
  const tokens = searchTokens(query);
  if (tokens.length > MAX_MEMORY_SEARCH_TERMS) {
    throw new RangeError(`Memory search supports at most ${MAX_MEMORY_SEARCH_TERMS} distinct terms`);
  }
  // Keep each term's existing unicode61 alternatives. Script terms additionally
  // allow literal substring matches, rather than replacing token matching.
  const alternatives = (token: string): string => {
    const forms = [...new Set([token, token.normalize('NFKC')].map(tokenQuery).filter(Boolean))];
    return forms.length > 1
      ? `(${forms.map(text => `(${text})`).join(' OR ')})`
      : forms[0] ?? '';
  };
  const words: string[] = [];
  const symbols: Array<{ literal: string; expanded: string }> = [];
  const substrings: Array<{ literal: string; words: string }> = [];
  for (const { literal, substring } of tokens) {
    const normalized = literal.normalize('NFKC');
    if (substring || UNSEGMENTED_SCRIPT.test(normalized)) {
      substrings.push({ literal, words: LIKE_METACHARACTER.test(literal) ? '' : alternatives(literal) });
    } else if (tokenQuery(literal)) {
      words.push(alternatives(literal));
    } else {
      const expanded = tokenQuery(normalized);
      if (expanded) symbols.push({ literal, expanded });
    }
  }
  return { words: words.join(' AND '), symbols, substrings };
}

function escapedListMatch(column: string, literal: string): string {
  // A backslash or quote in a JSON entry always leaves a backslash in storage.
  // Mirror parseJsonArray for legacy plain strings, including a raw NUL after
  // a valid JSON prefix (which SQLite accepts but JSON.parse rejects).
  const escaped = `instr(${column}, '\\') > 0`;
  const plain = `NOT json_valid(${column}) OR instr(${column}, char(0)) > 0`;
  const candidate = literal.includes('\\') ? escaped : `(${escaped} OR ${plain})`;
  return `(${candidate} AND EXISTS (
    SELECT 1 FROM json_each(CASE
      WHEN ${plain} THEN json_array(${column})
      WHEN json_type(${column}) IN ('array', 'text') THEN ${column}
      ELSE '[]' END)
    WHERE type = 'text' AND instr(lower(value), lower(?)) > 0
  ))`;
}

export class MemoryItemsRepository {
  constructor(private db: Database) {
    ensureServerStorageSchema(this.db);
  }

  create(input: CreateMemoryItem): MemoryItem {
    const item = CreateMemoryItemSchema.parse(sanitizeMemoryItemContent(input));
    const now = Date.now();
    const id = randomUUID();
    // Provenance: an explicit platform wins; otherwise inherit the session's,
    // so every item answers "which agent made this". No session leaves NULL.
    let platformSource = item.platformSource ?? null;
    if (!platformSource && item.serverSessionId) {
      const session = this.db.prepare('SELECT platform_source FROM server_sessions WHERE id = ?')
        .get(item.serverSessionId) as { platform_source: string | null } | null;
      platformSource = session?.platform_source ?? null;
    }

    this.db.prepare(`
      INSERT INTO memory_items (
        id, project_id, server_session_id, platform_source, legacy_observation_id, kind, type,
        title, subtitle, text, narrative, facts, concepts, files_read,
        files_modified, metadata, created_at_epoch, updated_at_epoch
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      item.projectId,
      item.serverSessionId ?? null,
      platformSource,
      item.legacyObservationId ?? null,
      item.kind,
      item.type,
      item.title ?? null,
      item.subtitle ?? null,
      item.text ?? null,
      item.narrative ?? null,
      stringifyJson(item.facts ?? []),
      stringifyJson(item.concepts ?? []),
      stringifyJson(item.filesRead ?? []),
      stringifyJson(item.filesModified ?? []),
      stringifyJson(item.metadata),
      now,
      now
    );

    return this.getById(id)!;
  }

  addSource(input: CreateMemorySource): MemorySource {
    const source = CreateMemorySourceSchema.parse(input);
    const now = Date.now();
    const id = randomUUID();

    this.db.prepare(`
      INSERT INTO memory_sources (
        id, memory_item_id, source_type, legacy_table, legacy_id, source_uri,
        metadata, created_at_epoch
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      source.memoryItemId,
      source.sourceType,
      source.legacyTable ?? null,
      source.legacyId ?? null,
      source.sourceUri ?? null,
      stringifyJson(source.metadata),
      now
    );

    return this.getSourceById(id)!;
  }

  getById(id: string): MemoryItem | null {
    const row = this.db.prepare('SELECT * FROM memory_items WHERE id = ?').get(id) as MemoryItemRow | null;
    return row ? mapMemoryItemRow(row) : null;
  }

  getManyForProject(projectId: string, selectedIds: string[]): MemoryItem[] {
    const ids = [...new Set(selectedIds)];
    if (ids.length === 0) return [];
    const rows = this.db.prepare(`SELECT * FROM memory_items
      WHERE project_id = ? AND id IN (${ids.map(() => '?').join(',')})`)
      .all(projectId, ...ids) as MemoryItemRow[];
    const byId = new Map(rows.map(row => [row.id, row]));
    return ids.flatMap(id => byId.has(id) ? [mapMemoryItemRow(byId.get(id)!)] : []);
  }

  timelineAround(projectId: string, anchorId: string, depthBefore = 3, depthAfter = 3): MemoryItem[] {
    for (const depth of [depthBefore, depthAfter]) {
      if (!Number.isInteger(depth) || depth < 0 || depth > 20) throw new Error('Timeline depth must be an integer from 0 to 20');
    }
    const anchor = this.db.prepare('SELECT * FROM memory_items WHERE id = ? AND project_id = ?')
      .get(anchorId, projectId) as MemoryItemRow | null;
    if (!anchor) return [];
    const preceding = this.db.prepare(`SELECT * FROM memory_items WHERE project_id = ?
      AND (created_at_epoch, id) < (?, ?) ORDER BY created_at_epoch DESC, id DESC LIMIT ?`)
      .all(projectId, anchor.created_at_epoch, anchor.id, depthBefore) as MemoryItemRow[];
    const following = this.db.prepare(`SELECT * FROM memory_items WHERE project_id = ?
      AND (created_at_epoch, id) > (?, ?) ORDER BY created_at_epoch, id LIMIT ?`)
      .all(projectId, anchor.created_at_epoch, anchor.id, depthAfter) as MemoryItemRow[];
    return [...preceding.reverse(), anchor, ...following].map(mapMemoryItemRow);
  }

  update(id: string, input: Partial<CreateMemoryItem>): MemoryItem | null {
    const existing = this.getById(id);
    if (!existing) {
      return null;
    }
    const next = CreateMemoryItemSchema.parse(sanitizeMemoryItemContent({
      projectId: input.projectId ?? existing.projectId,
      serverSessionId: input.serverSessionId !== undefined ? input.serverSessionId : existing.serverSessionId,
      legacyObservationId: input.legacyObservationId !== undefined ? input.legacyObservationId : existing.legacyObservationId,
      kind: input.kind ?? existing.kind,
      type: input.type ?? existing.type,
      title: input.title !== undefined ? input.title : existing.title,
      subtitle: input.subtitle !== undefined ? input.subtitle : existing.subtitle,
      text: input.text !== undefined ? input.text : existing.text,
      narrative: input.narrative !== undefined ? input.narrative : existing.narrative,
      facts: input.facts ?? existing.facts,
      concepts: input.concepts ?? existing.concepts,
      filesRead: input.filesRead ?? existing.filesRead,
      filesModified: input.filesModified ?? existing.filesModified,
      metadata: input.metadata ?? existing.metadata,
    }));
    const now = Date.now();

    this.db.prepare(`
      UPDATE memory_items
      SET
        project_id = ?,
        server_session_id = ?,
        legacy_observation_id = ?,
        kind = ?,
        type = ?,
        title = ?,
        subtitle = ?,
        text = ?,
        narrative = ?,
        facts = ?,
        concepts = ?,
        files_read = ?,
        files_modified = ?,
        metadata = ?,
        updated_at_epoch = ?
      WHERE id = ?
    `).run(
      next.projectId,
      next.serverSessionId ?? null,
      next.legacyObservationId ?? null,
      next.kind,
      next.type,
      next.title ?? null,
      next.subtitle ?? null,
      next.text ?? null,
      next.narrative ?? null,
      stringifyJson(next.facts ?? []),
      stringifyJson(next.concepts ?? []),
      stringifyJson(next.filesRead ?? []),
      stringifyJson(next.filesModified ?? []),
      stringifyJson(next.metadata),
      now,
      id,
    );

    return this.getById(id);
  }

  getSourceById(id: string): MemorySource | null {
    const row = this.db.prepare('SELECT * FROM memory_sources WHERE id = ?').get(id) as MemorySourceRow | null;
    return row ? mapMemorySourceRow(row) : null;
  }

  listByProject(projectId: string, limit = 100): MemoryItem[] {
    const rows = this.db.prepare(`
      SELECT * FROM memory_items
      WHERE project_id = ?
      ORDER BY created_at_epoch DESC
      LIMIT ?
    `).all(projectId, limit) as MemoryItemRow[];
    return rows.map(mapMemoryItemRow);
  }

  search(projectId: string, query: string, limit = 20): MemoryItem[] {
    const { words, symbols, substrings } = buildSearchQuery(query);
    if (!words && symbols.length === 0 && substrings.length === 0) return [];

    const conditions = ['memory_items.project_id = ?'];
    const parameters: Array<string | number> = [projectId];
    const ftsCondition = `memory_items.id IN (
      SELECT memory_item_id FROM memory_items_fts
      WHERE project_id = ? AND memory_items_fts MATCH ?
    )`;
    if (words) {
      conditions.push(ftsCondition);
      parameters.push(projectId, words);
    }
    const indexedFields = ['title', 'subtitle', 'text', 'narrative', 'facts', 'concepts'];
    for (const term of substrings) {
      const alternatives = [...new Set([term.literal, term.literal.normalize('NFKC')])];
      const clauses = alternatives.flatMap(literal => indexedFields.map(field => {
        parameters.push(literal);
        const column = `memory_items.${field}`;
        if ((field === 'facts' || field === 'concepts') && /["\\]/.test(literal)) {
          return escapedListMatch(column, literal);
        }
        return `instr(lower(COALESCE(${column}, '')), lower(?)) > 0`;
      }));
      if (term.words) {
        clauses.push(ftsCondition);
        parameters.push(projectId, term.words);
      }
      conditions.push(`(${clauses.join(' OR ')})`);
    }
    for (const symbol of symbols) {
      const literalCondition = indexedFields.map(field => `instr(COALESCE(memory_items.${field}, ''), ?) > 0`).join(' OR ');
      // MATCH stays in its own subquery: SQLite cannot always evaluate a
      // virtual-table MATCH directly beneath an outer OR expression.
      conditions.push(`((${literalCondition}) OR ${ftsCondition})`);
      parameters.push(...indexedFields.map(() => symbol.literal), projectId, symbol.expanded);
    }
    parameters.push(limit);
    const rows = this.db.prepare(`
      SELECT memory_items.*
      FROM memory_items
      WHERE ${conditions.join(' AND ')}
      ORDER BY memory_items.updated_at_epoch DESC
      LIMIT ?
    `).all(...parameters) as MemoryItemRow[];
    return rows.map(mapMemoryItemRow);
  }
}
