import type { DeepSearchExecutor } from '../deep-search/protocol.js';
import { emptyDeepResult, type DeepSearchResult } from '../sqlite/tool-use-search.js';
import { formatDeepSearch } from '../../shared/deep-search-format.js';
import { AppError } from '../server/ErrorHandler.js';

import { SessionSearch } from '../sqlite/SessionSearch.js';
import { normalizeStoredPromptText } from '../sqlite/prompt-storage.js';
import { viewerRecordIdText } from '../sqlite/search-query.js';
import { SessionStore } from '../sqlite/SessionStore.js';
import { slowContextReadFields, type ContextReadWorkerClient } from '../context/ContextReadWorkerClient.js';
import { calculateObservationTokens } from '../context/TokenCalculator.js';
import type { VectorSearchSource } from './search/strategies/VectorSearchStrategy.js';
import type { ReplayEmbeddings } from '../vector/EmbeddingService.js';
import { FormattingService, branchTag, singleLineTitle, tableCellText } from './FormattingService.js';
import { TimelineService } from './TimelineService.js';
import type { TimelineItem } from './TimelineService.js';
import type { ObservationSearchResult, SessionSummarySearchResult, UserPromptSearchResult } from '../sqlite/types.js';
import { logger } from '../../utils/logger.js';
import { getProjectContext } from '../../utils/project-name.js';
import { normalizePlatformSource } from '../../shared/platform-source.js';
import { sanitizeToolErrorMetadataForExport } from '../../shared/tool-error-qualification.js';
import type { MemorySearchMatch } from '../../ui/memory-search-contract.js';
import { KEYWORD_FALLBACK_NOTICE, type MeaningSearchCoverage, type MeaningSearchStatus } from '../../ui/meaning-search-state.js';
import { epochMs } from '../../shared/epoch-ms.js';
import { isCalendarDatePrefix } from '../../shared/date-bounds.js';
import { retainTextHeadTail } from '../../shared/text-truncation.js';
import { createTimelineDateFormatters, formatTime, formatDateTime, formatSystemLocaleDateTime, extractFirstFile, groupByDate, parseJsonArray } from '../../shared/timeline-formatting.js';
import { ModeManager } from '../domain/ModeManager.js';

import {
  SearchOrchestrator,
  SEARCH_CONSTANTS
} from './search/index.js';
import type { SearchResults, StrategySearchResult, DateRange } from './search/index.js';
import { assertSearchHasQueryOrFilter } from './search/SearchOrchestrator.js';
import { isCategoryRequested, type SearchCategory, type SearchFallbackReason } from './search/types.js';
import { MeaningSearchUnavailableError } from './search/errors.js';
import { projectReadKeysFor } from './search/project-where-filter.js';
import { withLowercase } from './search/with-lowercase.js';
import { hydrateViewerSearchRows } from './PaginationHelper.js';
import { MAX_LISTING_OFFSET } from '../../shared/listing-offset-cap.js';
import { parseBranchHead, type BranchHead } from '../../utils/git-head.js';
import { cutBranchScopeToStamped, resolveBranchScope, stampedCommitShas, type BranchScope } from '../git/branch-visibility.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { paths } from '../../shared/paths.js';

/**
 * Ceiling for `depth_before` / `depth_after` on the timeline route. Every unit
 * is a row fetched and rendered, so an unbounded depth turns one request into a
 * scan of the whole project history. The progressive search path caps this at 3
 * (`progressive-search.ts`); the direct route keeps a wider but finite window.
 */
const TIMELINE_MAX_DEPTH = 50;

// A heading can recur in ranked results. Merging nonadjacent rows under its
// first occurrence would move a lower-ranked match ahead of a better one.
function groupAdjacent<T>(rows: T[], keyOf: (row: T) => string): [string, T[]][] {
  const groups: [string, T[]][] = [];
  for (const row of rows) {
    const key = keyOf(row);
    const last = groups.at(-1);
    if (last && last[0] === key) last[1].push(row);
    else groups.push([key, [row]]);
  }
  return groups;
}

/** The saved fields in full: no other tool opens a summary, so text cut here could not be read. */
function summaryAnchorDetails(summary: SessionSummarySearchResult): string[] {
  const lines: string[] = [];
  for (const [label, value] of [
    ['Investigated', summary.investigated],
    ['Learned', summary.learned],
    ['Completed', summary.completed],
    ['Next steps', summary.next_steps],
    ['Notes', summary.notes],
  ] as const) {
    const text = value?.trim();
    if (!text) continue;
    lines.push(`> ${label}: ${singleLineTitle(text)}`);
  }
  return lines;
}

/**
 * Telemetry envelope for search_performed (see docs/public/telemetry.mdx).
 * Populated by SearchManager.search() via a mutable sink param so response
 * shapes (json and text formats) stay untouched. Privacy: counts, booleans,
 * and closed enums only — never query text, results, or error messages.
 */
export interface SearchTelemetryEnvelope {
  result_count?: number;
  search_strategy?: 'vector' | 'fts' | 'hybrid' | 'filter_only';
  vector_available?: boolean;
  fallback_reason?: SearchFallbackReason;
}

type ObservationSearchState = { status: 'not_requested' | 'success_empty' | 'success_nonempty' | 'error' };

function viewerMatches<T extends { id: number }>(rows: T[], semanticRows: readonly { id: number }[] | undefined) {
  const semanticIds = new Set(semanticRows?.map(row => row.id));
  return rows.map(row => ({ ...row, matchedBy: (semanticIds.has(row.id) ? 'meaning' : 'keyword') satisfies MemorySearchMatch }));
}

export class SearchManager {
  private orchestrator: SearchOrchestrator;

  constructor(
    private sessionSearch: SessionSearch,
    private sessionStore: SessionStore,
    private readonly vectorSearch: VectorSearchSource | null,
    private formatter: FormattingService,
    private timelineService: TimelineService,
    /**
     * Implicit window, in milliseconds, that date-less semantic searches
     * apply (CLAUDE_MEM_SEARCH_RECENCY_DAYS), except a typed relevance
     * search (see `search`). Defaults to the shipped 90 days; 0 disables the
     * window so every semantic match stays eligible. An explicit `dateRange`
     * on a request always wins over it.
     */
    private searchRecencyWindowMs: number = SEARCH_CONSTANTS.RECENCY_WINDOW_MS,
    private contextReader: ContextReadWorkerClient | null = null,
    private deepReader: DeepSearchExecutor | null = null,
    maxDistance: number = Infinity,
    /**
     * Hybrid fusion, on by default (CLAUDE_MEM_SEARCH_HYBRID_FUSION). Off,
     * relevance-ordered search ranks each category by meaning alone (#7538).
     */
    hybridFusion: boolean = true
  ) {
    this.orchestrator = new SearchOrchestrator(
      sessionSearch,
      sessionStore,
      vectorSearch,
      searchRecencyWindowMs,
      maxDistance,
      contextReader,
      hybridFusion
    );
  }

  getOrchestrator(): SearchOrchestrator {
    return this.orchestrator;
  }

  getFormatter(): FormattingService {
    return this.formatter;
  }

  getSessionStore(): SessionStore {
    return this.sessionStore;
  }

  getReplayEmbeddings(): ReplayEmbeddings | undefined {
    return this.vectorSearch?.getReplayEmbeddings?.();
  }

  /** Counts a large index in slices, so that other requests do not wait for it. */
  async getMeaningSearchStatus(): Promise<MeaningSearchStatus> {
    await this.vectorSearch?.warm?.();
    return this.vectorSearch?.status() ?? { state: 'off', indexed: 0, total: 0, model: null };
  }

  startMeaningSearchBackfill(): Promise<MeaningSearchStatus> {
    this.vectorSearch?.startBackfill?.();
    return this.getMeaningSearchStatus();
  }

  private async searchTimelineByMeaning(
    query: string, scope: { project?: string; platformSource?: string; projects?: string[]; branchScope?: BranchScope | null; dateRange?: DateRange }, limit: number,
  ): Promise<ObservationSearchResult[]> {
    if (!this.vectorSearch) return [];
    try {
      const { results } = await this.orchestrator.searchVector({
        query, ...scope, searchType: 'observations', orderBy: 'relevance', limit,
      });
      return results.observations.slice(0, limit);
    } catch (error) {
      if (!(error instanceof MeaningSearchUnavailableError)) throw error;
      logger.debug('SEARCH', 'Search by meaning unavailable for timeline', { timedOut: error.timedOut });
      return [];
    }
  }

  /** The best matches to anchor a timeline on: by meaning, else by keyword. */
  private async searchTimelineAnchors(
    query: string, scope: { project?: string; platformSource?: string; projects?: string[]; branchScope?: BranchScope | null; dateRange?: DateRange }, limit: number,
  ): Promise<{ results: ObservationSearchResult[]; keywordFallback: boolean }> {
    const semantic = await this.searchTimelineByMeaning(query, scope, limit);
    if (semantic.length > 0) return { results: semantic, keywordFallback: false };
    const projects = projectReadKeysFor(this.sessionStore, scope.project, scope.projects);
    return {
      results: this.sessionSearch.searchObservations(query, { ...scope, projects, limit }),
      keywordFallback: this.vectorSearch !== null,
    };
  }

  /**
   * Render a list of timeline items as grouped day -> file -> observation
   * markdown tables (with session/prompt rows interleaved). Returns the body
   * lines only; callers prepend their own title/window header. An item is the
   * anchor when its id matches a numeric anchorId (observation) or an "S{id}"
   * (session) or "P{id}" (prompt) string anchorId.
   */
  private renderTimeline(
    filteredItems: TimelineItem[],
    anchorId: number | string | null,
    cwd: string
  ): string[] {
    const lines: string[] = [];

    for (const [day, dayItems] of groupByDate(filteredItems, item => item.epoch)) {
      lines.push(`### ${day}`);
      lines.push('');

      let currentFile: string | null = null;
      let lastTime = '';
      let tableOpen = false;

      for (const item of dayItems) {
        const isAnchor = (
          (typeof anchorId === 'number' && item.type === 'observation' && item.data.id === anchorId) ||
          (typeof anchorId === 'string' && anchorId.startsWith('S') && item.type === 'session' && `S${item.data.id}` === anchorId) ||
          (typeof anchorId === 'string' && item.type === 'prompt' && `P${item.data.id}` === anchorId)
        );

        if (item.type === 'session') {
          if (tableOpen) {
            lines.push('');
            tableOpen = false;
            currentFile = null;
            lastTime = '';
          }

          const sess = item.data as SessionSummarySearchResult;
          const title = singleLineTitle(sess.request || 'Session summary');
          const marker = isAnchor ? ' <- **ANCHOR**' : '';

          lines.push(`**🎯 #S${sess.id}** ${title}${branchTag(sess.branch)} (${formatDateTime(item.epoch)})${marker}`);
          if (isAnchor) lines.push(...summaryAnchorDetails(sess));
          lines.push('');
        } else if (item.type === 'prompt') {
          if (tableOpen) {
            lines.push('');
            tableOpen = false;
            currentFile = null;
            lastTime = '';
          }

          const prompt = item.data as UserPromptSearchResult;
          // A restored prompt may predate today's privacy and length limits.
          const text = singleLineTitle(normalizeStoredPromptText(prompt.prompt_text));
          const label = `**💬 User Prompt #P${prompt.id}**`;
          if (isAnchor) {
            // A large timestamp group can fill the MCP response before this
            // row. Put its text first and keep its place in the chronology.
            const time = formatTime(item.epoch);
            lines.unshift(`${label} (turn ${prompt.prompt_number}, ${day} ${time}) <- **ANCHOR**`, `> ${text}`, '');
            lines.push(`**💬 #P${prompt.id}** (${time}) — selected prompt above`, '');
          } else {
            const preview = text.length > 100 ? retainTextHeadTail(text, 100, 0).head + '...' : text;
            lines.push(`${label} (turn ${prompt.prompt_number}, ${formatDateTime(item.epoch)})`, `> ${preview}`, '');
          }
        } else if (item.type === 'observation') {
          const obs = item.data as ObservationSearchResult;
          const file = extractFirstFile(obs.files_modified, cwd, obs.files_read);

          if (file !== currentFile) {
            if (tableOpen) {
              lines.push('');
            }

            lines.push(`**${file}**`);
            lines.push(`| ID | Time | T | Title | Tokens |`);
            lines.push(`|----|------|---|-------|--------|`);

            currentFile = file;
            tableOpen = true;
            lastTime = '';
          }

          const icon = ModeManager.getInstance().getTypeIcon(obs.type);

          const time = formatTime(item.epoch);
          const title = tableCellText(obs.title || 'Untitled');
          const tokens = calculateObservationTokens(obs);

          const showTime = time !== lastTime;
          const timeDisplay = showTime ? time : '"';
          lastTime = time;

          const anchorMarker = isAnchor ? ' <- **ANCHOR**' : '';
          lines.push(`| #${obs.id} | ${timeDisplay} | ${icon} | ${title}${branchTag(obs.branch)}${anchorMarker} | ~${tokens} |`);
        }
      }

      if (tableOpen) {
        lines.push('');
      }
    }

    return lines;
  }

  private normalizeParams(args: any): any {
    const normalized: any = { ...args };

    if (normalized.filePath && !normalized.files) {
      // A single file path may itself contain commas.
      normalized.files = typeof normalized.filePath === 'string' ? [normalized.filePath] : normalized.filePath;
      delete normalized.filePath;
    }

    if (normalized.concept && !normalized.concepts) {
      normalized.concepts = normalized.concept;
      delete normalized.concept;
    }

    if (normalized.concepts && typeof normalized.concepts === 'string') {
      normalized.concepts = normalized.concepts.split(',').map((s: string) => s.trim()).filter(Boolean);
    }
    if (Array.isArray(normalized.concepts)) normalized.concepts = withLowercase(normalized.concepts);

    if (normalized.files && typeof normalized.files === 'string') {
      normalized.files = normalized.files.split(',').map((s: string) => s.trim()).filter(Boolean);
    }

    if (typeof normalized.obs_type === 'string') {
      normalized.obs_type = normalized.obs_type.split(',');
    }

    if (normalized.type && typeof normalized.type === 'string' && normalized.type.includes(',')) {
      normalized.type = normalized.type.split(',').map((s: string) => s.trim()).filter(Boolean);
    }

    const dateStart = normalized.dateStart ?? normalized.date_start ?? normalized.date_from;
    const dateEnd = normalized.dateEnd ?? normalized.date_end ?? normalized.date_to;
    if ((dateStart != null && dateStart !== '') || (dateEnd != null && dateEnd !== '')) {
      normalized.dateRange = {
        start: dateStart,
        end: dateEnd
      };
    }
    delete normalized.dateStart;
    delete normalized.dateEnd;
    delete normalized.date_start;
    delete normalized.date_end;
    delete normalized.date_from;
    delete normalized.date_to;

    // Source-scoping (#2389): normalize the platform_source filter so that a
    // codex/cursor/etc. agent only sees its own memory. Accept both the
    // camelCase API param and the snake_case column name for robustness.
    const rawPlatformSource = normalized.platformSource ?? normalized.platform_source;
    if (typeof rawPlatformSource === 'string' && rawPlatformSource.trim()) {
      normalized.platformSource = normalizePlatformSource(rawPlatformSource);
    } else {
      delete normalized.platformSource;
    }
    delete normalized.platform_source;

    if (normalized.hasToolError === true || normalized.hasToolError === 'true') {
      normalized.hasToolError = true;
    } else {
      delete normalized.hasToolError;
    }

    // Branch-scoped memory: only the head the client read comes in; the
    // scope itself is worked out here and never taken from a request.
    const branchHead = parseBranchHead(normalized.headRepo, normalized.headBranch, normalized.headSha);
    delete normalized.headRepo;
    delete normalized.headBranch;
    delete normalized.headSha;
    delete normalized.headRefs;
    delete normalized.branchScope;
    if (branchHead) normalized.branchHead = branchHead;
    else delete normalized.branchHead;

    // Seam cap: every search entry point normalizes through here, so an
    // excessive limit is clamped before it can be bound into SQLite LIMIT by
    // any caller - route-layer caps (viewer window, semantic context) stay,
    // but they are no longer the only defense. The cap reuses the listing
    // offset ceiling: one request may page at most that deep.
    if (normalized.limit !== undefined && normalized.limit !== null) {
      const parsed = Number(normalized.limit);
      if (Number.isFinite(parsed)) {
        normalized.limit = Math.min(Math.max(0, Math.floor(parsed)), MAX_LISTING_OFFSET);
      }
    }

    return normalized;
  }

  /**
   * Which commits a search from this head leaves out, or null to show
   * everything (no head, the setting off, or git can't tell).
   */
  async branchScopeFor(head: BranchHead | undefined): Promise<BranchScope | null> {
    if (!head) return null;
    const setting = SettingsDefaultsManager.loadFromFile(paths.settings()).CLAUDE_MEM_BRANCH_SCOPED_MEMORY;
    const scope = await resolveBranchScope(null, { setting, head });
    return cutBranchScopeToStamped(scope, () => stampedCommitShas(this.sessionStore.db));
  }

  /**
   * Reconcile the overloaded `type` param with `obs_type`.
   *
   * `type` is used two ways: as a document-category selector
   * ('observations' | 'sessions' | 'prompts'), and — per the MCP schema, which
   * documents it as "filter by observation type" — as an observation-type
   * filter. The real observation-type filter is `obs_type`, which reaches
   * SQLite as a `type IN (...)` condition with no allowlist, so custom types
   * work through it. But a custom `type` value matched no category, turned off
   * every collection, and returned nothing.
   *
   * Resolution: if every `type` value is a known category, use it as the
   * category selector (unchanged behavior). Otherwise treat it as an alias for
   * `obs_type` (merged with any explicit obs_type), and scope the search to
   * observations — the only category obs_type applies to.
   */
  private resolveTypeFilters(type: any, obs_type: any, concepts?: string[], files?: string[]): { category: any; effectiveObsType: any } {
    const CATEGORY_TYPES = ['all', 'observations', 'sessions', 'prompts'];
    const obsTypeValues = this.obsTypeValues(obs_type);
    // An empty type list would become type IN () and exclude every observation.
    const effectiveObsType = obsTypeValues.length ? obsTypeValues : undefined;

    if (type == null) {
      // obs_type and concepts only apply to observations. Without this scope they
      // left the sessions and prompts collections on, so a bugfix filter returned
      // every summary and prompt as well. `type` already did this since #3281.
      // files applies to observations and summaries; prompts record no files.
      return {
        category: effectiveObsType || concepts?.length ? 'observations'
          : files?.length ? ['observations', 'sessions'] : type,
        effectiveObsType,
      };
    }

    const typeValues = Array.isArray(type) ? type : [type];
    // `Observation` means `observations`. A type of that name is still found by `obs_type`.
    const categories = typeValues.map(t => {
      const name = String(t).trim().toLowerCase();
      return CATEGORY_TYPES.find(category => category === name || category === `${name}s`);
    });

    if (categories.length > 0 && categories.every(Boolean)) {
      return { category: categories.includes('all') ? 'all' : Array.isArray(type) ? categories : categories[0], effectiveObsType };
    }

    const mergedObsType = Array.from(new Set([...obsTypeValues, ...withLowercase(typeValues)]));

    return { category: 'observations', effectiveObsType: mergedObsType };
  }

  /** Trim repeated query values without splitting: a stored type may contain a comma. */
  private obsTypeValues(value: any): string[] {
    const raw = Array.isArray(value) ? value : (value != null ? [value] : []);
    return withLowercase(raw
      .map((item) => (typeof item === 'string' ? item.trim() : String(item)))
      .filter((item) => !/^[\s,]*$/.test(item)));
  }

  /**
   * Exact selection for a date-ordered search by meaning (#4135). The index picks its
   * top-N candidates by relevance, so re-sorting only those by date misses the newest (or
   * oldest) matches outside them. Each requested category is unioned with its FTS5 keyword
   * matches, which SQL selects by date, then deduped by id, sorted by date and cut to `limit`.
   */
  private async mergeKeywordMatchesByDate(
    query: string,
    dateOrder: 'date_desc' | 'date_asc',
    vectorResults: SearchResults,
    observationOptions: any,
    options: any,
    scope: { searchObservations: boolean; searchSessions: boolean; searchPrompts: boolean },
    keywordMatchIds?: StrategySearchResult['keywordMatchIds'],
  ): Promise<SearchResults> {
    const limit = options.limit || SEARCH_CONSTANTS.DEFAULT_LIMIT;
    const readEpoch = epochMs;
    const byDate = (a: { id: number; created_at_epoch: number }, b: { id: number; created_at_epoch: number }) =>
      dateOrder === 'date_desc'
        ? readEpoch(b.created_at_epoch) - readEpoch(a.created_at_epoch) || b.id - a.id
        : readEpoch(a.created_at_epoch) - readEpoch(b.created_at_epoch) || a.id - b.id;
    const mergeByDate = <T extends { id: number; created_at_epoch: number }>(
      category: SearchCategory, vectorRows: T[], keywordRows: T[],
    ): T[] => {
      // Deduplication keeps the vector row, so record its keyword match before the union.
      if (keywordMatchIds) {
        for (const row of keywordRows) keywordMatchIds[category].add(row.id);
      }
      const rowsById = new Map<number, T>();
      for (const row of [...vectorRows, ...keywordRows]) {
        if (!rowsById.has(row.id)) rowsById.set(row.id, row);
      }
      return Array.from(rowsById.values()).sort(byDate).slice(0, limit);
    };

    return {
      observations: scope.searchObservations
        ? mergeByDate('observations', vectorResults.observations, this.contextReader
            ? await this.contextReader.searchObservations(query, { ...observationOptions, orderBy: dateOrder, limit })
            : this.sessionSearch.searchObservations(query, { ...observationOptions, orderBy: dateOrder, limit }))
        : vectorResults.observations,
      sessions: scope.searchSessions
        ? mergeByDate('sessions', vectorResults.sessions, this.contextReader
            ? await this.contextReader.searchSessions(query, { ...options, orderBy: dateOrder, limit })
            : this.sessionSearch.searchSessions(query, { ...options, orderBy: dateOrder, limit }))
        : vectorResults.sessions,
      prompts: scope.searchPrompts
        ? mergeByDate('prompts', vectorResults.prompts, this.contextReader
            ? await this.contextReader.searchUserPrompts(query, { ...options, orderBy: dateOrder, limit })
            : this.sessionSearch.searchUserPrompts(query, { ...options, orderBy: dateOrder, limit }))
        : vectorResults.prompts,
    };
  }

  /**
   * `recencyWindow`: per-prompt injection sets it, so a relevance search keeps
   * the default recency window (CLAUDE_MEM_SEARCH_RECENCY_DAYS) on both legs.
   * `vectorDeadlineMs` (epoch): when keywords must answer alone, so a caller
   * with a short budget still gets them in time (#7083).
   * A typed search leaves `recencyWindow` off and ranks semantic and keyword matches of any
   * age, as the server's hybrid search does (#6539).
   */
  async search(
    args: any,
    telemetryOut?: SearchTelemetryEnvelope,
    { recencyWindow = false, viewer = false, vectorDeadlineMs, rerank }: {
      recencyWindow?: boolean; viewer?: boolean; vectorDeadlineMs?: number;
      /** Reorders the observations of a relevance-ordered first page. */
      rerank?: (rows: ObservationSearchResult[]) => Promise<ObservationSearchResult[]>;
    } = {}
  ): Promise<any> {
    if (args.deep !== undefined && ![true, false, 'true', 'false'].includes(args.deep)) {
      throw new AppError('deep must be true or false', 400, 'INVALID_SEARCH_REQUEST');
    }
    if (args.includeScores !== undefined && ![true, false, 'true', 'false'].includes(args.includeScores)) {
      throw new AppError('includeScores must be true or false', 400, 'INVALID_SEARCH_REQUEST');
    }
    const state: ObservationSearchState = { status: 'not_requested' };
    const result = await this.searchMemory(args, telemetryOut, state, recencyWindow, viewer, vectorDeadlineMs, undefined, rerank);
    if (args.deep !== true && args.deep !== 'true') return result;
    const normalized = this.normalizeParams(args);
    const { query, type, obs_type, concepts, files, hasToolError, format, branchHead: _branchHead, ...options } = normalized;
    const { effectiveObsType } = this.resolveTypeFilters(type, obs_type);
    // Existing search has no session/tool predicate. Do not silently discard a
    // filter that the raw tier cannot apply with the same observation semantics.
    const unmapped = effectiveObsType || concepts?.length || files?.length || hasToolError === true
      || ['contentSessionId', 'sessionDbId', 'memorySessionId', 'session', 'toolName', 'agentId']
        .some(key => normalized[key] !== undefined);
    let raw: DeepSearchResult;
    if (typeof query !== 'string' || !query.trim()
      || Number(options.offset || 0) !== 0 || unmapped || state.status === 'not_requested') {
      raw = emptyDeepResult('not_applicable');
    } else if (state.status === 'error') raw = emptyDeepResult('observation_error');
    else if (state.status === 'success_nonempty') raw = emptyDeepResult('observations_found');
    else {
      try {
        const status = this.sessionSearch.getToolUseIndexStatus();
        const projects = projectReadKeysFor(this.sessionStore, options.project, options.projects);
        const rawOptions = { ...options, projects };
        raw = status !== 'ready' ? emptyDeepResult(status)
          : this.deepReader ? await this.deepReader.search(query, rawOptions)
            : emptyDeepResult('unsupported');
      } catch (error) {
        logger.error('SEARCH', 'Raw tool search failed', {}, error instanceof Error ? error : undefined);
        raw = emptyDeepResult('error');
      }
    }
    if (format === 'json' || format === 'export') return { ...result, ...raw };
    return { ...result, ...raw, content: [...result.content, { type: 'text', text: formatDeepSearch(raw) }] };
  }

  private async searchMemory(
    args: any,
    telemetryOut: SearchTelemetryEnvelope | undefined,
    state: ObservationSearchState,
    recencyWindow: boolean,
    viewer = false,
    vectorDeadlineMs?: number,
    // A caller that already worked out the scope passes it here, because
    // normalizing a second time drops the head it came from.
    resolvedBranchScope?: BranchScope | null,
    rerank?: (rows: ObservationSearchResult[]) => Promise<ObservationSearchResult[]>
  ): Promise<any> {
    const normalized = this.normalizeParams(args);
    const { query, type, obs_type, concepts, files, hasToolError, format, branchHead, ...options } = normalized;
    // The viewer is not a checkout: it always lists every branch's memory.
    const branchScope = viewer ? null
      : resolvedBranchScope !== undefined ? resolvedBranchScope
        : await this.branchScopeFor(branchHead);
    if (branchScope) options.branchScope = branchScope;
    // Like the timeline, include every project merged into the selection.
    const projects = projectReadKeysFor(this.sessionStore, options.project, options.projects);
    if (projects.length > 0) {
      options.projects = projects;
    } else {
      delete options.projects;
    }
    let observations: ObservationSearchResult[] = [];
    let sessions: SessionSummarySearchResult[] = [];
    let prompts: UserPromptSearchResult[] = [];
    let vectorUsed = false;
    const keywordFailures: { category: SearchCategory; message: string }[] = [];
    let keywordFailureCause: Error | undefined;
    let strategy: SearchTelemetryEnvelope['search_strategy'] = query ? 'fts' : 'filter_only';
    let fallbackReason: SearchFallbackReason = 'none';
    let semanticMatches: SearchResults | undefined;
    let semanticDistances: Record<SearchCategory, Map<number, number>> | undefined;
    let keywordMatchIds: Record<SearchCategory, Set<number>> | undefined;
    let semanticIncomplete = false;
    let windowNotice = '';
    const includeScores = args.includeScores === true || args.includeScores === 'true';

    // `type` historically doubles as a document-category selector
    // ('observations' | 'sessions' | 'prompts'). But it is documented in the
    // MCP schema as "filter by observation type", so callers routinely pass a
    // custom observation type (e.g. 'bugfix') here. Left as-is, such a value
    // matches none of the three categories, zeroes every collection boolean,
    // and returns nothing. Reconcile the two meanings: when `type` is not one
    // of the known categories, treat it as an alias for `obs_type` and scope
    // the search to observations, so the documented behavior actually holds.
    const { category, effectiveObsType } = this.resolveTypeFilters(type, obs_type, concepts, files);
    assertSearchHasQueryOrFilter({
      query,
      project: options.project ?? options.projects?.[0],
      platformSource: options.platformSource,
      dateRange: options.dateRange,
      obsType: effectiveObsType,
      concepts,
      files,
      hasToolError,
    });

    const searchObservations = isCategoryRequested(category, 'observations');
    // `type` names what a caller searches, whatever the other filters (search-request-boundary.test.ts). In the viewer it
    // is one more filter: a kind that records no concepts or files has nothing about the one the reader pressed.
    const viewerConcepts = viewer && !!concepts?.length;
    const viewerFiles = viewer && !!files?.length;
    const searchSessions = !hasToolError && !viewerConcepts && isCategoryRequested(category, 'sessions');
    const searchPrompts = !hasToolError && !viewerConcepts && !viewerFiles && isCategoryRequested(category, 'prompts');
    const idText = viewer ? viewerRecordIdText(query) : undefined;
    const recordId = Number(idText);
    const exactId = Number.isSafeInteger(recordId);
    const keywordOnly = viewer && (idText !== undefined || args.viewer_keyword_only === 'true');
    const textSearch = Boolean(query);
    delete options.recordId;
    delete options.viewerSearch;
    if (viewer) options.viewerSearch = true;
    const pageOffset = Number(options.offset ?? 0);
    const pageLimit = Number(options.limit ?? SEARCH_CONSTANTS.DEFAULT_LIMIT);
    if (exactId) {
      // A copied id takes priority within each kind. Page after merging with text results.
      options.offset = 0;
      options.limit = pageOffset + pageLimit;
    }
    const dateOrdered = options.orderBy === 'date_desc' || options.orderBy === 'date_asc';
    const textIndex = format !== 'json' && format !== 'export' && !exactId;
    // Even for one kind, growing the pool can move new matches ahead of a page already shown.
    const fixedDateWindow = textIndex && dateOrdered && textSearch;
    const pagesMergedIndex = textIndex && pageOffset > 0
      && [searchObservations, searchSessions, searchPrompts].filter(Boolean).length > 1;
    const sqliteOptions = pagesMergedIndex ? { ...options, offset: 0, limit: pageOffset + pageLimit } : options;

    if (!textSearch) {
      logger.debug('SEARCH', 'Filter-only query (no query text), using direct SQLite filtering', { enablesDateFilters: true });
      const obsOptions = { ...sqliteOptions, type: effectiveObsType, concepts, files, ...(hasToolError === true ? { hasToolError: true } : {}) };
      if (searchObservations) {
        observations = this.sessionSearch.searchObservations(undefined, obsOptions);
      }
      if (searchSessions) {
        sessions = this.sessionSearch.searchSessions(undefined, { ...sqliteOptions, files });
      }
      if (searchPrompts) {
        prompts = this.sessionSearch.searchUserPrompts(undefined, sqliteOptions);
      }
    }
    else if (this.vectorSearch && !keywordOnly) {
      // HTTP pagination values can be strings. Keep enough filtered rows to
      // reach the page, and apply the offset only after supplementation/union.
      const offset = Number(options.offset || 0);
      const limit = options.limit ? Number(options.limit) : (dateOrdered ? SEARCH_CONSTANTS.DEFAULT_LIMIT : undefined);
      const end = limit === undefined ? undefined : offset + limit;
      const pageEnd = end ?? offset + SEARCH_CONSTANTS.DEFAULT_LIMIT;
      const semanticLimit = SEARCH_CONSTANTS.SEMANTIC_LEG_CANDIDATES;
      const candidates = {
        ...options, offset: 0, limit: fixedDateWindow ? Math.min(pageEnd, semanticLimit) : pageEnd,
        query, searchType: category ?? 'all', obsType: effectiveObsType, concepts, files, hasToolError,
        orderBy: options.orderBy ?? 'relevance',
      };
      let vectorResult: StrategySearchResult | undefined;
      try {
        vectorResult = await this.orchestrator.searchVector({
          ...candidates,
          // searchVector resolves stored project keys itself; do not expand
          // the already-resolved options.projects a second time.
          projects: normalized.projects,
          // Omitted-limit JSON searches historically expose the ranked window, or the page past it.
          limit: fixedDateWindow ? semanticLimit : end ?? Math.max(candidates.limit, semanticLimit),
          // A typed relevance search ranks matches of any age, as its keyword
          // leg does; injection keeps the window (`recencyWindow`).
          ...(!dateOrdered && !recencyWindow && { ignoreDefaultRecencyWindow: true }),
        }, { deadlineMs: vectorDeadlineMs });
      } catch (error) {
        // Anything but an unavailable model or index is a real failure, and
        // retrying it with keywords would hide it.
        if (!(error instanceof MeaningSearchUnavailableError)) throw error;
        fallbackReason = error.timedOut ? 'vector_timeout' : 'vector_unavailable';
        logger.debug('SEARCH', 'Search by meaning unavailable for this query', { timedOut: error.timedOut });
      }

      if (vectorResult) {
        vectorUsed = true;
        const { results, semanticContinuation } = vectorResult;
        if (fixedDateWindow && Object.values(results).some(rows => rows.length >= semanticLimit)) {
          windowNotice = `Search by meaning reached its limit of ${semanticLimit} matches per kind. Keyword matches are still included. Try a narrower date range or sort by relevance.`;
        }
        semanticMatches = semanticContinuation ? {
          observations: [...results.observations, ...semanticContinuation.observations],
          sessions: [...results.sessions, ...semanticContinuation.sessions],
          prompts: [...results.prompts, ...semanticContinuation.prompts],
        } : results;
        semanticIncomplete = vectorResult.semanticIncomplete === true;
        // Same policies as the orchestrator pipeline. Relevance order fuses the semantic rows
        // with the keyword rows, as the server's hybrid search does. Date order refills every
        // requested category left empty, then unions keyword matches by date below.
        const supplemented = dateOrdered
          ? await this.orchestrator.supplementEmptyCategories(candidates, vectorResult)
          : await this.orchestrator.fuseWithKeywordMatches(candidates, vectorResult, {
            keywordRecencyWindow: recencyWindow,
            keepSemanticWindow: limit === undefined,
          });
        ({ observations, sessions, prompts } = supplemented.results);
        semanticDistances = supplemented.semanticDistances ?? vectorResult.semanticDistances;
        keywordMatchIds = supplemented.keywordMatchIds;
        strategy = supplemented.strategy === 'sqlite' ? 'fts' : supplemented.strategy === 'hybrid' ? 'hybrid' : 'vector';
        // In relevance order 'hybrid' means both legs ranked rows; in date order
        // it means keywords refilled a category search by meaning left empty.
        if (strategy === 'fts' || (dateOrdered && strategy === 'hybrid')) fallbackReason = 'vector_zero_results';

        if (dateOrdered) {
          const pageOptions = { ...options, offset: 0, limit: end };
          if (includeScores) keywordMatchIds ??= { observations: new Set(), sessions: new Set(), prompts: new Set() };
          ({ observations, sessions, prompts } = await this.mergeKeywordMatchesByDate(
            query, options.orderBy, { observations, sessions, prompts },
            { ...pageOptions, type: effectiveObsType, concepts, files, ...(hasToolError === true ? { hasToolError: true } : {}) },
            { ...pageOptions, files }, { searchObservations, searchSessions, searchPrompts },
            includeScores ? keywordMatchIds : undefined,
          ));
        }
        // The mixed text index needs each ranked prefix until the kinds are combined.
        if (!pagesMergedIndex) {
          observations = observations.slice(offset, end);
          sessions = sessions.slice(offset, end);
          prompts = prompts.slice(offset, end);
        }
      }
    }

    // Read the same categories by keyword when search by meaning is off, was not asked for, or could not answer.
    if (textSearch && !vectorUsed) {
      if (!this.vectorSearch) fallbackReason = 'vector_off';
      const keywordOptions = recencyWindow && !options.dateRange && this.searchRecencyWindowMs > 0
        ? { ...sqliteOptions, dateRange: { start: Date.now() - this.searchRecencyWindowMs } } : sqliteOptions;
      const readKeywords = async <T>(failedCategory: SearchCategory, read: () => T[] | Promise<T[]>): Promise<T[]> => {
        try {
          return await read();
        } catch (error) {
          const cause = error instanceof Error ? error : new Error(String(error));
          if (viewer) throw cause;
          const message = `Keyword search failed for ${failedCategory}: ${cause.message}`;
          // The exporter can replace an existing archive only after all requested reads succeed.
          if (format === 'export') throw Object.assign(new AppError(message, 500, 'KEYWORD_SEARCH_FAILED'), { cause });
          // Deep search has an explicit observation-error result and must
          // distinguish it from an empty observation read eligible for raw search.
          const slowRead = slowContextReadFields(cause);
          if (slowRead) logger.warn('WORKER', message, slowRead, cause);
          else logger.error('WORKER', message, {}, cause);
          keywordFailureCause ??= cause;
          keywordFailures.push({ category: failedCategory, message });
          return [];
        }
      };
      if (searchObservations) {
        const filters = { ...keywordOptions, type: effectiveObsType, concepts, files, ...(hasToolError === true ? { hasToolError: true } : {}) };
        observations = await readKeywords('observations', () => this.contextReader
          ? this.contextReader.searchObservations(query, filters)
          : this.sessionSearch.searchObservations(query, filters));
      }
      if (searchSessions) {
        const filters = { ...keywordOptions, files };
        sessions = await readKeywords('sessions', () => this.contextReader
          ? this.contextReader.searchSessions(query, filters)
          : this.sessionSearch.searchSessions(query, filters));
      }
      if (searchPrompts) {
        prompts = await readKeywords('prompts', () => this.contextReader
          ? this.contextReader.searchUserPrompts(query, keywordOptions)
          : this.sessionSearch.searchUserPrompts(query, keywordOptions));
      }
    }

    if (exactId) {
      const exactOptions = { ...options, recordId, limit: 1, offset: 0 };
      const pageWithExact = <T extends { id: number }>(exact: T[], text: T[]) =>
        [...exact, ...text.filter(row => row.id !== exact[0]?.id)].slice(pageOffset, pageOffset + pageLimit);
      if (searchObservations) {
        observations = pageWithExact(this.sessionSearch.searchObservations(undefined, {
          ...exactOptions, type: effectiveObsType, concepts, files, ...(hasToolError === true ? { hasToolError: true } : {}),
        }), observations);
      }
      if (searchSessions) {
        sessions = pageWithExact(this.sessionSearch.searchSessions(undefined, { ...exactOptions, files }), sessions);
      }
      if (searchPrompts) {
        prompts = pageWithExact(this.sessionSearch.searchUserPrompts(undefined, exactOptions), prompts);
      }
    }

    if (rerank && !exactId && !dateOrdered && !Number(options.offset ?? 0) && observations.length > 1) {
      observations = await rerank(observations);
    }

    state.status = !searchObservations ? 'not_requested' : observations.length ? 'success_nonempty'
      : keywordFailures.some(failure => failure.category === 'observations') ? 'error' : 'success_empty';
    const totalResults = observations.length + sessions.length + prompts.length;

    // Telemetry envelope (search_performed). Enum/count values only — never an
    // error message, query text, or result content.
    if (telemetryOut) {
      if (!pagesMergedIndex) telemetryOut.result_count = totalResults;
      telemetryOut.search_strategy = strategy;
      telemetryOut.vector_available = vectorUsed;
      telemetryOut.fallback_reason = fallbackReason;
    }

    const keywordFallback = fallbackReason === 'vector_unavailable' || fallbackReason === 'vector_timeout'
      || fallbackReason === 'vector_zero_results';
    const keywordFailed = keywordFailures.length > 0;
    const failureNotice = keywordFailures.map(failure => failure.message).join('\n');
    if (keywordFailed && totalResults === 0 && args.deep !== true && args.deep !== 'true') {
      throw Object.assign(new AppError(failureNotice, 500, 'KEYWORD_SEARCH_FAILED'), { cause: keywordFailureCause });
    }

    if (format === 'json' || format === 'export') {
      if (!viewer) {
        // Interactive JSON search and the viewer omit the raw metadata column so
        // tool-error messages never leave the worker. The explicit exporter is a
        // full round-trip archive: rehydrate metadata (media refs, line anchors,
        // provenance) for it, and only for it.
        const exportedObservations = format === 'export'
          ? this.sessionStore.getObservationsByIds(observations.map(observation => observation.id), { orderBy: 'relevance' })
            .map(observation => {
              const metadata = (observation as { metadata?: unknown }).metadata;
              return {
                ...observation,
                metadata: sanitizeToolErrorMetadataForExport(typeof metadata === 'string' ? metadata : null),
              };
            })
          : observations;
        const attachScores = <T extends { id: number }>(category: SearchCategory, rows: T[]) => {
          if (!includeScores) return rows;
          const distMap = semanticDistances?.[category];
          const kwSet = keywordMatchIds?.[category];
          return rows.map(row => {
            const rawDist = distMap?.get(row.id);
            const hasSemantic = typeof rawDist === 'number' && Number.isFinite(rawDist);
            const hasKeyword = !vectorUsed || (kwSet?.has(row.id) ?? false);
            // Round to six decimal places so cosine distances serialize cleanly without float noise.
            const semanticDistance = hasSemantic ? Math.round(rawDist * 1_000_000) / 1_000_000 : null;
            const matchedBy = hasSemantic && hasKeyword ? 'both' : hasSemantic ? 'meaning' : 'keyword';
            return { ...row, semanticDistance, matchedBy };
          });
        };
        return {
          observations: attachScores('observations', exportedObservations),
          sessions: attachScores('sessions', sessions),
          prompts: attachScores('prompts', prompts),
          totalResults, query: query || '',
          ...(keywordFailed && { keywordFailures }),
          ...(keywordFallback && { keywordFallback }),
        };
      }

      const rows = hydrateViewerSearchRows(this.sessionStore.db, { observations, sessions, prompts });
      let meaningSearch: MeaningSearchCoverage | undefined;
      if (textSearch && idText === undefined) {
        if (!vectorUsed) meaningSearch = 'unavailable';
        else if (semanticIncomplete) meaningSearch = 'limited';
      }
      return {
        ...(textSearch ? {
          observations: viewerMatches(rows.observations, semanticMatches?.observations),
          sessions: viewerMatches(rows.sessions, semanticMatches?.sessions),
          prompts: viewerMatches(rows.prompts, semanticMatches?.prompts),
        } : rows),
        ...(meaningSearch && { meaningSearch }),
        totalResults: rows.observations.length + rows.sessions.length + rows.prompts.length,
        query: query || ''
      };
    }

    interface CombinedResult {
      type: 'observation' | 'session' | 'prompt';
      data: any;
      epoch: number;
      created_at: string;
    }

    const allResults: CombinedResult[] = [
      ...observations.map(obs => ({
        type: 'observation' as const,
        data: obs,
        epoch: epochMs(obs.created_at_epoch),
        created_at: obs.created_at
      })),
      ...sessions.map(sess => ({
        type: 'session' as const,
        data: sess,
        epoch: epochMs(sess.created_at_epoch),
        created_at: sess.created_at
      })),
      ...prompts.map(prompt => ({
        type: 'prompt' as const,
        data: prompt,
        epoch: epochMs(prompt.created_at_epoch),
        created_at: prompt.created_at
      }))
    ];

    if (options.orderBy === 'date_desc') {
      allResults.sort((a, b) => b.epoch - a.epoch);
    } else if (options.orderBy === 'date_asc') {
      allResults.sort((a, b) => a.epoch - b.epoch);
    }

    const limitedResults = pagesMergedIndex
      ? allResults.slice(pageOffset, pageOffset + pageLimit)
      : allResults.slice(0, options.limit || 20);
    const resultCount = pagesMergedIndex ? limitedResults.length : totalResults;
    if (pagesMergedIndex && telemetryOut) telemetryOut.result_count = resultCount;
    if (resultCount === 0) {
      return {
        content: [{
          type: 'text' as const,
          text: [failureNotice || `No results found matching "${query || ''}"`, windowNotice].filter(Boolean).join('\n')
        }],
        ...(keywordFailed && { isError: true }),
        ...(keywordFallback && { keywordFallback }),
      };
    }

    const cwd = process.cwd();
    const { formatDate, formatTime: clock } = createTimelineDateFormatters();
    const resultsByDate = dateOrdered
      ? groupByDate(limitedResults, item => item.created_at, { formatDate, order: options.orderBy === 'date_desc' ? 'desc' : 'asc' })
      : groupAdjacent(limitedResults, item => formatDate(item.created_at));

    const lines: string[] = [];
    const observationCount = pagesMergedIndex ? limitedResults.filter(row => row.type === 'observation').length : observations.length;
    const sessionCount = pagesMergedIndex ? limitedResults.filter(row => row.type === 'session').length : sessions.length;
    const promptCount = resultCount - observationCount - sessionCount;
    if (keywordFailed) lines.push(failureNotice);
    lines.push(`Found ${resultCount} result(s) matching "${query || ''}" (${observationCount} obs, ${sessionCount} sessions, ${promptCount} prompts)`);
    if (windowNotice) lines.push(windowNotice);
    lines.push('');

    for (const [day, dayResults] of resultsByDate) {
      lines.push(`### ${day}`);
      lines.push('');

      const fileGroups = groupAdjacent(dayResults, result => result.type === 'observation'
        ? extractFirstFile(result.data.files_modified, cwd, result.data.files_read)
        : 'General');

      for (const [file, fileResults] of fileGroups) {
        lines.push(`**${file}**`);
        lines.push(this.formatter.formatSearchTableHeader());

        let lastTime = '';
        for (const result of fileResults) {
          if (result.type === 'observation') {
            const formatted = this.formatter.formatObservationSearchRow(result.data as ObservationSearchResult, lastTime, clock);
            lines.push(formatted.row);
            lastTime = formatted.time;
          } else if (result.type === 'session') {
            const formatted = this.formatter.formatSessionSearchRow(result.data as SessionSummarySearchResult, lastTime, clock);
            lines.push(formatted.row);
            lastTime = formatted.time;
          } else {
            const formatted = this.formatter.formatUserPromptSearchRow(result.data as UserPromptSearchResult, lastTime, clock);
            lines.push(formatted.row);
            lastTime = formatted.time;
          }
        }

        lines.push('');
      }
    }

    return {
      content: [{
        type: 'text' as const,
        text: lines.join('\n')
      }],
      ...(keywordFailed && { isError: true }),
      ...(keywordFallback && { keywordFallback }),
    };
  }

  private parseNumericAnchor(anchor: unknown): number | null {
    if (typeof anchor === 'number') return anchor;
    if (typeof anchor !== 'string') return null;
    // Search output names observations "#123" (sessions "#S5" and prompts "#P5", accepted below).
    const value = anchor.trim();
    const id = value.replace(/^#/, '');
    if (/^\d+$/.test(id)) return Number(id);
    // A signed six-digit year is an ISO timestamp. Other numeric spellings
    // like "-1" and "1.5" must reach ID validation before Date reads them as 2001.
    if (/^[+-]\d{6}$/.test(value)) return null;
    return id !== '' && Number.isFinite(Number(id)) ? NaN : null;
  }

  async timeline(args: any): Promise<any> {
    const normalized = this.normalizeParams(args);
    const { anchor, query, depth_before, depth_after, project, projects, platformSource, branchHead, dateRange } = normalized;
    const branchScope = await this.branchScopeFor(branchHead);
    const readKeys = projectReadKeysFor(this.sessionStore, project, projects);
    const scope = { project, projects: readKeys, platformSource, branchScope };
    // A record anchor supplies the default project for its surrounding context.
    // Explicit scopes win; timestamp-only anchors have no project to infer.
    const readKeysForAnchor = (anchorProject: string): string[] => readKeys.length > 0
      ? readKeys
      : projectReadKeysFor(this.sessionStore, anchorProject, undefined);
    // HTTP query strings and MCP numbers must describe whole, bounded SQL LIMITs.
    const parseDepth = (value: unknown): number => value == null ? 10
      : typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')
        ? Number(value) : NaN;
    const depthBefore = parseDepth(depth_before);
    const depthAfter = parseDepth(depth_after);
    const anchorAsNumber = this.parseNumericAnchor(anchor);
    const cwd = process.cwd();

    if (![depthBefore, depthAfter].every(depth => Number.isSafeInteger(depth) && depth >= 0)) {
      return { content: [{ type: 'text' as const, text: 'Invalid timeline depth: depth_before and depth_after must be non-negative safe integers' }], isError: true };
    }
    // A safe integer is still unbounded: depth is the one dimension on this
    // route with no ceiling, and each unit is a row fetched and rendered. Left
    // open, `depth_before=100000` walks the whole project history in one
    // request. The progressive search path already caps this at 3; keep the
    // direct route generous but finite.
    if (depthBefore > TIMELINE_MAX_DEPTH || depthAfter > TIMELINE_MAX_DEPTH) {
      return { content: [{ type: 'text' as const, text: `Invalid timeline depth: depth_before and depth_after must be at most ${TIMELINE_MAX_DEPTH}` }], isError: true };
    }
    if (anchorAsNumber !== null && (!Number.isSafeInteger(anchorAsNumber) || anchorAsNumber <= 0)) {
      return { content: [{ type: 'text' as const, text: 'Invalid observation anchor: must be a positive safe integer' }], isError: true };
    }

    if (!anchor && !query) {
      return {
        content: [{
          type: 'text' as const,
          text: 'Error: Must provide either "anchor" or "query" parameter'
        }],
        isError: true
      };
    }

    if (anchor && query) {
      return {
        content: [{
          type: 'text' as const,
          text: 'Error: Cannot provide both "anchor" and "query" parameters. Use one or the other.'
        }],
        isError: true
      };
    }

    let anchorId: string | number;
    let anchorEpoch: number;
    let timelineData: any;
    let keywordFallback = false;

    if (query) {
      const search = await this.searchTimelineAnchors(query, { project, projects, platformSource, dateRange, ...(branchScope && { branchScope }) }, 1);
      const { results } = search;
      keywordFallback = search.keywordFallback;

      if (results.length === 0) {
        return {
          ...(keywordFallback && { keywordFallback }),
          content: [{
            type: 'text' as const,
            text: `${keywordFallback ? KEYWORD_FALLBACK_NOTICE + '\n' : ''}No observations found matching "${query}". Try a different search query.`
          }]
        };
      }

      const topResult = results[0];
      anchorId = topResult.id;
      anchorEpoch = topResult.created_at_epoch;
      logger.debug('SEARCH', 'Query mode: Using observation as timeline anchor', { observationId: topResult.id });
      timelineData = this.sessionStore.getTimelineAroundObservation(topResult.id, topResult.created_at_epoch, depthBefore, depthAfter, project, platformSource, readKeysForAnchor(topResult.project), branchScope);
    }
    // MODE 2: Anchor-based timeline
    else if (anchorAsNumber !== null) {
      const obs = this.sessionStore.getObservationsByIds([anchorAsNumber], { ...scope, limit: 1 })[0] ?? null;
      if (!obs) {
        return {
          content: [{
            type: 'text' as const,
            text: `Observation #${anchorAsNumber} not found`
          }],
          isError: true
        };
      }
      anchorId = anchorAsNumber;
      anchorEpoch = obs.created_at_epoch;
      timelineData = this.sessionStore.getTimelineAroundObservation(anchorAsNumber, anchorEpoch, depthBefore, depthAfter, project, platformSource, readKeysForAnchor(obs.project), branchScope);
    } else if (typeof anchor === 'string') {
      if (anchor.startsWith('S') || anchor.startsWith('#S')) {
        const sessionMatch = /^#?S(\d+)$/.exec(anchor);
        const sessionNum = sessionMatch ? Number(sessionMatch[1]) : NaN;
        if (!Number.isSafeInteger(sessionNum) || sessionNum <= 0) {
          return { content: [{ type: 'text' as const, text: 'Invalid session anchor: must be S followed by a positive safe integer' }], isError: true };
        }
        const sessions = this.sessionStore.getSessionSummariesByIds([sessionNum], scope);
        if (sessions.length === 0) {
          return {
            content: [{
              type: 'text' as const,
              text: `Session #${sessionNum} not found`
            }],
            isError: true
          };
        }
        anchorEpoch = epochMs(sessions[0].created_at_epoch);
        anchorId = `S${sessionNum}`;
        timelineData = this.sessionStore.getTimelineAroundTimestamp(anchorEpoch, depthBefore, depthAfter, project, platformSource, readKeysForAnchor(sessions[0].project), branchScope);
      } else if (/^#?P\d+$/.test(anchor)) {
        const promptNum = Number(anchor.replace(/^#?P/, ''));
        if (!Number.isSafeInteger(promptNum) || promptNum <= 0) {
          return { content: [{ type: 'text' as const, text: 'Invalid prompt anchor: must be P followed by a positive safe integer' }], isError: true };
        }
        const [prompt] = this.sessionStore.getUserPromptsByIds([promptNum], scope);
        if (!prompt) {
          return { content: [{ type: 'text' as const, text: `Prompt #${promptNum} not found` }], isError: true };
        }
        anchorEpoch = epochMs(prompt.created_at_epoch);
        anchorId = `P${promptNum}`;
        timelineData = this.sessionStore.getTimelineAroundTimestamp(anchorEpoch, depthBefore, depthAfter, project, platformSource, prompt.project ? readKeysForAnchor(prompt.project) : readKeys, branchScope);
      } else {
        const date = new Date(anchor);
        if (isNaN(date.getTime()) || !isCalendarDatePrefix(anchor.trim())) {
          return {
            content: [{
              type: 'text' as const,
              text: `Invalid timestamp: ${anchor}`
            }],
            isError: true
          };
        }
        anchorEpoch = date.getTime();
        anchorId = anchor;
        timelineData = this.sessionStore.getTimelineAroundTimestamp(anchorEpoch, depthBefore, depthAfter, project, platformSource, readKeys, branchScope);
      }
    } else {
      return {
        content: [{
          type: 'text' as const,
          text: 'Invalid anchor: must be observation ID (number), session ID (e.g., "S123"), prompt ID (e.g., "P123"), or ISO timestamp'
        }],
        isError: true
      };
    }

    const items: TimelineItem[] = [
      ...(timelineData.observations || []).map((obs: any) => ({ type: 'observation' as const, data: obs, epoch: epochMs(obs.created_at_epoch) })),
      ...(timelineData.sessions || []).map((sess: any) => ({ type: 'session' as const, data: sess, epoch: epochMs(sess.created_at_epoch) })),
      ...(timelineData.prompts || []).map((prompt: any) => ({ type: 'prompt' as const, data: prompt, epoch: epochMs(prompt.created_at_epoch) }))
    ];
    items.sort((a, b) => a.epoch - b.epoch);
    const filteredItems = this.timelineService.filterByDepth(items, anchorId, anchorEpoch, depthBefore, depthAfter);

    if (!filteredItems || filteredItems.length === 0) {
      return {
        ...(keywordFallback && { keywordFallback }),
        content: [{
          type: 'text' as const,
          text: query
            ? `${keywordFallback ? KEYWORD_FALLBACK_NOTICE + '\n' : ''}Found observation matching "${query}", but no timeline context available (${depthBefore} records before, ${depthAfter} records after).`
            : `No context found around anchor (${depthBefore} records before, ${depthAfter} records after)`
        }]
      };
    }

    const lines: string[] = [];

    if (query) {
      if (keywordFallback) lines.push(KEYWORD_FALLBACK_NOTICE);
      const anchorObs = filteredItems.find(item => item.type === 'observation' && item.data.id === anchorId);
      const anchorTitle = anchorObs && anchorObs.type === 'observation' ? ((anchorObs.data as ObservationSearchResult).title || 'Untitled') : 'Unknown';
      lines.push(`# Timeline for query: "${query}"`);
      lines.push(`**Anchor:** Observation #${anchorId} - ${singleLineTitle(anchorTitle)}`);
    } else {
      lines.push(`# Timeline around anchor: ${anchorId}`);
    }

    lines.push(`**Window:** ${depthBefore} records before -> ${depthAfter} records after | **Items:** ${filteredItems?.length ?? 0}`);
    lines.push('');

    lines.push(...this.renderTimeline(filteredItems, anchorId, cwd));

    return {
      ...(keywordFallback && { keywordFallback }),
      content: [{
        type: 'text' as const,
        text: lines.join('\n')
      }]
    };
  }

  async searchObservations(args: any): Promise<any> {
    const normalized = this.normalizeParams(args);
    const { query, branchHead, ...options } = normalized;
    const limit = options.limit || 20;
    const branchScope = await this.branchScopeFor(branchHead);
    let results: ObservationSearchResult[] = [];
    let keywordFallback = false;

    if (query && this.vectorSearch) {
      // Use the same filtered candidate window and final page boundary as the
      // unified search. This endpoint's `type` denotes an observation type.
      const retrieved = await this.searchMemory({
        ...options,
        query,
        type: 'observations',
        obs_type: options.type,
        format: 'json',
        limit,
      }, undefined, { status: 'not_requested' }, false, false, undefined, branchScope);
      results = retrieved.observations;
      keywordFallback = retrieved.keywordFallback === true;
    } else {
      const projects = projectReadKeysFor(this.sessionStore, options.project, options.projects);
      results = this.sessionSearch.searchObservations(query, { ...options, projects, limit, ...(branchScope && { branchScope }) });
    }

    if (results.length === 0) {
      return {
        ...(keywordFallback && { keywordFallback }),
        content: [{
          type: 'text' as const,
          text: `${keywordFallback ? KEYWORD_FALLBACK_NOTICE + '\n' : ''}No observations found matching "${query || ''}"`
        }]
      };
    }

    const { formatDate, formatTime: clock } = createTimelineDateFormatters();
    const resultsByDate = groupAdjacent(results, obs => formatDate(obs.created_at));

    const lines: string[] = [];
    if (keywordFallback) lines.push(KEYWORD_FALLBACK_NOTICE);
    lines.push(`Found ${results.length} observation(s) matching "${query || ''}"`);
    lines.push('');

    for (const [day, dayResults] of resultsByDate) {
      lines.push(`### ${day}`);
      lines.push('');
      lines.push(this.formatter.formatTableHeader());
      for (const obs of dayResults) {
        lines.push(this.formatter.formatObservationIndex(obs, 0, clock));
      }
      lines.push('');
    }

    return {
      ...(keywordFallback && { keywordFallback }),
      content: [{
        type: 'text' as const,
        text: lines.join('\n')
      }]
    };
  }

  async getRecentContext(args: any): Promise<any> {
    const normalized = this.normalizeParams(args);
    const project = normalized.project || getProjectContext(process.cwd()).primary;
    const parsedLimit = parseInt(String(normalized.limit ?? '3'), 10);
    const limit = parsedLimit > 0 ? parsedLimit : 3;
    const { platformSource } = normalized;

    const readKeys = this.sessionStore.getProjectReadKeys([project]);
    const sessions = this.sessionStore.getRecentSessionsWithStatus(project, limit, platformSource, readKeys);

    if (sessions.length === 0) {
      return {
        content: [{
          type: 'text' as const,
          text: `# Recent Session Context\n\nNo previous sessions found for project "${project}".`
        }]
      };
    }

    const lines: string[] = [];
    lines.push('# Recent Session Context');
    lines.push('');
    lines.push(`Showing last ${sessions.length} session(s) for **${project}**:`);
    lines.push('');

    for (const session of sessions) {
      if (!session.memory_session_id) continue;

      lines.push('---');
      lines.push('');

      // A later prompt can move to another checkout without starting a new session.
      const summary = session.has_summary
        ? this.sessionStore.getSummaryForSession(session.memory_session_id, platformSource, readKeys)
        : null;
      if (summary) {
        const promptLabel = summary.prompt_number ? ` (Prompt #${summary.prompt_number})` : '';
        lines.push(`**Summary${promptLabel}**`);
        lines.push('');

        if (summary.request) lines.push(`**Request:** ${summary.request}`);
        if (summary.completed) lines.push(`**Completed:** ${summary.completed}`);
        if (summary.learned) lines.push(`**Learned:** ${summary.learned}`);
        if (summary.next_steps) lines.push(`**Next Steps:** ${summary.next_steps}`);

        const filesRead = parseJsonArray(summary.files_read);
        if (filesRead.length > 0) lines.push(`**Files Read:** ${filesRead.join(', ')}`);

        const filesEdited = parseJsonArray(summary.files_edited);
        if (filesEdited.length > 0) lines.push(`**Files Edited:** ${filesEdited.join(', ')}`);

        const date = formatSystemLocaleDateTime(summary.created_at);
        lines.push(`**Date:** ${date}`);
      } else if (session.status === 'active') {
        lines.push('**In Progress**');
        lines.push('');

        if (session.user_prompt) {
          lines.push(`**Request:** ${session.user_prompt}`);
        }

        const observations = this.sessionStore.getObservationsForSession(session.memory_session_id, platformSource, readKeys);
        if (observations.length > 0) {
          lines.push('');
          lines.push(`**Observations (${observations.length}):**`);
          for (const obs of observations) {
            lines.push(`- ${obs.title}`);
          }
        } else {
          lines.push('');
          lines.push('*No observations yet*');
        }

        lines.push('');
        lines.push('**Status:** Active - summary pending');

        const date = formatSystemLocaleDateTime(session.started_at);
        lines.push(`**Date:** ${date}`);
      } else {
        lines.push(`**${session.status.charAt(0).toUpperCase() + session.status.slice(1)}**`);
        lines.push('');

        if (session.user_prompt) {
          lines.push(`**Request:** ${session.user_prompt}`);
        }

        lines.push('');
        lines.push(`**Status:** ${session.status} - no summary available`);

        const date = formatSystemLocaleDateTime(session.started_at);
        lines.push(`**Date:** ${date}`);
      }

      lines.push('');
    }

    return {
      content: [{
        type: 'text' as const,
        text: lines.join('\n')
      }]
    };
  }

  async getTimelineByQuery(args: any): Promise<any> {
    const normalized = this.normalizeParams(args);
    const { query, mode, limit = 5, project, projects, platformSource, dateRange } = normalized;

    if (mode !== 'interactive') {
      return this.timeline(args);
    }

    const branchScope = await this.branchScopeFor(normalized.branchHead);
    const { results, keywordFallback } = await this.searchTimelineAnchors(query, { project, projects, platformSource, dateRange, ...(branchScope && { branchScope }) }, limit);

    if (results.length === 0) {
      return {
        ...(keywordFallback && { keywordFallback }),
        content: [{
          type: 'text' as const,
          text: `${keywordFallback ? KEYWORD_FALLBACK_NOTICE + '\n' : ''}No observations found matching "${query}". Try a different search query.`
        }]
      };
    }

    const lines: string[] = [];
    if (keywordFallback) lines.push(KEYWORD_FALLBACK_NOTICE);
    lines.push(`# Timeline Anchor Search Results`);
    lines.push('');
    lines.push(`Found ${results.length} observation(s) matching "${query}"`);
    lines.push('');
    lines.push(`To get timeline context around any of these observations, use the \`get_context_timeline\` tool with the observation ID as the anchor.`);
    lines.push('');
    lines.push(`**Top ${results.length} matches:**`);
    lines.push('');

    for (let i = 0; i < results.length; i++) {
      const obs = results[i];
      const title = obs.title || `Observation #${obs.id}`;
      const date = formatSystemLocaleDateTime(epochMs(obs.created_at_epoch));
      const type = obs.type ? `[${obs.type}]` : '';

      lines.push(`${i + 1}. **${type} ${title}**`);
      lines.push(`   - ID: ${obs.id}`);
      lines.push(`   - Date: ${date}`);
      if (obs.subtitle) {
        lines.push(`   - ${obs.subtitle}`);
      }
      lines.push('');
    }

    return {
      ...(keywordFallback && { keywordFallback }),
      content: [{
        type: 'text' as const,
        text: lines.join('\n')
      }]
    };
  }
}
