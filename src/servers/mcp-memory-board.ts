import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { ClientCapabilities } from '@modelcontextprotocol/sdk/types.js';
import type { SelectedRuntime } from '../services/hooks/runtime-selector.js';
import { isAntigravityHookPlatform } from '../shared/platform-source.js';
import type { SettingsDefaults } from '../shared/SettingsDefaultsManager.js';
import { foldCase } from '../shared/fold-case.js';
import { retainTextHeadTail } from '../shared/text-truncation.js';
import { getViewerBaseUrl, getWorkerPort, workerHttpRequest } from '../shared/worker-utils.js';
import { withWorkerRestartOnRefusedConnection } from './worker-restart.js';
import { logger } from '../utils/logger.js';
import { MAX_LISTING_OFFSET } from '../ui/listing-offset-limit.js';
import {
  CLAUDE_MEM_UPDATE_COMMAND,
  UPDATE_CHECK_STATUSES,
  claudeMemReleaseUrl,
  type UpdateCheckResult,
} from '../ui/update-check-contract.js';
import type {
  MemoryBoardAddResult,
  MemoryBoardBackupResult,
  MemoryBoardDashboardData,
  MemoryBoardDashboardErrors,
  MemoryBoardDeleteResult,
  MemoryBoardObservation,
  MemoryBoardPageResult,
  MemoryBoardPagination,
  MemoryBoardSection,
  MemoryBoardSession,
  MemoryBoardSummary,
  MemoryBoardUpdateCheckResult,
} from '../ui/memory-board/types.js';

export const MEMORY_BOARD_RESOURCE_URI = 'ui://claude-mem/memory-board.html';
export const MEMORY_BOARD_MIME_TYPE = 'text/html;profile=mcp-app';
export const MCP_UI_EXTENSION_ID = 'io.modelcontextprotocol/ui';
const MEMORY_BOARD_MAX_HTML_BYTES = 10 * 1024 * 1024;
const MAX_BOARD_LIMIT = 100;
const DEFAULT_BOARD_LIMIT = 60;
const DEFAULT_SESSIONS_LIMIT = 40;
const MAX_TEXT_CHARS = 4000;
const MAX_FACTS_PER_ITEM = 12;

export const ANTIGRAVITY_MEMORY_BOARD_TOOL_NAMES = [
  'open_memory_board',
  'app_fetch_dashboard',
  'app_add_memory',
  'app_delete_memory',
  'app_trigger_backup',
  'app_check_update',
] as const;

export interface MemoryBoardToolDefinition {
  name: string;
  title?: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
  };
  _meta?: Record<string, unknown>;
  handler: (args: Record<string, unknown>) => Promise<{
    content: Array<{ type: 'text'; text: string }>;
    structuredContent?: unknown;
    isError?: boolean;
  }>;
}

export const MEMORY_BOARD_RESOURCE_DESCRIPTOR = {
  uri: MEMORY_BOARD_RESOURCE_URI,
  name: 'Claude-Mem Memory Board',
  description: 'Interactive memory board UI for browsing, searching, adding, deleting, and backing up Claude-Mem records.',
  mimeType: MEMORY_BOARD_MIME_TYPE,
  _meta: { ui: { prefersBorder: false } },
};

/**
 * True when the MCP client advertised the MCP Apps UI extension (`io.modelcontextprotocol/ui`)
 * with support for `text/html;profile=mcp-app` (or no restricted mimeTypes list).
 * Antigravity CLI (`agy`) does not advertise this capability, so panel tools stay hidden there.
 */
export function clientSupportsMcpUi(capabilities: ClientCapabilities | undefined): boolean {
  const uiExtension = capabilities?.extensions?.[MCP_UI_EXTENSION_ID];
  if (!uiExtension || typeof uiExtension !== 'object') return false;
  const mimeTypes = (uiExtension as { mimeTypes?: unknown }).mimeTypes;
  if (mimeTypes === undefined) return true;
  return Array.isArray(mimeTypes) && mimeTypes.includes(MEMORY_BOARD_MIME_TYPE);
}

/**
 * True when `CLAUDE_MEM_ANTIGRAVITY_PANEL_DISABLED` is set to `true` (case-insensitive)
 * in either the environment or `settings.json` (env overrides file).
 */
export function isAntigravityPanelDisabled(
  settings?: Partial<Pick<SettingsDefaults, 'CLAUDE_MEM_ANTIGRAVITY_PANEL_DISABLED'>>,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const raw = env.CLAUDE_MEM_ANTIGRAVITY_PANEL_DISABLED ?? settings?.CLAUDE_MEM_ANTIGRAVITY_PANEL_DISABLED ?? 'false';
  return raw.trim().toLowerCase() === 'true';
}

/**
 * True when the server process is configured for an Antigravity host in local worker mode
 * and the panel has not been disabled in settings.json / env.
 */
export function isAntigravityMemoryBoardConfigured(
  env: NodeJS.ProcessEnv = process.env,
  runtime: SelectedRuntime = 'worker',
  panelDisabled = false,
): boolean {
  if (runtime !== 'worker') return false;
  if (panelDisabled || isAntigravityPanelDisabled(undefined, env)) return false;
  const rawSource = env.CLAUDE_MEM_PLATFORM_SOURCE?.trim().toLowerCase() ?? '';
  if (!rawSource) return false;
  return isAntigravityHookPlatform(rawSource);
}

/**
 * Enable the Antigravity App MCP memory board only when configured for Antigravity
 * in worker mode AND the connected client advertises `io.modelcontextprotocol/ui`.
 */
export function isAntigravityMemoryBoardEnabled(
  env: NodeJS.ProcessEnv = process.env,
  runtime: SelectedRuntime = 'worker',
  clientCapabilities?: ClientCapabilities,
  panelDisabled = false,
): boolean {
  return (
    isAntigravityMemoryBoardConfigured(env, runtime, panelDisabled)
    && clientSupportsMcpUi(clientCapabilities)
  );
}

export async function readMemoryBoardHtml(pluginRoot: string): Promise<string> {
  const candidates = [
    resolve(pluginRoot, 'ui', 'memory-board.html'),
    resolve(pluginRoot, '..', 'plugin', 'ui', 'memory-board.html'),
  ];
  const htmlPath = candidates.find((candidate) => existsSync(candidate)) ?? candidates[0];
  const html = await readFile(htmlPath, 'utf-8');
  const bytes = Buffer.byteLength(html, 'utf-8');
  if (bytes === 0) {
    throw new Error(`Memory board HTML is empty: ${htmlPath}`);
  }
  if (bytes > MEMORY_BOARD_MAX_HTML_BYTES) {
    throw new Error(`Memory board HTML exceeds 10 MiB limit (${bytes} bytes): ${htmlPath}`);
  }
  return html;
}

function truncateText(value: unknown, maxChars = MAX_TEXT_CHARS): string {
  if (typeof value !== 'string') return '';
  if (value.length <= maxChars) return value;
  return `${retainTextHeadTail(value, maxChars - 1, 0).head}…`;
}

function parseAllStrings(value: unknown): string[] {
  if (!value) return [];
  if (Array.isArray(value)) {
    return value
      .map((item) => (typeof item === 'string' ? item.trim() : String(item ?? '').trim()))
      .filter(Boolean);
  }
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) return parseAllStrings(parsed);
    } catch {
      // Plain newline-delimited fallback
    }
    return value
      .split(/\r?\n/)
      .map((line) => line.replace(/^[-•*\s]+/, '').trim())
      .filter(Boolean);
  }
  return [];
}

function normalizeObservation(raw: Record<string, unknown>): MemoryBoardObservation {
  const narrative = truncateText(raw.narrative || raw.text || '');
  const allFacts = parseAllStrings(raw.facts);
  const facts = allFacts.slice(0, MAX_FACTS_PER_ITEM).map((item) => truncateText(item, 500));
  const factsOmittedCount = Math.max(0, allFacts.length - facts.length);
  const concepts = parseAllStrings(raw.concepts)
    .slice(0, 10)
    .map((item) => truncateText(item, 120));
  return {
    id: Number(raw.id) || 0,
    project: typeof raw.project === 'string' && raw.project ? raw.project : 'global',
    type: typeof raw.type === 'string' && raw.type ? raw.type : 'discovery',
    title: truncateText(raw.title || '', 300),
    subtitle: truncateText(raw.subtitle || '', 400),
    narrative,
    facts,
    factsOmittedCount,
    concepts,
    platformSource: typeof raw.platform_source === 'string' ? raw.platform_source : '',
    createdAt: typeof raw.created_at === 'string' ? raw.created_at : '',
    createdAtEpoch: Number(raw.created_at_epoch) || 0,
  };
}

function normalizeSummary(raw: Record<string, unknown>): MemoryBoardSummary {
  return {
    id: Number(raw.id) || 0,
    project: typeof raw.project === 'string' && raw.project ? raw.project : 'global',
    request: truncateText(raw.request || '', 1000),
    investigated: truncateText(raw.investigated || '', 1000),
    learned: truncateText(raw.learned || '', 1000),
    completed: truncateText(raw.completed || '', 1000),
    nextSteps: truncateText(raw.next_steps || '', 1000),
    notes: truncateText(raw.notes || '', 1000),
    platformSource: typeof raw.platform_source === 'string' ? raw.platform_source : '',
    createdAt: typeof raw.created_at === 'string' ? raw.created_at : '',
    createdAtEpoch: Number(raw.created_at_epoch) || 0,
  };
}

function normalizeSession(raw: Record<string, unknown>): MemoryBoardSession {
  const title =
    (typeof raw.custom_title === 'string' && raw.custom_title.trim())
    || (typeof raw.summary_title === 'string' && raw.summary_title.trim())
    || '';
  return {
    contentSessionId: typeof raw.content_session_id === 'string' ? raw.content_session_id : '',
    project: typeof raw.project === 'string' && raw.project ? raw.project : 'global',
    platformSource: typeof raw.platform_source === 'string' ? raw.platform_source : '',
    title: truncateText(title, 300),
    firstPrompt: truncateText(raw.first_prompt || raw.user_prompt || '', 1000),
    startedAtEpoch: Number(raw.started_at_epoch) || 0,
    itemCount: Number(raw.item_count) || 0,
  };
}

function filterSessionsByQuery(sessions: MemoryBoardSession[], query: string): MemoryBoardSession[] {
  if (!query) return sessions;
  const folded = foldCase(query);
  return sessions.filter(
    (s) =>
      foldCase(s.title).includes(folded)
      || foldCase(s.firstPrompt).includes(folded)
      || foldCase(s.project).includes(folded),
  );
}

function clampBoardLimit(rawLimit: unknown, fallback = DEFAULT_BOARD_LIMIT): number {
  const parsed = Number(rawLimit);
  return Number.isFinite(parsed)
    ? Math.max(1, Math.min(Math.floor(parsed), MAX_BOARD_LIMIT))
    : fallback;
}

function clampOffset(rawOffset: unknown): number {
  const parsed = Number(rawOffset);
  return Number.isFinite(parsed) && parsed > 0 ? Math.min(Math.floor(parsed), MAX_LISTING_OFFSET) : 0;
}

function normalizeProjectFilter(rawProject: unknown): string {
  return typeof rawProject === 'string' && rawProject.trim() && rawProject.trim() !== 'all'
    ? rawProject.trim()
    : '';
}

function normalizeObsTypeFilter(rawObsType: unknown): string {
  return typeof rawObsType === 'string' && rawObsType.trim() && rawObsType.trim() !== 'all'
    ? rawObsType.trim()
    : '';
}

function emptyPagination(): MemoryBoardPagination {
  return {
    observationsHasMore: false,
    observationsNextCursor: null,
    observationsNextOffset: 0,
    summariesHasMore: false,
    summariesNextCursor: null,
    summariesNextOffset: 0,
    sessionsHasMore: false,
    sessionsNextOffset: 0,
  };
}

function formatHttpError(status: number, data: unknown, errorText?: string): string {
  if (data && typeof data === 'object' && 'error' in data && typeof (data as { error?: unknown }).error === 'string') {
    return (data as { error: string }).error;
  }
  if (errorText && errorText.trim()) return truncateText(errorText.trim(), 300);
  return `Worker returned HTTP ${status}`;
}

async function fetchWorkerJson<T>(
  endpoint: string,
  options: { method?: string; body?: unknown; timeoutMs?: number } = {},
  restartWorker?: () => Promise<boolean>,
): Promise<{ ok: boolean; status: number; data: T | null; errorText?: string }> {
  const exec = async () => {
    const response = await workerHttpRequest(endpoint, {
      method: options.method ?? 'GET',
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      ...(options.body !== undefined
        ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(options.body) }
        : {}),
    });
    const text = await response.text();
    let parsed: T | null = null;
    if (text) {
      try {
        parsed = JSON.parse(text) as T;
      } catch {
        parsed = null;
      }
    }
    return {
      ok: response.ok,
      status: response.status,
      data: parsed,
      ...(response.ok ? {} : { errorText: text || response.statusText }),
    };
  };

  if (restartWorker) {
    return withWorkerRestartOnRefusedConnection(exec, restartWorker);
  }
  return exec();
}

type SectionFetchResult<T> = { ok: true; data: T } | { ok: false; error: string };

async function fetchSection<T>(
  endpoint: string,
  restartWorker?: () => Promise<boolean>,
): Promise<SectionFetchResult<T>> {
  try {
    const res = await fetchWorkerJson<T>(endpoint, {}, restartWorker);
    if (!res.ok) {
      return { ok: false, error: formatHttpError(res.status, res.data, res.errorText) };
    }
    if (res.data === null) {
      return { ok: false, error: `Invalid JSON response from ${endpoint}` };
    }
    return { ok: true, data: res.data };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.debug('SYSTEM', 'Memory board worker request failed', { endpoint }, error instanceof Error ? error : new Error(message));
    return { ok: false, error: message };
  }
}

interface FeedListResponse {
  items?: Record<string, unknown>[];
  hasMore?: boolean;
  nextCursor?: string | null;
}

interface SearchListResponse {
  observations?: Record<string, unknown>[];
  sessions?: Record<string, unknown>[];
}

interface SessionsListResponse {
  sessions?: Record<string, unknown>[];
  hasMore?: boolean;
}

function buildSearchEndpoint(params: {
  query: string;
  project: string;
  obsType?: string;
  category?: 'observations' | 'sessions';
  limit: number;
  offset: number;
}): string | null {
  const maxAllowed = MAX_LISTING_OFFSET + 1 - params.offset;
  if (maxAllowed <= 0) return null;
  const fetchLimit = Math.min(params.limit + 1, maxAllowed);
  const qs = new URLSearchParams({
    format: 'json',
    viewer: 'true',
    limit: String(fetchLimit),
    offset: String(params.offset),
  });
  if (params.query) qs.set('query', params.query);
  if (params.project) qs.set('project', params.project);
  if (params.category) qs.set('type', params.category);
  if (params.obsType) qs.set('obs_type', params.obsType);
  return `/api/search?${qs.toString()}`;
}

function sliceSearchPage<T>(
  rawRows: Record<string, unknown>[] | undefined,
  normalize: (raw: Record<string, unknown>) => T,
  limit: number,
  offset: number,
): { items: T[]; hasMore: boolean; nextOffset: number } {
  const rows = rawRows ?? [];
  const hasMoreRaw = rows.length > limit;
  const items = rows.slice(0, limit).map(normalize);
  const nextOffset = offset + items.length;
  const hasMore = hasMoreRaw && nextOffset < MAX_LISTING_OFFSET;
  return { items, hasMore, nextOffset };
}

function buildFeedEndpoint(
  base: '/api/observations' | '/api/summaries',
  limit: number,
  project: string,
  cursor?: string | null,
  offset = 0,
): string {
  const qs = new URLSearchParams({ limit: String(limit) });
  if (project) qs.set('project', project);
  if (cursor !== undefined && cursor !== null) {
    qs.set('cursor', cursor);
  } else if (offset > 0) {
    qs.set('offset', String(offset));
  } else {
    // Empty cursor enables O(1) keyset paging starting from the newest row.
    qs.set('cursor', '');
  }
  return `${base}?${qs.toString()}`;
}

function hasDashboardErrors(data: MemoryBoardDashboardData): boolean {
  if (!data.worker.online) return true;
  return Object.values(data.errors).some((msg) => typeof msg === 'string' && msg.length > 0);
}

export async function fetchMemoryBoardDashboard(
  args: { query?: string; project?: string; obsType?: string; limit?: number },
  restartWorker?: () => Promise<boolean>,
): Promise<MemoryBoardDashboardData> {
  const query = typeof args.query === 'string' ? args.query.trim() : '';
  const project = normalizeProjectFilter(args.project);
  const obsType = normalizeObsTypeFilter(args.obsType);
  const limit = clampBoardLimit(args.limit, DEFAULT_BOARD_LIMIT);

  const fallbackPort = getWorkerPort();
  const errors: MemoryBoardDashboardErrors = {};
  const pagination = emptyPagination();

  const health = await fetchSection<{
    status?: string;
    version?: string;
    ai?: { provider?: string };
  }>('/api/health', restartWorker);

  if (!health.ok || health.data.status !== 'ok') {
    errors.worker = health.ok
      ? `Worker health check returned status "${health.data.status ?? 'unknown'}"`
      : health.error;
    return {
      worker: {
        online: false,
        version: '',
        provider: '',
        port: fallbackPort,
        viewerUrl: getViewerBaseUrl(fallbackPort),
      },
      stats: {
        observations: null,
        summaries: null,
        sessions: null,
        dbSizeBytes: null,
        backupConfigured: null,
      },
      pagination,
      errors,
      projects: [],
      observations: [],
      summaries: [],
      sessions: [],
    };
  }

  const projectQs = project ? `&project=${encodeURIComponent(project)}` : '';
  const sessionsEndpoint = `/api/sessions?limit=${DEFAULT_SESSIONS_LIMIT}${projectQs}`;

  const [statsRes, projectsRes, backupRes, sessionsRes] = await Promise.all([
    fetchSection<{
      worker?: { version?: string; port?: number };
      database?: { size?: number; observations?: number; sessions?: number; summaries?: number };
    }>('/api/stats', restartWorker),
    fetchSection<{ projects?: string[] }>('/api/projects', restartWorker),
    fetchSection<{ configured?: boolean }>('/api/backup/status', restartWorker),
    fetchSection<SessionsListResponse>(sessionsEndpoint, restartWorker),
  ]);

  if (!statsRes.ok) errors.stats = statsRes.error;
  if (!projectsRes.ok) errors.projects = projectsRes.error;
  if (!backupRes.ok) errors.backupStatus = backupRes.error;
  if (!sessionsRes.ok) errors.sessions = sessionsRes.error;

  let observations: MemoryBoardObservation[] = [];
  let summaries: MemoryBoardSummary[] = [];

  if (query && !obsType) {
    const endpoint = buildSearchEndpoint({ query, project, limit, offset: 0 });
    const searchRes = endpoint ? await fetchSection<SearchListResponse>(endpoint, restartWorker) : null;
    if (searchRes?.ok) {
      const obsSlice = sliceSearchPage(searchRes.data.observations, normalizeObservation, limit, 0);
      const sumSlice = sliceSearchPage(searchRes.data.sessions, normalizeSummary, limit, 0);
      observations = obsSlice.items;
      summaries = sumSlice.items;
      pagination.observationsHasMore = obsSlice.hasMore;
      pagination.observationsNextOffset = obsSlice.nextOffset;
      pagination.summariesHasMore = sumSlice.hasMore;
      pagination.summariesNextOffset = sumSlice.nextOffset;
    } else if (searchRes) {
      errors.search = searchRes.error;
    }
  } else if (obsType) {
    const obsEndpoint = buildSearchEndpoint({
      query,
      project,
      obsType,
      category: 'observations',
      limit,
      offset: 0,
    });
    const sumEndpoint = query
      ? buildSearchEndpoint({ query, project, category: 'sessions', limit, offset: 0 })
      : buildFeedEndpoint('/api/summaries', limit, project, '');

    const [obsRes, sumRes] = await Promise.all([
      obsEndpoint ? fetchSection<SearchListResponse>(obsEndpoint, restartWorker) : Promise.resolve(null),
      sumEndpoint
        ? fetchSection<SearchListResponse & FeedListResponse>(sumEndpoint, restartWorker)
        : Promise.resolve(null),
    ]);

    if (obsRes?.ok) {
      const obsSlice = sliceSearchPage(obsRes.data.observations, normalizeObservation, limit, 0);
      observations = obsSlice.items;
      pagination.observationsHasMore = obsSlice.hasMore;
      pagination.observationsNextOffset = obsSlice.nextOffset;
    } else if (obsRes) {
      if (query) errors.search = obsRes.error;
      else errors.observations = obsRes.error;
    }

    if (sumRes?.ok) {
      if (query) {
        const sumSlice = sliceSearchPage(sumRes.data.sessions, normalizeSummary, limit, 0);
        summaries = sumSlice.items;
        pagination.summariesHasMore = sumSlice.hasMore;
        pagination.summariesNextOffset = sumSlice.nextOffset;
      } else {
        summaries = (sumRes.data.items ?? []).map(normalizeSummary);
        const nextCursor = typeof sumRes.data.nextCursor === 'string' && sumRes.data.nextCursor ? sumRes.data.nextCursor : null;
        pagination.summariesNextCursor = nextCursor;
        pagination.summariesNextOffset = summaries.length;
        pagination.summariesHasMore = Boolean(sumRes.data.hasMore) && (nextCursor !== null || summaries.length < MAX_LISTING_OFFSET);
      }
    } else if (sumRes) {
      if (query && !errors.search) errors.search = sumRes.error;
      else if (!query) errors.summaries = sumRes.error;
    }
  } else {
    const [obsRes, sumRes] = await Promise.all([
      fetchSection<FeedListResponse>(buildFeedEndpoint('/api/observations', limit, project, ''), restartWorker),
      fetchSection<FeedListResponse>(buildFeedEndpoint('/api/summaries', limit, project, ''), restartWorker),
    ]);
    if (obsRes.ok) {
      observations = (obsRes.data.items ?? []).map(normalizeObservation);
      const nextCursor = typeof obsRes.data.nextCursor === 'string' && obsRes.data.nextCursor ? obsRes.data.nextCursor : null;
      pagination.observationsNextCursor = nextCursor;
      pagination.observationsNextOffset = observations.length;
      pagination.observationsHasMore = Boolean(obsRes.data.hasMore) && (nextCursor !== null || observations.length < MAX_LISTING_OFFSET);
    } else {
      errors.observations = obsRes.error;
    }

    if (sumRes.ok) {
      summaries = (sumRes.data.items ?? []).map(normalizeSummary);
      const nextCursor = typeof sumRes.data.nextCursor === 'string' && sumRes.data.nextCursor ? sumRes.data.nextCursor : null;
      pagination.summariesNextCursor = nextCursor;
      pagination.summariesNextOffset = summaries.length;
      pagination.summariesHasMore = Boolean(sumRes.data.hasMore) && (nextCursor !== null || summaries.length < MAX_LISTING_OFFSET);
    } else {
      errors.summaries = sumRes.error;
    }
  }

  const rawSessions = sessionsRes.ok ? (sessionsRes.data.sessions ?? []).map(normalizeSession) : [];
  if (sessionsRes.ok) {
    pagination.sessionsNextOffset = rawSessions.length;
    pagination.sessionsHasMore = Boolean(sessionsRes.data.hasMore) && rawSessions.length < MAX_LISTING_OFFSET;
  }
  const sessions = filterSessionsByQuery(rawSessions, query);

  const resolvedPort = (statsRes.ok ? Number(statsRes.data.worker?.port) : 0) || fallbackPort;
  const resolvedVersion = String(health.data.version || (statsRes.ok ? statsRes.data.worker?.version : '') || '');

  return {
    worker: {
      online: true,
      version: resolvedVersion,
      provider: String(health.data.ai?.provider || ''),
      port: resolvedPort,
      viewerUrl: getViewerBaseUrl(resolvedPort),
    },
    stats: {
      observations: statsRes.ok ? Number(statsRes.data.database?.observations ?? 0) : null,
      summaries: statsRes.ok ? Number(statsRes.data.database?.summaries ?? 0) : null,
      sessions: statsRes.ok ? Number(statsRes.data.database?.sessions ?? 0) : null,
      dbSizeBytes: statsRes.ok ? Number(statsRes.data.database?.size ?? 0) : null,
      backupConfigured: backupRes.ok ? Boolean(backupRes.data.configured) : null,
    },
    pagination,
    errors,
    projects: projectsRes.ok && Array.isArray(projectsRes.data.projects) ? projectsRes.data.projects : [],
    observations,
    summaries,
    sessions,
  };
}

export async function fetchMemoryBoardPage(
  args: {
    section: Exclude<MemoryBoardSection, 'all'>;
    query?: string;
    project?: string;
    obsType?: string;
    limit?: number;
    cursor?: string;
    offset?: number;
  },
  restartWorker?: () => Promise<boolean>,
): Promise<MemoryBoardPageResult> {
  const query = typeof args.query === 'string' ? args.query.trim() : '';
  const project = normalizeProjectFilter(args.project);
  const obsType = normalizeObsTypeFilter(args.obsType);
  const cursor = typeof args.cursor === 'string' && args.cursor.trim() ? args.cursor.trim() : null;
  const offset = clampOffset(args.offset);

  if (args.section === 'observations') {
    const limit = clampBoardLimit(args.limit, DEFAULT_BOARD_LIMIT);
    if (query || obsType) {
      const endpoint = buildSearchEndpoint({
        query,
        project,
        obsType: obsType || undefined,
        category: 'observations',
        limit,
        offset,
      });
      if (!endpoint) {
        return { section: 'observations', observations: [], hasMore: false, nextCursor: null, nextOffset: offset };
      }
      const res = await fetchSection<SearchListResponse>(endpoint, restartWorker);
      if (!res.ok) {
        return { section: 'observations', observations: [], hasMore: false, nextCursor: null, nextOffset: offset, error: res.error };
      }
      const slice = sliceSearchPage(res.data.observations, normalizeObservation, limit, offset);
      return {
        section: 'observations',
        observations: slice.items,
        hasMore: slice.hasMore,
        nextCursor: null,
        nextOffset: slice.nextOffset,
      };
    }

    if (cursor === null && offset >= MAX_LISTING_OFFSET) {
      return { section: 'observations', observations: [], hasMore: false, nextCursor: null, nextOffset: offset };
    }
    const endpoint = buildFeedEndpoint('/api/observations', limit, project, cursor, offset);
    const res = await fetchSection<FeedListResponse>(endpoint, restartWorker);
    if (!res.ok) {
      return { section: 'observations', observations: [], hasMore: false, nextCursor: cursor, nextOffset: offset, error: res.error };
    }
    const items = (res.data.items ?? []).map(normalizeObservation);
    const nextCursor = typeof res.data.nextCursor === 'string' && res.data.nextCursor ? res.data.nextCursor : null;
    const nextOffset = offset + items.length;
    return {
      section: 'observations',
      observations: items,
      hasMore: Boolean(res.data.hasMore) && (nextCursor !== null || nextOffset < MAX_LISTING_OFFSET),
      nextCursor,
      nextOffset,
    };
  }

  if (args.section === 'summaries') {
    const limit = clampBoardLimit(args.limit, DEFAULT_BOARD_LIMIT);
    if (query) {
      const endpoint = buildSearchEndpoint({
        query,
        project,
        category: 'sessions',
        limit,
        offset,
      });
      if (!endpoint) {
        return { section: 'summaries', summaries: [], hasMore: false, nextCursor: null, nextOffset: offset };
      }
      const res = await fetchSection<SearchListResponse>(endpoint, restartWorker);
      if (!res.ok) {
        return { section: 'summaries', summaries: [], hasMore: false, nextCursor: null, nextOffset: offset, error: res.error };
      }
      const slice = sliceSearchPage(res.data.sessions, normalizeSummary, limit, offset);
      return {
        section: 'summaries',
        summaries: slice.items,
        hasMore: slice.hasMore,
        nextCursor: null,
        nextOffset: slice.nextOffset,
      };
    }

    if (cursor === null && offset >= MAX_LISTING_OFFSET) {
      return { section: 'summaries', summaries: [], hasMore: false, nextCursor: null, nextOffset: offset };
    }
    const endpoint = buildFeedEndpoint('/api/summaries', limit, project, cursor, offset);
    const res = await fetchSection<FeedListResponse>(endpoint, restartWorker);
    if (!res.ok) {
      return { section: 'summaries', summaries: [], hasMore: false, nextCursor: cursor, nextOffset: offset, error: res.error };
    }
    const items = (res.data.items ?? []).map(normalizeSummary);
    const nextCursor = typeof res.data.nextCursor === 'string' && res.data.nextCursor ? res.data.nextCursor : null;
    const nextOffset = offset + items.length;
    return {
      section: 'summaries',
      summaries: items,
      hasMore: Boolean(res.data.hasMore) && (nextCursor !== null || nextOffset < MAX_LISTING_OFFSET),
      nextCursor,
      nextOffset,
    };
  }

  const limit = clampBoardLimit(args.limit, DEFAULT_SESSIONS_LIMIT);
  if (offset >= MAX_LISTING_OFFSET) {
    return { section: 'sessions', sessions: [], hasMore: false, nextCursor: null, nextOffset: offset };
  }
  const qs = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  if (project) qs.set('project', project);
  const res = await fetchSection<SessionsListResponse>(`/api/sessions?${qs.toString()}`, restartWorker);
  if (!res.ok) {
    return { section: 'sessions', sessions: [], hasMore: false, nextCursor: null, nextOffset: offset, error: res.error };
  }
  const rawSessions = (res.data.sessions ?? []).map(normalizeSession);
  const nextOffset = offset + rawSessions.length;
  return {
    section: 'sessions',
    sessions: filterSessionsByQuery(rawSessions, query),
    hasMore: Boolean(res.data.hasMore) && nextOffset < MAX_LISTING_OFFSET,
    nextCursor: null,
    nextOffset,
  };
}

export async function addMemoryBoardEntry(
  args: { title?: string; narrative?: string; project?: string },
  restartWorker?: () => Promise<boolean>,
): Promise<MemoryBoardAddResult> {
  const title = typeof args.title === 'string' ? args.title.trim() : '';
  const narrative = typeof args.narrative === 'string' ? args.narrative.trim() : '';
  if (!title || !narrative) {
    return { ok: false, error: 'Both title and narrative are required.' };
  }
  const project = typeof args.project === 'string' && args.project.trim() ? args.project.trim() : 'global';

  try {
    const res = await fetchWorkerJson<{
      id?: number;
      success?: boolean;
      skipped?: boolean;
      reason?: string;
      error?: string;
    }>(
      '/api/memory/save',
      {
        method: 'POST',
        body: {
          title,
          text: narrative,
          project,
          metadata: {
            source: 'antigravity-memory-board',
            platformSource: 'antigravity-cli',
          },
        },
      },
      restartWorker,
    );
    if (!res.ok) {
      return { ok: false, error: formatHttpError(res.status, res.data, res.errorText) };
    }
    if (res.data?.skipped) {
      return { ok: false, skipped: true, error: res.data.reason || 'Project is excluded in settings.' };
    }
    return { ok: true, id: res.data?.id };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function deleteMemoryBoardEntry(
  args: { id?: number | string },
  restartWorker?: () => Promise<boolean>,
): Promise<MemoryBoardDeleteResult> {
  const id = Number(args.id);
  if (!Number.isSafeInteger(id) || id <= 0) {
    return { ok: false, error: 'A positive integer memory id is required.' };
  }
  try {
    const res = await fetchWorkerJson<{ success?: boolean; error?: string }>(
      `/api/observation/${id}`,
      { method: 'DELETE' },
      restartWorker,
    );
    if (!res.ok) {
      return { ok: false, error: formatHttpError(res.status, res.data, res.errorText) };
    }
    return { ok: true, id };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function checkMemoryBoardUpdate(
  args: { force?: boolean } = {},
  restartWorker?: () => Promise<boolean>,
): Promise<MemoryBoardUpdateCheckResult> {
  const endpoint = args.force ? '/api/version/check?force=true' : '/api/version/check';
  try {
    const res = await fetchWorkerJson<Partial<UpdateCheckResult> & { error?: string }>(
      endpoint,
      { method: 'GET', timeoutMs: 20_000 },
      restartWorker,
    );
    if (!res.ok) {
      return {
        ok: false,
        ...(typeof res.data?.currentVersion === 'string' ? { currentVersion: res.data.currentVersion } : {}),
        error: formatHttpError(res.status, res.data, res.errorText),
      };
    }
    const data = res.data;
    if (
      !data
      || typeof data.currentVersion !== 'string'
      || typeof data.latestVersion !== 'string'
      || typeof data.updateAvailable !== 'boolean'
      || typeof data.status !== 'string'
      || !(UPDATE_CHECK_STATUSES as readonly string[]).includes(data.status)
    ) {
      return { ok: false, error: 'Invalid update check response from worker.' };
    }
    return {
      ok: true,
      status: data.status as UpdateCheckResult['status'],
      currentVersion: data.currentVersion,
      latestVersion: data.latestVersion,
      updateAvailable: data.updateAvailable,
      checkedAt: typeof data.checkedAt === 'string' ? data.checkedAt : new Date().toISOString(),
      releaseUrl: typeof data.releaseUrl === 'string' && data.releaseUrl ? data.releaseUrl : claudeMemReleaseUrl(data.latestVersion),
      updateCommand: typeof data.updateCommand === 'string' && data.updateCommand ? data.updateCommand : CLAUDE_MEM_UPDATE_COMMAND,
    };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function triggerMemoryBoardBackup(
  restartWorker?: () => Promise<boolean>,
): Promise<MemoryBoardBackupResult> {
  try {
    const res = await fetchWorkerJson<{
      success?: boolean;
      snapshot?: { name?: string; bytes?: number };
      error?: string;
    }>('/api/backup/run', { method: 'POST', timeoutMs: 60_000 }, restartWorker);

    if (!res.ok) {
      const errMsg = formatHttpError(res.status, res.data, res.errorText);
      const notConfigured = res.status === 400 && /not enabled/i.test(errMsg);
      return {
        ok: false,
        ...(notConfigured ? { configured: false } : {}),
        error: errMsg,
      };
    }
    return {
      ok: true,
      configured: true,
      snapshot: res.data?.snapshot,
    };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

function parseBoardSection(raw: unknown): MemoryBoardSection {
  if (raw === 'observations' || raw === 'summaries' || raw === 'sessions') return raw;
  return 'all';
}

export function createMemoryBoardTools(restartWorker?: () => Promise<boolean>): MemoryBoardToolDefinition[] {
  return [
    {
      name: 'open_memory_board',
      title: 'Claude-Mem',
      description:
        'Open the interactive Claude-Mem memory board UI in the Antigravity App to browse, search, add, delete, and back up persistent memories.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Optional initial search query' },
          project: { type: 'string', description: 'Optional project filter (or "all")' },
          obsType: { type: 'string', description: 'Optional observation type filter (or "all")' },
          limit: { type: 'integer', minimum: 1, maximum: MAX_BOARD_LIMIT, description: 'Optional max records per view' },
        },
        additionalProperties: false,
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: {
        ui: { resourceUri: MEMORY_BOARD_RESOURCE_URI },
        'com.google.antigravity/ui': {
          entrypoints: [
            { type: 'global', title: 'Claude-Mem' },
            { type: 'aux_pane', title: 'Claude-Mem' },
          ],
        },
      },
      handler: async (args) => {
        const data = await fetchMemoryBoardDashboard(
          {
            query: typeof args.query === 'string' ? args.query : undefined,
            project: typeof args.project === 'string' ? args.project : undefined,
            obsType: typeof args.obsType === 'string' ? args.obsType : undefined,
            limit: typeof args.limit === 'number' ? args.limit : undefined,
          },
          restartWorker,
        );
        const failed = hasDashboardErrors(data);
        const summary = data.worker.online
          ? (failed
            ? `Opened Claude-Mem memory board with partial errors: ${Object.values(data.errors).filter(Boolean).join('; ')}`
            : `Opened Claude-Mem memory board: ${data.stats.observations ?? 0} memories, ${data.stats.summaries ?? 0} summaries, ${data.stats.sessions ?? 0} sessions.`)
          : `Claude-Mem worker is unavailable: ${data.errors.worker || 'offline'}`;
        return {
          content: [{ type: 'text', text: summary }],
          structuredContent: data,
          ...(failed ? { isError: true } : {}),
        };
      },
    },
    {
      name: 'app_fetch_dashboard',
      title: 'Fetch Memory Board Dashboard',
      description: 'Internal MCP App tool to load observations, summaries, sessions, paginated slices, and worker stats.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          project: { type: 'string' },
          obsType: { type: 'string' },
          limit: { type: 'integer', minimum: 1, maximum: MAX_BOARD_LIMIT },
          section: { type: 'string', enum: ['all', 'observations', 'summaries', 'sessions'] },
          cursor: { type: 'string' },
          offset: { type: 'integer', minimum: 0, maximum: MAX_LISTING_OFFSET },
        },
        additionalProperties: false,
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: { ui: { visibility: ['app'] } },
      handler: async (args) => {
        const section = parseBoardSection(args.section);
        if (section !== 'all') {
          const page = await fetchMemoryBoardPage(
            {
              section,
              query: typeof args.query === 'string' ? args.query : undefined,
              project: typeof args.project === 'string' ? args.project : undefined,
              obsType: typeof args.obsType === 'string' ? args.obsType : undefined,
              limit: typeof args.limit === 'number' ? args.limit : undefined,
              cursor: typeof args.cursor === 'string' ? args.cursor : undefined,
              offset: typeof args.offset === 'number' ? args.offset : undefined,
            },
            restartWorker,
          );
          const failed = Boolean(page.error);
          return {
            content: [{ type: 'text', text: failed ? page.error || 'Page fetch failed' : 'ok' }],
            structuredContent: page,
            ...(failed ? { isError: true } : {}),
          };
        }

        const data = await fetchMemoryBoardDashboard(
          {
            query: typeof args.query === 'string' ? args.query : undefined,
            project: typeof args.project === 'string' ? args.project : undefined,
            obsType: typeof args.obsType === 'string' ? args.obsType : undefined,
            limit: typeof args.limit === 'number' ? args.limit : undefined,
          },
          restartWorker,
        );
        const failed = hasDashboardErrors(data);
        const text = failed
          ? Object.values(data.errors).filter(Boolean).join('; ') || 'Dashboard fetch failed'
          : 'ok';
        return {
          content: [{ type: 'text', text }],
          structuredContent: data,
          ...(failed ? { isError: true } : {}),
        };
      },
    },
    {
      name: 'app_add_memory',
      title: 'Add Memory Board Entry',
      description: 'Internal MCP App tool to save a manual memory via the Claude-Mem worker API.',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          project: { type: 'string' },
          narrative: { type: 'string' },
        },
        required: ['title', 'narrative'],
        additionalProperties: false,
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      _meta: { ui: { visibility: ['app'] } },
      handler: async (args) => {
        const result = await addMemoryBoardEntry(
          {
            title: typeof args.title === 'string' ? args.title : undefined,
            narrative: typeof args.narrative === 'string' ? args.narrative : undefined,
            project: typeof args.project === 'string' ? args.project : undefined,
          },
          restartWorker,
        );
        return {
          content: [{ type: 'text', text: result.ok ? 'added' : result.error || 'failed' }],
          structuredContent: result,
          ...(result.ok ? {} : { isError: true }),
        };
      },
    },
    {
      name: 'app_delete_memory',
      title: 'Delete Memory Board Entry',
      description: 'Internal MCP App tool to permanently delete an observation by ID via the Claude-Mem worker API.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'integer', minimum: 1 },
        },
        required: ['id'],
        additionalProperties: false,
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
      _meta: { ui: { visibility: ['app'] } },
      handler: async (args) => {
        const result = await deleteMemoryBoardEntry(
          { id: typeof args.id === 'number' || typeof args.id === 'string' ? args.id : undefined },
          restartWorker,
        );
        return {
          content: [{ type: 'text', text: result.ok ? 'deleted' : result.error || 'failed' }],
          structuredContent: result,
          ...(result.ok ? {} : { isError: true }),
        };
      },
    },
    {
      name: 'app_trigger_backup',
      title: 'Trigger Local Snapshot Backup',
      description: 'Internal MCP App tool to trigger a local SQLite snapshot backup via the worker API.',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      _meta: { ui: { visibility: ['app'] } },
      handler: async () => {
        const result = await triggerMemoryBoardBackup(restartWorker);
        return {
          content: [{ type: 'text', text: result.ok ? 'backup complete' : result.error || 'backup failed' }],
          structuredContent: result,
          ...(result.ok ? {} : { isError: true }),
        };
      },
    },
    {
      name: 'app_check_update',
      title: 'Check for Updates',
      description: 'Internal MCP App tool to check whether a newer promoted Claude-Mem release is available.',
      inputSchema: {
        type: 'object',
        properties: {
          force: { type: 'boolean', description: 'Bypass the short server cache window when allowed' },
        },
        additionalProperties: false,
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
      _meta: { ui: { visibility: ['app'] } },
      handler: async (args) => {
        const result = await checkMemoryBoardUpdate({ force: args.force === true }, restartWorker);
        const text = result.ok
          ? (result.updateAvailable
            ? `update available: v${result.currentVersion} -> v${result.latestVersion}`
            : `up to date: v${result.currentVersion}`)
          : result.error || 'update check failed';
        return {
          content: [{ type: 'text', text }],
          structuredContent: result,
          ...(result.ok ? {} : { isError: true }),
        };
      },
    },
  ];
}
