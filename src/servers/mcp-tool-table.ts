// The claude-mem MCP tool table: every tool's definition and handler, with
// the visibility rules, shared by the stdio server (mcp-server.ts) and the
// wire gateway's MCP over HTTP (plan Phase 12 task 3). Importing this
// starts nothing; mcp-server.ts is the stdio entry point.

import { logger } from '../utils/logger.js';
import { captureCliEvent } from '../services/telemetry/cli-telemetry.js';
import { mcpToolFeature } from '../services/telemetry/usage.js';
import { spoolWorkStateMcpResult } from '../cli/work-state-telemetry.js';
import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  RootsListChangedNotificationSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { getWorkerPort, workerHttpRequest, resolveWorkerScriptPath } from '../shared/worker-utils.js';
import { ensureWorkerStarted } from '../services/worker-spawner.js';
import { searchCodebase, formatSearchResults } from '../services/smart-file-read/search.js';
import { parseFile, formatFoldedView, unfoldSymbol, formatAvailableSymbols } from '../services/smart-file-read/parser.js';
import { treeSitterCliUnavailableMessage } from '../services/smart-file-read/tree-sitter-bin-path.js';
import { resolveWithinWorkspace } from '../services/smart-file-read/workspace-path.js';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { REVIEW_STACK_CARD_TOOL_SCHEMA, REVIEW_STACK_IMPORT_LIMIT } from '../shared/review-stack.js';
import { existsSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ServerClientError,
  isServerClientError,
  type ServerAddObservationRequest,
  type ServerContextObservationsRequest,
  type ServerRecordEventRequest,
  type ServerSearchObservationsRequest,
} from '../services/hooks/server-client.js';
import {
  selectRuntime,
  buildServerContext,
  type SelectedRuntime,
  type ServerRuntimeContext,
} from '../services/hooks/runtime-selector.js';
import { normalizePlatformSource, withDefaultPlatformSource } from '../shared/platform-source.js';
import {
  getAdvertisedMcpToolsForRuntime,
  TEAMBRAIN_TOOL_NAMES,
  withoutDisabledWorkStateTools,
  withoutUnjoinedTeamBrainTools,
  withRuntimeRecallSchemas,
  WORK_STATE_TOOL_NAMES,
} from './mcp-tool-visibility.js';
import { loadFromFileOnce } from '../shared/hook-settings.js';
import { teamBrainConnection } from '../shared/teambrain.js';
import { isWorkStateBatchEnabled, isWorkStateEnabled } from '../shared/work-state-setting.js';
import { parseWorkStateWriteArgs } from '../shared/work-state-batch.js';
import { getProjectContext, type ProjectContext } from '../utils/project-name.js';
import { withCheckoutProjects } from './checkout-search-scope.js';
import { parseProjectList, projectsQueryValues } from '../shared/project-list.js';
import { postCorpusRequestOverSse } from './corpus-worker-stream.js';
import { withWorkerRestartOnRefusedConnection } from './worker-restart.js';
import { ProgressiveSearchError, progressiveSearchToolError } from '../shared/progressive-search.js';
import { formatMcpPayload, formatWorkerMcpResponse, formatWorkStateMcpResponse, mcpTextResult, workerFailureText, serverFailureText, type McpTextPurpose, type McpTextResult } from './mcp-text-format.js';
import { getRequestCwd, runWithCwd } from './request-context.js';
import { readBranchHead } from '../utils/git-head.js';
import type { CwdResolver } from './mcp-http.js';
import { createStdioCwdResolver } from './mcp-project-cwd.js';

/**
 * Where the table's tools reach the worker and which folder they work for.
 * The stdio server runs in the agent's workspace (Claude Code starts it
 * there), so its folder is the checkout. The wire gateway's /mcp serves any
 * agent from a daemon whose own folder means nothing: it has no checkout
 * (project-scoped tools then need `project`, folder tools refuse; unknown is
 * better than wrong), and it reaches the worker over a direct socket so a
 * proxy in its environment never stands in between. Each table carries its
 * own environment (built with it, never a module global), so a process may
 * build both and each keeps its own folder and worker path.
 */
export interface ClaudeMemToolEnvironment {
  /** One worker request, as workerHttpRequest makes it; `headers` are added to the request (an Idempotency-Key). */
  requestWorker(apiPath: string, init?: { method?: 'GET' | 'POST'; jsonBody?: unknown; headers?: Record<string, string> }): Promise<Response>;
  /** A long corpus request; resolves to its JSON result, throws `Worker API error (<status>): …`. */
  postCorpus(endpoint: string, body: Record<string, unknown>): Promise<unknown>;
  /** The workspace folder, or null when this server has none. */
  workspaceFolder(): string | null;
  /** Whether a refused connection may start the worker. */
  startsWorker: boolean;
}

export const stdioToolEnvironment: ClaudeMemToolEnvironment = {
  requestWorker: (apiPath, init = {}) => workerHttpRequest(apiPath, init.jsonBody === undefined
    ? { method: init.method ?? 'GET', ...(init.headers ? { headers: init.headers } : {}) }
    : { method: init.method ?? 'POST', headers: { 'Content-Type': 'application/json', ...init.headers }, body: JSON.stringify(init.jsonBody) }),
  postCorpus: postCorpusRequestOverSse,
  // Over stdio the process cwd (the workspace the agent started it in); in the
  // stdio server's HTTP mode (`--http`) the cwd of the session making the call.
  workspaceFolder: () => getRequestCwd(),
  startsWorker: true,
};

let mcpServerDirResolutionFailed = false;
const mcpServerDir = (() => {
  if (typeof __dirname !== 'undefined') return __dirname;
  try {
    return dirname(fileURLToPath(import.meta.url));
  } catch (error) {
    mcpServerDirResolutionFailed = true;
    logger.warn('SYSTEM', 'mcp-server: failed to resolve module directory from import.meta.url, falling back to process.cwd()', undefined, error instanceof Error ? error : new Error(String(error)));
    return process.cwd();
  }
})();
// Resolve the worker bundle through the shared oracle — the highest version
// with a complete dependency closure, cache before marketplace — over this
// server's own directory: an MCP server still running out of a stale plugin
// cache dir would otherwise auto-spawn a stale worker. The own-dir
// resolution stays as the fallback for installs without an installed copy.
const WORKER_SCRIPT_PATH = resolveWorkerScriptPath() ?? resolve(mcpServerDir, 'worker-service.cjs');
/** The plugin root this bundle runs from (plugin/scripts/..): a PWD inside it is never a project. */
export const MCP_PLUGIN_ROOT = resolve(mcpServerDir, '..');

function errorIfWorkerScriptMissing(): void {
  if (!mcpServerDirResolutionFailed) return;
  if (existsSync(WORKER_SCRIPT_PATH)) return;

  logger.error(
    'SYSTEM',
    'mcp-server: dirname resolution failed (both __dirname and import.meta.url are unavailable). Fell back to process.cwd() and the resolved WORKER_SCRIPT_PATH does not exist. This is the actual problem — the worker bundle is fine, but mcp-server cannot locate it. Worker auto-start will fail until the dirname-resolution path is fixed.',
    { workerScriptPath: WORKER_SCRIPT_PATH, mcpServerDir }
  );
}

interface WorkerCallOptions {
  query?: Record<string, any>;
  body?: Record<string, any>;
  text?: boolean;
  idempotencyKey?: string;
  /** Long corpus work: read the worker's SSE heartbeat stream instead of one JSON reply. */
  streamCorpusProgress?: boolean;
}

function workerResultPurpose(endpoint: string, writes: boolean): McpTextPurpose {
  if (endpoint === '/api/work-view/review-stack') return 'review-stack';
  if (endpoint === '/api/work-view/review-stack/import') return 'review-import';
  if (endpoint === '/api/memory/save') return 'save';
  if (endpoint === '/api/observations/batch') return 'observations';
  if (endpoint === '/api/tool-uses/batch') return 'tool-uses';
  if (endpoint === '/api/transcript/segment') return 'transcript';
  if (endpoint === '/api/corpus') return writes ? 'corpus-build' : 'corpus-list';
  if (/\/corpus\/[^/]+\/(?:prime|reprime)$/.test(endpoint)) return 'corpus-prime';
  if (/\/corpus\/[^/]+\/rebuild$/.test(endpoint)) return 'corpus-build';
  if (/\/corpus\/[^/]+\/query$/.test(endpoint)) return 'corpus-query';
  return endpoint === '/api/search' ? 'search' : 'context';
}

// Phase 8 — runtime selection for MCP tools.
// In server mode, observation_* tools talk to the server `/v1`
// endpoints via the SAME ServerClient hooks use. This guarantees we
// share the REST core for writes and searches; we never duplicate the
// event-insert + outbox + enqueue logic on the MCP side.
//
// We deliberately resolve the runtime per-call (cheap; reads cached
// settings) so the user can flip CLAUDE_MEM_RUNTIME without restarting
// the MCP server.
type ServerToolContext = ServerRuntimeContext;

interface ServerUnavailable {
  // Phase 1a (cmem-sdk rename): canonical runtime literal is `'server'`.
  runtime: 'server';
  available: false;
  reason: string;
}

interface ServerAvailable extends ServerToolContext {
  available: true;
}

type ServerResolution = ServerAvailable | ServerUnavailable;

function resolveServerToolContext(): ServerResolution | null {
  const runtime: SelectedRuntime = selectRuntime();
  // Phase 1a (cmem-sdk rename): canonical runtime literal is `'server'`.
  // `selectRuntime()` accepts legacy `'server-beta'` settings and returns
  // `'server'` for either.
  if (runtime !== 'server') {
    return null;
  }
  const ctx = buildServerContext();
  if (!ctx) {
    return {
      runtime: 'server',
      available: false,
      reason: 'server runtime is selected but configuration is incomplete (missing url, api key, or project id)',
    };
  }
  return { ...ctx, available: true };
}

function formatToolError(error: unknown): { content: Array<{ type: 'text'; text: string }>; isError: true } {
  if (isServerClientError(error)) {
    const text = error.kind === 'transport' && error.message.includes(' requires CLAUDE_MEM_RUNTIME=server.')
      ? error.message : serverFailureText(error.kind, error.status);
    return { content: mcpTextResult(text).content, isError: true };
  }
  return {
    content: [{
      type: 'text' as const,
      text: `Tool error: ${error instanceof Error ? error.message : String(error)}`,
    }],
    isError: true as const,
  };
}

function requireServerForObservationTool(toolName: string): ServerAvailable {
  const resolution = resolveServerToolContext();
  if (!resolution) {
    throw new ServerClientError(
      'transport',
      `${toolName} requires CLAUDE_MEM_RUNTIME=server. Current runtime is "worker"; use the existing search/timeline/get_observations tools for worker-mode memory access.`,
    );
  }
  if (!resolution.available) {
    throw new ServerClientError('missing_api_key', `${toolName}: ${resolution.reason}`);
  }
  return resolution;
}

function wrapHandler<Args>(
  toolName: string,
  execute: (args: Args) => Promise<{ content: Array<{ type: 'text'; text: string }> }>,
): (args: Args) => Promise<{ content: Array<{ type: 'text'; text: string }>; isError?: boolean }> {
  return async (args: Args) => {
    try {
      return await execute(args);
    } catch (error) {
      if (isServerClientError(error)) logger.warn('SYSTEM', `${toolName} failed`, { errorKind: error.kind, status: error.status });
      else logger.warn('SYSTEM', `${toolName} failed`, undefined, error instanceof Error ? error : new Error(String(error)));
      return formatToolError(error);
    }
  };
}

interface ObservationAddArgs {
  projectId?: string;
  serverSessionId?: string | null;
  contentSessionId?: string | null;
  platformSource?: string | null;
  kind?: string;
  content: string;
  metadata?: Record<string, unknown>;
}

const handleObservationAdd = wrapHandler('observation_add', async (args: ObservationAddArgs) => {
  const ctx = requireServerForObservationTool('observation_add');
  if (typeof args?.content !== 'string' || args.content.trim().length === 0) {
    throw new Error('observation_add: "content" is required');
  }
  const projectId = args.projectId && args.projectId.trim().length > 0 ? args.projectId : ctx.projectId;
  const request: ServerAddObservationRequest = {
    projectId,
    content: args.content,
    ...(args.serverSessionId !== undefined ? { serverSessionId: args.serverSessionId } : {}),
    ...(args.contentSessionId !== undefined ? { contentSessionId: args.contentSessionId } : {}),
    ...(args.platformSource !== undefined ? { platformSource: args.platformSource } : {}),
    ...(args.kind !== undefined ? { kind: args.kind } : {}),
    ...(args.metadata !== undefined ? { metadata: args.metadata } : {}),
  };
  const response = await ctx.client.addObservation(request);
  return formatMcpPayload('observation-add', response);
});

interface ObservationRecordEventArgs {
  projectId?: string;
  serverSessionId?: string | null;
  contentSessionId?: string | null;
  memorySessionId?: string | null;
  platformSource?: string | null;
  sourceType?: 'hook' | 'worker' | 'provider' | 'server' | 'api';
  eventType: string;
  payload?: unknown;
  occurredAtEpoch?: number;
  generate?: boolean;
}

function normalizeMcpPlatformSource(value: string | null): string | null {
  return typeof value === 'string' ? normalizePlatformSource(value) : null;
}

const handleObservationRecordEvent = wrapHandler('observation_record_event', async (args: ObservationRecordEventArgs) => {
  const ctx = requireServerForObservationTool('observation_record_event');
  if (typeof args?.eventType !== 'string' || args.eventType.trim().length === 0) {
    throw new Error('observation_record_event: "eventType" is required');
  }
  const projectId = args.projectId && args.projectId.trim().length > 0 ? args.projectId : ctx.projectId;
  const request: ServerRecordEventRequest = {
    projectId,
    sourceType: args.sourceType ?? 'api',
    eventType: args.eventType,
    occurredAtEpoch: typeof args.occurredAtEpoch === 'number' ? args.occurredAtEpoch : Date.now(),
    ...(args.serverSessionId !== undefined ? { serverSessionId: args.serverSessionId } : {}),
    ...(args.contentSessionId !== undefined ? { contentSessionId: args.contentSessionId } : {}),
    ...(args.memorySessionId !== undefined ? { memorySessionId: args.memorySessionId } : {}),
    ...(args.platformSource !== undefined ? { platformSource: normalizeMcpPlatformSource(args.platformSource) } : {}),
    ...(args.payload !== undefined ? { payload: args.payload } : {}),
    ...(args.generate !== undefined ? { generate: args.generate } : {}),
  };
  const response = await ctx.client.recordEvent(request);
  return formatMcpPayload('event', response);
});

interface ObservationSearchArgs {
  projectId?: string;
  query: string;
  limit?: number;
  platformSource?: string | null;
}

const handleObservationSearch = wrapHandler('observation_search', async (args: ObservationSearchArgs) => {
  const ctx = requireServerForObservationTool('observation_search');
  if (typeof args?.query !== 'string' || args.query.trim().length === 0) {
    throw new Error('observation_search: "query" is required');
  }
  const projectId = args.projectId && args.projectId.trim().length > 0 ? args.projectId : ctx.projectId;
  const request: ServerSearchObservationsRequest = {
    projectId,
    query: args.query,
    ...(args.limit !== undefined ? { limit: args.limit } : {}),
    ...(args.platformSource !== undefined ? { platformSource: normalizeMcpPlatformSource(args.platformSource) } : {}),
  };
  const response = await ctx.client.searchObservations(request);
  return formatMcpPayload('server-search', response);
});

interface ObservationContextArgs {
  projectId?: string;
  // Optional: omit for "recent" (recency-ordered) context instead of a
  // relevance-ranked search (plan-24 step 4, #2991).
  query?: string;
  limit?: number;
  platformSource?: string | null;
}

const handleObservationContext = wrapHandler('observation_context', async (args: ObservationContextArgs) => {
  const ctx = requireServerForObservationTool('observation_context');
  const hasQuery = typeof args?.query === 'string' && args.query.trim().length > 0;
  const projectId = args.projectId && args.projectId.trim().length > 0 ? args.projectId : ctx.projectId;
  const request: ServerContextObservationsRequest = {
    projectId,
    ...(hasQuery ? { query: args.query } : {}),
    ...(args.limit !== undefined ? { limit: args.limit } : {}),
    ...(args.platformSource !== undefined ? { platformSource: normalizeMcpPlatformSource(args.platformSource) } : {}),
  };
  const response = await ctx.client.contextObservations(request);
  return formatMcpPayload('context', response);
});

interface ObservationGenerationStatusArgs {
  jobId?: string;
  job_id?: string;
}

interface SessionStartContextArgs {
  project?: string;
  projects?: string[] | string;
  platformSource?: string | null;
  full?: boolean;
  colors?: boolean;
}

function normalizeProjectsArg(args: SessionStartContextArgs): string[] {
  if (args.projects !== undefined) {
    return parseProjectList(args.projects);
  }
  if (typeof args.project === 'string' && args.project.trim().length > 0) {
    return [args.project];
  }
  return [];
}

const handleObservationGenerationStatus = wrapHandler('observation_generation_status', async (args: ObservationGenerationStatusArgs) => {
  const ctx = requireServerForObservationTool('observation_generation_status');
  const jobId = (args?.jobId ?? args?.job_id ?? '').trim();
  if (!jobId) {
    throw new Error('observation_generation_status: "jobId" is required');
  }
  const response = await ctx.client.getJobStatus(jobId);
  return formatMcpPayload('job', response);
});

/** Start the worker process (the worker was found not answering). */
async function startWorkerProcess(): Promise<boolean> {
  logger.warn('SYSTEM', 'Worker not available, attempting auto-start for MCP client');

  errorIfWorkerScriptMissing();

  try {
    const port = getWorkerPort();
    const result = await ensureWorkerStarted(port, WORKER_SCRIPT_PATH);
    if (result === 'dead') {
      logger.error(
        'SYSTEM',
        'Worker auto-start failed — MCP tools that require the worker (search, timeline, get_observations) will fail until the worker is running. Check earlier log lines for the specific failure reason (Bun not found, missing worker bundle, port conflict, etc.).'
      );
    }
    return result !== 'dead';
  } catch (error: unknown) {
    logger.error(
      'SYSTEM',
      'Worker auto-start threw — MCP tools that require the worker (search, timeline, get_observations) will fail until the worker is running.',
      undefined,
      error instanceof Error ? error : new Error(String(error))
    );
    return false;
  }
}

/**
 * The helpers bound to one table's environment: its checkout, its folder,
 * and its way to the worker.
 */
function toolScopeFor(environment: ClaudeMemToolEnvironment) {
  /**
   * The checkout of the running tool call, resolved once per folder (the folder
   * can differ per call in HTTP mode); null when this table has no workspace folder.
   */
  const checkoutByFolder = new Map<string, ProjectContext>();
  function currentCheckout(): ProjectContext | null {
    const folder = environment.workspaceFolder();
    if (folder === null) return null;
    let checkout = checkoutByFolder.get(folder);
    if (!checkout) {
      checkout = getProjectContext(folder);
      checkoutByFolder.set(folder, checkout);
    }
    return checkout;
  }

  /** `args` widened to the checkout's project keys; as they are when there is no checkout. */
  function withCheckoutScope<T extends { project?: unknown; projects?: unknown }>(args: T): T {
    const checkout = currentCheckout();
    return checkout ? withCheckoutProjects(args, checkout) : args;
  }

  /** The project a tool writes or reads by default: the checkout's; an error when there is none and none was named. */
  function projectOrCheckout(project: unknown, toolName: string): string {
    if (typeof project === 'string' && project.trim() !== '') return project;
    const checkout = currentCheckout();
    if (!checkout) throw new Error(`${toolName}: "project" is required here (this MCP server has no workspace folder to default to)`);
    return checkout.primary;
  }

  /** The workspace folder for folder-bound tools; an error when this server has none. */
  function requiredWorkspaceFolder(toolName: string): string {
    const folder = environment.workspaceFolder();
    if (folder === null) throw new Error(`${toolName} works in this server's workspace folder, and this MCP server has none; use the stdio MCP server in the agent's workspace`);
    return folder;
  }

  /**
   * Branch-scoped memory: the checkout's branch head for worker reads, so the
   * worker can leave out what was learned on another branch's unmerged commits.
   * Always sets all four keys (undefined when there is no branch, or no
   * workspace folder), so a head in the tool's own arguments never reaches the worker.
   */
  function branchHeadQuery(): { headRepo?: string; headBranch?: string; headSha?: string; headRefs?: string } {
    const head = readBranchHead(environment.workspaceFolder());
    return { headRepo: head?.repoRoot, headBranch: head?.branch, headSha: head?.headSha, headRefs: head?.refsDigest };
  }

  async function callWorker(endpoint: string, opts: WorkerCallOptions = {}): Promise<McpTextResult> {
    logger.debug('SYSTEM', '→ Worker API', undefined, { endpoint });

    try {
      // The worker can exit while this server runs (idle exit, a crash,
      // `claude-mem stop`); a refused connection starts it once and resends.
      return await withWorkerRestartOnRefusedConnection(
        () => requestWorker(endpoint, opts),
        startWorkerAfterRefusedConnection,
      );
    } catch (error: unknown) {
      logger.error('SYSTEM', '← Worker API error', { endpoint }, error instanceof Error ? error : new Error(String(error)));
      return mcpTextResult(workerFailureText(error instanceof Error ? error.message : ''), true);
    }
  }

  async function requestWorker(endpoint: string, opts: WorkerCallOptions): Promise<McpTextResult> {
    if (opts.streamCorpusProgress && opts.body) {
      const corpusResult = await environment.postCorpus(endpoint, opts.body);
      logger.debug('SYSTEM', '← Worker API success', undefined, { endpoint });
      return formatWorkerMcpResponse(workerResultPurpose(endpoint, true), corpusResult);
    }

    let response: Response;
    if (opts.body) {
      response = await environment.requestWorker(endpoint, {
        method: 'POST',
        jsonBody: opts.body,
        ...(opts.idempotencyKey ? { headers: { 'Idempotency-Key': opts.idempotencyKey } } : {}),
      });
    } else {
      const searchParams = new URLSearchParams();
      for (const [key, value] of Object.entries(opts.query ?? {})) {
        if (value !== undefined && value !== null) {
          for (const entry of Array.isArray(value) ? value : [value]) {
            searchParams.append(key, String(entry));
          }
        }
      }
      response = await environment.requestWorker(`${endpoint}?${searchParams}`);
    }

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Worker API error (${response.status}): ${errorText}`);
    }

    logger.debug('SYSTEM', '← Worker API success', undefined, { endpoint });

    if (opts.text) {
      const text = await response.text();
      return endpoint === '/api/work-state' ? formatWorkStateMcpResponse(text) : mcpTextResult(text);
    }
    return formatWorkerMcpResponse(workerResultPurpose(endpoint, Boolean(opts.body)), await response.json());
  }

  /**
   * Start the worker after it refused a tool call. Same rule as startup: with
   * CLAUDE_MEM_RUNTIME=server the MCP server never starts it, and
   * ensureWorkerStarted itself honors CLAUDE_MEM_WORKER_AUTOSTART=false.
   */
  async function startWorkerAfterRefusedConnection(): Promise<boolean> {
    if (selectRuntime() === 'server' || !environment.startsWorker) return false;
    return ensureWorkerConnection();
  }

  async function verifyWorkerConnection(): Promise<boolean> {
    try {
      const response = await environment.requestWorker('/api/health');
      return response.ok;
    } catch (error: unknown) {
      logger.debug('SYSTEM', 'Worker health check failed', {}, error instanceof Error ? error : new Error(String(error)));
      return false;
    }
  }

  async function handleSessionStartContext(
    args: SessionStartContextArgs,
  ): Promise<{ content: Array<{ type: 'text'; text: string }>; isError?: boolean }> {
    const projects = normalizeProjectsArg(args);
    if (projects.length === 0) {
      return {
        content: [{
          type: 'text' as const,
          text: 'session_start_context: "project" or "projects" is required',
        }],
        isError: true,
      };
    }

    return callWorker('/api/context/inject', {
      query: {
        projects: projectsQueryValues(projects),
        ...(args.platformSource !== undefined ? { platformSource: normalizeMcpPlatformSource(args.platformSource) } : {}),
        ...(args.full !== undefined ? { full: args.full } : {}),
        ...(args.colors !== undefined ? { colors: args.colors } : {}),
        ...branchHeadQuery(),
      },
      text: true,
    });
  }

  async function ensureWorkerConnection(): Promise<boolean> {
    if (await verifyWorkerConnection()) return true;
    return startWorkerProcess();
  }

  return {
    environment,
    withCheckoutScope,
    projectOrCheckout,
    requiredWorkspaceFolder,
    branchHeadQuery,
    callWorker,
    startWorkerAfterRefusedConnection,
    ensureWorkerConnection,
    handleSessionStartContext,
  };
}

type ClaudeMemToolScope = ReturnType<typeof toolScopeFor>;

// Plan mode lets an MCP tool run without a prompt only when it declares
// readOnlyHint (#3483). The File Read Gate sends Claude to smart_outline,
// smart_unfold and get_observations, so those must work in plan mode too.
// Tools that write (work_state_write, observation_add, the corpus builders and
// query_corpus, which appends to the corpus session) keep prompting.
const READ_ONLY_TOOL_ANNOTATIONS = { readOnlyHint: true } as const;

// The local worker scopes reads by `project` and does not apply `projectId`, so
// a call carrying only projectId would not be limited to that project. Refuse
// it, as the server runtime refuses local-only arguments. A call that also names
// a nonblank `project` is still scoped and goes through; the worker drops a
// blank project name, so a blank one must not let projectId through.
function workerProjectIdRefusal(tool: string, args: { project?: unknown; projectId?: unknown } | undefined) {
  const scopedByProject = typeof args?.project === 'string' && args.project.trim() !== '';
  if (args?.projectId === undefined || scopedByProject) return null;
  return mcpTextResult(`Local ${tool} scopes by project (the worker project name); projectId selects a server project and is not applied here. Pass project instead; this request was not sent to the local worker.`, true);
}

interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: any;
  annotations?: any;
  handler: (args: any) => any;
}

/**
 * The two advertised forms of work_state_write, built from one shared base.
 * The host's argument validator does not handle `anyOf`, so the `fields`/`items`
 * alternative is carried by the enabled handler, not by a union in the schema.
 */
type BatchEnabled = 'false' | 'true';

/** Both forms of work_state_write, their handlers bound to `scope`. */
function workStateWriteFormsFor(scope: ClaudeMemToolScope): Record<BatchEnabled, McpToolDefinition> {
  async function workStateWriteOnce(args: any): Promise<McpTextResult> {
    return scope.callWorker('/api/work-state/entries', {
      body: { cwd: scope.requiredWorkspaceFolder('work_state_write'), list: args?.list, fields: args?.fields },
      text: true,
    });
  }

  async function workStateWriteGrouped(args: any): Promise<McpTextResult> {
    const parsed = parseWorkStateWriteArgs(args);
    if (parsed.kind === 'error') return mcpTextResult(parsed.message, true);

    const cwd = scope.requiredWorkspaceFolder('work_state_write');
    const entries = parsed.kind === 'single' ? [parsed.fields] : parsed.items;
    let result: McpTextResult = mcpTextResult('');
    for (const [index, fields] of entries.entries()) {
      result = await scope.callWorker('/api/work-state/entries', {
        body: { cwd, list: parsed.list, fields },
        text: true,
      });
      if (!result.isError) continue;
      // No retry and no rollback. A failed reply proves only that earlier entries
      // got successful replies; this item's outcome stays unknown either way.
      const progress = index === 0
        ? 'No entries were confirmed saved by this call.'
        : `${index} earlier ${index === 1 ? 'entry was' : 'entries were'} confirmed saved; grouped writes are not transactional and are not retried.`;
      const workerText = result.content.map(block => block.text).join('\n').trim();
      const guidance = 'The outcome of this item is unknown: read the list before retrying.';
      return mcpTextResult(
        `Work-state write failed at item ${index + 1}/${entries.length}. ${progress} ${guidance}\n${workerText}`,
        true,
      );
    }
    return result;
  }

  const base = {
    name: 'work_state_write',
    description: 'Your canonical to-do list and working state for this project, kept across sessions: whatever is still open is shown at the start of every session. Each call appends one entry to a list. To-do item: fields {"task": "<name>", "status": "todo" | "doing" | "done" | "dropped", ...details}. State on the list itself: any other fields (the latest value of each key wins; null clears a key; "status": "done" closes the list). Returns what is still open in the list. Params: list (required), fields (required).',
    inputSchema: {
      type: 'object',
      properties: {
        list: { type: 'string', description: 'The to-do list or tracked thing this entry belongs to, e.g. "release" or "auth-refactor"' },
        fields: {
          type: 'object',
          description: 'Keys to set. Include "task" to update a to-do item. Values are strings, numbers, booleans, or null to clear a key.',
          additionalProperties: { type: ['string', 'number', 'boolean', 'null'] },
        },
      },
      required: ['list', 'fields'],
      additionalProperties: false,
    },
  };
  return {
    false: {
      ...base,
      // Models often pass an array of tasks; the single form says plainly it takes one entry.
      description: base.description.replace(
        'Each call appends one entry to a list.',
        'Each call appends exactly one entry to a list — one call per entry, not a batch of tasks. fields is an object of scalar values, not an array of tasks.',
      ),
      handler: workStateWriteOnce,
    },
    true: {
      ...base,
      description: `${base.description.replace('fields (required).', 'plus exactly one of fields or items.')} Call once per entry, or pass \`items\` to append several entries in one call. \`fields\` is an object of scalar keys, not an array. Supply exactly one of \`fields\` or \`items\`.`,
      inputSchema: {
        ...base.inputSchema,
        properties: {
          ...base.inputSchema.properties,
          items: {
            type: 'array',
            minItems: 1,
            maxItems: 25,
            items: {
              type: 'object',
              description: 'One entry: an object of scalar keys, e.g. {"task":"a","status":"todo"}.',
              additionalProperties: { type: ['string', 'number', 'boolean', 'null'] },
            },
            description: 'Append up to 25 entries in one call, in order. Validation is complete before the first write; a later worker failure leaves earlier entries saved.',
          },
        },
        required: ['list'],
      },
      handler: workStateWriteGrouped,
    },
  };
}

/** The tools, their handlers bound to `scope`. */
const toolsFor = (scope: ClaudeMemToolScope, workStateWriteForms: Record<BatchEnabled, McpToolDefinition>): McpToolDefinition[] => [
  {
    name: 'dumb_search',
    description: 'Dumb search (optional): Doesn’t reason about the results. Fast, but shallow. Use Smart for reliable recall. This one-call lookup picks records by title word overlap, adds nearby context, and returns up to maxDetails records. Smart search is the default mem-search workflow: search → timeline → selected get_observations.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query, up to 500 characters.' },
        project: { type: 'string', description: 'Optional project filter.' },
        limit: { type: 'integer', minimum: 1, maximum: 20, description: 'Index result count, default 20.' },
        maxDetails: { type: 'integer', minimum: 1, maximum: 5, description: 'Maximum full details, default 3.' },
        depthBefore: { type: 'integer', minimum: 0, maximum: 3, description: 'Context rows before each selected anchor, default 2.' },
        depthAfter: { type: 'integer', minimum: 0, maximum: 3, description: 'Context rows after each selected anchor, default 2.' },
      },
      required: ['query'],
      additionalProperties: false,
    },
    annotations: READ_ONLY_TOOL_ANNOTATIONS,
    handler: async (args: any) => {
      try {
        if (selectRuntime() === 'server') {
          throw new ProgressiveSearchError('unsupported_runtime', 'Use the hosted claude-mem MCP connection for server memory, or select worker runtime for local dumb_search.');
        }
        const body = scope.withCheckoutScope(args ?? {});
        const response = await withWorkerRestartOnRefusedConnection(() => scope.environment.requestWorker('/api/dumb-search', {
          method: 'POST', jsonBody: body,
        }), scope.startWorkerAfterRefusedConnection);
        if (!response.ok) throw new Error(`Worker API error (${response.status})`);
        const result = await response.json() as McpTextResult;
        return {
          content: result.content.filter(item => item.type === 'text' && typeof item.text === 'string').map(item => ({ type: 'text' as const, text: item.text })),
          ...(result.isError ? { isError: true } : {}),
        };
      } catch (error) {
        logger.warn('SYSTEM', 'dumb_search failed', undefined, error instanceof Error ? error : new Error(String(error)));
        return progressiveSearchToolError(error);
      }
    },
  },
  {
    name: 'save_memory',
    description: 'Save an explicit durable note, decision, correction or handoff into worker-mode claude-mem. Use this for your own note taking after searching memory for duplicates. Include project when the note belongs to a specific project. Server runtime uses observation_add to write to the selected server.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Durable memory text.' },
        title: { type: 'string', description: 'Concise searchable title.' },
        project: { type: 'string', description: 'Project name (e.g. repository folder name or org/repo slug), not a filesystem path; defaults to the active checkout.' },
        metadata: { type: 'object', additionalProperties: true, description: 'Optional provenance or source metadata. platformSource defaults to CLAUDE_MEM_PLATFORM_SOURCE on the MCP server, then claude.' },
      },
      required: ['text'],
      additionalProperties: false,
    },
    handler: async (args: any) => {
      if (selectRuntime() === 'server') return mcpTextResult('save_memory requires worker runtime. To save a note in the selected server, use observation_add with content and optional projectId.', true);
      const project = scope.projectOrCheckout(args?.project, 'save_memory');
      // The worker can serve multiple hosts. Only this MCP process knows its launch source.
      const metadata = withDefaultPlatformSource(args?.metadata, process.env.CLAUDE_MEM_PLATFORM_SOURCE);
      // Send the checkout so the worker applies CLAUDE_MEM_EXCLUDED_PROJECTS to
      // an explicit note exactly as it does to an HTTP save (#6098). The project
      // stays the caller's or the active checkout's; the checkout only gates the
      // exclusion check. On the stdio server's HTTP transport the caller's workspace
      // reaches this call through X-Claude-Mem-Cwd or roots/list; without either,
      // the server's launch directory is used, which is also what names the project.
      // A table with no workspace folder (the wire gateway's /mcp) sends none.
      const cwd = scope.environment.workspaceFolder();
      return scope.callWorker('/api/memory/save', {
        body: { ...args, metadata, project, ...(cwd !== null ? { cwd } : {}) },
      });
    },
  },
  {
    name: 'important_workflow',
    description: `SMART SEARCH (DEFAULT): Use the mem-search skill in three steps; no auto or guided modes. In server runtime, search, timeline, and get_observations use the configured server project.
1. search(query) → Get index with IDs (~50-100 tokens/result)
2. timeline(anchor=ID) → Get context around interesting results
3. get_observations([IDs]) → Fetch selected details ONLY for filtered IDs
Exceptional follow-up: get_tool_uses([IDs]) for raw tool_input/tool_response, ONLY when the summary is not enough
Exceptional follow-up: get_transcript_segment(observation_id) for what was actually said in that turn, ONLY when the summary is not enough
NEVER fetch full details without filtering first: an index row is ~50-100 tokens, about a tenth of a ~500-1,000-token record, so filtering decides how many records you fetch, not how large each one is.`,
    inputSchema: {
      type: 'object',
      properties: {}
    },
    annotations: READ_ONLY_TOOL_ANNOTATIONS,
    handler: async () => selectRuntime() === 'server' ? mcpTextResult('Smart search (default): 1. search({query}) for the server index. 2. timeline({anchor: ID}) for context around interesting results. 3. get_observations({ids}) for only records selected after reviewing the index and timeline. These tools use the configured server project; optional projectId selects another authorized server project. No auto or guided modes. Dumb search is unavailable in this runtime.') : ({
      content: [{
        type: 'text' as const,
        text: `# Smart Search (Default)

Use the original three-step mem-search workflow. Reason about the index and timeline before selecting full details. No auto or guided modes.

**3-Layer Pattern (ALWAYS follow this):**

1. **Search** - Get index of results with IDs
   \`search(query="...", limit=20, project="...")\`
   Returns: Table with IDs, titles, dates (~50-100 tokens/result)

2. **Timeline** - Get context around interesting results
   \`timeline(anchor=<ID>, depth_before=3, depth_after=3)\`
   Returns: Chronological context showing what was happening

3. **Fetch** - Get selected details ONLY for relevant IDs
   \`get_observations(ids=[...])\`  # ALWAYS batch for 2+ items
   Returns: Selected useful fields, with any shortening marked (~500-1000 tokens/result)

**Exceptional follow-up: raw tool I/O** - Last resort, when the observation summary does not answer the question
   \`get_tool_uses(ids=[...])\`
   Returns: The original tool_input / tool_response bodies (UNSUMMARIZED — can be thousands of tokens each)

**Exceptional follow-up: the conversation behind a memory** - When you need what the user and the assistant actually said
   \`get_transcript_segment(observation_id=<ID>, query="...")\`
   Returns: That turn's words (query keeps only the parts that mention it); only turns recorded on this device

**Why:** an index row is ~50-100 tokens, about a tenth of a ~500-1,000-token record, so filtering decides how many records you fetch, not their size. Never fetch full details without filtering first, and never reach for raw tool I/O before the three-step workflow.

Optional Dumb search: \`dumb_search({query, project})\`. Doesn’t reason about the results. Fast, but shallow. Use Smart for reliable recall.`
      }]
    })
  },
  {
    name: 'search',
    description: 'Smart search (default), step 1: search memory for an index with IDs. Review it, use timeline for context, then get_observations only for selected IDs. Params: query, limit, project, platformSource, type, obs_type, dateStart, dateEnd, offset, orderBy',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query' },
        deep: { type: 'boolean', description: 'Opt-in local raw-tool search when observations have no matches. Requires CLAUDE_MEM_TOOL_USES_SEARCH_ENABLED; first page only. Results use T IDs; fetch selected numeric IDs with get_tool_uses.' },
        limit: { type: 'number', description: 'Max results (default 20)' },
        project: { type: 'string', description: 'Worker project name' },
        projectId: { type: 'string', description: 'Server project ID; defaults to the configured server project' },
        platformSource: { type: 'string', description: "Filter by platform source (e.g. claude, codex, cursor) — restricts results to that agent's own memory" },
        type: { type: 'string', description: "Document category to search: 'observations', 'sessions', or 'prompts' (default: all). Any other value is treated as an observation-type filter (alias for obs_type)." },
        obs_type: { type: 'string', description: 'Filter observations by their type (e.g. bugfix, feature). Comma-separated for multiple.' },
        dateStart: { type: 'string', description: 'Start date filter (ISO)' },
        dateEnd: { type: 'string', description: 'End date filter (ISO)' },
        offset: { type: 'number', description: 'Pagination offset' },
        orderBy: { type: 'string', description: 'Sort order: date_desc or date_asc' }
      },
      additionalProperties: true
    },
    annotations: READ_ONLY_TOOL_ANNOTATIONS,
    handler: async (args: any) => {
      if (selectRuntime() === 'server') {
        if (args?.deep !== undefined && args.deep !== false) return mcpTextResult('Raw-tool deep search is local-only; no local worker request was made.', true);
        const ctx = requireServerForObservationTool('search');
        const unsupported = ['project', 'obs_type', 'dateStart', 'dateEnd', 'offset', 'orderBy']
          .filter(key => args?.[key] !== undefined);
        if (unsupported.length || (args?.type !== undefined && args.type !== 'observations')) {
          return mcpTextResult('Server search supports query, projectId, limit, and platformSource. Remove unsupported local filters; this request was not sent to the local worker.', true);
        }
        if (typeof args?.query !== 'string' || !args.query.trim()) return mcpTextResult('Server search requires a nonempty query.', true);
        return formatMcpPayload('server-search', await ctx.client.searchObservations({
          projectId: args.projectId || ctx.projectId,
          query: args.query,
          ...(args.limit !== undefined ? { limit: args.limit } : {}),
          ...(args.platformSource !== undefined ? { platformSource: normalizeMcpPlatformSource(args.platformSource) } : {}),
        }));
      }
      return workerProjectIdRefusal('search', args)
        ?? await scope.callWorker('/api/search', { query: { ...scope.withCheckoutScope(args ?? {}), ...scope.branchHeadQuery() } });
    }
  },
  {
    name: 'timeline',
    description: 'Step 2: Get context around results. Params: anchor (observation ID) OR query (finds anchor automatically), depth_before, depth_after, project',
    inputSchema: {
      type: 'object',
      properties: {
        anchor: { type: ['number', 'string'], description: 'Observation ID to center the timeline around (string ID in server runtime)' },
        query: { type: 'string', description: 'Query to find anchor automatically' },
        depth_before: { type: 'number', description: 'Items before anchor (default 3)' },
        depth_after: { type: 'number', description: 'Items after anchor (default 3)' },
        project: { type: 'string', description: 'Worker project name' },
        projectId: { type: 'string', description: 'Server project ID; defaults to the configured server project' }
      },
      additionalProperties: true
    },
    annotations: READ_ONLY_TOOL_ANNOTATIONS,
    handler: async (args: any) => {
      if (selectRuntime() === 'server') {
        const ctx = requireServerForObservationTool('timeline');
        if ((typeof args?.anchor !== 'string' && typeof args?.anchor !== 'number') || !String(args.anchor).trim()) return mcpTextResult('Server timeline requires an anchor ID from search.', true);
        if (args?.project !== undefined || args?.query !== undefined) return mcpTextResult('Server timeline uses anchor and optional projectId; local project and query arguments are unsupported.', true);
        return formatMcpPayload('server-timeline', await ctx.client.timelineObservations({
          projectId: args.projectId || ctx.projectId, anchorId: String(args.anchor),
          ...(args.depth_before !== undefined ? { depthBefore: args.depth_before } : {}),
          ...(args.depth_after !== undefined ? { depthAfter: args.depth_after } : {}),
        }));
      }
      return workerProjectIdRefusal('timeline', args)
        ?? await scope.callWorker('/api/timeline', { query: { ...scope.withCheckoutScope(args ?? {}), ...scope.branchHeadQuery() } });
    }
  },
  {
    name: 'get_observations',
    description: 'Step 3: Fetch selected useful details for the IDs chosen after reviewing the index and timeline. Any shortening is marked. Params: ids (required), orderBy, limit, project (worker) or projectId (server). At most 100 ids per call; split larger selections across several calls.',
    inputSchema: {
      type: 'object',
      properties: {
        ids: {
          type: 'array',
          maxItems: 100,
          items: { type: ['number', 'string'] },
          description: 'Array of selected observation IDs to fetch (at most 100; split larger selections). String IDs in server runtime.'
        },
        orderBy: { type: 'string', enum: ['date_desc', 'date_asc'], description: 'Sort order (worker)' },
        limit: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER, description: 'Max observations to return (worker)' },
        project: { type: 'string', description: 'Worker project name' },
        projectId: { type: 'string', description: 'Server project ID; defaults to the configured server project' }
      },
      required: ['ids'],
      additionalProperties: true
    },
    annotations: READ_ONLY_TOOL_ANNOTATIONS,
    handler: async (args: any) => {
      if (selectRuntime() === 'server') {
        const ctx = requireServerForObservationTool('get_observations');
        if (!Array.isArray(args?.ids) || !args.ids.length || args.ids.some((id: unknown) => (typeof id !== 'string' && typeof id !== 'number') || !String(id).trim())) return mcpTextResult('Select nonempty observation IDs from search and timeline.', true);
        if (args?.project !== undefined || args?.orderBy !== undefined || args?.limit !== undefined) return mcpTextResult('Server get_observations uses ids and optional projectId; local filters are unsupported.', true);
        return formatMcpPayload('observations', await ctx.client.selectedObservations({ projectId: args.projectId || ctx.projectId, ids: args.ids.map(String) }));
      }
      return workerProjectIdRefusal('get_observations', args)
        ?? await scope.callWorker('/api/observations/batch', { body: scope.withCheckoutScope(args ?? {}) });
    }
  },
  {
    name: 'get_tool_uses',
    description: 'Exceptional follow-up (raw tool I/O, rarely needed): fetch the ORIGINAL tool_input/tool_response for tool calls you already identified. Requires ids — run search/timeline/get_observations first and pass only the ids you actually need; these payloads are large and unsummarized. ids accept numeric tool_uses ids or tool_use_id strings. Params: ids (required), limit, project, contentSessionId. At most 100 ids per call; split larger selections.',
    inputSchema: {
      type: 'object',
      properties: {
        ids: {
          type: 'array',
          maxItems: 100,
          items: { type: ['number', 'string'] },
          description: 'Tool-use ids to fetch (required, at most 100; split larger selections). Numeric tool_uses.id or opaque tool_use_id strings.'
        },
        limit: { type: 'number', description: 'Max rows to return (default 100, max 200)' },
        project: { type: 'string', description: 'Filter by project name' },
        contentSessionId: { type: 'string', description: 'Filter to one content session' }
      },
      required: ['ids'],
      additionalProperties: true
    },
    annotations: READ_ONLY_TOOL_ANNOTATIONS,
    handler: async (args: any) => {
      if (selectRuntime() === 'server') return mcpTextResult('Raw tool I/O is unavailable in server runtime. Use selected server observations; no local worker request was made.', true);
      return await scope.callWorker('/api/tool-uses/batch', { body: scope.withCheckoutScope(args ?? {}) });
    }
  },
  {
    name: 'get_transcript_segment',
    description: 'Exceptional follow-up (the conversation behind a memory): fetch what the user and the assistant actually said in the turn that produced one observation you already identified. Requires observation_id from search/timeline/get_observations. Optional query keeps only the parts of that turn that mention it. Only turns recorded on this device have one.',
    inputSchema: {
      type: 'object',
      properties: {
        observation_id: { type: 'number', description: 'Observation ID whose conversation to fetch (required)' },
        query: { type: 'string', maxLength: 500, description: 'Optional: keep only the parts of the turn that mention these words' },
        project: { type: 'string', description: 'Filter by project name' }
      },
      required: ['observation_id'],
      additionalProperties: true
    },
    annotations: READ_ONLY_TOOL_ANNOTATIONS,
    handler: async (args: any) => {
      if (selectRuntime() === 'server') return mcpTextResult('Conversation transcripts are unavailable in server runtime. They are kept only by the local worker; no local worker request was made.', true);
      return await scope.callWorker('/api/transcript/segment', { body: scope.withCheckoutScope(args ?? {}) });
    }
  },
  {
    name: 'get_review_stack',
    description: 'Get the link to Review Stack in My Work and the current card count.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    handler: () => selectRuntime() === 'server'
      ? mcpTextResult('Use your hosted Claude-Mem MCP connection to open the account’s Review Stack.', true)
      : scope.callWorker('/api/work-view/review-stack', { query: { summary: '1' } }),
  },
  {
    name: 'import_review_cards',
    description: 'Add up to 12 source-backed cards to Review Stack in My Work. Use a stable key per asset or variant so retries preserve existing cards and their reviews.',
    inputSchema: {
      type: 'object',
      required: ['cards'],
      properties: { cards: { type: 'array', minItems: 1, maxItems: REVIEW_STACK_IMPORT_LIMIT, items: REVIEW_STACK_CARD_TOOL_SCHEMA } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler: (args: { cards: unknown[] }) => selectRuntime() === 'server'
      ? mcpTextResult('Use your hosted Claude-Mem MCP connection to add cards to the account’s Review Stack.', true)
      : scope.callWorker('/api/work-view/review-stack/import', { body: { cards: args.cards }, idempotencyKey: randomUUID() }),
  },
  workStateWriteForms.false,
  {
    name: 'work_state_read',
    description: "Read this project's to-do lists and working state written with work_state_write: every open item, or one list, with done and dropped items when includeClosed is true. Params: list, includeClosed.",
    inputSchema: {
      type: 'object',
      properties: {
        list: { type: 'string', description: 'Read only this list' },
        includeClosed: { type: 'boolean', description: 'Also show done and dropped items and closed lists' },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY_TOOL_ANNOTATIONS,
    handler: async (args: any) => scope.callWorker('/api/work-state', {
      query: { cwd: scope.requiredWorkspaceFolder('work_state_read'), list: args?.list, includeClosed: args?.includeClosed },
      text: true,
    }),
  },
  {
    name: 'team_brief',
    description: "TeamBrain brief for a project: where teammates' work collides with yours, recent plans and decisions, who is active in it now, and work delegated to you. Params: project (defaults to this checkout).",
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string', description: 'Project name; defaults to this checkout' },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY_TOOL_ANNOTATIONS,
    handler: async (args: any) => scope.callWorker('/api/teambrain/brief', {
      query: { project: scope.projectOrCheckout(args?.project, 'team_brief') },
      text: true,
    }),
  },
  {
    name: 'team_search',
    description: "Search what your team shared with TeamBrain: teammates' observations, plans and decisions across the projects they share. Params: query (required), limit.",
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'What to look for, up to 500 characters' },
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Max results' },
      },
      required: ['query'],
      additionalProperties: false,
    },
    annotations: READ_ONLY_TOOL_ANNOTATIONS,
    handler: async (args: any) => scope.callWorker('/api/teambrain/search', {
      body: { query: args?.query, limit: args?.limit },
      text: true,
    }),
  },
  {
    name: 'session_start_context',
    description: 'Render the exact worker-mode SessionStart context for a project. Calls /api/context/inject and returns the same text hooks inject at startup. Params: project OR projects, platformSource, full, colors.',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string', description: 'Project name, e.g. claude-mem/night-parsnip' },
        projects: {
          oneOf: [
            { type: 'array', items: { type: 'string' } },
            { type: 'string' },
          ],
          description: 'Project chain for context injection. Array or comma-separated string; last project is treated as primary.',
        },
        platformSource: { type: 'string', description: 'Optional platform source filter, e.g. claude, codex, cursor' },
        full: { type: 'boolean', description: 'When true, request full context instead of configured limits' },
        colors: { type: 'boolean', description: 'When true, request human terminal-color formatting' },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY_TOOL_ANNOTATIONS,
    handler: async (args: any) => scope.handleSessionStartContext(args ?? {}),
  },
  // Phase 8 — observation_* tools backed by server REST core.
  {
    name: 'observation_add',
    description: 'Insert a manual observation directly into server storage. Calls /v1/memories — does NOT enqueue generation. Server runtime only. Params: content (required), projectId (optional, falls back to settings), serverSessionId, kind, metadata.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project id (falls back to CLAUDE_MEM_SERVER_PROJECT_ID)' },
        serverSessionId: { type: 'string', description: 'Optional server_session_id to attach the observation to' },
        kind: { type: 'string', description: 'Observation kind (default: manual)' },
        content: { type: 'string', description: 'Observation content (required)' },
        metadata: { type: 'object', description: 'Free-form metadata object', additionalProperties: true },
      },
      required: ['content'],
      additionalProperties: false,
    },
    handler: async (args: any) => handleObservationAdd(args ?? {}),
  },
  {
    name: 'observation_record_event',
    description: 'Record an agent event into the server. Calls /v1/events — server inserts the event row, the outbox row, and enqueues a generation job atomically. Server runtime only.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        eventType: { type: 'string', description: 'Event type (required), e.g. PostToolUse, UserPromptSubmit' },
        sourceType: { type: 'string', enum: ['hook', 'worker', 'provider', 'server', 'api'] },
        serverSessionId: { type: 'string' },
        contentSessionId: { type: 'string' },
        memorySessionId: { type: 'string' },
        platformSource: { type: 'string', description: 'Optional platform source for session linkage and event scoping' },
        payload: { description: 'Event payload (any JSON value)' },
        occurredAtEpoch: { type: 'number', description: 'Unix epoch millis (defaults to now)' },
        generate: { type: 'boolean', description: 'If false, skip generation job (default: true)' },
      },
      required: ['eventType'],
      additionalProperties: false,
    },
    handler: async (args: any) => handleObservationRecordEvent(args ?? {}),
  },
  {
    name: 'observation_search',
    description: 'Search generated observations by keyword (Postgres full-text) and, when the server has search by meaning (pgvector, CLAUDE_MEM_SERVER_VECTOR_SEARCH), by meaning (embedding similarity), fused by reciprocal rank. A natural-language question works. Search by meaning has no relevance cutoff, so it always returns the nearest matches; keyword-only search returns only observations containing a query term. Calls /v1/search. Server runtime only. Params: query (required), projectId (optional), platformSource, limit (default 20, max 100).',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        query: { type: 'string', description: 'Search query (required)' },
        platformSource: { type: 'string', description: 'Optional platform source filter, e.g. claude, codex, cursor' },
        limit: { type: 'number', description: 'Max results (default 20, max 100)' },
      },
      required: ['query'],
      additionalProperties: false,
    },
    annotations: READ_ONLY_TOOL_ANNOTATIONS,
    handler: async (args: any) => handleObservationSearch(args ?? {}),
  },
  {
    name: 'observation_context',
    description: 'Get top-N relevant observations for context injection. Returns matched observations AND a pre-joined context string suitable for prompt injection. Calls /v1/context. Server runtime only. Omit "query" for recency-ordered "recent" context instead of a relevance-ranked search.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        query: { type: 'string', description: 'Optional search query. Omit for recency-ordered recent context.' },
        platformSource: { type: 'string', description: 'Optional platform source filter, e.g. claude, codex, cursor' },
        limit: { type: 'number', description: 'Max observations (default 10 with a query, 50 without; max 200)' },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY_TOOL_ANNOTATIONS,
    handler: async (args: any) => handleObservationContext(args ?? {}),
  },
  {
    name: 'observation_generation_status',
    description: 'Look up the status of an observation generation job by id. Calls /v1/jobs/:id. Server runtime only. Returns a concise job receipt.',
    inputSchema: {
      type: 'object',
      properties: {
        jobId: { type: 'string', description: 'Generation job id (required)' },
      },
      required: ['jobId'],
      additionalProperties: false,
    },
    annotations: READ_ONLY_TOOL_ANNOTATIONS,
    handler: async (args: any) => handleObservationGenerationStatus(args ?? {}),
  },
  {
    name: 'smart_search',
    description: 'Search codebase for symbols, functions, classes using tree-sitter AST parsing. Returns folded structural views with token counts. Use path parameter to scope the search.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Search term — matches against symbol names, file names, and file content'
        },
        path: {
          type: 'string',
          description: 'Root directory to search (default: current working directory)'
        },
        max_results: {
          type: 'number',
          description: 'Maximum results to return (default: 20)'
        },
        file_pattern: {
          type: 'string',
          description: 'Substring filter for file paths (e.g. ".ts", "src/services"). It is matched against paths below `path`, relative to the searched directory, so with path "./src" use "services", not the reported "src/services".'
        }
      },
      required: ['query']
    },
    annotations: READ_ONLY_TOOL_ANNOTATIONS,
    handler: async (args: any) => {
      const workspace = scope.requiredWorkspaceFolder('smart_search');
      const rootDir = await resolveWithinWorkspace(args.path || workspace, workspace);
      // Check the CLI before any parsing (#4758): with a broken install,
      // symbol extraction stalls on build/query timeouts, so skip it up
      // front while keeping path matches, which need no tree-sitter.
      const unavailableCli = treeSitterCliUnavailableMessage();
      const result = await searchCodebase(rootDir, args.query, {
        maxResults: args.max_results || 20,
        filePattern: args.file_pattern,
        skipSymbolExtraction: unavailableCli !== null,
      });
      // smart_outline and smart_unfold resolve file_path from the workspace, so
      // name each file from there too, not from the directory searched.
      const searchedDir = relative(await resolveWithinWorkspace('.', workspace), rootDir);
      const fromWorkspace = (filePath: string) => join(searchedDir, filePath);
      const formatted = formatSearchResults(searchedDir ? {
        ...result,
        matchingSymbols: result.matchingSymbols.map(match => ({ ...match, filePath: fromWorkspace(match.filePath) })),
        foldedFiles: result.foldedFiles.map(file => ({ ...file, filePath: fromWorkspace(file.filePath) })),
        matchingFiles: result.matchingFiles.map(file => ({ ...file, filePath: fromWorkspace(file.filePath) })),
      } : result, args.query);
      // Path matches need no tree-sitter, so a broken CLI only degrades symbol
      // extraction: keep the results and warn instead of blocking the search.
      const text = unavailableCli
        ? `Note: symbol extraction is unavailable (${unavailableCli}); path matches below are unaffected.\n\n${formatted}`
        : formatted;
      return {
        content: [{ type: 'text' as const, text }]
      };
    }
  },
  {
    name: 'smart_unfold',
    description: 'Expand a specific symbol (function, class, method) from a file. Returns the full source code of just that symbol. Use after smart_search or smart_outline to read specific code.',
    inputSchema: {
      type: 'object',
      properties: {
        file_path: {
          type: 'string',
          description: 'Path to the source file'
        },
        symbol_name: {
          type: 'string',
          description: 'Name of the symbol to unfold (function, class, method, etc.)'
        }
      },
      required: ['file_path', 'symbol_name']
    },
    annotations: READ_ONLY_TOOL_ANNOTATIONS,
    handler: async (args: any) => {
      const filePath = await resolveWithinWorkspace(args.file_path, scope.requiredWorkspaceFolder('smart_file_tools'));
      const content = await readFile(filePath, 'utf-8');
      const unavailableCli = treeSitterCliUnavailableMessage();
      if (unavailableCli) {
        return {
          content: [{ type: 'text' as const, text: `Could not parse ${args.file_path}: ${unavailableCli}.` }]
        };
      }
      const unfolded = unfoldSymbol(content, filePath, args.symbol_name);
      if (unfolded) {
        return {
          content: [{ type: 'text' as const, text: unfolded }]
        };
      }
      const parsed = parseFile(content, filePath);
      if (parsed.symbols.length > 0) {
        const available = formatAvailableSymbols(parsed, args.symbol_name);
        return {
          content: [{
            type: 'text' as const,
            text: `Symbol "${args.symbol_name}" not found in ${args.file_path}.\n\nAvailable symbols:\n${available}`
          }]
        };
      }
      return {
        content: [{
          type: 'text' as const,
          text: `Could not parse ${args.file_path}. File may be unsupported or empty.`
        }]
      };
    }
  },
  {
    name: 'smart_outline',
    description: 'Get structural outline of a file — shows all symbols (functions, classes, methods, types) with signatures but bodies folded. Much cheaper than reading the full file.',
    inputSchema: {
      type: 'object',
      properties: {
        file_path: {
          type: 'string',
          description: 'Path to the source file'
        }
      },
      required: ['file_path']
    },
    annotations: READ_ONLY_TOOL_ANNOTATIONS,
    handler: async (args: any) => {
      const filePath = await resolveWithinWorkspace(args.file_path, scope.requiredWorkspaceFolder('smart_file_tools'));
      const content = await readFile(filePath, 'utf-8');
      const unavailableCli = treeSitterCliUnavailableMessage();
      if (unavailableCli) {
        return {
          content: [{ type: 'text' as const, text: `Could not parse ${args.file_path}: ${unavailableCli}.` }]
        };
      }
      const parsed = parseFile(content, filePath);
      if (parsed.symbols.length > 0) {
        return {
          content: [{ type: 'text' as const, text: formatFoldedView(parsed) }]
        };
      }
      return {
        content: [{
          type: 'text' as const,
          text: `Could not parse ${args.file_path}. File may use an unsupported language or be empty.`
        }]
      };
    }
  },
  {
    name: 'build_corpus',
    description: 'Build a knowledge corpus from filtered observations. Creates a queryable knowledge agent. Params: name (required), description, project, types (comma-separated), concepts (comma-separated), files (comma-separated), query, dateStart, dateEnd, limit',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Corpus name (used as filename)' },
        description: { type: 'string', description: 'What this corpus is about' },
        project: { type: 'string', description: 'Filter by project' },
        types: { type: 'string', description: 'Comma-separated observation type IDs, such as decision, bugfix, or types from other modes' },
        concepts: { type: 'string', description: 'Comma-separated concepts to filter by' },
        files: { type: 'string', description: 'Comma-separated file paths to filter by' },
        query: { type: 'string', description: 'Semantic search query' },
        dateStart: { type: 'string', description: 'Start date (ISO format)' },
        dateEnd: { type: 'string', description: 'End date (ISO format)' },
        limit: { type: 'number', description: 'Maximum observations (default 500)' }
      },
      required: ['name'],
      additionalProperties: true
    },
    handler: async (args: any) => {
      return await scope.callWorker('/api/corpus', { body: args, streamCorpusProgress: true });
    }
  },
  {
    name: 'list_corpora',
    description: 'List all knowledge corpora with their stats and priming status',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: true
    },
    annotations: READ_ONLY_TOOL_ANNOTATIONS,
    handler: async (args: any) => {
      return await scope.callWorker('/api/corpus', { query: args });
    }
  },
  {
    name: 'prime_corpus',
    description: 'Prime a knowledge corpus — creates an AI session loaded with the corpus knowledge. Must be called before query_corpus.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Name of the corpus to prime' }
      },
      required: ['name'],
      additionalProperties: true
    },
    handler: async (args: any) => {
      const { name, ...rest } = args;
      if (typeof name !== 'string' || name.trim() === '') throw new Error('Missing required argument: name');
      return await scope.callWorker(`/api/corpus/${encodeURIComponent(name)}/prime`, { body: rest, streamCorpusProgress: true });
    }
  },
  {
    name: 'query_corpus',
    description: 'Ask a question to a primed knowledge corpus. The corpus must be primed first with prime_corpus.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Name of the corpus to query' },
        question: { type: 'string', description: 'The question to ask' }
      },
      required: ['name', 'question'],
      additionalProperties: true
    },
    handler: async (args: any) => {
      const { name, ...rest } = args;
      if (typeof name !== 'string' || name.trim() === '') throw new Error('Missing required argument: name');
      return await scope.callWorker(`/api/corpus/${encodeURIComponent(name)}/query`, { body: rest, streamCorpusProgress: true });
    }
  },
  {
    name: 'rebuild_corpus',
    description: 'Rebuild a knowledge corpus from its stored filter — re-runs the search to refresh with new observations. Does not re-prime the session. Refuses and keeps the existing corpus if the rebuild would drop a large share of observations, unless force is set.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Name of the corpus to rebuild' },
        force: { type: 'boolean', description: 'Accept a rebuild that shrinks the corpus significantly instead of keeping the existing one' }
      },
      required: ['name'],
      additionalProperties: true
    },
    handler: async (args: any) => {
      const { name, ...rest } = args;
      if (typeof name !== 'string' || name.trim() === '') throw new Error('Missing required argument: name');
      return await scope.callWorker(`/api/corpus/${encodeURIComponent(name)}/rebuild`, { body: rest, streamCorpusProgress: true });
    }
  },
  {
    name: 'reprime_corpus',
    description: 'Create a fresh knowledge agent session for a corpus, clearing prior Q&A context. Use when conversation has drifted or after rebuilding.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Name of the corpus to reprime' }
      },
      required: ['name'],
      additionalProperties: true
    },
    handler: async (args: any) => {
      const { name, ...rest } = args;
      if (typeof name !== 'string' || name.trim() === '') throw new Error('Missing required argument: name');
      return await scope.callWorker(`/api/corpus/${encodeURIComponent(name)}/reprime`, { body: rest, streamCorpusProgress: true });
    }
  }
];

function workStateEnabled(): boolean {
  return isWorkStateEnabled(loadFromFileOnce().CLAUDE_MEM_WORK_STATE_ENABLED);
}

function teamBrainJoined(): boolean {
  return teamBrainConnection(loadFromFileOnce()) !== null;
}

type ClaudeMemTools = ReturnType<typeof toolsFor>;

/**
 * The work_state_write form CLAUDE_MEM_WORK_STATE_BATCH_ENABLED selects now.
 * One settings read decides both the advertised form and its handler.
 */
function currentWorkStateWriteForm(forms: Record<BatchEnabled, McpToolDefinition>): McpToolDefinition {
  return forms[isWorkStateBatchEnabled(loadFromFileOnce().CLAUDE_MEM_WORK_STATE_BATCH_ENABLED) ? 'true' : 'false'];
}

/** The tools advertised now (runtime, work state and TeamBrain decide which). */
function advertisedClaudeMemTools(tools: ClaudeMemTools, workStateWriteForm: McpToolDefinition) {
  const runtime = selectRuntime();
  const advertisedTools = withoutUnjoinedTeamBrainTools(
    withoutDisabledWorkStateTools(
      withRuntimeRecallSchemas(getAdvertisedMcpToolsForRuntime(tools, runtime), runtime),
      workStateEnabled(),
    ),
    teamBrainJoined(),
  );
  return advertisedTools.map(advertised => {
    const tool = advertised.name === 'work_state_write' ? workStateWriteForm : advertised;
    return {
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      annotations: tool.annotations
    };
  });
}

/** One tool call; throws on an unknown tool (the SDK answers it as a JSON-RPC error). */
async function callClaudeMemTool(
  tools: ClaudeMemTools,
  workStateWriteForm: McpToolDefinition,
  name: string,
  args: Record<string, unknown> | undefined,
) {
  const startedAt = Date.now();
  const recordTool = (outcome: 'ok' | 'error') => {
    void captureCliEvent('mcp_tool_used', {
      feature: mcpToolFeature(name),
      outcome,
      duration_ms: Date.now() - startedAt,
    });
  };
  const tool = name === 'work_state_write'
    ? workStateWriteForm
    : tools.find(t => t.name === name);

  if (!tool) {
    recordTool('error');
    throw new Error(`Unknown tool: ${name}`);
  }

  if ((WORK_STATE_TOOL_NAMES as readonly string[]).includes(tool.name) && !workStateEnabled()) {
    const result = {
      content: [{ type: 'text' as const, text: 'Work state is turned off (CLAUDE_MEM_WORK_STATE_ENABLED=false).' }],
      isError: true
    };
    spoolWorkStateMcpResult(tool.name, result);
    recordTool('error');
    return result;
  }

  if ((TEAMBRAIN_TOOL_NAMES as readonly string[]).includes(tool.name) && !teamBrainJoined()) {
    recordTool('error');
    return {
      content: [{
        type: 'text' as const,
        text: 'TeamBrain is not set up on this install. Join a team with `npx claude-mem teambrain join <invite-link>`, or start one with `npx claude-mem teambrain start`.',
      }],
      isError: true
    };
  }

  try {
    const result = await tool.handler(args || {});
    spoolWorkStateMcpResult(tool.name, result);
    recordTool(result?.isError ? 'error' : 'ok');
    return result;
  } catch (error: unknown) {
    recordTool('error');
    logger.error('SYSTEM', 'Tool execution failed', { tool: name }, error instanceof Error ? error : new Error(String(error)));
    const result = {
      content: [{
        type: 'text' as const,
        text: `Tool execution failed: ${error instanceof Error ? error.message : String(error)}`
      }],
      isError: true
    };
    spoolWorkStateMcpResult(tool.name, result);
    return result;
  }
}

/** The project directory of one tool call, from the request that carries it. */
type CallCwdResolver = (extra?: Parameters<CwdResolver>[0]) => string | Promise<string>;

export interface ClaudeMemToolTable {
  tools: ClaudeMemTools;
  listTools(): ReturnType<typeof advertisedClaudeMemTools>;
  callTool(name: string, args: Record<string, unknown> | undefined): ReturnType<typeof callClaudeMemTool>;
  /**
   * Answer tools/list and tools/call on `server` from this table. `getCwd`, when
   * given, resolves the project directory of the request carrying each tool call
   * (the stdio server's HTTP mode); the handlers then read it via getRequestCwd().
   */
  registerOn(server: Server, getCwd?: CallCwdResolver): void;
  /** Whether this table's worker answers, starting it when this table may. */
  ensureWorkerConnection(): Promise<boolean>;
}

/**
 * A table with its own environment (see ClaudeMemToolEnvironment): the stdio
 * server's, or another server's (the wire gateway's /mcp). Tables built in one
 * process never share an environment or a checkout.
 */
export function buildClaudeMemToolTable(serverEnvironment: ClaudeMemToolEnvironment): ClaudeMemToolTable {
  const scope = toolScopeFor(serverEnvironment);
  const workStateWriteForms = workStateWriteFormsFor(scope);
  const tools = toolsFor(scope, workStateWriteForms);
  const listTools = () => advertisedClaudeMemTools(tools, currentWorkStateWriteForm(workStateWriteForms));
  const callTool = (name: string, args: Record<string, unknown> | undefined) =>
    callClaudeMemTool(tools, currentWorkStateWriteForm(workStateWriteForms), name, args);
  return {
    tools,
    listTools,
    callTool,
    registerOn(server, getCwd) {
      // One settings read per server, one decision, for both the advertised
      // work_state_write form and its handler.
      const workStateWriteForm = currentWorkStateWriteForm(workStateWriteForms);
      const call = (name: string, args: Record<string, unknown> | undefined) =>
        callClaudeMemTool(tools, workStateWriteForm, name, args);
      server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: advertisedClaudeMemTools(tools, workStateWriteForm) }));
      server.setRequestHandler(CallToolRequestSchema, async (request, extra) => getCwd
        ? runWithCwd(await getCwd(extra), () => call(request.params.name, request.params.arguments))
        : call(request.params.name, request.params.arguments));
    },
    ensureWorkerConnection: scope.ensureWorkerConnection,
  };
}

/** The stdio server's table: the agent's workspace, and a worker it may start. Built on first use. */
let stdioTable: ClaudeMemToolTable | null = null;
function stdioToolTable(): ClaudeMemToolTable {
  stdioTable ??= buildClaudeMemToolTable(stdioToolEnvironment);
  return stdioTable;
}

/**
 * Answer tools/list and tools/call on a stdio-server `server` (one per HTTP
 * session in `--http` mode, where `getCwd` reads the request). Over stdio
 * each call asks the client roots/list, then uses the process launch
 * directory or a verified PWD fallback from the plugin root (#5105).
 */
export function registerClaudeMemTools(server: Server, getCwd?: CwdResolver): void {
  if (getCwd) {
    stdioToolTable().registerOn(server, getCwd);
    return;
  }
  const stdioCwd = createStdioCwdResolver({ peer: server, pluginRoot: MCP_PLUGIN_ROOT });
  server.setNotificationHandler(RootsListChangedNotificationSchema, async () => stdioCwd.markRootsStale());
  stdioToolTable().registerOn(server, () => stdioCwd.resolve());
}

/** Whether the stdio server's worker answers, starting it when it does not. */
export function ensureWorkerConnection(): Promise<boolean> {
  return stdioToolTable().ensureWorkerConnection();
}
