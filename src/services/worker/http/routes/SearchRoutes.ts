
import express, { Request, Response } from 'express';
import * as fs from 'fs';
import path from 'path';
import { z } from 'zod';
import { SearchManager } from '../../SearchManager.js';
import { meaningSearchResultNotice } from '../../../../ui/meaning-search-state.js';
import type { SearchTelemetryEnvelope } from '../../SearchManager.js';
import { parseSearchRecencyWindowMs, SEARCH_CATEGORIES, SEARCH_CONSTANTS } from '../../search/types.js';
import { KNOWN_OBSERVATION_TYPES } from '../../../../ui/memory-search-contract.js';
import { BaseRouteHandler } from '../BaseRouteHandler.js';
import { AppError } from '../../../server/ErrorHandler.js';
import { hasForwardedClientHeaders, hasLoopbackHostHeader, isLocalhost } from '../../../../server/middleware/request-auth-helpers.js';
import { DATE_ONLY_PATTERN } from '../../../../shared/local-date-bound.js';
import { assertDateOrder, isCalendarDatePrefix, resolveDateBound, wholePeriodDay } from '../../../../shared/date-bounds.js';
import { epochMs } from '../../../../shared/epoch-ms.js';
import { MAX_LISTING_OFFSET } from '../../../../shared/listing-offset-cap.js';
import { scopedProjects } from '../../../sqlite/project-read-keys.js';
import { validateBody } from '../middleware/validateBody.js';
import { requireLocalhost } from '../middleware.js';
import { isTrustedMediaRead } from './MediaRoutes.js';
import { isTranscriptArchiveEnabled } from '../../../../shared/archived-turn.js';
import { projectReadKeysFor } from '../../search/project-where-filter.js';
import { readArchivedTurn, searchArchivedEvents } from '../../../sqlite/transcript-archive.js';
import { otherBranchesOutsideHistory } from '../../../git/branch-visibility.js';
import { formatTranscriptMatches } from '../../../../shared/transcript-archive-format.js';
import { isForeignBrowserRead, isForeignLoopbackBrowserWrite, isOwnViewerOrigin } from './SettingsRoutes.js';
import { logger } from '../../../../utils/logger.js';
import { AGENT_SEARCH_HEADER, readAgentSearchHeader } from '../../../../shared/agent-search-caller.js';
import { stripMemoryTags } from '../../../../utils/tag-stripping.js';
import { HOOK_TIMEOUTS } from '../../../../shared/hook-constants.js';
import { createTimelineDateFormatters, formatLocalIsoDay } from '../../../../shared/timeline-formatting.js';
import {
  SEMANTIC_CONTEXT_MAX_LIMIT,
  SEMANTIC_CONTEXT_MAX_QUERY_CHARS,
  SEMANTIC_CONTEXT_MIN_QUERY_CHARS,
  prepareSemanticInjectQuery,
  renderSemanticContext,
  unwrapLeadingFieldLabel,
} from '../../../../shared/semantic-context.js';
import { hasContextMemory } from '../../../context/ObservationCompiler.js';
import { observationsForInjection } from '../../../context/ManualMemory.js';
import { decisionProviderFromSettings, normalizeDecisionProviderName } from '../../../decision/DecisionProvider.js';
import { rerankObservations } from '../../../decision/reranker.js';
import { retrieveWithDecisionProvider, universeCapsHit, UNIVERSE_OBSERVATIONS, UNIVERSE_SESSIONS } from '../../decision-memory-retrieval.js';
import { DREX_OBSERVATION_QUESTION, DREX_SESSION_QUESTION } from '../../drex-memory-retrieval.js';
import { filterToActiveModeIds, loadContextConfig } from '../../../context/ContextConfigLoader.js';
import { ModeManager } from '../../../domain/ModeManager.js';
import { platformModeId } from '../../session/session-mode.js';
import { observerHealthWarning, withObserverHealthWarning } from '../../../context/ContextBuilder.js';
import type { ContextInjectStats } from '../../../context/ContextBuilder.js';
import {
  ALL_PLATFORM_SOURCES_CACHE_KEY,
  contextCacheKeys,
  fillContextPlaceholders,
  type ContextCacheKeys,
} from '../../../../shared/context-cache.js';
import type { ContextCacheService, ContextVariantRender } from '../../ContextCacheService.js';
import { ContextReadPausedError, ContextReadTimeoutError, slowContextReadFields, type ContextReadWorkerClient } from '../../../context/ContextReadWorkerClient.js';
import type { WorkStateEntry } from '../../../sqlite/work-state.js';

interface ContextInjectRequest {
  projects: string[];
  checkoutProjects?: string[];
  platformSource: string | undefined;
  forHuman: boolean;
  full: boolean;
  cwd?: string;
  /** The project's own mode, resolved by requestProjectModeId. Absent means the global mode. */
  projectMode?: string;
  /** The asking host session, excluded when the prior reply is chosen. */
  sessionId?: string;
  /** "Include last message" for this render; false for any block that may be cached. */
  includePriorMessage: boolean;
  reserveChars?: number;
  /** The person's standing rules. Left out of any block that may be cached: which rules a session still needs is its own. */
  standingRules?: RuleSectionInput;
  /** A compaction note in place of the open work-state lists, and the length the whole block may have with it. */
  compactionNote?: { text: string; maxBodyChars: number };
  /** The asking checkout's branch, as its hook read it; null shows every branch's memory. */
  branchHead: BranchHead | null;
}

interface ContextInjectRender {
  /** Which of the offered standing rules the body carries. */
  shownStandingRuleIndexes?: number[];
  /** The block with its time placeholders. */
  body: string;
  stats: ContextInjectStats | null;
  cacheable: boolean;
  readKeys?: string[];
}
import {
  buildWorkStateContextSection,
  COMPACTION_NOTE_WORK_STATE_HEADING,
  WORK_STATE_SECTION_CHARACTER_LIMIT,
} from '../../../context/sections/WorkStateRenderer.js';
import { buildCompactionNote } from '../../../../shared/compaction-note.js';
import {
  MATCHED_RULES_HEADING,
  readActiveSavedRules,
  ruleLine,
  selectMatchingRules,
  selectStandingRules,
  SessionRuleStore,
  STANDING_RULES_HEADING,
} from '../../../context/RulesContextRenderer.js';
import { fitRuleSection, type RuleSectionInput } from '../../../context/RuleSection.js';
import type { SavedRule } from '../../../work-view/my-rules.mjs';
import { parseRulesInjectMode } from '../../../../shared/rules-inject-mode.js';
import { homeRelativePath, myRulesFilePath } from '../../../../shared/claude-code-rules-import.js';
import { isWorkStateEnabled } from '../../../../shared/work-state-setting.js';
import { isWelcomeHintEnabled } from '../../../../shared/welcome-hint-setting.js';
import { SettingsDefaultsManager } from '../../../../shared/SettingsDefaultsManager.js';
import { RUNTIME_SKILLS } from '../../../../shared/runtime-skills.js';
import { getViewerBaseUrl } from '../../../../shared/worker-utils.js';
import { DATA_DIR, USER_SETTINGS_PATH } from '../../../../shared/paths.js';
import { readObserverHealth } from '../../../../shared/observer-health.js';
import { replayObserver } from '../../../history-import/observer-replay.js';
import type { ConversationObserverCall } from '../../conversation-observation.js';
import { currentUserSettingsSaveCount } from '../../../../shared/context-invalidation.js';
import { getProjectContext, getProjectContextWithRoot } from '../../../../utils/project-name.js';
import { isProjectExcluded } from '../../../../utils/project-filter.js';
import type { ObservationSearchResult, SessionSummarySearchResult } from '../../../sqlite/types.js';
import { captureEvent } from '../../../telemetry/telemetry.js';
import { telemetryBuffer } from '../../../telemetry/buffer.js';
import { proTrialLine } from '../../../../shared/pro-promo.js';
import { CONTEXT_OUTPUT_LIMIT } from '../../../context/ContextBudget.js';
import { fetchTeamBrief, formatTeamBrief, teamBrainConnection, teamBriefReserveChars } from '../../../../shared/teambrain.js';
import { teamBriefOn } from '../../../../shared/folder-context.js';
import { ProgressiveMemorySearch } from '../../ProgressiveMemorySearch.js';
import { progressiveSearchToolResult, progressiveSearchToolError, type ProgressiveSearchInput } from '../../../../shared/progressive-search.js';
import { parseProjectList } from '../../../../shared/project-list.js';
import type { ModeConfig } from '../../../domain/types.js';
import type { ContextConfig } from '../../../context/types.js';
import { readProjectModeId } from '../../../../utils/project-mode-file.js';
import { withGstackTypes } from '../../../context/context-modes.js';
export { withTypesOf } from '../../../context/context-modes.js';
import { isValidModeId } from '../../../domain/mode-validation.js';
import { branchHeadBody, parseBranchHead, type BranchHead } from '../../../../utils/git-head.js';
import { CONVERSATION_OBSERVATION_TYPE_IDS } from '../../../../shared/conversation-observation-types.js';

const ONBOARDING_EXPLAINER_PATH: string = path.resolve(__dirname, '../skills', RUNTIME_SKILLS.howItWorks, 'onboarding-explainer.md');

// Read on first request, not at import. Hook processes share this module but
// never serve the onboarding explainer, so caching at import made every hook
// spawn read the file and log a boot line for nothing (#3665).
let onboardingExplainerCache: { text: string | null } | undefined;

function getOnboardingExplainer(): string | null {
  if (onboardingExplainerCache) {
    return onboardingExplainerCache.text;
  }
  let text: string | null;
  try {
    text = fs.readFileSync(ONBOARDING_EXPLAINER_PATH, 'utf-8');
    logger.debug('SYSTEM', 'Cached onboarding explainer on first request', {
      path: ONBOARDING_EXPLAINER_PATH,
      bytes: Buffer.byteLength(text, 'utf-8'),
    });
  } catch (error: unknown) {
    logger.debug('SYSTEM', 'Onboarding explainer not present, /api/onboarding/explainer will 404', {
      path: ONBOARDING_EXPLAINER_PATH,
      message: error instanceof Error ? error.message : String(error),
    });
    text = null;
  }
  onboardingExplainerCache = { text };
  return text;
}

// TTL-cached settings reader. handleContextInject runs on every hook callback
// (PostToolUse fires after every Read/Edit), so re-parsing settings.json from
// disk on every request would mean a sync read per tool call. 5s is short
// enough that toggling CLAUDE_MEM_WELCOME_HINT_ENABLED is responsive in
// practice and long enough to absorb hook bursts.
const SETTINGS_CACHE_TTL_MS = 5000;

/** Bound on the session-start pull when sync's Realtime channel is not live. */

const WELCOME_HINT_TEMPLATE = `# claude-mem status

This project has no memory yet. This session will seed it.

Memory injection starts on your second session in a project.

\`/learn-codebase\` is available if the user wants to front-load the entire repo into memory in a single pass (~5 minutes on a typical repo, optional). Otherwise memory builds passively as work happens.

Live activity: {viewer_url}{pro_trial_line}
How it works: \`/how-it-works\`

This message disappears once the first observation or session summary lands.
`;

// Time kept back from the hook's budget for the keyword fallback after search
// by meaning gives up: the FTS5 read, rendering, and the response reaching the hook.
// Measured 2026-12-07 on a 6.4 GB database: the fallback read took 7.6 ms at
// p50, 59 ms at p90 and 291 ms at most (a cold first read), so 500 ms covers
// the slowest read with room for rendering. It equals the hook's own
// SESSION_INIT_MIN_REMAINING_TIMEOUT_MS, the least budget it starts a call with.
const SEMANTIC_CONTEXT_FALLBACK_RESERVE_MS = 500;

// Drex retrieval's budget when the caller names none. The prompt hook always
// sends budgetMs; this keeps another caller inside the hook's default 10 s.
const DREX_RETRIEVAL_DEFAULT_BUDGET_MS = 8_000;
const CONTEXT_INJECT_TEAM_BRIEF_TIMEOUT_MS = 2_000;

const archiveTurnSchema = z.object({
  project: z.string().trim().min(1).max(512),
  sessionDbId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  promptNumber: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  cursor: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  question: z.string().trim().min(1).max(2_000),
  platformSource: z.string().trim().min(1).max(128).optional(),
  headRepo: z.string().optional(),
  headBranch: z.string().optional(),
  headSha: z.string().optional(),
  headRefs: z.string().optional(),
}).strict();

const reobserveSchema = archiveTurnSchema.omit({ promptNumber: true, platformSource: true }).extend({
  question: z.string().trim().min(1).max(512),
  sessionDbId: archiveTurnSchema.shape.sessionDbId.optional(),
  from: archiveTurnSchema.shape.promptNumber.optional(),
  to: archiveTurnSchema.shape.promptNumber.optional(),
  apply: z.boolean().optional(),
}).strict();

// `claude-mem observer dream --apply`: the CLI's own arguments, checked again by
// dreamFromArchive's parser, so the worker applies them with the configured observer.
const dreamSchema = z.object({
  args: z.array(z.string().max(1_024)).min(1).max(24),
  checkoutPath: z.string().min(1).max(4_096).optional(),
}).strict();

// Fail closed for observation-only filters and new filters until the archive
// can honor them. Never add source material to exports, hooks or the viewer.
const archiveSearchKeys = new Set([
  'query', 'project', 'projects', 'platformSource', 'platform_source', 'includeTranscripts',
  'type', 'format', 'deep', 'offset', 'limit', 'orderBy', 'headRepo', 'headBranch', 'headSha', 'headRefs',
  'dateStart', 'dateEnd', 'date_start', 'date_end', 'date_from', 'date_to',
]);

const semanticContextSchema = z.object({
  q: z.string().optional(),
  project: z.string().optional(),
  // Every key the checkout reads (gate P2-5); a list, or comma-separated.
  projects: z.union([z.array(z.string()), z.string()]).optional(),
  limit: z.union([z.string(), z.number()]).optional(),
  format: z.string().optional(),
  platformSource: z.string().optional(),
  platform_source: z.string().optional(),
  cwd: z.string().optional(),
  // How long the hook will wait for this reply, relative so the worker can apply
  // it on its own clock (a remote CLAUDE_MEM_WORKER_URL may have clock skew). The
  // hook never waits longer than its session-init ceiling, so a larger value is invalid.
  budgetMs: z.number().int().nonnegative().max(HOOK_TIMEOUTS.SESSION_INIT_REQUEST_MAX).optional(),
  includeScores: z.boolean().optional(),
}).passthrough();

// A remote checkout root is a lexical anchor for files only. Never use it
// for filesystem access or let an unrelated root reinterpret the paths.
function clientRuleRoot(cwd: string, root?: string): string {
  if (!root) return cwd;
  const paths = /^[a-z]:[\\/]/i.test(cwd) ? path.win32 : path.posix;
  if (!paths.isAbsolute(root) || !paths.isAbsolute(cwd)) return cwd;
  const relative = paths.relative(root, cwd);
  return relative === '..' || relative.startsWith('..' + paths.sep) || paths.isAbsolute(relative) ? cwd : root;
}

// No list or length limits of its own: the worker's JSON body limit bounds the
// request, and a cut list would silently skip the rules for the files left out.
const matchingRulesSchema = z.object({
  q: z.string().optional(),
  files: z.array(z.string()).optional(),
  project: z.string().optional(),
  projects: z.union([z.array(z.string()), z.string()]).optional(),
  cwd: z.string().optional(),
  repoRoot: z.string().optional(),
  sessionId: z.string().optional(),
  contextRestarted: z.boolean().optional(),
  transient: z.boolean().optional(),
  reserveChars: z.number().int().nonnegative().optional(),
}).passthrough();

/** The checkout a request's rules are for. */
interface RuleCheckout {
  projects: string[];
  repoRoot?: string;
  /** The checkout is on the worker's own disk, so the agent can read the worker's files too. */
  isOnWorkerDisk: boolean;
}

/** The standing rules one session-start request offers, and the session that gets them. */
interface OfferedStandingRules {
  rules: SavedRule[];
  section: RuleSectionInput;
  sessionId: string | undefined;
}

/**
 * The project's own mode for one context request, when `.claude-mem.json`
 * picks one. The hook sends that choice as `projectMode`, so a worker on
 * another computer never needs the folder; without it the worker reads `cwd`
 * itself. Undefined means the global mode.
 */
export function requestProjectModeId(cwd: string | undefined, sentProjectMode: string | undefined): string | undefined {
  if (sentProjectMode === undefined) return readProjectModeId(cwd);
  // An empty value is the hook saying its checkout picked no mode.
  return isValidModeId(sentProjectMode) ? sentProjectMode : undefined;
}

/** Whether a project's mode builds; resolveMode falls back to the global mode when it doesn't. */
export function projectModeLoads(modeId: string): boolean {
  return ModeManager.getInstance().resolveMode(modeId).id === modeId;
}

/**
 * The modes session-start context uses. Without a project mode, the global
 * mode, widened by the GStack mode's types unless it already records them:
 * ingest switches any such session to GStack when it runs a GStack command.
 * That widened global is also what the shared Rules + Tools file describes, so
 * every render writes the same file; a project's own mode adds its own legend
 * line to its startup block. A platform with its own mode (iMessage chats are
 * recorded in group-chat) reads that mode when the project picked none, plus
 * what the widened global recorded before. The global mode itself never changes.
 */
export function contextModeOptions(projectModeId: string | undefined, platformSource?: string): {
  mode?: ModeConfig;
  globalMode: ModeConfig;
  config: ContextConfig;
} {
  const modes = ModeManager.getInstance();
  const global = modes.getActiveMode();
  // The render takes its icons and legend from the mode it is given, so it
  // gets the global mode with the GStack types added, never the bare global.
  const globalMode = withGstackTypes(global);
  if (!projectModeId) {
    const platformMode = platformModeId(platformSource);
    const mode = platformMode ? modes.resolveMode(platformMode) : global;
    if (mode.id !== global.id) return { mode, globalMode, config: loadContextConfig(mode, [globalMode]) };
  }
  const mode = projectModeId ? modes.resolveMode(projectModeId) : globalMode;
  // A project whose mode is the global one reads the same widened mode.
  const renderMode = mode.id === global.id ? globalMode : mode;
  if (renderMode === global) return { globalMode, config: loadContextConfig() };
  return { mode: renderMode, globalMode, config: loadContextConfig(renderMode) };
}

export class SearchRoutes extends BaseRouteHandler {
  private progressiveSearch?: ProgressiveMemorySearch;
  /** The worker's configured observer (SessionManager.getConversationObserver). An applied replay uses it and nothing else. */
  private configuredObserver: () => ConversationObserverCall | null | undefined = () => null;
  /** Set by the worker: an agent's memory search that found nothing is a top-of-mind miss (TopOfMindRoutes.recordAgentMiss). */
  private emptyAgentSearch: (query: string, project: string | undefined) => void = () => {};
  private cachedSettings: ReturnType<typeof SettingsDefaultsManager.loadFromFile> | null = null;
  private cachedSettingsAt = 0;
  private cachedSettingsSaveCount = -1;
  private readonly sessionRules = new SessionRuleStore();
  // Scope this cache to the route instance so separate server/test instances do
  // not inherit each other's positive memory state through shared modules.
  private readonly projectsKnownNonEmpty = new Set<string>();
  private projectsKnownNonEmptyGeneration: number | undefined;

  constructor(
    private searchManager: SearchManager,
    // Records each live SessionStart render so the hook can read it from disk
    // next time (liveness plan, Phase 6). Null in tests and tools that only
    // need the route.
    private contextCache: (Pick<ContextCacheService, 'recordLiveRender' | 'removalGenerationNow' | 'warmVariant'> & Partial<Pick<ContextCacheService, 'invalidationGenerationNow' | 'beginRenderSequence'>>) | null = null,
    // Cloud sync's pull loop (null when sync is off). Structural so tests can stub it.
    private syncClient: { pullOnce(options?: { timeoutMs?: number }): Promise<void>; isSocketLive(): boolean } | null = null,
    private contextReader: ContextReadWorkerClient | null = null,
    private readonly publicViewerUrl = '',
  ) {
    super();
  }

  private getCachedSettings(): ReturnType<typeof SettingsDefaultsManager.loadFromFile> {
    const now = Date.now();
    // A settings save (SettingsRoutes) invalidates the snapshot immediately.
    const saveCount = currentUserSettingsSaveCount();
    if (this.cachedSettings && now - this.cachedSettingsAt < SETTINGS_CACHE_TTL_MS && this.cachedSettingsSaveCount === saveCount) {
      return this.cachedSettings;
    }
    // Keep env overrides out of the cache so toggles remain request-local and
    // tests do not inherit a transient process.env value for the next 5 seconds.
    this.cachedSettings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH, false);
    this.cachedSettingsAt = now;
    this.cachedSettingsSaveCount = saveCount;
    return this.cachedSettings;
  }

  /**
   * "Include last message", env first like every setting (applyEnvOverrides):
   * the hook and the renderer both read it that way, so a file-only read here
   * missed an env-only setting and the asking session was not excluded.
   */
  private showLastMessageEnabled(): boolean {
    return (process.env.CLAUDE_MEM_CONTEXT_SHOW_LAST_MESSAGE
      ?? this.getCachedSettings().CLAUDE_MEM_CONTEXT_SHOW_LAST_MESSAGE) === 'true';
  }

  private async projectsHaveObservations(
    sessionStore: ReturnType<SearchManager['getSessionStore']>,
    projects: string[],
    platformSource?: string,
  ): Promise<boolean> {
    const removalGeneration = this.contextCache?.removalGenerationNow();
    if (removalGeneration !== this.projectsKnownNonEmptyGeneration) {
      this.projectsKnownNonEmpty.clear();
      this.projectsKnownNonEmptyGeneration = removalGeneration;
    }
    const cacheKey = platformSource ? `${platformSource}\0${projects.join('\0')}` : projects.join('\0');
    if (removalGeneration !== undefined && this.projectsKnownNonEmpty.has(cacheKey)) {
      return true;
    }
    const hasObservations = this.contextReader
      ? await this.contextReader.hasObservations(projects, platformSource)
      : hasContextMemory(sessionStore, projects, platformSource);
    if (hasObservations) {
      // The read awaited the context reader: a delete that landed meanwhile
      // makes this positive stale, so only remember it for the same generation.
      if (removalGeneration !== undefined && removalGeneration === this.contextCache?.removalGenerationNow()) {
        this.projectsKnownNonEmpty.add(cacheKey);
      }
      return true;
    }
    return false;
  }

  private async readWorkStateEntries({ projects, checkoutProjects }: ContextInjectRequest): Promise<WorkStateEntry[]> {
    const store = this.searchManager.getSessionStore();
    if (this.contextReader) return this.contextReader.workState(projects, store.getLocalSyncDeviceId(), checkoutProjects);
    return store.getWorkStateEntries(projects, undefined, checkoutProjects);
  }

  getMeaningSearchStatus() {
    return this.searchManager.getMeaningSearchStatus();
  }

  setupRoutes(app: express.Application): void {
    app.get('/api/search/status', this.wrapHandler(async (req: Request, res: Response) => {
      if (isForeignBrowserRead(req, origin => isOwnViewerOrigin(req, origin, this.publicViewerUrl))) {
        res.status(403).json({ error: 'Search status is only available to the worker\'s own viewer' });
        return;
      }
      res.json(await this.getMeaningSearchStatus());
    }));
    // This can start the first download of the model and its runtime.
    app.post('/api/search/backfill', this.wrapHandler(async (req: Request, res: Response) => {
      if (isForeignLoopbackBrowserWrite(req)) {
        res.status(403).json({ error: 'Index builds from a different localhost origin are not allowed' });
        return;
      }
      res.json(await this.searchManager.startMeaningSearchBackfill());
    }));
    // One telemetry site for every /api/search* endpoint (unified + dedicated
    // variants), so search adoption is not undercounted. Properties are the
    // endpoint name (OUR route segment, bounded to a known enum), outcome, and
    // latency — never query text (see docs/public/telemetry.mdx).
    const KNOWN_SEARCH_ENDPOINTS = new Set([
      'unified', 'observations', 'by-file',
    ]);
    app.use('/api/search', (req: Request, res: Response, next: express.NextFunction) => {
      const searchStartedAt = Date.now();
      const segment = req.path === '/' ? 'unified' : req.path.slice(1).split('/')[0];
      const endpoint = KNOWN_SEARCH_ENDPOINTS.has(segment) ? segment : 'other';
      res.once('finish', () => {
        // res.locals.searchTelemetry is the retrieval-quality envelope
        // (result_count, search_strategy, vector_available, fallback_reason)
        // populated by SearchManager.search() and stashed by the handler —
        // counts/booleans/enums only, never response-body introspection.
        captureEvent('search_performed', {
          endpoint,
          outcome: res.statusCode < 400 ? 'ok' : 'error',
          duration_ms: Date.now() - searchStartedAt,
          ...(res.locals.searchTelemetry ?? {}),
        });
      });
      next();
    });

    // context_injected is captured inside handleContextInject so the event can
    // carry the depth/economics stats computed during generation.

    app.get('/api/search', this.handleUnifiedSearch.bind(this));
    app.post('/api/transcript/reobserve', requireLocalhost, validateBody(reobserveSchema), this.handleReobserve.bind(this));
    app.post('/api/transcript/dream', requireLocalhost, validateBody(dreamSchema), this.handleDream.bind(this));
    app.post('/api/transcript/turn', requireLocalhost, validateBody(archiveTurnSchema), this.handleArchivedTurn.bind(this));
    app.post('/api/dumb-search', this.handleDumbSearch.bind(this));
    app.get('/api/timeline', this.handleUnifiedTimeline.bind(this));

    app.get('/api/search/observations', this.handleSearchObservations.bind(this));
    app.get('/api/search/by-file', this.handleSearchByFile.bind(this));

    app.get('/api/context/recent', this.handleGetRecentContext.bind(this));
    app.get('/api/context/preview', this.handleContextPreview.bind(this));
    app.get('/api/context/inject', this.handleContextInject.bind(this));
    app.post('/api/context/semantic', validateBody(semanticContextSchema), this.handleSemanticContext.bind(this));
    app.post('/api/context/rules', validateBody(matchingRulesSchema), this.handleMatchingRules.bind(this));
    app.get('/api/onboarding/explainer', this.handleOnboardingExplainer.bind(this));

    app.get('/api/timeline/by-query', this.handleGetTimelineByQuery.bind(this));
  }

  private handleUnifiedSearch = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    // Mutable telemetry sink: SearchManager.search() fills it with the
    // retrieval-quality envelope; the /api/search middleware spreads it into
    // search_performed on response finish. Stashed before the await so the
    // envelope survives even if response serialization fails afterwards.
    const searchTelemetry: SearchTelemetryEnvelope = {};
    res.locals.searchTelemetry = searchTelemetry;
    const args = this.searchArgsFromRequest(req);
    if (args.includeTranscripts !== undefined && !['true', 'false'].includes(args.includeTranscripts)) {
      throw new AppError('includeTranscripts must be true or false', 400, 'INVALID_SEARCH_REQUEST');
    }
    const viewer = args.format === 'json' && args.viewer === 'true';
    if (viewer) {
      args.limit ??= SEARCH_CONSTANTS.DEFAULT_LIMIT;
      if (Number(args.offset ?? 0) + Number(args.limit) > MAX_LISTING_OFFSET + 1) {
        throw new AppError(`Search exceeds the ${MAX_LISTING_OFFSET}-result window per kind. Narrow the search with filters.`, 400, 'INVALID_PAGINATION');
      }
    }
    if (viewer && args.obs_other === 'true') {
      // Other covers custom types, including types whose records have never been loaded by the viewer.
      const other = (this.searchManager.getSessionStore().db.query('SELECT DISTINCT type FROM observations').all() as { type: string }[])
        .map(row => row.type).filter(type => !KNOWN_OBSERVATION_TYPES.has(type));
      const selected: unknown[] = Array.isArray(args.obs_type) ? args.obs_type
        : typeof args.obs_type === 'string' ? args.obs_type.split(',').map((type: string) => type.trim()) : [];
      args.obs_type = [...selected.filter(type => typeof type === 'string' && type.length > 0), ...other];
      if (!args.obs_type.length) {
        const types = (Array.isArray(args.type) ? args.type : [args.type])
          .flatMap((value: unknown) => typeof value === 'string' ? value.split(',').map(type => type.trim()).filter(Boolean) : []);
        const remaining = SEARCH_CATEGORIES.filter(type => type !== 'observations' && (!types.length || types.includes('all') || types.includes(type)));
        if (!remaining.length) {
          res.json({ observations: [], sessions: [], prompts: [], query: args.query || '', totalResults: 0 });
          return;
        }
        args.type = remaining;
      }
    }
    if (viewer) {
      res.json(await this.searchManager.search(args, searchTelemetry, { viewer }));
      return;
    }
    const rerank = this.searchRerank(req, args);
    const result = rerank
      ? await this.searchManager.search(args, searchTelemetry, { rerank })
      : await this.searchManager.search(args, searchTelemetry);
    const { state, indexed, total } = await this.searchManager.getMeaningSearchStatus();
    const meaningSearch = { state, indexed, total };
    const notice = meaningSearchResultNotice(meaningSearch, result.keywordFallback === true);
    const [first, ...remaining] = result.content ?? [];
    const content = notice && first?.type === 'text'
      ? [{ ...first, text: `${notice}\n${first.text}` }, ...remaining]
      : result.content;
    const transcriptEvents = result.isError ? [] : await this.archiveMatches(req, args, searchTelemetry.result_count);
    if (!result.isError && searchTelemetry.result_count === 0 && transcriptEvents.length === 0) this.noteEmptyAgentSearch(req, args);
    if (transcriptEvents.length) {
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ...result, meaningSearch, transcriptEvents,
        ...(content && { content: [...content, { type: 'text', text: formatTranscriptMatches(transcriptEvents) }] }),
      });
      return;
    }
    res.json({ ...result, content, meaningSearch });
  });

  private async archiveProjects(req: Request, args: Record<string, any>): Promise<string[]> {
    if (!req.socket || !isTrustedMediaRead(req) || typeof args.project !== 'string' || !args.project.trim()) return [];
    const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
    if (!isTranscriptArchiveEnabled(settings)) return [];
    const head = parseBranchHead(args.headRepo, args.headBranch, args.headSha, args.headRefs);
    // Transcript events do not carry commit stamps. Never widen a scoped read:
    // any other branch outside HEAD's history closes it, even one whose
    // changes already landed, since that judgment compares content only.
    if (!head && (args.headRepo || args.headBranch || args.headSha)) return [];
    if (head && await otherBranchesOutsideHistory(head, settings.CLAUDE_MEM_BRANCH_SCOPED_MEMORY)) return [];
    // Resolve aliases of the single named project, never an arbitrary projects list.
    const projects = projectReadKeysFor(this.searchManager.getSessionStore(), args.project.trim(), undefined);
    if (projects.some(key => isProjectExcluded(key, settings.CLAUDE_MEM_EXCLUDED_PROJECTS))) return [];
    return projects;
  }

  private async archiveMatches(req: Request, args: Record<string, any>, count?: number) {
    if (args.includeTranscripts === 'false' || (count !== 0 && args.includeTranscripts !== 'true')
      || typeof args.query !== 'string' || !/[\p{L}\p{N}]/u.test(args.query)
      || args.offset || args.deep === 'true' || args.format === 'export'
      || (args.type !== undefined && args.type !== 'all')
      || Object.keys(args).some(key => !archiveSearchKeys.has(key))) return [];
    const projects = await this.archiveProjects(req, args);
    if (!projects.length) return [];
    const start = args.dateStart ?? args.date_start ?? args.date_from;
    const end = args.dateEnd ?? args.date_end ?? args.date_to;
    try {
      return searchArchivedEvents(this.searchManager.getSessionStore().db, {
        projects, query: args.query, platformSource: args.platformSource,
        limit: Math.min(args.limit ?? 5, 5),
        dateStart: start ? resolveDateBound(start, 'start') : undefined,
        dateEnd: end ? resolveDateBound(end, 'end') : undefined,
      });
    } catch {
      // A missing or damaged optional archive must not break ordinary recall.
      logger.warn('SEARCH', 'Could not search the local transcript archive');
      return [];
    }
  }

  /** Set by the worker once top of mind's routes exist: an agent's empty memory search is recorded as a miss. */
  setEmptyAgentSearchListener(listener: (query: string, project: string | undefined) => void): void {
    this.emptyAgentSearch = listener;
  }

  /**
   * An agent's own memory search (the MCP search tool sends AGENT_SEARCH_HEADER
   * with its checkout project) that found nothing, not even in the transcript
   * archive: a miss for top of mind, after the reply is on its way. A later
   * page that is empty is not a miss, and neither is a hook's lookup or the viewer.
   */
  private noteEmptyAgentSearch(req: Request, args: Record<string, any>): void {
    const agent = readAgentSearchHeader(req.get?.(AGENT_SEARCH_HEADER));
    if (!agent) return;
    if (typeof args.query !== 'string' || !args.query.trim() || Number(args.offset ?? 0) > 0 || args.deep === 'true') return;
    const query = args.query;
    const project = agent.project ?? (typeof args.project === 'string' && args.project.trim() ? args.project.trim() : undefined);
    setImmediate(() => {
      try { this.emptyAgentSearch(query, project); }
      catch (error) { logger.debug('SEARCH', 'An empty agent search could not be recorded for top of mind', { error: error instanceof Error ? error.message : String(error) }); }
    });
  }

  /** Set by the worker once its session routes exist: applying a replay sends through this observer. */
  setConfiguredObserver(configured: () => ConversationObserverCall | null | undefined): void {
    this.configuredObserver = configured;
  }

  private replayObserverFor() {
    return replayObserver({
      db: () => this.searchManager.getSessionStore().db,
      configured: () => this.configuredObserver(),
      settings: () => SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH),
      readHealth: () => readObserverHealth(),
    });
  }

  /** One applied replay at a time; a preview never calls a model. */
  private async runReplay(res: Response, args: string[], apply: boolean, extra: { embeddings?: boolean; checkoutPath?: string } = {}) {
    const { dreamFromArchive, DreamError } = await import('../../../../cli/observer-dream.js');
    if (apply && this.reobserving) {
      res.status(409).json({ error: 'A replay is already running on your observer.' });
      return;
    }
    if (apply) this.reobserving = true;
    try {
      const result = await dreamFromArchive(args, {
        dbPath: this.searchManager.getSessionStore().db.filename,
        settingsPath: USER_SETTINGS_PATH,
        checkoutPath: extra.checkoutPath,
        embeddings: apply && extra.embeddings ? this.searchManager.getReplayEmbeddings() : undefined,
        observer: this.replayObserverFor(),
        isCancelled: () => res.destroyed,
      });
      res.json(result);
    } catch (error) {
      if (error instanceof DreamError) return this.badRequest(res, error.message);
      res.status(503).json({ error: 'Re-observation unavailable. Check the archive and your Claude-Mem observer.' });
    } finally {
      if (apply) this.reobserving = false;
    }
  }

  // An explicitly requested pass runs on the person's configured observer. Never queue or save.
  private reobserving = false;
  private handleReobserve = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.is('application/json') || Object.keys(req.query).length || !(await this.archiveProjects(req, req.body)).length) {
      return this.notFound(res, 'Transcript evidence unavailable for this scope.');
    }
    const { project, question, sessionDbId, from, to, cursor, apply } = req.body as z.infer<typeof reobserveSchema>;
    if ((sessionDbId == null) !== (from == null) || (to != null && (from == null || to < from || to - from >= 16))) {
      return this.badRequest(res, 'Select a project or a session with up to 16 turns.');
    }
    const args = ['--dynamic', '--project=' + project, '--question=' + question];
    if (sessionDbId != null) args.push('--session-db-id=' + sessionDbId, '--from=' + from);
    if (to != null) args.push('--to=' + to);
    if (cursor != null) args.push('--cursor=' + cursor);
    if (apply) args.push('--apply');
    await this.runReplay(res, args, apply === true, { embeddings: true });
  });

  // The CLI's `observer dream --apply`, with its --save. The CLI previews in its own process.
  private handleDream = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    res.setHeader('Cache-Control', 'no-store');
    // The archive routes' loopback boundary: the real socket, no forwarded headers, a loopback Host.
    if (!req.is('application/json') || Object.keys(req.query).length || isForeignLoopbackBrowserWrite(req) ||
        !req.socket || !isTrustedMediaRead(req)) {
      return this.badRequest(res, 'Send the dream arguments from the Claude-Mem CLI.');
    }
    const { args, checkoutPath } = req.body as z.infer<typeof dreamSchema>;
    if (!args.includes('--apply')) return this.badRequest(res, 'Preview a replay with the CLI; the worker only applies one.');
    await this.runReplay(res, args, true, { checkoutPath });
  });

  private handleArchivedTurn = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.is('application/json') || Object.keys(req.query).length) return this.badRequest(res, 'Pass transcript arguments in a JSON request body.');
    const projects = await this.archiveProjects(req, req.body);
    if (!projects.length) return this.notFound(res, 'Transcript turn unavailable for this scope.');
    const { sessionDbId, promptNumber, cursor, question } = req.body;
    let page: ReturnType<typeof readArchivedTurn>;
    try {
      page = readArchivedTurn(this.searchManager.getSessionStore().db, {
        projects, sessionDbId, promptNumber, cursor, limit: 3,
        platformSource: this.getOptionalPlatformSourceFromRequest(req),
      });
    } catch {
      // A decompressor or JSON parser error can include historical text.
      res.status(503).json({ error: 'Could not read the archived turn.' });
      return;
    }
    if (!page.events.length) return this.notFound(res, 'Transcript turn unavailable for this scope.');
    res.json({ ...page, question });
  });

  private handleDumbSearch = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    this.progressiveSearch ??= new ProgressiveMemorySearch(this.searchManager, this.searchManager.getSessionStore());
    const { projects, cwd, ...input } = req.body ?? {};
    // A host that cannot run the project resolver itself (the wire gateway's
    // hidden memory_search) sends its agent's folder instead: search the keys
    // that checkout reads, as /api/context/inject does for a cwd. Resolving it
    // runs `git` there, so another browser page must not choose it.
    let scope = projects;
    if (scope === undefined && input.project === undefined && typeof cwd === 'string' && cwd.trim()) {
      if (isForeignBrowserRead(req)) {
        res.status(403).json({ error: 'Searching by folder from another browser page is not allowed.' });
        return;
      }
      scope = this.contextReader ? await this.contextReader.projectsForCwd(cwd) : getProjectContext(cwd).allProjects;
    }
    try {
      res.json(progressiveSearchToolResult(await this.progressiveSearch.run(input as ProgressiveSearchInput, scope)));
    } catch (error) {
      logger.warn('HTTP', 'Progressive memory search failed', { projectCount: Array.isArray(projects) ? projects.length : projects ? 1 : 0 }, error instanceof Error ? error : new Error(String(error)));
      res.json(progressiveSearchToolError(error));
    }
  });

  private handleUnifiedTimeline = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const result = await this.searchManager.timeline(this.searchArgsFromRequest(req));
    res.json(result);
  });

  private handleSearchObservations = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const result = await this.searchManager.searchObservations(this.searchArgsFromRequest(req));
    res.json(result);
  });

  private handleSearchByFile = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const orchestrator = this.searchManager.getOrchestrator();
    const formatter = this.searchManager.getFormatter();
    const query = this.searchArgsFromRequest(req);
    const rawFilePath = query.filePath ?? query.files;
    const filePath = Array.isArray(rawFilePath)
      ? rawFilePath[0]
      : (query.filePath === undefined && typeof rawFilePath === 'string' && rawFilePath.includes(','))
        ? rawFilePath.split(',')[0].trim()
        : rawFilePath;
    if (typeof filePath !== 'string' || filePath.trim() === '') {
      return this.badRequest(res, 'A non-empty filePath or files parameter is required.');
    }

    // Like search, accept only a checkout head. The worker decides which commits to hide.
    const head = parseBranchHead(query.headRepo, query.headBranch, query.headSha, query.headRefs);
    SearchRoutes.dropBranchHead(query);
    if (head) query.branchScope = await this.searchManager.branchScopeFor(head);
    const { observations, sessions, usedVector, keywordFallback } = await orchestrator.findByFile(filePath, query);
    const totalResults = observations.length + sessions.length;

    if (totalResults === 0) {
      res.json({
        ...(keywordFallback && { keywordFallback }),
        content: [{
          type: 'text' as const,
          text: `${keywordFallback ? 'This search used file matching.\n' : ''}No results found for file "${filePath}"`
        }]
      });
      return;
    }

    const combined: Array<{
      type: 'observation' | 'session';
      data: ObservationSearchResult | SessionSummarySearchResult;
      epoch: number;
      created_at: string;
    }> = [
      ...observations.map((obs: ObservationSearchResult) => ({
        type: 'observation' as const,
        data: obs,
        epoch: epochMs(obs.created_at_epoch),
        created_at: obs.created_at
      })),
      ...sessions.map((sess: SessionSummarySearchResult) => ({
        type: 'session' as const,
        data: sess,
        epoch: epochMs(sess.created_at_epoch),
        created_at: sess.created_at
      }))
    ];

    if (!usedVector) {
      const direction = query.orderBy === 'date_asc' ? 1 : -1;
      combined.sort((a, b) => direction * (a.epoch - b.epoch));
    }

    const lines: string[] = [];
    if (keywordFallback) lines.push('This search used file matching.');
    lines.push(`Found ${totalResults} result(s) for file "${filePath}"`);
    lines.push('');

    const { formatDate, formatTime: clock } = createTimelineDateFormatters();
    let previousDay: string | undefined;
    for (const result of combined) {
      const day = formatDate(result.created_at);
      if (day !== previousDay) {
        if (previousDay !== undefined) lines.push('');
        lines.push(`### ${day}`, '', formatter.formatTableHeader());
        previousDay = day;
      }
      if (result.type === 'observation') {
        lines.push(formatter.formatObservationIndex(result.data as ObservationSearchResult, 0, clock));
      } else {
        lines.push(formatter.formatSessionIndex(result.data as SessionSummarySearchResult, 0, clock));
      }
    }
    lines.push('');

    res.json({
      ...(keywordFallback && { keywordFallback }),
      content: [{
        type: 'text' as const,
        text: lines.join('\n')
      }]
    });
  });

  private handleGetRecentContext = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const result = await this.searchManager.getRecentContext(this.searchArgsFromRequest(req));
    res.json(result);
  });

  private handleContextPreview = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    // The preview renders stored memory (observation text, summaries, timeline),
    // so a co-resident localhost page must not read it. Same read-origin guard
    // as /api/search/status and /api/context/inject: hooks, the CLI and the
    // viewer's same-origin fetch send no foreign browser headers and keep working.
    if (isForeignBrowserRead(req, origin => isOwnViewerOrigin(req, origin, this.publicViewerUrl))) {
      res.status(403).json({ error: 'Context preview is only available to the worker\'s own viewer' });
      return;
    }
    const projectName = req.query.project as string;
    const platformSource = this.getOptionalPlatformSourceFromRequest(req);

    if (!projectName) {
      this.badRequest(res, 'Project parameter is required');
      return;
    }

    const { generateContext } = await import('../../../context-generator.js');

    const cwd = `/preview/${projectName}`;

    const contextText = await generateContext(
      {
        session_id: 'preview-' + Date.now(),
        cwd: cwd,
        projects: [projectName],
        // The preview cwd is made up from the request, so it never picks a
        // branch: no git runs for it and every memory shows.
        branchScope: null,
        ...(platformSource ? { platformSource } : {})
      },
      true,
      { execution: this.contextReader ? 'worker' : 'inline', reader: this.contextReader ?? undefined }
    );

    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.send(contextText);
  });

  /**
   * The reader deadline (#5374) is expected on a slow database, and the client
   * already opened a new reader: answer 500 with a warning, not an
   * error-tracking exception. A read paused behind earlier ones that are
   * still stuck (#7399) is a warning too, with 503. Returns false for any other error.
   */
  private answerContextReadTimeout(res: Response, error: unknown, context: Record<string, unknown>): boolean {
    if (error instanceof ContextReadPausedError) {
      logger.warn('HTTP', 'Context injection failed: this context read is paused', context, error);
      res.status(503).json({ error: error.message });
      return true;
    }
    if (!(error instanceof ContextReadTimeoutError)) return false;
    const { method, queuedMs, runningMs } = error;
    logger.warn('HTTP', 'Context injection failed: a context read ran past the deadline',
      { ...context, method, queuedMs, runningMs }, error);
    res.status(500).json({ error: error.message });
    return true;
  }

  private handleContextInject = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const finish = this.contextReader?.beginInjection?.();
    if (!finish) return this.injectContext(req, res);
    req.once('aborted', finish);
    res.once('close', finish);
    try {
      await this.injectContext(req, res);
    } finally {
      req.off('aborted', finish);
      res.off('close', finish);
      finish();
    }
  });

  private async injectContext(req: Request, res: Response): Promise<void> {
    // `cwd` below is resolved through getProjectContext, which runs `git` in it
    // (findGitRepoRoot), so another browser page must not choose it, even with
    // a no-cors fetch that sends no Origin. Hooks, the CLI and the MCP tool
    // send no browser headers and keep working.
    if (isForeignBrowserRead(req)) {
      res.status(403).json({
        error: 'Forbidden',
        message: 'Context injection from another browser page is not allowed.',
      });
      return;
    }
    // The singular parameter names one exact key, even when it contains a comma.
    // Repeated `project=` values arrive as an array; each one is an exact key.
    let projectsParam: unknown = req.query.projects || (req.query.project ? [req.query.project].flat() : undefined);
    const hostCwd = typeof req.query.cwd === 'string' ? req.query.cwd : '';
    // Branch-scoped memory follows the head the hook read, never this worker's
    // view of the cwd: the worker may be on another machine, and the cache key
    // must match what the hook looks up.
    const branchHead = parseBranchHead(req.query.headRepo, req.query.headBranch, req.query.headSha, req.query.headRefs);
    // "Include last message" picks the prior session's reply by excluding the
    // session that asks, so only then is its id used, and that answer stays live.
    const showLastMessage = this.showLastMessageEnabled();
    const hostSessionId = showLastMessage && typeof req.query.sessionId === 'string' ? req.query.sessionId : undefined;
    // An excluded checkout receives no context, whether the host names its
    // projects itself (a DSH project override) or leaves them to the worker.
    if (hostCwd.trim()) {
      const excludedProjects = process.env.CLAUDE_MEM_EXCLUDED_PROJECTS
        ?? this.getCachedSettings().CLAUDE_MEM_EXCLUDED_PROJECTS;
      if (isProjectExcluded(hostCwd, excludedProjects)) {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.send('');
        return;
      }
    }
    // A host that cannot run the project resolver itself (the OMP hook) sends
    // its cwd instead: read the keys the CLI context hook sends for that checkout.
    const projectsComeFromCwd = !projectsParam && Boolean(hostCwd.trim());
    if (projectsComeFromCwd) {
      let resolvedProjects: string[];
      try {
        resolvedProjects = this.contextReader
          ? await this.contextReader.projectsForCwd(hostCwd)
          : getProjectContext(hostCwd).allProjects;
      } catch (error) {
        if (this.answerContextReadTimeout(res, error, {})) return;
        throw error;
      }
      projectsParam = resolvedProjects.length > 0 ? resolvedProjects : undefined;
    }
    const forHuman = req.query.colors === 'true';
    const full = req.query.full === 'true';
    const includeTeamBrief = !forHuman && req.query.includeTeamBrief === 'true';
    // Per-session hook notices are not part of the reusable cached body.
    const rawReserve = Number(req.query.reserveChars ?? 0);
    const reserveChars = Number.isFinite(rawReserve)
      ? Math.min(CONTEXT_OUTPUT_LIMIT, Math.max(0, Math.floor(rawReserve))) : 0;
    const platformSource = this.getOptionalPlatformSourceFromRequest(req);
    // Only a hook with CLAUDE_MEM_COMPACTION_NOTE_ENABLED on names these. The
    // host is named on its own because `platformSource` is left out when the
    // timeline covers every host, and two hosts can share a session id.
    const compactedSessionId = SearchRoutes.firstString(req.query.compactedSessionId);
    const compactedSessionPlatformSource = SearchRoutes.firstString(req.query.compactedSessionPlatformSource);
    const compactedThread = !forHuman && compactedSessionId && compactedSessionPlatformSource
      ? { contentSessionId: compactedSessionId, platformSource: compactedSessionPlatformSource }
      : null;

    if (!projectsParam) {
      this.badRequest(res, 'Project(s) parameter is required');
      return;
    }

    const projects = parseProjectList(projectsParam);

    if (projects.length === 0) {
      this.badRequest(res, 'At least one project is required');
      return;
    }

    const injectStartedAt = Date.now();
    // Local-first: render from the local db now, never wait on the network.
    // The pull is only a nudge (wakes a suspended sync loop, catches up for the
    // next session); ops it applies invalidate the cached files as usual.
    if (this.syncClient && !this.syncClient.isSocketLive()) {
      void this.syncClient.pullOnce();
    }
    // A delete that lands while this renders must not see its row written back to the cache.
    const removalGenerationAtRenderStart = this.contextCache?.removalGenerationNow();
    const invalidationGenerationAtStart = this.contextCache?.invalidationGenerationNow?.();
    // A queued re-render that starts after this one must win, even if it finishes first.
    const renderSequenceAtStart = this.contextCache?.beginRenderSequence?.();
    const checkoutProjects = req.query.checkoutProject === undefined ? undefined : parseProjectList(req.query.checkoutProject);
    const standingRules = forHuman || req.query.omitSavedRules === 'true' ? null : this.offerStandingRules({
      cwd: hostCwd,
      // The timeline's projects can span every repository, so they only count
      // as this checkout's keys when they are: resolved from its cwd, or one.
      checkoutKeys: checkoutProjects ?? (projectsComeFromCwd || projects.length === 1 ? projects : []),
      sessionId: SearchRoutes.firstString(req.query.sessionId)?.trim() || undefined,
      contextRestarted: req.query.contextRestarted === 'true',
    });
    // The project's own mode picks the renderer's types and keys the cached variant.
    const projectMode = requestProjectModeId(hostCwd || undefined, typeof req.query.projectMode === 'string' ? req.query.projectMode : undefined);
    const keys = contextCacheKeys(projects, platformSource, forHuman, hostCwd || undefined, branchHead, projectMode, checkoutProjects);
    let rendered: ContextInjectRender;
    try {
      const request: ContextInjectRequest = { projects, checkoutProjects: keys.checkoutProjects, platformSource, forHuman, full,
        cwd: hostCwd || undefined, projectMode, sessionId: hostSessionId, includePriorMessage: showLastMessage,
        reserveChars, branchHead, ...(standingRules ? { standingRules: standingRules.section } : {}) };
      rendered = await this.renderContextInjectBody(request);
      if (compactedThread) rendered = await this.withCompactionNote(rendered, request, compactedThread);
    } catch (error) {
      const normalizedError = error instanceof Error ? error : new Error(String(error));
      // context_injected is HOOK-level (no sessionDbId in scope) → null key,
      // routed to the 5-minute time-window rollup, NOT the per-session path.
      telemetryBuffer.record('context_injected', null, {
        outcome: 'error',
        duration_ms: Date.now() - injectStartedAt,
      });
      if (this.answerContextReadTimeout(res, normalizedError, { projects, platformSource, full })) return;
      logger.error('HTTP', 'Context injection failed', { projects, platformSource, full }, normalizedError);
      throw error;
    }

    // Stats are counts/enums computed alongside rendering (ContextInjectStats);
    // mode/provider snapshot the settings the injection ran under. Empty-state
    // responses (stats === null) injected no memory and are not counted.
    if (rendered.stats) {
      const settingsSnapshot = this.getCachedSettings();
      // Hook-level → null key, time-window rollup (see error branch above).
      telemetryBuffer.record('context_injected', null, {
        outcome: 'ok',
        duration_ms: Date.now() - injectStartedAt,
        mode: settingsSnapshot.CLAUDE_MEM_MODE,
        provider: settingsSnapshot.CLAUDE_MEM_PROVIDER,
        ...rendered.stats,
      });
    }

    // Precomputed SessionStart context (liveness plan, Phase 6): this render is
    // what the hook reads from disk next time, and the variant is kept fresh
    // from here on. `full` is a one-off human request and is never cached. An
    // answer with the prior reply is not persisted either, since the reply was
    // chosen for this session: its variant is warmed instead, without a reply.
    // A per-session notice reserve must not replace the normal cache variant,
    // but still learns and warms that variant for later offline sessions. The
    // same goes for standing rules, which are chosen for the session too, and for
    // a compaction note, which quotes one thread's prompts.
    const respondedAtEpochMs = Date.now();
    if (!full && this.contextCache) {
      try {
        if (showLastMessage || reserveChars > 0 || standingRules || compactedThread) {
          await this.contextCache.warmVariant(keys, rendered.readKeys, renderSequenceAtStart);
        } else {
          await this.contextCache.recordLiveRender(
            keys,
            {
              body: rendered.body, cacheable: rendered.cacheable,
              ...(rendered.readKeys ? { readKeys: rendered.readKeys } : {}),
              ...(invalidationGenerationAtStart !== undefined ? { invalidationGenerationAtStart } : {}),
            },
            respondedAtEpochMs,
            removalGenerationAtRenderStart,
            renderSequenceAtStart,
          );
        }
      } catch (error) {
        logger.warn('CONTEXT_CACHE', 'Could not cache rendered context; serving the live result', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    let responseBody = fillContextPlaceholders(rendered.body, respondedAtEpochMs);
    if (includeTeamBrief) {
      const settings = this.getCachedSettings();
      const teamSettings = {
        CLAUDE_MEM_TEAMBRAIN_URL: process.env.CLAUDE_MEM_TEAMBRAIN_URL ?? settings.CLAUDE_MEM_TEAMBRAIN_URL,
        CLAUDE_MEM_TEAMBRAIN_TEAM_ID: process.env.CLAUDE_MEM_TEAMBRAIN_TEAM_ID ?? settings.CLAUDE_MEM_TEAMBRAIN_TEAM_ID,
        CLAUDE_MEM_CLOUD_SYNC_TOKEN: process.env.CLAUDE_MEM_CLOUD_SYNC_TOKEN ?? settings.CLAUDE_MEM_CLOUD_SYNC_TOKEN,
        CLAUDE_MEM_CLOUD_SYNC_USER_ID: process.env.CLAUDE_MEM_CLOUD_SYNC_USER_ID ?? settings.CLAUDE_MEM_CLOUD_SYNC_USER_ID,
        CLAUDE_MEM_TEAMBRAIN_BRIEF_EXCLUDE: process.env.CLAUDE_MEM_TEAMBRAIN_BRIEF_EXCLUDE ?? settings.CLAUDE_MEM_TEAMBRAIN_BRIEF_EXCLUDE,
      };
      const teamBrain = teamBrainConnection(teamSettings);
      const briefProject = projects[projects.length - 1];
      if (teamBrain && briefProject && teamBriefOn(teamSettings, briefProject)) {
        const briefResult = await fetchTeamBrief(teamBrain, briefProject, CONTEXT_INJECT_TEAM_BRIEF_TIMEOUT_MS, teamBrain.teamId || undefined);
        const briefSection = briefResult.ok
          ? formatTeamBrief(briefResult.value)
          : `[claude-mem] TeamBrain brief unavailable: ${briefResult.reason}`;
        if (briefSection) {
          responseBody = responseBody ? `${responseBody}\n\n${briefSection}` : briefSection;
        }
      }
    }

    if (standingRules?.sessionId) {
      const { sessionId, rules } = standingRules;
      const shownRules = (rendered.shownStandingRuleIndexes ?? []).map(index => rules[index]);
      // 'finish' does not fire for a hook that gave up waiting: its session got no rules.
      res.once('finish', () => this.sessionRules.recordSessionStart(sessionId, shownRules));
    }
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.send(responseBody);
  }

  /**
   * Re-render one cached variant (ContextCacheService). Same body the live
   * route sends with "Include last message" off, before its placeholders are
   * filled: any session may read it, so it never carries a prior reply.
   */
  async renderContextVariant(keys: ContextCacheKeys): Promise<ContextVariantRender> {
    const rendered = await this.renderContextInjectBody({
      projects: keys.projects,
      checkoutProjects: keys.checkoutProjects,
      cwd: keys.cwd,
      projectMode: keys.mode,
      platformSource: keys.platformSource === ALL_PLATFORM_SOURCES_CACHE_KEY ? undefined : keys.platformSource,
      forHuman: keys.colors,
      full: false,
      includePriorMessage: false,
      branchHead: keys.branchHead ?? null,
    });
    return { body: rendered.body, cacheable: rendered.cacheable, ...(rendered.readKeys ? { readKeys: rendered.readKeys } : {}) };
  }

  /**
   * The SessionStart block for one request, with its wall-clock parts left as
   * placeholders (shared/context-cache.ts): the live route fills them on send,
   * the hook fills them when it reads the cached copy.
   */
  private async renderContextInjectBody(request: ContextInjectRequest): Promise<ContextInjectRender> {
    const { projects, platformSource, forHuman, full } = request;
    // Health banners change with time, and a prior reply is chosen for the
    // session that asked: a block that may carry either is served live only.
    // A project mode that can't load renders the global mode; that body must
    // never be kept under the project mode's cache key.
    const cacheable = !request.includePriorMessage && observerHealthWarning(false) === ''
      && (!request.projectMode || projectModeLoads(request.projectMode));

    // The agent's open to-do lists and working state go in every answer this
    // route gives a session, the welcome hint included: in the memory block
    // under its header and above the timeline, measured with it, and ahead of
    // the welcome hint. The terminal preview is for the human and goes without
    // them, and so does a session whose host turned work state off
    // (CLAUDE_MEM_WORK_STATE_ENABLED=false, #4606).
    const settings = this.getCachedSettings();
    const workStateEnabled = isWorkStateEnabled(
      process.env.CLAUDE_MEM_WORK_STATE_ENABLED ?? settings.CLAUDE_MEM_WORK_STATE_ENABLED,
    );
    const workStateSection = request.compactionNote ? request.compactionNote.text : forHuman || !workStateEnabled
      ? ''
      : buildWorkStateContextSection(await this.readWorkStateEntries(request), 'placeholders');
    const withWorkState = (text: string): string =>
      workStateSection && text ? `${workStateSection}\n\n${text}` : workStateSection || text;

    // Room for what the hook adds ahead of this body once the install is in
    // a team (the TeamBrain brief). Env first, as the hook reads it.
    const reserveChars = (request.reserveChars ?? 0) + teamBriefReserveChars({
      CLAUDE_MEM_TEAMBRAIN_URL: process.env.CLAUDE_MEM_TEAMBRAIN_URL ?? settings.CLAUDE_MEM_TEAMBRAIN_URL,
    });

    // Env always wins over cached settings (mirrors SettingsDefaultsManager
    // applyEnvOverrides semantics). Reading process.env is free, so honoring it
    // here keeps the welcome-hint toggle responsive without waiting out the
    // settings cache TTL.
    const hintEnabledRaw = process.env.CLAUDE_MEM_WELCOME_HINT_ENABLED ?? settings.CLAUDE_MEM_WELCOME_HINT_ENABLED;
    if (isWelcomeHintEnabled(hintEnabledRaw) && !full) {
      const sessionStore = this.searchManager.getSessionStore();
      // Memoized once any project in the set has memory.
      if (!await this.projectsHaveObservations(sessionStore, projects, platformSource)) {
        const port = process.env.CLAUDE_MEM_WORKER_PORT ?? settings.CLAUDE_MEM_WORKER_PORT;
        const viewerUrl = getViewerBaseUrl(port);
        const promo = proTrialLine('welcome-hint', process.env.CLAUDE_MEM_PRO_PLAN ?? settings.CLAUDE_MEM_PRO_PLAN);
        const hintBody = WELCOME_HINT_TEMPLATE
          .replace('{viewer_url}', viewerUrl)
          .replace('{pro_trial_line}', promo ? `\n${promo}` : '');
        // A project with no memory is exactly where a failing observer
        // hides: without this the health warning (applied inside
        // generateContextWithStats) never reached the user this early-return serves.
        const hint = withWorkState(withObserverHealthWarning(hintBody, forHuman));
        if (!request.standingRules) return { body: hint, stats: null, cacheable };
        const rules = fitRuleSection(request.standingRules, CONTEXT_OUTPUT_LIMIT - reserveChars - hint.length - '\n\n'.length);
        return { body: `${rules.text}\n\n${hint}`, stats: null, cacheable, shownStandingRuleIndexes: rules.shownLineIndexes };
      }
    }

    const { generateContextWithStats } = await import('../../../context-generator.js');

    // Session-start sync freshness lives in handleContextInject (the live
    // path); a cached re-render needs none: ContextCacheService only keeps
    // files servable while Realtime delivers ops as they happen.
    const primaryProject = projects[projects.length - 1];
    const cwd = request.cwd ?? `/context/${primaryProject}`;

    const contextResult = await generateContextWithStats({
      session_id: request.sessionId ?? 'context-inject-' + Date.now(),
      cwd: cwd,
      projects: projects,
      ...(platformSource ? { platformSource } : {}),
      full,
      ...(request.standingRules ? { standingRules: request.standingRules } : {}),
      workStateSection,
      // A compaction note's block is held to the ordinary block it replaces,
      // which was already fitted with that room left.
      reserveChars: request.compactionNote ? CONTEXT_OUTPUT_LIMIT - request.compactionNote.maxBodyChars : reserveChars,
      timePlaceholders: true,
      includePriorMessage: request.includePriorMessage,
      branchHead: request.branchHead,
    }, forHuman, {
      execution: this.contextReader ? 'worker' : 'inline',
      reader: this.contextReader ?? undefined,
      ...contextModeOptions(request.projectMode, platformSource),
    });
    return { body: contextResult.text, stats: contextResult.stats, cacheable,
      ...(contextResult.readKeys ? { readKeys: contextResult.readKeys } : {}),
      ...(contextResult.shownStandingRuleIndexes ? { shownStandingRuleIndexes: contextResult.shownStandingRuleIndexes } : {}) };
  }

  /**
   * The ordinary block with its open work-state lists replaced by a record of
   * what the compacted thread was asked (CLAUDE_MEM_COMPACTION_NOTE_ENABLED).
   * The note takes the lists' place and their character limit, and what it
   * needs beyond their length comes out of the timeline, so the block is never
   * longer than `ordinary`. `ordinary` is returned when there is nothing to
   * quote, no room to quote it in, or the note fails: memory comes first.
   */
  private async withCompactionNote(
    ordinary: ContextInjectRender,
    request: ContextInjectRequest,
    thread: { contentSessionId: string; platformSource: string },
  ): Promise<ContextInjectRender> {
    try {
      const history = this.searchManager.getSessionStore().getMainThreadPrompts(thread.contentSessionId, thread.platformSource);
      if (!history || history.prompts.length === 0) return ordinary;
      const settings = this.getCachedSettings();
      const workStateEntries = isWorkStateEnabled(process.env.CLAUDE_MEM_WORK_STATE_ENABLED ?? settings.CLAUDE_MEM_WORK_STATE_ENABLED)
        ? await this.readWorkStateEntries(request)
        : [];
      const now = Date.now();
      const maxBodyChars = fillContextPlaceholders(ordinary.body, now).length;
      const render = async (characterLimit: number) => {
        const text = buildCompactionNote({
          ...history,
          renderWorkState: room => buildWorkStateContextSection(workStateEntries, now, room, COMPACTION_NOTE_WORK_STATE_HEADING),
          characterLimit,
        });
        if (!text) return null;
        const rendered = await this.renderContextInjectBody({ ...request, compactionNote: { text, maxBodyChars } });
        return { rendered, noteLength: text.length, excess: fillContextPlaceholders(rendered.body, now).length - maxBodyChars };
      };
      let attempt = await render(WORK_STATE_SECTION_CHARACTER_LIMIT);
      // Over means the timeline is already down to what the fitter never
      // drops, so the note gives up the rest itself.
      if (attempt && attempt.excess > 0) attempt = await render(attempt.noteLength - attempt.excess);
      return attempt && attempt.excess <= 0 ? attempt.rendered : ordinary;
    } catch (error) {
      logger.warn('HTTP', 'Could not add the compaction note; the thread gets the ordinary block', {
        error: error instanceof Error ? error.message : String(error),
      });
      return ordinary;
    }
  }

  private handleSemanticContext = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const receivedAt = Date.now();
    // Subagent hand-backs arrive as multi-kilobyte <agent-message> reports; the
    // reader searches the report, capped (#7399).
    const prompt = stripMemoryTags(SearchRoutes.firstString(req.body?.q) ?? SearchRoutes.firstString(req.query.q) ?? '');
    const query = prepareSemanticInjectQuery(prompt);
    if (query.length === SEMANTIC_CONTEXT_MAX_QUERY_CHARS && prompt.length > query.length) {
      logger.debug('HTTP', 'Semantic context searched only the start of a long prompt', { promptChars: prompt.length, searchedChars: query.length });
    }
    let project = SearchRoutes.firstString(req.body?.project) ?? SearchRoutes.firstString(req.query.project);
    let projects = SearchRoutes.parseProjectsParam(req.body?.projects ?? req.query.projects);
    const limit = Math.min(Math.max(parseInt(String(req.body?.limit || req.query.limit || '5'), 10) || 5, 1), SEMANTIC_CONTEXT_MAX_LIMIT);
    const platformSource = this.getOptionalPlatformSourceFromRequest(req);
    const includeScores = req.body?.includeScores === true;
    const emptyReply = includeScores ? { context: '', count: 0, hits: [] as unknown[] } : { context: '', count: 0 };

    if (!query || query.length < SEMANTIC_CONTEXT_MIN_QUERY_CHARS) {
      res.json(emptyReply);
      return;
    }

    // Resolve the same checkout keys as /api/context/inject when none were named.
    const hostCwd = typeof req.body?.cwd === 'string' ? req.body.cwd.trim() : '';
    if (hostCwd) {
      // Resolving the checkout runs `git` in that folder (findGitRepoRoot), so
      // another browser page must not choose it, even with a no-cors fetch that
      // sends no Origin. A page that names a project itself still gets its read.
      if (!project && projects.length === 0 && isForeignBrowserRead(req)) {
        res.status(403).json({ error: 'Resolving a project from a folder from another browser page is not allowed.' });
        return;
      }
      const excludedProjects = process.env.CLAUDE_MEM_EXCLUDED_PROJECTS
        ?? this.getCachedSettings().CLAUDE_MEM_EXCLUDED_PROJECTS;
      if (isProjectExcluded(hostCwd, excludedProjects)) {
        res.json(emptyReply);
        return;
      }
      if (!project && projects.length === 0) {
        const checkout = getProjectContext(hostCwd);
        project = checkout.primary;
        projects = checkout.allProjects;
      }
    }

    const settings = this.getCachedSettings();
    const maxPerSession = Number(process.env.CLAUDE_MEM_SEMANTIC_INJECT_MAX_PER_SESSION
      ?? settings.CLAUDE_MEM_SEMANTIC_INJECT_MAX_PER_SESSION);
    const useSessionCap = Number.isSafeInteger(maxPerSession) && maxPerSession > 0;
    const searchLimit = useSessionCap ? Math.min(limit * 3, SEMANTIC_CONTEXT_MAX_LIMIT) : limit;
    const modeFilter = (
      key: 'CLAUDE_MEM_SEMANTIC_INJECT_OBSERVATION_TYPES' | 'CLAUDE_MEM_SEMANTIC_INJECT_OBSERVATION_CONCEPTS',
      kind: 'observation_types' | 'observation_concepts',
    ): string[] | undefined => {
      const raw = process.env[key] ?? settings[key];
      if (!raw?.split(',').some(value => value.trim())) return undefined;
      const modeIds = ModeManager.getInstance().getActiveMode()[kind].map(value => value.id);
      // TITANS rows (conversation types) belong to no mode but may be named here too.
      if (kind === 'observation_types') modeIds.push(...CONVERSATION_OBSERVATION_TYPE_IDS);
      return [...filterToActiveModeIds(key, raw, modeIds)];
    };
    const observationTypes = modeFilter('CLAUDE_MEM_SEMANTIC_INJECT_OBSERVATION_TYPES', 'observation_types');
    const observationConcepts = modeFilter('CLAUDE_MEM_SEMANTIC_INJECT_OBSERVATION_CONCEPTS', 'observation_concepts');

    const scope = {
      project,
      ...(projects.length > 0 ? { projects } : {}),
      ...(platformSource ? { platformSource } : {}),
      // As in searchArgsFromRequest: another browser page never picks the
      // checkout that `git` runs in.
      ...(isForeignBrowserRead(req) ? {} : branchHeadBody(parseBranchHead(req.body?.headRepo, req.body?.headBranch, req.body?.headSha))),
    };
    const observationFilters = {
      excludeSuperseded: true,
      ...(observationTypes ? { obs_type: observationTypes } : {}),
      ...(observationConcepts ? { concepts: observationConcepts } : {}),
    };
    const decision = this.semanticDecisionProvider(settings);

    // Nobody asked for these rows, so an old match stays out of the prompt:
    // both legs keep the recency window (#6539).
    const search = (candidateLimit: number): Promise<{ observations?: ObservationSearchResult[] } | undefined> =>
      this.searchManager.search({
        query,
        type: 'observations',
        ...scope,
        ...observationFilters,
        limit: String(candidateLimit),
        format: 'json',
        ...(includeScores ? { includeScores: true } : {}),
      }, undefined, {
        recencyWindow: true,
        ...(req.body.budgetMs === undefined ? {} : {
          vectorDeadlineMs: receivedAt + req.body.budgetMs - SEMANTIC_CONTEXT_FALLBACK_RESERVE_MS,
        }),
      });

    // A fully private note must not consume a session slot or count as a
    // match, nor crowd a public match out of the candidates. While notes were
    // dropped and more rows may exist, ask again for twice as many, up to
    // SEMANTIC_CONTEXT_MAX_LIMIT: at most log2(20 / limit) extra searches, all
    // under the same vector deadline.
    let observations: ObservationSearchResult[];
    try {
      // A decision model reads as many candidates as Drex was measured with.
      let candidateLimit = decision ? SEMANTIC_CONTEXT_MAX_LIMIT : searchLimit;
      let candidates = (await search(candidateLimit))?.observations ?? [];
      observations = observationsForInjection(candidates);
      while (observations.length < searchLimit && candidates.length >= candidateLimit
          && candidateLimit < SEMANTIC_CONTEXT_MAX_LIMIT) {
        candidateLimit = Math.min(candidateLimit * 2, SEMANTIC_CONTEXT_MAX_LIMIT);
        candidates = (await search(candidateLimit))?.observations ?? [];
        observations = observationsForInjection(candidates);
      }
    } catch (error) {
      const normalizedError = error instanceof Error ? error : new Error(String(error));
      // Keyword search wraps the reader's error and keeps it as the cause. A
      // slow store fails many prompts this way (#7399).
      const slowRead = slowContextReadFields(normalizedError.cause ?? normalizedError);
      if (slowRead) {
        logger.warn('HTTP', 'Semantic context query failed: a context read was too slow', { project, platformSource, ...slowRead }, normalizedError);
      } else {
        logger.error('HTTP', 'Semantic context query failed', { project, platformSource }, normalizedError);
      }
      res.json({ context: '', count: 0 });
      return;
    }

    if (decision) {
      // The rows the model reads come from the same scope and filters as search, so
      // it can only pick what search could have injected. Any failure, the
      // budget running out included, keeps search's own order.
      const deadline = receivedAt + (req.body.budgetMs ?? DREX_RETRIEVAL_DEFAULT_BUDGET_MS) - SEMANTIC_CONTEXT_FALLBACK_RESERVE_MS;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(new Error('the prompt budget ran out')), Math.max(0, deadline - Date.now()));
      try {
        const windowMs = parseSearchRecencyWindowMs(process.env.CLAUDE_MEM_SEARCH_RECENCY_DAYS ?? settings.CLAUDE_MEM_SEARCH_RECENCY_DAYS)
          ?? SEARCH_CONSTANTS.RECENCY_WINDOW_MS;
        const newest = (type: 'observations' | 'sessions', limit: number, filters: Record<string, unknown> = {}) => this.searchManager.search({
          type, ...scope, ...filters, limit: String(limit), orderBy: 'date_desc', format: 'json',
          ...(windowMs > 0 ? { dateStart: Date.now() - windowMs } : {}),
        });
        const [universe, sessions] = await Promise.all([
          newest('observations', UNIVERSE_OBSERVATIONS, observationFilters),
          newest('sessions', UNIVERSE_SESSIONS),
        ]);
        const capsHit = universeCapsHit(universe?.observations?.length ?? 0, sessions?.sessions?.length ?? 0);
        if (capsHit.length) {
          logger.info('HTTP', 'Decision memory retrieval read only the newest rows in scope; older ones were not read', { project, capsHit });
        }
        const retrieved = await retrieveWithDecisionProvider({
          prompt: query,
          candidates: observations,
          universe: observationsForInjection<ObservationSearchResult>(universe?.observations ?? []),
          summaries: (sessions?.sessions ?? []) as SessionSummarySearchResult[],
          ...decision,
          minScore: Number(process.env.CLAUDE_MEM_SEMANTIC_INJECT_MIN_SCORE ?? settings.CLAUDE_MEM_SEMANTIC_INJECT_MIN_SCORE) || 0,
          signal: controller.signal,
        });
        logger.debug('HTTP', 'Decision memory retrieval', {
          project, provider: decision.provider.name, sessionsScored: retrieved.sessionsScored,
          observationsScored: retrieved.observationsScored, filteredOut: retrieved.filteredOut, ms: Date.now() - receivedAt,
        });
        observations = retrieved.observations;
      } catch (error) {
        const normalizedError = error instanceof Error ? error : new Error(String(error));
        logger.warn('HTTP', 'Decision memory retrieval failed; injecting search results', { project }, normalizedError);
      } finally {
        // Retrieval is over either way: cancel any model call still running.
        controller.abort();
        clearTimeout(timer);
      }
      // As many rows as search alone returns, so the session cap and count work as before.
      observations = observations.slice(0, searchLimit);
    }

    if (!observations.length) {
      res.json(emptyReply);
      return;
    }

    if (useSessionCap) {
      const matchesBySession = new Map<string, number>();
      observations = observations.filter(({ memory_session_id }) => {
        const matches = matchesBySession.get(memory_session_id) ?? 0;
        if (matches >= maxPerSession) return false;
        matchesBySession.set(memory_session_id, matches + 1);
        return true;
      });
    }
    const matches = observations.slice(0, limit);
    const count = useSessionCap ? matches.length : observations.length;
    const scoreHits = includeScores
      ? matches.map(obs => {
        const scored = obs as ObservationSearchResult & {
          semanticDistance?: number | null;
          matchedBy?: 'meaning' | 'keyword' | 'both';
        };
        return {
          id: obs.id,
          type: obs.type,
          semanticDistance: scored.semanticDistance ?? null,
          matchedBy: scored.matchedBy ?? 'keyword',
        };
      })
      : undefined;
    const format = SearchRoutes.firstString(req.body?.format) ?? SearchRoutes.firstString(req.query.format);
    if (format === 'index') {
      // Progressive disclosure: one line per match, expanded on demand. Costs a
      // fraction of a narrative per match, but a match only becomes content if
      // the model calls get_observations, which is why narrative is the default.
      const lines: string[] = ['## Relevant Past Work (semantic match)\n'];
      for (const obs of matches) {
        const date = formatLocalIsoDay(obs.created_at);
        const indexTitle = unwrapLeadingFieldLabel(obs.title, 'title', true);
        const indexSubtitle = obs.subtitle ? unwrapLeadingFieldLabel(obs.subtitle, 'subtitle', true) : '';
        lines.push(`- #${obs.id} ${indexTitle || 'Observation'}${indexSubtitle ? ` — ${indexSubtitle}` : ''} (${date})`);
      }
      lines.push('', 'For relevant hits, inspect timeline around the matching IDs, then call get_observations only for selected details.');
      res.json({ context: lines.join('\n'), count, ...(scoreHits !== undefined ? { hits: scoreHits } : {}) });
      return;
    }

    const context = renderSemanticContext(matches.map(obs => ({
      title: obs.title,
      narrative: obs.narrative,
      date: formatLocalIsoDay(obs.created_at),
    })));

    res.json({ context, count, ...(scoreHits !== undefined ? { hits: scoreHits } : {}) });
  });

  /**
   * The decision model for per-prompt retrieval when CLAUDE_MEM_SEMANTIC_INJECT_RETRIEVAL names one (`decision`,
   * or a provider) and it is configured, else null: search. `drex` keeps its measured question wording.
   */
  private semanticDecisionProvider(settings: ReturnType<typeof SettingsDefaultsManager.loadFromFile>) {
    const current = SearchRoutes.withEnv(settings);
    const selector = String(current.CLAUDE_MEM_SEMANTIC_INJECT_RETRIEVAL ?? '').trim().toLowerCase();
    if (selector !== 'decision' && !normalizeDecisionProviderName(selector)) return null;
    try {
      const provider = decisionProviderFromSettings(current, { selector });
      if (!provider) return null;
      return {
        provider,
        ...(selector === 'drex' ? { sessionQuestion: DREX_SESSION_QUESTION, observationQuestion: DREX_OBSERVATION_QUESTION } : {}),
      };
    } catch (error) {
      logger.warn('HTTP', 'The decision provider is misconfigured; using search', {}, error instanceof Error ? error : new Error(String(error)));
      return null;
    }
  }

  /** The reranker for an explicit search, when the owner opted in. Transcript searches are left alone. */
  private searchRerank(req: Request, args: Record<string, any>) {
    const settings = SearchRoutes.withEnv(this.getCachedSettings());
    const { query } = args;
    // Another browser page must not spend the owner's model calls.
    if (settings.CLAUDE_MEM_SEARCH_RERANK_ENABLED !== 'true' || typeof query !== 'string' || !query.trim()
      || args.includeTranscripts === 'true' || args.format === 'export' || isForeignBrowserRead(req)) return undefined;
    return (rows: ObservationSearchResult[]) => rerankObservations(rows, query, { dataDir: DATA_DIR, settings });
  }

  private static withEnv(settings: ReturnType<typeof SettingsDefaultsManager.loadFromFile>) {
    return Object.fromEntries(Object.entries(settings).map(([key, value]) => [key, process.env[key] ?? value])) as typeof settings;
  }

  private rulesInjectMode() {
    return parseRulesInjectMode(process.env.CLAUDE_MEM_RULES_INJECT_MODE ?? this.getCachedSettings().CLAUDE_MEM_RULES_INJECT_MODE);
  }

  /**
   * The checkout on this disk when there is one, else the keys the client
   * resolved for its own. A client's keys never replace a checkout found here.
   */
  private ruleCheckout(cwd: string, clientKeys: string[], clientRepoRoot?: string): RuleCheckout {
    if (cwd && fs.existsSync(cwd)) {
      const { context, repoRoot } = getProjectContextWithRoot(cwd);
      return { projects: context.allProjects, repoRoot: repoRoot ?? cwd, isOnWorkerDisk: true };
    }
    return { projects: clientKeys, ...(cwd ? { repoRoot: clientRuleRoot(cwd, clientRepoRoot) } : {}), isOnWorkerDisk: false };
  }

  private whereToReadTheRest({ isOnWorkerDisk }: RuleCheckout): string {
    return isOnWorkerDisk && fs.existsSync(myRulesFilePath())
      ? `Read them in ${homeRelativePath(myRulesFilePath())}.`
      : 'They are in My Rules in the claude-mem viewer.';
  }

  /**
   * The standing rules for a session-start block, or null when there are none
   * to add: always in `file` mode, so that block is the one main renders.
   * A failure here must not cost the session its memory, so it is logged.
   */
  private offerStandingRules(request: {
    cwd: string;
    checkoutKeys: string[];
    sessionId: string | undefined;
    contextRestarted: boolean;
  }): OfferedStandingRules | null {
    if (this.rulesInjectMode() !== 'smart') return null;
    try {
      const { sessionId } = request;
      if (sessionId && request.contextRestarted) this.sessionRules.forget(sessionId);
      const store = this.searchManager.getSessionStore();
      const activeRules = readActiveSavedRules(store.db, store.getLocalSyncDeviceId());
      const checkout = this.ruleCheckout(request.cwd.trim(), request.checkoutKeys);
      const rules = selectStandingRules(activeRules, {
        projects: checkout.projects,
        deliveredRuleIds: this.sessionRules.deliveredWithPrompts(sessionId, activeRules),
      });
      if (rules.length === 0) return null;
      const maxChars = Number(process.env.CLAUDE_MEM_RULES_STATIC_MAX_CHARS ?? this.getCachedSettings().CLAUDE_MEM_RULES_STATIC_MAX_CHARS);
      return {
        rules,
        sessionId,
        section: {
          heading: STANDING_RULES_HEADING,
          lines: rules.map(ruleLine),
          whereToReadTheRest: this.whereToReadTheRest(checkout),
          ...(Number.isFinite(maxChars) && maxChars > 0 ? { maxChars } : {}),
        },
      };
    } catch (error) {
      logger.warn('HTTP', 'Could not read the standing rules; the session starts without them', {
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /**
   * The saved rules that apply to one prompt, or to the files a tool touched.
   * With a `sessionId`, a rule the session already has is left out and a rule
   * sent now is remembered. `transient` is for hosts that add the answer to a
   * single model call and ask again for the next: nothing is remembered.
   */
  private handleMatchingRules = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    if (isForeignBrowserRead(req)) {
      res.status(403).json({ error: 'Cross-origin rule requests are not allowed.' });
      return;
    }
    const body = req.body as z.infer<typeof matchingRulesSchema>;
    const cwd = body.cwd?.trim() ?? '';
    const excludedProjects = process.env.CLAUDE_MEM_EXCLUDED_PROJECTS ?? this.getCachedSettings().CLAUDE_MEM_EXCLUDED_PROJECTS;
    if (this.rulesInjectMode() !== 'smart' || (cwd && isProjectExcluded(cwd, excludedProjects))) {
      res.json({ context: '', matchedRuleIds: [] });
      return;
    }
    // Hooks name their primary key together with its aliases. A bare list of
    // several projects could be a memory timeline, not a checkout.
    const { project } = body;
    const aliases = SearchRoutes.parseProjectsParam(body.projects);
    let checkoutKeys = project ? (aliases.includes(project) ? aliases : [project]) : aliases.length === 1 ? aliases : [];
    // Pi sends only its cwd: the folder name, which is what its memory is filed under here.
    if (!project && aliases.length === 0 && cwd) checkoutKeys = getProjectContext(cwd).allProjects;
    const checkout = this.ruleCheckout(cwd, checkoutKeys, body.repoRoot);

    const sessionId = body.sessionId?.trim() || undefined;
    if (sessionId && body.contextRestarted) this.sessionRules.forget(sessionId);
    const store = this.searchManager.getSessionStore();
    const activeRules = readActiveSavedRules(store.db, store.getLocalSyncDeviceId());
    const matchingRules = selectMatchingRules(activeRules, body.q ?? '', {
      projects: checkout.projects,
      repoRoot: checkout.repoRoot,
      cwd,
      files: body.files,
      deliveredRuleIds: this.sessionRules.delivered(sessionId, activeRules),
    });
    // The section shares the prompt hook's output with what the hook reserved,
    // under the same delivery limit as the session-start block.
    const { text, shownLineIndexes } = fitRuleSection({
      heading: MATCHED_RULES_HEADING,
      lines: matchingRules.map(ruleLine),
      whereToReadTheRest: this.whereToReadTheRest(checkout),
    }, CONTEXT_OUTPUT_LIMIT - (body.reserveChars ?? 0));
    const shownRules = shownLineIndexes.map(index => matchingRules[index]);
    if (sessionId && !body.transient) {
      res.once('finish', () => this.sessionRules.recordPrompt(sessionId, shownRules));
    }
    res.json({ context: text, matchedRuleIds: shownRules.map(rule => rule.ruleId) });
  });

  /**
   * A search route's arguments: the query string, with the platform source
   * (from the query or a header) and `projects` parsed into a list.
   */
  /** Removes the caller's checkout head, so a search runs with no branch scope. */
  private static dropBranchHead(args: Record<string, any>): void {
    for (const key of ['headRepo', 'headBranch', 'headSha', 'headRefs', 'branchScope']) delete args[key];
  }

  private searchArgsFromRequest(req: Request): Record<string, any> {
    const searchArgs: Record<string, any> = { ...(req.query as Record<string, any>) };
    // Branch-scoped memory runs `git` in the head's checkout, so another
    // browser page must not choose that directory, even with a no-cors fetch
    // that sends no Origin. Its search still answers, with no branch scope;
    // hooks, the CLI and the MCP tool send no browser headers.
    if (isForeignBrowserRead(req)) SearchRoutes.dropBranchHead(searchArgs);
    SearchRoutes.normalizeDateBounds(req, searchArgs);
    const platformSource = this.getOptionalPlatformSourceFromRequest(req);
    if (platformSource) {
      searchArgs.platformSource = platformSource;
    }
    const projects = SearchRoutes.parseProjectsParam(searchArgs.projects);
    if (projects.length > 0) {
      searchArgs.projects = projects;
    } else {
      delete searchArgs.projects;
    }
    if (searchArgs.hasToolError === 'true') {
      searchArgs.hasToolError = true;
    } else {
      delete searchArgs.hasToolError;
    }
    SearchRoutes.assertValidPagination(searchArgs);
    return searchArgs;
  }

  /**
   * Reject an unparseable date bound, or a range that ends before it starts, up
   * front. Left alone it reaches the search strategies, where it looks like a
   * search with no matches.
   */
  private static normalizeDateBounds(req: Request, searchArgs: Record<string, any>): void {
    const bounds: { start?: number; end?: number } = {};
    for (const [keys, boundary] of [
      [['dateStart', 'date_start', 'date_from'], 'start'],
      [['dateEnd', 'date_end', 'date_to'], 'end'],
    ] as const) {
      for (const key of keys) {
        const value = searchArgs[key];
        if (value === undefined || value === '') continue;
        if (typeof value !== 'string') {
          throw new AppError(`${key} must be a single date string`, 400, 'INVALID_DATE');
        }
        const localDay = DATE_ONLY_PATTERN.test(wholePeriodDay(value.trim(), boundary)) && SearchRoutes.sharesWorkerCalendar(req);
        const epoch = resolveDateBound(value, boundary, localDay ? 'local' : 'utc');
        // Pass the same explicit timestamps as the viewer to every search path.
        if (localDay) searchArgs[key] = new Date(epoch).toISOString();
        bounds[boundary] ??= epoch;
      }
    }
    assertDateOrder(bounds.start, bounds.end);
    // A timeline can start from a day too. Four digits alone are an observation ID there, and
    // an impossible day is left for the timeline's own message.
    const anchor = typeof searchArgs.anchor === 'string' ? searchArgs.anchor.trim() : '';
    if (/^\d{4}-\d{2}(-\d{2})?$/.test(anchor) && isCalendarDatePrefix(anchor) && SearchRoutes.sharesWorkerCalendar(req)) {
      searchArgs.anchor = new Date(resolveDateBound(anchor, 'start', 'local')).toISOString();
    }
  }

  /** Only assume a shared calendar on direct loopback requests. */
  private static sharesWorkerCalendar(req: Request): boolean {
    return Boolean(req.socket) && isLocalhost(req) && hasLoopbackHostHeader(req) && !hasForwardedClientHeaders(req);
  }

  /**
   * `limit` and `offset` come straight from the query string and reach SQLite's
   * LIMIT/OFFSET: `limit=-1` returned every row and `limit=abc` became NaN
   * (no results). Accept only digits, with `limit >= 1`, like /api/logs does
   * for `lines`; an empty value counts as absent. Valid values are kept as
   * numbers.
   */
  private static assertValidPagination(searchArgs: Record<string, any>): void {
    for (const [key, minimum] of [['limit', 1], ['offset', 0]] as const) {
      const value = searchArgs[key];
      if (value === undefined || value === '') {
        delete searchArgs[key];
        continue;
      }
      const parsed = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN;
      if (!Number.isSafeInteger(parsed) || parsed < minimum) {
        throw new AppError(
          `${key} must be ${minimum === 1 ? 'a positive' : 'a non-negative'} integer`,
          400,
          'INVALID_PAGINATION'
        );
      }
      searchArgs[key] = parsed;
    }
  }

  /**
   * The project keys a search's `projects` parameter names (gate P2-5): a
   * list, or comma-separated, as a query string sends it (`projects=a,b`, or
   * the key repeated). Parsed once, here, so every search strategy receives a
   * list. Any other shape is rejected instead of searching every project.
   */
  private static parseProjectsParam(value: unknown): string[] {
    if (value === undefined) {
      return [];
    }
    const entries: unknown[] = Array.isArray(value) ? value : [value];
    if (!entries.every((entry): entry is string => typeof entry === 'string')) {
      throw new AppError(
        'projects must be a project key, a comma-separated list of keys, or a list of keys',
        400,
        'INVALID_PROJECTS'
      );
    }
    return scopedProjects({ projects: parseProjectList(value) });
  }

  private handleOnboardingExplainer = this.wrapHandler((_req: Request, res: Response): void => {
    const cachedOnboardingExplainer = getOnboardingExplainer();
    if (cachedOnboardingExplainer === null) {
      res.status(404).json({ error: 'Onboarding explainer not available' });
      return;
    }
    res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
    res.send(cachedOnboardingExplainer);
  });

  private handleGetTimelineByQuery = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const result = await this.searchManager.getTimelineByQuery(this.searchArgsFromRequest(req));
    res.json(result);
  });
}
