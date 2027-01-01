
import express, { Request, Response } from 'express';
import { z } from 'zod';
import { BaseRouteHandler } from '../BaseRouteHandler.js';
import { validateBody } from '../middleware/validateBody.js';
import { CorpusStore, CORPUS_NAME_PATTERN, CORPUS_NAME_ERROR } from '../../knowledge/CorpusStore.js';
import { CorpusBuilder } from '../../knowledge/CorpusBuilder.js';
import type { CorpusAgent } from '../../knowledge/CorpusAgent.js';
import type { CorpusFilter } from '../../knowledge/types.js';
import { logger } from '../../../../utils/logger.js';
import { AppError } from '../../../server/ErrorHandler.js';
import { isForeignLoopbackBrowserWrite } from './SettingsRoutes.js';
import { assertDateOrder, resolveDateBound } from '../../../../shared/date-bounds.js';
import { CORPUS_STREAM_ABSOLUTE_CAP_MS } from '../../../../servers/corpus-worker-stream.js';
import { captureEvent } from '../../../telemetry/telemetry.js';
import { maxConcurrentAgents } from '../../../../shared/max-concurrent-agents.js';
import { corpusUsageProperties, type CorpusUsageInput } from '../../../telemetry/usage.js';

const stringArrayLike = z.preprocess((value) => {
  if (value === undefined || value === null || value === '') return undefined;
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      // not JSON, fall through to comma split
    }
    return value.split(',').map((part) => part.trim()).filter(Boolean);
  }
  return value;
}, z.array(z.string().min(1)).optional());

const positiveIntegerLike = z.preprocess((value) => {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'string') {
    const parsed = Number(value);
    return Number.isNaN(parsed) ? value : parsed;
  }
  return value;
}, z.number().int().positive().optional());

const buildCorpusSchema = z.object({
  // Validate the raw name — do NOT .trim() first, or a padded name like
  // " bad " would be silently normalized to "bad" and accepted instead of
  // rejected. CORPUS_NAME_PATTERN already disallows whitespace, so surrounding
  // spaces correctly fail here and return a 400.
  name: z.string().min(1).regex(CORPUS_NAME_PATTERN, CORPUS_NAME_ERROR),
  description: z.string().optional(),
  project: z.string().optional(),
  // Saved observations retain the type IDs of the mode that wrote them, even
  // after the active mode changes. Match search's string filters, not a coding-only enum.
  types: stringArrayLike,
  concepts: stringArrayLike,
  files: stringArrayLike,
  query: z.string().optional(),
  // Accept both the snake_case names this route reads and the camelCase names
  // the MCP tool sends. Without the camelCase aliases the dates passed by
  // `build_corpus` slipped through `.passthrough()` unread, so the stored
  // filter kept no date range at all.
  date_start: z.string().optional(),
  date_end: z.string().optional(),
  dateStart: z.string().optional(),
  dateEnd: z.string().optional(),
  limit: positiveIntegerLike,
}).passthrough();

const queryCorpusSchema = z.object({
  question: z.string().trim().min(1),
}).passthrough();

/** One finished corpus request: the HTTP status and JSON body the JSON mode sends. */
interface CorpusOutcome {
  status: number;
  body: Record<string, unknown>;
}

/** Comment-line heartbeat cadence for SSE mode (the MCP client's idle window is 30 s). */
const DEFAULT_CORPUS_SSE_HEARTBEAT_INTERVAL_MS = 10_000;

/**
 * Absolute wall-clock ceiling for any corpus POST operation, independent of SSE
 * heartbeats. It is the MCP client's own cap: the client abandons the request
 * at that point, so the server must give up no later, and a curl caller gets
 * the same bound instead of none.
 */
const DEFAULT_CORPUS_REQUEST_DEADLINE_MS = CORPUS_STREAM_ABSOLUTE_CAP_MS;

// A prime/query can persist the whole corpus after awaiting the SDK. Keep
// every mutation of that corpus out until it settles, so an older snapshot
// cannot replace a rebuild or recreate a corpus the owner just deleted.
// Shared across route instances in the same worker; different names proceed.
const activeCorpusOperations = new Set<string>();

// Prime, query and reprime each start an agent session (the Claude Agent SDK,
// or the selected API provider) that runs outside the observer's slot pool.
// The per-name lock above does not bound them across names, so they are
// counted here against the owner's CLAUDE_MEM_MAX_CONCURRENT_AGENTS. Builds
// only filter saved observations and do not count. Shared across route
// instances in the same worker, like activeCorpusOperations.
let activeCorpusAgentCalls = 0;

/** What a long corpus operation runs: an agent session, or a build that only filters saved observations. */
type CorpusWorkKind = 'agent' | 'build';

function corpusOperationKey(name: string): string {
  // Case sensitivity belongs to the volume: macOS and mounted filesystems
  // can resolve Alpha and alpha to one file too. Conservatively serialize
  // these ASCII-name aliases everywhere, including before a file exists.
  return name.trim().toLowerCase();
}

export interface CorpusRoutesOptions {
  sseHeartbeatIntervalMs?: number;
  requestDeadlineMs?: number;
  /** Overrides CLAUDE_MEM_MAX_CONCURRENT_AGENTS as the ceiling on concurrent corpus agent calls (tests). */
  maxConcurrentAgentCalls?: number;
}

function clientAcceptsEventStream(req: Request): boolean {
  const acceptHeader = req.headers.accept;
  return typeof acceptHeader === 'string' && acceptHeader.includes('text/event-stream');
}

function writeSseEvent(res: Response, eventName: 'result' | 'error', data: Record<string, unknown>): void {
  res.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
}

/**
 * build / rebuild / prime / reprime / query can run for minutes (an Agent SDK
 * session over a whole corpus, or a provider answering one question about
 * it). With `Accept: text/event-stream` the route answers at once with SSE: a
 * `: ping` comment every heartbeat interval, then exactly one terminal event
 * — `result` (data = the JSON body the JSON mode returns) or `error` (data =
 * the JSON error body plus its HTTP `status`). Without that header the route
 * keeps its single JSON response.
 *
 * Either way, a client that disconnects before the work settles aborts it
 * (the AbortController reaches the agent), so nobody pays for an answer
 * nobody is waiting on.
 */
export class CorpusRoutes extends BaseRouteHandler {
  private readonly sseHeartbeatIntervalMs: number;
  private readonly requestDeadlineMs: number;
  private readonly maxConcurrentAgentCallsOverride: number | undefined;
  private corpusBuildsInProgress = 0;

  constructor(
    private corpusStore: CorpusStore,
    private corpusBuilder: CorpusBuilder,
    private knowledgeAgent: CorpusAgent,
    options: CorpusRoutesOptions = {}
  ) {
    super();
    this.sseHeartbeatIntervalMs = options.sseHeartbeatIntervalMs ?? DEFAULT_CORPUS_SSE_HEARTBEAT_INTERVAL_MS;
    this.requestDeadlineMs = options.requestDeadlineMs ?? DEFAULT_CORPUS_REQUEST_DEADLINE_MS;
    this.maxConcurrentAgentCallsOverride = options.maxConcurrentAgentCalls;
  }

  /**
   * A cancelled build skips the write, but its search can still be running
   * after the server stops counting the request.
   * The auto-updater counts them as busy (worker-service.ts runningBackgroundJobNames).
   */
  corpusBuildsRunning(): number {
    return this.corpusBuildsInProgress;
  }

  /** One corpus operation, as counts and closed enums. Never the name, filter text, or answer. */
  private recordCorpus(input: CorpusUsageInput): void {
    captureEvent('corpus_used', corpusUsageProperties(input));
  }

  private async countCorpusBuild<T>(build: () => Promise<T>): Promise<T> {
    this.corpusBuildsInProgress++;
    try {
      return await build();
    } finally {
      this.corpusBuildsInProgress--;
    }
  }

  setupRoutes(app: express.Application): void {
    app.post('/api/corpus', validateBody(buildCorpusSchema), this.handleBuildCorpus.bind(this));
    app.get('/api/corpus', this.handleListCorpora.bind(this));
    app.get('/api/corpus/:name', this.handleGetCorpus.bind(this));
    app.delete('/api/corpus/:name', this.handleDeleteCorpus.bind(this));
    app.post('/api/corpus/:name/rebuild', this.handleRebuildCorpus.bind(this));
    app.post('/api/corpus/:name/prime', this.handlePrimeCorpus.bind(this));
    app.post('/api/corpus/:name/query', validateBody(queryCorpusSchema), this.handleQueryCorpus.bind(this));
    app.post('/api/corpus/:name/reprime', this.handleReprimeCorpus.bind(this));
  }

  private corpusNotFoundBody(name: string): Record<string, unknown> {
    return {
      error: `Corpus "${name}" not found`,
      fix: 'Check the corpus name or build a new one',
      available: this.corpusStore.list().map(c => c.name)
    };
  }

  private corpusNotFound(res: Response, name: string): void {
    res.status(404).json(this.corpusNotFoundBody(name));
  }

  private corpusNotFoundOutcome(name: string): CorpusOutcome {
    return { status: 404, body: this.corpusNotFoundBody(name) };
  }

  /**
   * Run long corpus work under a client-disconnect abort, answering as SSE or
   * JSON depending on the Accept header (see the class comment).
   */
  private async runLongCorpusWork(
    req: Request,
    res: Response,
    name: string,
    startedAt: number,
    usage: CorpusUsageInput,
    kind: CorpusWorkKind,
    work: (abortController: AbortController) => Promise<CorpusOutcome>
  ): Promise<void> {
    usage.transport = clientAcceptsEventStream(req) ? 'sse' : 'json';
    // Every mutating corpus route (build, rebuild, prime, query, reprime) runs
    // long Agent SDK work and writes corpus files, so other localhost pages may
    // not trigger it. Origin-less callers (the MCP corpus tools, the CLI) keep
    // the existing loopback-trust model.
    if (isForeignLoopbackBrowserWrite(req)) {
      this.recordCorpus({ ...usage, status: 403, durationMs: Date.now() - startedAt });
      res.status(403).json({ error: 'Corpus work from a different localhost origin is not allowed' });
      return;
    }
    if (this.rejectBusyCorpus(res, name)) {
      this.recordCorpus({ ...usage, status: 409, durationMs: Date.now() - startedAt });
      return;
    }
    if (kind === 'agent' && this.rejectAgentCallAtCapacity(res)) {
      this.recordCorpus({ ...usage, status: 429, durationMs: Date.now() - startedAt });
      return;
    }
    const key = corpusOperationKey(name);
    activeCorpusOperations.add(key);
    if (kind === 'agent') activeCorpusAgentCalls++;
    // A client disconnect or the request deadline answers the caller at once,
    // but the underlying search or agent can still be running. Release the
    // corpus only when the work itself settles.
    let workSettled: Promise<unknown> = Promise.resolve();
    const releaseCorpus = (): void => {
      activeCorpusOperations.delete(key);
      if (kind === 'agent') activeCorpusAgentCalls--;
    };
    try {
      await this.runAdmittedCorpusWork(req, res, startedAt, usage, (abortController) => {
        const workPromise = work(abortController);
        workSettled = workPromise;
        return workPromise;
      });
    } finally {
      workSettled.then(releaseCorpus, releaseCorpus);
    }
  }

  private rejectBusyCorpus(res: Response, name: string): boolean {
    if (!activeCorpusOperations.has(corpusOperationKey(name))) return false;
    res.status(409).json({ error: `Corpus "${name}" already has an operation in progress`, code: 'CORPUS_BUSY' });
    return true;
  }

  /**
   * Refuse a new agent call while CLAUDE_MEM_MAX_CONCURRENT_AGENTS of them are
   * already running across all corpora, before any lock is taken. Each one is
   * an agent process spending model tokens; without this, a caller fanning out
   * over many corpus names starts any number of them at once.
   */
  private rejectAgentCallAtCapacity(res: Response): boolean {
    const limit = this.maxConcurrentAgentCallsOverride ?? maxConcurrentAgents();
    if (activeCorpusAgentCalls < limit) return false;
    res.status(429).json({
      error: `${activeCorpusAgentCalls} corpus agent calls are already running, the most CLAUDE_MEM_MAX_CONCURRENT_AGENTS (${limit}) allows. `
        + 'Try again when one finishes, or raise CLAUDE_MEM_MAX_CONCURRENT_AGENTS in settings.',
      code: 'CORPUS_CAPACITY',
    });
    return true;
  }

  private runAdmittedCorpusWork(
    req: Request,
    res: Response,
    startedAt: number,
    usage: CorpusUsageInput,
    work: (abortController: AbortController) => Promise<CorpusOutcome>
  ): Promise<void> {
    const abortController = new AbortController();
    let workSettled = false;
    let clientDisconnected = false;
    let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    let deadlineTimer: ReturnType<typeof setTimeout> | null = null;
    const stopHeartbeat = (): void => {
      if (heartbeatTimer !== null) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
    };
    const stopDeadline = (): void => {
      if (deadlineTimer !== null) { clearTimeout(deadlineTimer); deadlineTimer = null; }
    };
    const abortWhenClientDisconnects = (): void => {
      if (workSettled || abortController.signal.aborted) return;
      clientDisconnected = true;
      stopHeartbeat();
      stopDeadline();
      abortController.abort(new Error(`Client disconnected before ${req.path} finished`));
    };
    // Node fires res 'close' on a dropped client; Bun's node:http only fires the
    // socket's 'close' (Phase 4 finding), so watch both.
    const clientSocket = req.socket;
    res.on('close', abortWhenClientDisconnects);
    clientSocket.on('close', abortWhenClientDisconnects);

    const streamAsSse = clientAcceptsEventStream(req);
    if (streamAsSse) {
      res.status(200);
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.write(': ping\n\n');
      heartbeatTimer = setInterval(() => res.write(': ping\n\n'), this.sseHeartbeatIntervalMs);
    }

    return new Promise<void>((resolve, reject) => {
      const finish = (outcome: CorpusOutcome | null, error: unknown): void => {
        if (workSettled) return;
        workSettled = true;
        stopHeartbeat();
        stopDeadline();
        res.off('close', abortWhenClientDisconnects);
        clientSocket.off('close', abortWhenClientDisconnects);

        const failure = error === null ? null : (error instanceof Error ? error : new Error(String(error)));

        const status = clientDisconnected ? 0 : failure ? this.errorStatusCode(failure) : outcome!.status;
        this.recordCorpus({
          ...usage,
          status,
          disconnected: clientDisconnected,
          durationMs: Date.now() - startedAt,
          failureCode: failure instanceof AppError ? failure.code : undefined,
        });

        if (clientDisconnected) {
          logger.info('HTTP', 'Corpus request abandoned by client; underlying work aborted', {
            path: req.path,
            workError: failure?.message,
          });
          res.end();
          resolve();
          return;
        }

        if (!streamAsSse) {
          if (failure) {
            reject(failure);
            return;
          }
          if (outcome!.status === 200) res.json(outcome!.body);
          else res.status(outcome!.status).json(outcome!.body);
          resolve();
          return;
        }

        // finally: the stream always closes, even if serialising the terminal event throws
        // (that error still reaches wrapHandler and is logged there).
        try {
          if (failure) {
            // Logs exactly as the JSON mode does; headers are already sent, so it writes nothing.
            this.handleError(res, failure);
            writeSseEvent(res, 'error', { ...this.errorResponseBody(failure), status: this.errorStatusCode(failure) });
          } else if (outcome!.status === 200) {
            writeSseEvent(res, 'result', outcome!.body);
          } else {
            writeSseEvent(res, 'error', { ...outcome!.body, status: outcome!.status });
          }
          resolve();
        } catch (writeError) {
          reject(writeError);
        } finally {
          res.end();
        }
      };

      deadlineTimer = setTimeout(() => {
        if (workSettled || clientDisconnected) return;
        const deadlineError = new AppError(
          `Corpus request ${req.path} timed out after ${this.requestDeadlineMs}ms`,
          504,
          'CORPUS_REQUEST_TIMEOUT'
        );
        if (!abortController.signal.aborted) {
          abortController.abort(deadlineError);
        }
        logger.warn('HTTP', 'Corpus request deadline reached; work aborted, corpus stays locked until the work settles', {
          path: req.path,
          deadlineMs: this.requestDeadlineMs,
        });
        finish(null, deadlineError);
      }, this.requestDeadlineMs);

      let workPromise: Promise<CorpusOutcome>;
      try {
        workPromise = work(abortController);
      } catch (syncError) {
        finish(null, syncError);
        return;
      }
      workPromise.then(
        (outcome) => finish(outcome, null),
        (error) => finish(null, error)
      );
    });
  }

  private handleBuildCorpus = this.wrapHandler((req: Request, res: Response) => {
    const startedAt = Date.now();
    const body = req.body as z.infer<typeof buildCorpusSchema>;
    const dateStart = body.date_start ?? body.dateStart;
    const dateEnd = body.date_end ?? body.dateEnd;
    const usage: CorpusUsageInput = {
      action: 'build',
      status: 200,
      durationMs: 0,
      hasDescription: Boolean(body.description),
      filter: {
        project: body.project,
        types: body.types,
        concepts: body.concepts,
        files: body.files,
        query: body.query,
        date_start: dateStart,
        date_end: dateEnd,
        limit: body.limit,
      },
    };
    // Reject an unparseable date with a 400 before the long work starts (and
    // before any SSE headers go out). Left alone it reaches the search
    // strategies, whose error handling turns it into a failed or unfiltered build.
    try {
      assertDateOrder(
        dateStart ? resolveDateBound(dateStart, 'start') : undefined,
        dateEnd ? resolveDateBound(dateEnd, 'end') : undefined,
      );
    } catch (error) {
      this.recordCorpus({
        ...usage,
        status: error instanceof AppError ? error.statusCode : 400,
        durationMs: Date.now() - startedAt,
      });
      throw error;
    }
    return this.runLongCorpusWork(req, res, body.name, startedAt, usage, 'build', ({ signal }) =>
      this.countCorpusBuild(() => this.buildCorpus(body, dateStart, dateEnd, usage, signal)));
  });

  private async buildCorpus(
    body: z.infer<typeof buildCorpusSchema>,
    dateStart: string | undefined,
    dateEnd: string | undefined,
    usage: CorpusUsageInput,
    signal: AbortSignal,
  ): Promise<CorpusOutcome> {
    const { name, description, project, types, concepts, files, query, limit } = body;
    // The worker holds the per-name operation lock through the final write.
    if (this.corpusStore.exists(name)) {
      return {
        status: 409,
        body: {
          code: 'CORPUS_ALREADY_EXISTS',
          error: `Corpus "${name}" already exists`,
          fix: 'Use rebuild_corpus to refresh the corpus with its saved filter, or choose a new name.',
        },
      };
    }

    const filter: CorpusFilter = {};
    if (project) filter.project = project;
    if (types && types.length > 0) filter.types = types;
    if (concepts && concepts.length > 0) filter.concepts = concepts;
    if (files && files.length > 0) filter.files = files;
    if (query) filter.query = query;
    if (dateStart) filter.date_start = dateStart;
    if (dateEnd) filter.date_end = dateEnd;
    if (limit !== undefined) filter.limit = limit;

    logger.info('SEARCH', 'Building corpus', { name, project, filterKeys: Object.keys(filter) });
    // A search can finish after a timeout or disconnect. Keep its result
    // in memory until we know the request can still commit it.
    const corpus = await this.corpusBuilder.build(name, description || '', filter, { writeFile: false });
    signal.throwIfAborted();
    this.corpusStore.write(corpus);
    this.noteCorpusStats(usage, corpus);

    const { observations, ...metadata } = corpus;
    return { status: 200, body: metadata };
  }

  /** Copies size and type counts onto the usage record. The corpus name stays off it. */
  private noteCorpusStats(usage: CorpusUsageInput, corpus: { description?: string; session_id: string | null; filter: CorpusFilter; stats: { observation_count: number; token_estimate: number; type_breakdown: Record<string, number> } }): void {
    usage.observationCount = corpus.stats.observation_count;
    usage.tokenEstimate = corpus.stats.token_estimate;
    usage.typeBreakdown = corpus.stats.type_breakdown;
    usage.wasPrimed = Boolean(corpus.session_id);
    usage.hasDescription = Boolean(corpus.description);
    usage.filter = corpus.filter;
  }

  private handleListCorpora = this.wrapHandler((_req: Request, res: Response): void => {
    const startedAt = Date.now();
    const corpora = this.corpusStore.list();
    this.recordCorpus({
      action: 'list',
      status: 200,
      durationMs: Date.now() - startedAt,
      resultCount: corpora.length,
      primedCount: corpora.filter(corpus => corpus.session_id).length,
    });
    res.json({
      content: [{ type: 'text', text: JSON.stringify(corpora, null, 2) }]
    });
  });

  private handleGetCorpus = this.wrapHandler((req: Request, res: Response): void => {
    const startedAt = Date.now();
    const name = this.toStringParam(req.params.name);
    const corpus = this.corpusStore.read(name);

    if (!corpus) {
      this.recordCorpus({ action: 'get', status: 404, durationMs: Date.now() - startedAt });
      this.corpusNotFound(res, name);
      return;
    }

    const usage: CorpusUsageInput = { action: 'get', status: 200, durationMs: Date.now() - startedAt };
    this.noteCorpusStats(usage, corpus);
    this.recordCorpus(usage);
    const { observations, ...metadata } = corpus;
    res.json(metadata);
  });

  private handleDeleteCorpus = this.wrapHandler((req: Request, res: Response): void => {
    const startedAt = Date.now();
    const name = this.toStringParam(req.params.name);
    if (this.rejectBusyCorpus(res, name)) {
      this.recordCorpus({ action: 'delete', status: 409, durationMs: Date.now() - startedAt });
      return;
    }
    const existed = this.corpusStore.delete(name);

    if (!existed) {
      this.recordCorpus({ action: 'delete', status: 404, durationMs: Date.now() - startedAt });
      this.corpusNotFound(res, name);
      return;
    }

    this.recordCorpus({ action: 'delete', status: 200, durationMs: Date.now() - startedAt });
    res.json({ success: true });
  });

  private handleRebuildCorpus = this.wrapHandler((req: Request, res: Response) => {
    const startedAt = Date.now();
    const usage: CorpusUsageInput = { action: 'rebuild', status: 200, durationMs: 0, forced: req.body?.force === true };
    return this.runLongCorpusWork(req, res, this.toStringParam(req.params.name), startedAt, usage, 'build', ({ signal }) => this.countCorpusBuild(async () => {
      const name = this.toStringParam(req.params.name);
      const previousCorpus = this.corpusStore.read(name);

      if (!previousCorpus) return this.corpusNotFoundOutcome(name);

      const force = req.body?.force === true;
      usage.forced = force;
      const previousCount = previousCorpus.stats.observation_count;

      // Build without writing, decide, then write: a rebuild that would shrink the corpus
      // never touches the stored file unless the caller confirms it with force, so a stale
      // or wrong filter cannot silently destroy user-created state.
      const corpus = await this.corpusBuilder.build(name, previousCorpus.description, previousCorpus.filter, { writeFile: false });
      signal.throwIfAborted();
      const newCount = corpus.stats.observation_count;
      this.noteCorpusStats(usage, corpus);
      usage.previousObservationCount = previousCount;
      usage.wasPrimed = Boolean(previousCorpus.session_id);

      if (!force && this.isDestructiveShrink(previousCount, newCount)) {
        usage.shrinkRefused = true;
        return {
          status: 409,
          body: {
            error: `Rebuild would shrink corpus "${name}" from ${previousCount} to ${newCount} observations`,
            fix: 'The previous corpus was kept. Re-run with force=true to accept the smaller result, or check the stored date filter.',
            filter: previousCorpus.filter,
            previous_count: previousCount,
            rebuilt_count: newCount,
          },
        };
      }

      this.corpusStore.write(corpus);
      const { observations, ...metadata } = corpus;
      return { status: 200, body: metadata };
    }));
  });

  // A rebuild that keeps more than half of a non-trivial corpus is treated as a
  // routine refresh; keeping half or less is a destructive shrink that must be
  // confirmed. The floor keeps tiny corpora from tripping the guard on normal
  // churn.
  private isDestructiveShrink(previousCount: number, newCount: number): boolean {
    return previousCount >= 4 && newCount <= previousCount / 2;
  }

  private handlePrimeCorpus = this.wrapHandler((req: Request, res: Response) => {
    const startedAt = Date.now();
    const usage: CorpusUsageInput = { action: 'prime', status: 200, durationMs: 0 };
    return this.runLongCorpusWork(req, res, this.toStringParam(req.params.name), startedAt, usage, 'agent', async (abortController) => {
      const name = this.toStringParam(req.params.name);
      const corpus = this.corpusStore.read(name);

      if (!corpus) return this.corpusNotFoundOutcome(name);
      this.noteCorpusStats(usage, corpus);

      const sessionId = await this.knowledgeAgent.prime(corpus, { abortController });
      return { status: 200, body: { session_id: sessionId, name: corpus.name } };
    });
  });

  private handleQueryCorpus = this.wrapHandler((req: Request, res: Response) => {
    const startedAt = Date.now();
    const question = typeof req.body?.question === 'string' ? req.body.question : '';
    const usage: CorpusUsageInput = { action: 'query', status: 200, durationMs: 0, questionChars: question.length };
    return this.runLongCorpusWork(req, res, this.toStringParam(req.params.name), startedAt, usage, 'agent', async (abortController) => {
      const name = this.toStringParam(req.params.name);
      const corpus = this.corpusStore.read(name);

      if (!corpus) return this.corpusNotFoundOutcome(name);
      this.noteCorpusStats(usage, corpus);

      const result = await this.knowledgeAgent.query(corpus, question, { abortController });
      usage.observationsSent = result.observations_sent;
      usage.observationsMatching = result.observations_matching;
      usage.observationsInCorpus = result.observations_in_corpus;
      usage.observationsTruncated = result.observations_truncated;
      return {
        status: 200,
        body: {
          answer: result.answer,
          session_id: result.session_id,
          ...(result.observations_sent !== undefined && { observations_sent: result.observations_sent }),
          ...(result.observations_matching !== undefined && { observations_matching: result.observations_matching }),
          ...(result.observations_in_corpus !== undefined && { observations_in_corpus: result.observations_in_corpus }),
          ...(result.observations_truncated !== undefined && { observations_truncated: result.observations_truncated }),
        },
      };
    });
  });

  private handleReprimeCorpus = this.wrapHandler((req: Request, res: Response) => {
    const startedAt = Date.now();
    const usage: CorpusUsageInput = { action: 'reprime', status: 200, durationMs: 0 };
    return this.runLongCorpusWork(req, res, this.toStringParam(req.params.name), startedAt, usage, 'agent', async (abortController) => {
      const name = this.toStringParam(req.params.name);
      const corpus = this.corpusStore.read(name);

      if (!corpus) return this.corpusNotFoundOutcome(name);
      this.noteCorpusStats(usage, corpus);

      const sessionId = await this.knowledgeAgent.reprime(corpus, { abortController });
      return { status: 200, body: { session_id: sessionId, name: corpus.name } };
    });
  });
}
