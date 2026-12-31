import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { SelectedRuntime } from '../services/hooks/runtime-selector.js';
import { isAntigravityHookPlatform } from '../shared/platform-source.js';
import { getViewerBaseUrl, getWorkerPort, workerHttpRequest } from '../shared/worker-utils.js';
import { withWorkerRestartOnRefusedConnection } from './worker-restart.js';
import { logger } from '../utils/logger.js';
import type {
  MemoryBoardAddResult,
  MemoryBoardBackupResult,
  MemoryBoardDashboardData,
  MemoryBoardDeleteResult,
  MemoryBoardObservation,
  MemoryBoardSession,
  MemoryBoardSummary,
} from '../ui/memory-board/types.js';

export const MEMORY_BOARD_RESOURCE_URI = 'ui://claude-mem/memory-board.html';
export const MEMORY_BOARD_MIME_TYPE = 'text/html;profile=mcp-app';
const MEMORY_BOARD_MAX_HTML_BYTES = 10 * 1024 * 1024;
const MAX_BOARD_LIMIT = 100;
const DEFAULT_BOARD_LIMIT = 60;
const MAX_TEXT_CHARS = 4000;
const MAX_FACTS_PER_ITEM = 12;

export const ANTIGRAVITY_MEMORY_BOARD_TOOL_NAMES = [
  'open_memory_board',
  'app_fetch_dashboard',
  'app_add_memory',
  'app_delete_memory',
  'app_trigger_backup',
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
 * Enable the Antigravity native MCP App memory board only when the MCP server
 * runs under an Antigravity host in local worker mode, unless explicitly opted out.
 */
export function isAntigravityMemoryBoardEnabled(
  env: NodeJS.ProcessEnv = process.env,
  runtime: SelectedRuntime = 'worker',
): boolean {
  if (runtime !== 'worker') return false;
  if (env.CLAUDE_MEM_ANTIGRAVITY_PANEL_DISABLED?.trim().toLowerCase() === 'true') return false;
  const rawSource = env.CLAUDE_MEM_PLATFORM_SOURCE?.trim().toLowerCase() ?? '';
  if (!rawSource) return false;
  return isAntigravityHookPlatform(rawSource);
}

export async function readMemoryBoardHtml(
  pluginRoot: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string> {
  const overridePath = env.CLAUDE_MEM_MEMORY_BOARD_HTML?.trim();
  const htmlPath = overridePath ? resolve(overridePath) : resolve(pluginRoot, 'ui', 'memory-board.html');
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
  return `${value.slice(0, maxChars - 1)}…`;
}

function parseStringList(value: unknown, maxItems = MAX_FACTS_PER_ITEM): string[] {
  if (!value) return [];
  if (Array.isArray(value)) {
    return value
      .map((item) => (typeof item === 'string' ? item.trim() : String(item ?? '').trim()))
      .filter(Boolean)
      .slice(0, maxItems)
      .map((item) => truncateText(item, 500));
  }
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) return parseStringList(parsed, maxItems);
    } catch {
      // Plain newline-delimited fallback
    }
    return value
      .split(/\r?\n/)
      .map((line) => line.replace(/^[-•*\s]+/, '').trim())
      .filter(Boolean)
      .slice(0, maxItems)
      .map((item) => truncateText(item, 500));
  }
  return [];
}

function normalizeObservation(raw: Record<string, unknown>): MemoryBoardObservation {
  const narrative = truncateText(raw.narrative || raw.text || '');
  return {
    id: Number(raw.id) || 0,
    project: typeof raw.project === 'string' && raw.project ? raw.project : 'global',
    type: typeof raw.type === 'string' && raw.type ? raw.type : 'discovery',
    title: truncateText(raw.title || '', 300),
    subtitle: truncateText(raw.subtitle || '', 400),
    narrative,
    facts: parseStringList(raw.facts),
    concepts: parseStringList(raw.concepts, 10),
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

export async function fetchMemoryBoardDashboard(
  args: { query?: string; project?: string; limit?: number },
  restartWorker?: () => Promise<boolean>,
): Promise<MemoryBoardDashboardData> {
  const query = typeof args.query === 'string' ? args.query.trim() : '';
  const project = typeof args.project === 'string' && args.project.trim() && args.project !== 'all'
    ? args.project.trim()
    : '';
  const parsedLimit = Number(args.limit);
  const limit = Number.isFinite(parsedLimit)
    ? Math.max(1, Math.min(Math.floor(parsedLimit), MAX_BOARD_LIMIT))
    : DEFAULT_BOARD_LIMIT;

  const fallbackPort = getWorkerPort();
  const safeFetch = async <T>(endpoint: string): Promise<T | null> => {
    try {
      const res = await fetchWorkerJson<T>(endpoint, {}, restartWorker);
      return res.ok ? res.data : null;
    } catch (error) {
      logger.debug('SYSTEM', 'Memory board worker request failed', { endpoint }, error instanceof Error ? error : new Error(String(error)));
      return null;
    }
  };

  const health = await safeFetch<{
    status?: string;
    version?: string;
    ai?: { provider?: string };
  }>('/api/health');

  const online = health?.status === 'ok';
  if (!online) {
    return {
      worker: {
        online: false,
        version: '',
        provider: '',
        port: fallbackPort,
        viewerUrl: getViewerBaseUrl(fallbackPort),
      },
      stats: {
        observations: 0,
        summaries: 0,
        sessions: 0,
        dbSizeBytes: 0,
        backupConfigured: false,
      },
      projects: [],
      observations: [],
      summaries: [],
      sessions: [],
    };
  }

  const projectQs = project ? `&project=${encodeURIComponent(project)}` : '';
  const sessionsEndpoint = `/api/sessions?limit=40${projectQs}`;

  const [statsRes, projectsRes, backupRes, sessionsRes] = await Promise.all([
    safeFetch<{
      worker?: { version?: string; port?: number };
      database?: { size?: number; observations?: number; sessions?: number; summaries?: number };
    }>('/api/stats'),
    safeFetch<{ projects?: string[] }>('/api/projects'),
    safeFetch<{ configured?: boolean }>('/api/backup/status'),
    safeFetch<{ sessions?: Record<string, unknown>[] }>(sessionsEndpoint),
  ]);

  let observations: MemoryBoardObservation[] = [];
  let summaries: MemoryBoardSummary[] = [];

  if (query) {
    const searchQs = new URLSearchParams({
      query,
      format: 'json',
      limit: String(limit),
    });
    if (project) searchQs.set('project', project);
    const searchRes = await safeFetch<{
      observations?: Record<string, unknown>[];
      sessions?: Record<string, unknown>[];
    }>(`/api/search?${searchQs.toString()}`);

    observations = (searchRes?.observations ?? []).map(normalizeObservation);
    summaries = (searchRes?.sessions ?? []).map(normalizeSummary);
  } else {
    const [obsRes, sumRes] = await Promise.all([
      safeFetch<{ items?: Record<string, unknown>[] }>(`/api/observations?limit=${limit}${projectQs}`),
      safeFetch<{ items?: Record<string, unknown>[] }>(`/api/summaries?limit=${limit}${projectQs}`),
    ]);
    observations = (obsRes?.items ?? []).map(normalizeObservation);
    summaries = (sumRes?.items ?? []).map(normalizeSummary);
  }

  let sessions = (sessionsRes?.sessions ?? []).map(normalizeSession);
  if (query) {
    const qLower = query.toLowerCase();
    sessions = sessions.filter(
      (s) =>
        s.title.toLowerCase().includes(qLower)
        || s.firstPrompt.toLowerCase().includes(qLower)
        || s.project.toLowerCase().includes(qLower),
    );
  }

  const resolvedPort = Number(statsRes?.worker?.port) || fallbackPort;
  const resolvedVersion = String(health?.version || statsRes?.worker?.version || '');

  return {
    worker: {
      online: true,
      version: resolvedVersion,
      provider: String(health?.ai?.provider || ''),
      port: resolvedPort,
      viewerUrl: getViewerBaseUrl(resolvedPort),
    },
    stats: {
      observations: Number(statsRes?.database?.observations) || 0,
      summaries: Number(statsRes?.database?.summaries) || 0,
      sessions: Number(statsRes?.database?.sessions) || 0,
      dbSizeBytes: Number(statsRes?.database?.size) || 0,
      backupConfigured: Boolean(backupRes?.configured),
    },
    projects: Array.isArray(projectsRes?.projects) ? projectsRes.projects : [],
    observations,
    summaries,
    sessions,
  };
}

export async function addMemoryBoardEntry(
  args: { title?: string; narrative?: string; type?: string; project?: string },
  restartWorker?: () => Promise<boolean>,
): Promise<MemoryBoardAddResult> {
  const title = typeof args.title === 'string' ? args.title.trim() : '';
  const narrative = typeof args.narrative === 'string' ? args.narrative.trim() : '';
  if (!title || !narrative) {
    return { ok: false, error: 'Both title and narrative are required.' };
  }
  const project = typeof args.project === 'string' && args.project.trim() ? args.project.trim() : 'global';
  const memType = typeof args.type === 'string' && args.type.trim() ? args.type.trim() : 'preference';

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
            type: memType,
            source: 'antigravity-memory-board',
            platformSource: 'antigravity-cli',
          },
        },
      },
      restartWorker,
    );
    if (!res.ok) {
      return { ok: false, error: res.data?.error || res.errorText || `HTTP ${res.status}` };
    }
    if (res.data?.skipped) {
      return { ok: false, skipped: true, error: res.data.reason || 'skipped' };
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
      return { ok: false, error: res.data?.error || res.errorText || `HTTP ${res.status}` };
    }
    return { ok: true, id };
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
      const errMsg = res.data?.error || res.errorText || `HTTP ${res.status}`;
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

export function createMemoryBoardTools(restartWorker?: () => Promise<boolean>): MemoryBoardToolDefinition[] {
  return [
    {
      name: 'open_memory_board',
      title: 'Claude-Mem',
      description:
        'Open the interactive Claude-Mem memory board UI in Antigravity to browse, search, add, delete, and back up persistent memories.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Optional initial search query' },
          project: { type: 'string', description: 'Optional project filter (or "all")' },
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
            limit: typeof args.limit === 'number' ? args.limit : undefined,
          },
          restartWorker,
        );
        const summary = data.worker.online
          ? `Opened Claude-Mem memory board: ${data.stats.observations} memories, ${data.stats.summaries} summaries, ${data.stats.sessions} sessions.`
          : 'Opened Claude-Mem memory board (worker is currently offline).';
        return {
          content: [{ type: 'text', text: summary }],
          structuredContent: data,
        };
      },
    },
    {
      name: 'app_fetch_dashboard',
      title: 'Fetch Memory Board Dashboard',
      description: 'Internal MCP App tool to load observations, summaries, sessions, and worker stats.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          project: { type: 'string' },
          limit: { type: 'integer', minimum: 1, maximum: MAX_BOARD_LIMIT },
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
        const data = await fetchMemoryBoardDashboard(
          {
            query: typeof args.query === 'string' ? args.query : undefined,
            project: typeof args.project === 'string' ? args.project : undefined,
            limit: typeof args.limit === 'number' ? args.limit : undefined,
          },
          restartWorker,
        );
        return {
          content: [{ type: 'text', text: 'ok' }],
          structuredContent: data,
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
          type: { type: 'string' },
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
            type: typeof args.type === 'string' ? args.type : undefined,
            project: typeof args.project === 'string' ? args.project : undefined,
          },
          restartWorker,
        );
        return {
          content: [{ type: 'text', text: result.ok ? 'added' : result.error || 'failed' }],
          structuredContent: result,
        };
      },
    },
    {
      name: 'app_delete_memory',
      title: 'Delete Memory Board Entry',
      description: 'Internal MCP App tool to delete an observation by ID via the Claude-Mem worker API.',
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
        };
      },
    },
  ];
}
