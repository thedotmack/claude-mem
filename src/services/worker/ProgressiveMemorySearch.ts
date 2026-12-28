import { ProgressiveSearch, projectMemoryContent, memoryDetailScore, type ProgressiveSearchInput, type MemoryIndexRow, type MemoryDetail } from '../../shared/progressive-search.js';
import type { SearchManager } from './SearchManager.js';
import type { SessionStore } from '../sqlite/SessionStore.js';
import { searchProjectScopeSql } from '../sqlite/search-project-scope.js';
import { projectReadKeysFor } from './search/project-where-filter.js';
import { SEARCH_CONSTANTS } from './search/types.js';
import { logger } from '../../utils/logger.js';
import { epochMs } from '../../shared/epoch-ms.js';
import { UNSEGMENTED_SCRIPT } from '../../shared/search-terms.js';
import { retainTextHeadTail } from '../../shared/text-truncation.js';

const TITLE_TERM = /[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu;

type StoredRow = {
  id: number; project: string; title?: string | null; request?: string | null;
  prompt_text?: string; type?: string; created_at_epoch?: number;
  subtitle?: string | null; narrative?: string | null; facts?: string | null; concepts?: string | null;
  files_read?: string | null; files_modified?: string | null; investigated?: string | null; learned?: string | null;
  completed?: string | null; next_steps?: string | null; notes?: string | null;
};

function indexRow(row: StoredRow, kind: MemoryIndexRow['kind']): MemoryIndexRow {
  return {
    id: kind === 'summary' ? `S${row.id}` : kind === 'prompt' ? `P${row.id}` : String(row.id),
    kind,
    project: row.project,
    title: row.title ?? row.request ?? retainTextHeadTail(row.prompt_text ?? 'Untitled', 160, 0).head,
    createdAt: row.created_at_epoch ?? null,
    type: row.type ?? null,
  };
}

/** The worker runs the same dumb_search pipeline as remote MCP. */
export class ProgressiveMemorySearch {
  constructor(private readonly searchManager: SearchManager, private readonly store: SessionStore) {}

  async run(input: ProgressiveSearchInput, projects?: string[] | string) {
    let readKeys: string[] | undefined;
    const scope = () => readKeys ??= projectReadKeysFor(this.store, input.project, projects);
    const result = await new ProgressiveSearch({
      search: async ({ query, project, limit }) => {
        // Hydrate the backend's whole first candidate window, not just `limit`
        // rows: the title rerank below must see a weaker-ranked exact match
        // before the index is cut to `limit` (#4865).
        const candidateLimit = Math.max(limit, SEARCH_CONSTANTS.KEYWORD_LEG_CANDIDATES);
        const result = await this.searchManager.search({ query, project, projects, limit: candidateLimit, format: 'json' });
        const terms = [...new Set(query.normalize('NFC').toLowerCase().match(TITLE_TERM) ?? [])];
        const categories: Array<[MemoryIndexRow['kind'], StoredRow[]]> = [
          ['observation', result.observations], ['summary', result.sessions], ['prompt', result.prompts],
        ];
        // Rank across kinds by the same term coverage used to select details.
        // Only break ties with full-title overlap and per-kind position, so
        // stop words cannot push a better match past the index cutoff.
        return categories.flatMap(([kind, rows]) => rows.map((stored, position) => {
          const row = indexRow(stored, kind);
          // Count whole script terms before the cutoff, just as the detail selector does.
          const title = row.title.normalize('NFC').toLowerCase();
          const titleWords = new Set(title.match(TITLE_TERM) ?? []);
          const titleOverlap = terms.filter(term =>
            UNSEGMENTED_SCRIPT.test(term) ? title.includes(term) : titleWords.has(term)
          ).length;
          return { row, position, titleOverlap, detailScore: memoryDetailScore(row, query) };
        })).sort((a, b) => b.detailScore - a.detailScore
          || b.titleOverlap - a.titleOverlap || a.position - b.position)
          .slice(0, limit).map(candidate => candidate.row);
      },
      timeline: async ({ anchor, depthBefore, depthAfter }) => this.timeline(anchor, depthBefore, depthAfter, scope()),
      fetch: async refs => this.fetch(refs, scope()),
    }).run(input);
    logger.debug('SEARCH', 'Dumb search completed', {
      step: result.step, indexCount: result.index.length, detailCount: result.observations.length,
    });
    return result;
  }

  private timeline(anchor: MemoryIndexRow, before: number, after: number, projects?: string[]): MemoryIndexRow[] {
    if (anchor.createdAt === null) return [anchor];
    // Stay in the anchor's stored project, but a partial merge only admits
    // individually merged rows. Apply the search scope before each depth limit.
    const memoryScope = searchProjectScopeSql('m', { projects }, { includeMerged: true });
    const promptScope = searchProjectScopeSql('s', { projects }, { includeMerged: false });
    const epoch = epochMs(anchor.createdAt);
    const numericId = Number(anchor.id.replace(/^[SP]/, ''));
    // Each arm is a subquery so its boundary predicate, ORDER BY and LIMIT stay
    // inside it: the arm then reads its project index in order and stops at
    // `limit` instead of materialising every row of the project. SQLite rejects
    // an ORDER BY placed directly between UNION ALL arms, hence the wrapper.
    type TimelineRow = StoredRow & { kind: MemoryIndexRow['kind']; created_at_epoch: number };
    const queryUnit = (comparison: '<' | '>', order: 'ASC' | 'DESC', limit: number, scale: 1 | 1000) => this.store.db.prepare(`
      WITH memory_index AS (
        SELECT * FROM (
          SELECT id, project, title, type, created_at_epoch, 'observation' AS kind FROM observations m
          WHERE project COLLATE NOCASE = ? AND created_at_epoch ${scale === 1000 ? '<' : '>='} 1000000000000
            ${memoryScope ? `AND ${memoryScope.sql}` : ''}
            AND (created_at_epoch, 'observation', id) ${comparison} (?, ?, ?)
          ORDER BY created_at_epoch ${order}, id ${order} LIMIT ?
        )
        UNION ALL
        SELECT * FROM (
          SELECT id, project, request AS title, NULL AS type, created_at_epoch, 'summary' AS kind FROM session_summaries m
          WHERE project COLLATE NOCASE = ? AND created_at_epoch ${scale === 1000 ? '<' : '>='} 1000000000000
            ${memoryScope ? `AND ${memoryScope.sql}` : ''}
            AND (created_at_epoch, 'summary', id) ${comparison} (?, ?, ?)
          ORDER BY created_at_epoch ${order}, id ${order} LIMIT ?
        )
        UNION ALL
        SELECT * FROM (
          SELECT up.id, s.project, substr(up.prompt_text, 1, 160) AS title, NULL AS type, up.created_at_epoch, 'prompt' AS kind
          FROM user_prompts up JOIN sdk_sessions s ON up.session_db_id = s.id
          WHERE s.project COLLATE NOCASE = ? AND up.created_at_epoch ${scale === 1000 ? '<' : '>='} 1000000000000
            ${promptScope ? `AND ${promptScope.sql}` : ''}
            AND (up.created_at_epoch, 'prompt', up.id) ${comparison} (?, ?, ?)
          ORDER BY up.created_at_epoch ${order}, up.id ${order} LIMIT ?
        )
      )
      SELECT * FROM memory_index
      ORDER BY created_at_epoch ${order}, kind ${order}, id ${order} LIMIT ?
    `).all(
      anchor.project, ...(memoryScope?.params ?? []), epoch / scale, anchor.kind, numericId, limit,
      anchor.project, ...(memoryScope?.params ?? []), epoch / scale, anchor.kind, numericId, limit,
      anchor.project, ...(promptScope?.params ?? []), epoch / scale, anchor.kind, numericId, limit,
      limit,
    ) as TimelineRow[];
    const query = (comparison: '<' | '>', order: 'ASC' | 'DESC', limit: number): TimelineRow[] => {
      if (limit === 0) return [];
      // Legacy seconds and current milliseconds each remain an indexed,
      // bounded window. Normalize only their small merged candidate set;
      // applying CASE to the column before LIMIT would sort the whole project.
      const direction = order === 'ASC' ? 1 : -1;
      return [...queryUnit(comparison, order, limit, 1), ...queryUnit(comparison, order, limit, 1000)]
        .sort((a, b) => direction * (epochMs(a.created_at_epoch) - epochMs(b.created_at_epoch)
          || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0) || a.id - b.id))
        .slice(0, limit);
    };
    return [
      ...query('<', 'DESC', before).reverse().map(row => indexRow(row, row.kind)),
      anchor,
      ...query('>', 'ASC', after).map(row => indexRow(row, row.kind)),
    ];
  }

  private fetch(refs: MemoryIndexRow[], projects?: string[]): MemoryDetail[] {
    const observationIds = refs.filter(row => row.kind === 'observation').map(row => Number(row.id));
    const summaryIds = refs.filter(row => row.kind === 'summary').map(row => Number(row.id.slice(1)));
    const observations = observationIds.length ? this.store.getObservationsByIds(observationIds, { projects, orderBy: 'relevance', limit: 5 }) : [];
    const summaries = summaryIds.length ? this.store.getSessionSummariesByIds(summaryIds, { projects, orderBy: 'date_desc', limit: 5 }) : [];
    const found = new Map<string, StoredRow>([
      ...observations.map(row => [String(row.id), row] as [string, StoredRow]),
      ...summaries.map(row => [`S${row.id}`, row] as [string, StoredRow]),
    ]);
    return refs.flatMap(ref => {
      const row = found.get(ref.id);
      // The token authorizes a row, not any future object reusing its ID.
      if (!row || row.project !== ref.project) return [];
      const projected = projectMemoryContent(row);
      return [{ ...ref, content: projected.text, truncated: projected.truncated }];
    });
  }
}
