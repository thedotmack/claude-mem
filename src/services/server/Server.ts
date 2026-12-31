
import express, { Request, Response, Application } from 'express';
import http from 'http';
import * as fs from 'fs';
import path from 'path';
import type { MeaningSearchStatus } from '../../ui/meaning-search-state.js';
import { ALLOWED_OPERATIONS, ALLOWED_TOPICS } from './allowed-constants.js';
import { logger } from '../../utils/logger.js';
import {
  createCorsMiddleware,
  createForeignPageDeleteGuard,
  createMiddleware,
  createLocalApiTokenGuard,
  createWorkerHostGuard,
  requireLocalhost,
  type LocalApiTokenOptions,
  type WorkerOriginPolicy,
} from '../worker/http/middleware.js';
import { errorHandler, notFoundHandler } from './ErrorHandler.js';
import { isForeignBrowserRead, isOwnViewerOrigin } from '../worker/http/routes/SettingsRoutes.js';
import { getSupervisor } from '../../supervisor/index.js';
import { isPidAlive } from '../../supervisor/process-registry.js';
import { ENV_PREFIXES, ENV_EXACT_MATCHES } from '../../supervisor/env-sanitizer.js';
import { flushResponseThen } from './flushResponseThen.js';
import { getUptimeSeconds } from '../../shared/uptime.js';
import { dependencyStatusLabels, snapshotDependencyHealth, type DependencyHealthSnapshot, type DependencyStatus } from '../../shared/dependency-health.js';
import { globalRateLimitStore } from '../worker/RateLimitStore.js';
import type { ObservationQueueHealth, ObservationQueueHealthLaneSnapshot } from '../../server/queue/queue-health-types.js';
import { clearWindowsListenSocketInherit } from '../../shared/windows-listen-socket.js';
import { TERMINAL_INIT_PHASES, type InitPhaseSource, type InitPhaseState } from './init-phase.js';
import { RUNTIME_SKILLS } from '../../shared/runtime-skills.js';
import { MEMORY_SEARCH_CAPABILITY } from '../../ui/memory-search-contract.js';

/**
 * Keep-alive comment cadence on GET /api/ready. Clients treat 5 s of silence
 * as wedged (READY_STREAM_IDLE_TIMEOUT_MS in worker-utils.ts), so the ping
 * must be comfortably shorter than that: equal values would race.
 */
const READY_STREAM_PING_INTERVAL_MS = 2000;

const INSTRUCTIONS_BASE_DIR: string = path.resolve(__dirname, '../skills', RUNTIME_SKILLS.memSearch);
const INSTRUCTIONS_OPERATIONS_DIR: string = path.join(INSTRUCTIONS_BASE_DIR, 'operations');
const INSTRUCTIONS_SKILL_PATH: string = path.join(INSTRUCTIONS_BASE_DIR, 'SKILL.md');

// Read on first request, not at import. Hook processes import this module but
// never serve /api/instructions, so caching at import made every hook spawn
// read SKILL.md plus every operation file and log boot lines for nothing
// (#3665).
let skillMdCache: { text: string | null } | undefined;

function getSkillMd(): string | null {
  if (skillMdCache) {
    return skillMdCache.text;
  }
  let text: string | null;
  try {
    text = fs.readFileSync(INSTRUCTIONS_SKILL_PATH, 'utf-8');
    logger.debug('SYSTEM', 'Cached SKILL.md on first request', {
      path: INSTRUCTIONS_SKILL_PATH,
      bytes: Buffer.byteLength(text, 'utf-8'),
    });
  } catch (error: unknown) {
    logger.debug('SYSTEM', 'SKILL.md not present, /api/instructions will 404 for topic queries', {
      path: INSTRUCTIONS_SKILL_PATH,
      message: error instanceof Error ? error.message : String(error),
    });
    text = null;
  }
  skillMdCache = { text };
  return text;
}

let operationContentCache: ReadonlyMap<string, string> | undefined;

function getOperationContent(): ReadonlyMap<string, string> {
  if (operationContentCache) {
    return operationContentCache;
  }
  const map = new Map<string, string>();
  for (const operation of ALLOWED_OPERATIONS) {
    const operationPath = path.join(INSTRUCTIONS_OPERATIONS_DIR, `${operation}.md`);
    try {
      map.set(operation, fs.readFileSync(operationPath, 'utf-8'));
    } catch (error: unknown) {
      logger.debug('SYSTEM', 'Operation instruction file not present', {
        path: operationPath,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
  if (map.size > 0) {
    logger.debug('SYSTEM', 'Cached operation instruction files on first request', {
      count: map.size,
      operations: Array.from(map.keys()),
    });
  }
  operationContentCache = map;
  return map;
}

declare const __DEFAULT_PACKAGE_VERSION__: string;
const BUILT_IN_VERSION = typeof __DEFAULT_PACKAGE_VERSION__ !== 'undefined'
  ? __DEFAULT_PACKAGE_VERSION__
  : 'development';

export interface RouteHandler {
  setupRoutes(app: Application): void;
}

export interface AiStatus {
  provider: string;
  authMethod: string;
  lastInteraction: {
    timestamp: number;
    success: boolean;
    error?: string;
  } | null;
  /** Claude's own latest result, kept apart because another provider can stand in for it. */
  claudeLastAnswered?: boolean;
}

export interface ServerOptions {
  getInitializationComplete: () => boolean;
  /**
   * Boot progress for GET /api/ready (the worker's InitPhaseTracker). Absent
   * (server runtime, tests) ⇒ the phase is derived from
   * getInitializationComplete(): `ready` or `starting`, re-checked on each ping.
   */
  initPhaseSource?: InitPhaseSource;
  /** Test hook: /api/ready keep-alive cadence. Default 2000 ms. */
  readyStreamPingIntervalMs?: number;
  getMcpReady: () => boolean;
  // reason feeds worker_stopped telemetry: 'restart' when the CLI restart
  // path tags /api/admin/shutdown with ?reason=restart, 'stop' otherwise.
  onShutdown: (reason?: 'stop' | 'restart') => Promise<void>;
  onRestart: () => Promise<void>;
  workerPath: string;
  runtime?: string;
  memorySearch?: true;
  getAiStatus: () => AiStatus;
  getDependencyHealth?: () => DependencyHealthSnapshot;
  getMeaningSearchStatus?: () => Promise<MeaningSearchStatus> | undefined;
  preBodyParserRoutes?: RouteHandler[];
  getQueueHealth?: () => ObservationQueueHealth | null | Promise<ObservationQueueHealth | null>;
  // #2572 — when true, install a minimal set of hardening response headers
  // (the same headers helmet's defaults emit) before any route runs. Opt-in so
  // the in-plugin worker runtime is unchanged; the server runtime sets it.
  securityHeaders?: boolean;
  /**
   * Local API token mode (#5141). When present, a guard runs before everything else
   * and refuses every request without the token, loopback too, except the exact
   * routes in shared/local-api-token.ts. A browser page opened with `?token=` keeps
   * working: see createLocalApiTokenGuard. Absent (the default, and the server
   * runtime's choice) ⇒ nothing is mounted and behavior is unchanged.
   */
  localApiToken?: LocalApiTokenOptions;
  /**
   * Worker only: trusted browser origins and Host names (plan-23 step 4). When
   * present, a DNS-rebinding Host check runs before CORS, and CORS also admits
   * same-host and explicitly allowlisted origins. The server runtime leaves it
   * unset: it authenticates with API keys and serves public DNS names.
   */
  originPolicy?: WorkerOriginPolicy;
  /**
   * Worker only: the viewer's published base URL (CLAUDE_MEM_PUBLIC_URL). The
   * admin endpoints trust the viewer's own page on that origin, like the other
   * read routes that refuse a foreign browser page.
   */
  publicViewerUrl?: string;
}

// #2572 — hand-rolled security headers.
//
// We deliberately do NOT add `helmet` as a dependency: it is not currently in
// package.json, and the only headers we need for the server runtime are a small
// static set that helmet itself emits by default. Hand-rolling them keeps the
// dependency surface (and the esbuild bundle) unchanged while still closing the
// hardening gap. If helmet is ever added for richer policy, this can delegate.
export function applySecurityHeaders(res: Response): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Origin-Agent-Cluster', '?1');
  // Helmet removes this fingerprinting header by default.
  res.removeHeader('X-Powered-By');
}

/**
 * `/api/health` is unauthenticated on purpose: clients probe it before they
 * know the worker is up, the installer and the port logic identify the worker
 * by it, and it is the one route the local API token exempts
 * (shared/local-api-token.ts). So it publishes the state a probe reads, not
 * the deployment's internals. #6195 drew the same line for `/v1/info`; here
 * the internals are the provider auth method (whether authentication is
 * configured at all), the queue backend's address and key namespace, error
 * text, and the absolute paths of the worker and each dependency's resolved
 * executable.
 * Those stay on the loopback-only `/api/admin/doctor`.
 */
/**
 * The queue answer a probe reads: the engine, Redis's up/down status (the
 * probe answers 503 when Redis is down, so a prober needs to see that Redis is
 * the cause) and the per-lane counts. Never the backend's host, port, mode or
 * key prefix, and never error text, which can quote the address: a Redis
 * error and a lane's `unavailableReason` both stay on the doctor route.
 */
function probeQueueHealth(
  queue: ObservationQueueHealth | null,
): {
  engine: 'bullmq';
  redis: { status: ObservationQueueHealth['redis']['status'] };
  lanes?: Array<Omit<ObservationQueueHealthLaneSnapshot, 'unavailableReason'>>;
} | null {
  if (!queue) return null;
  return {
    engine: queue.engine,
    redis: { status: queue.redis.status },
    ...(queue.lanes
      ? { lanes: queue.lanes.map(({ unavailableReason: _unavailableReason, ...lane }) => lane) }
      : {}),
  };
}

/**
 * The dependency rows a probe reads. `message` is the fixed public label for
 * the status (the words `claude-mem status` prints), not the recorded error:
 * that text can quote a path, such as a CLAUDE_CODE_PATH that points at a
 * missing file. The recorded message, the resolved executable and its
 * fingerprint stay on `/api/admin/doctor`, where `claude-mem doctor` reads them.
 * `remediation` is one of the fixed remedies in dependency-health.ts.
 */
function probeDependencies(
  snapshot: DependencyHealthSnapshot,
): { degraded: boolean; statuses: Array<Omit<DependencyStatus, 'executablePath' | 'executableFingerprint'>> } {
  return {
    degraded: snapshot.degraded,
    statuses: snapshot.statuses.map(status => ({
      dependency: status.dependency,
      kind: status.kind,
      message: dependencyStatusLabels(status.dependency, status.kind)?.statusCommandHint
        ?? `${status.dependency}: ${status.kind}`,
      ...(status.remediation !== undefined ? { remediation: status.remediation } : {}),
      recordedAtMs: status.recordedAtMs,
    })),
  };
}

export class Server {
  readonly app: Application;
  private server: http.Server | null = null;
  /**
   * The idle-exit monitor's client-activity signals: when a request last
   * started or finished (epoch ms; null before the first), and how many
   * requests are still open.
   *
   * Counted per request, deliberately NOT per socket. Under Bun the server's
   * 'connection' event yields wrapper objects with undefined addresses that
   * never emit 'close', so a socket tally reads as permanently busy on a Bun
   * install (the runtime claude-mem ships on) while the OS shows no
   * connections at all. A request settles on its response's 'finish' or
   * 'close', or its socket's 'close', the event Bun emits when a streaming
   * client disconnects (SSEBroadcaster.addClient relies on the same one).
   * A count that never settles only keeps the worker up, which fails safe.
   */
  private lastRequestAt: number | null = null;
  private inFlightRequests = 0;
  /**
   * When a response last finished sending (epoch ms; null before the first).
   * Only 'finish' counts: a request whose client gave up is not an answer.
   * The worker's liveness heartbeat publishes it, so a hook can tell a slow
   * worker that still answers from one whose every request hangs.
   */
  private lastResponseFinishedAt: number | null = null;
  // Set once finalizeRoutes() has mounted the terminal 404 and error handlers.
  // A route registered after them could never be reached, so registering one
  // then is an error, not a silent 404.
  private routesFinalizedFlag = false;
  private readonly options: ServerOptions;
  private readonly startTime: number = Date.now();

  constructor(options: ServerOptions) {
    this.options = options;
    this.app = express();
    this.app.disable('x-powered-by');
    // Position zero is load-bearing: /api/auth/*splat (setupPreBodyParserRoutes),
    // the express.static mount (setupMiddleware), /api/admin/* (setupCoreRoutes)
    // and every route registered later all mount after this point. Anything
    // mounted afterwards leaves earlier routes uncovered.
    this.setupLocalApiTokenGuard();
    this.setupSecurityHeaders();
    this.setupCors();
    this.setupPreBodyParserRoutes();
    this.setupMiddleware();
    this.setupCoreRoutes();
  }

  getHttpServer(): http.Server | null {
    return this.server;
  }

  /**
   * When a request last started or finished (epoch ms), or null if none has.
   *
   * A request that stays open, such as a viewer tab on the SSE stream or a
   * corpus prime, stamps this only when it starts and when it ends, so the
   * idle-exit monitor reads it together with getInFlightRequestCount().
   */
  getLastRequestAt(): number | null {
    return this.lastRequestAt;
  }

  /** Requests that have started and not yet finished or closed. */
  getInFlightRequestCount(): number {
    return this.inFlightRequests;
  }

  /** When a response last finished sending (epoch ms), or null if none has. */
  getLastResponseFinishedAt(): number | null {
    return this.lastResponseFinishedAt;
  }

  /**
   * Count one request as in flight until its response finishes or its
   * connection closes, whichever comes first, and stamp both ends.
   */
  private trackRequestActivity(res: Response): void {
    this.lastRequestAt = Date.now();
    this.inFlightRequests++;
    const socket = res.socket;
    let settled = false;
    const settle = (): void => {
      if (settled) return;
      settled = true;
      res.off('finish', settle);
      res.off('close', settle);
      socket?.off('close', settle);
      this.inFlightRequests--;
      this.lastRequestAt = Date.now();
    };
    res.on('finish', settle);
    res.on('close', settle);
    socket?.on('close', settle);
    res.once('finish', () => { this.lastResponseFinishedAt = Date.now(); });
  }

  async listen(port: number, host: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const server = http.createServer(this.app);
      const onError = (err: Error) => {
        server.off('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        server.off('error', onError);
        // #3380 — retain the handle only once it is actually listening. A
        // failed bind (e.g. EADDRINUSE) must never leave a non-listening
        // handle behind for graceful shutdown to trip on.
        this.server = server;
        // #3300: stop Windows children from inheriting the listen socket so a
        // crashed daemon's port frees instead of staying LISTENING under a dead PID.
        clearWindowsListenSocketInherit(server);
        logger.info('SYSTEM', 'HTTP server started', { host, port, pid: process.pid });
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, host);
    });
  }

  async close(): Promise<void> {
    if (!this.server) return;

    await new Promise<void>((resolve, reject) => {
      // Stop accepting connections before the sweep, so a reconnecting stream
      // cannot arrive afterward and keep close() waiting indefinitely.
      this.server!.close(err => err ? reject(err) : resolve());
      this.server!.closeAllConnections();
    });

    if (process.platform === 'win32') {
      await new Promise(r => setTimeout(r, 500));
    }

    this.server = null;
    logger.info('SYSTEM', 'HTTP server closed');
  }

  registerRoutes(handler: RouteHandler): void {
    if (this.routesFinalizedFlag) {
      throw new Error(`Cannot register ${handler.constructor?.name ?? 'routes'} after finalizeRoutes(): the terminal 404 handler would answer every request first`);
    }
    handler.setupRoutes(this.app);
  }

  get routesFinalized(): boolean {
    return this.routesFinalizedFlag;
  }

  /** Mount the terminal 404 and error handlers. Call once, after the last route. */
  finalizeRoutes(): void {
    if (this.routesFinalizedFlag) {
      throw new Error('finalizeRoutes() was already called');
    }
    this.routesFinalizedFlag = true;
    this.app.use(notFoundHandler);

    this.app.use(errorHandler);
  }

  private setupMiddleware(): void {
    // Idle-exit request tracking, ahead of the body parsers and every route
    // registered from here on. The local API token guard, security headers,
    // host/CORS guards and the /api/auth routes mount before it (position
    // zero belongs to the token guard), so a request that only they answer
    // is not counted; none of those stays open.
    this.app.use((_req: Request, res: Response, next: () => void) => {
      this.trackRequestActivity(res);
      next();
    });
    const middlewares = createMiddleware();
    middlewares.forEach(mw => this.app.use(mw));
  }

  private setupLocalApiTokenGuard(): void {
    if (!this.options.localApiToken) {
      return;
    }
    this.app.use(createLocalApiTokenGuard(this.options.localApiToken));
  }

  private setupSecurityHeaders(): void {
    if (!this.options.securityHeaders) {
      return;
    }
    this.app.use((_req: Request, res: Response, next: () => void) => {
      applySecurityHeaders(res);
      next();
    });
  }

  private setupCors(): void {
    if (this.options.originPolicy) {
      this.app.use(createWorkerHostGuard(this.options.originPolicy));
      // Every DELETE (memories, sessions, corpora, and any route added later),
      // not a list of the ones someone remembered.
      this.app.use(createForeignPageDeleteGuard(this.options.originPolicy));
    }
    this.app.use(createCorsMiddleware(this.options.originPolicy));
  }

  private setupPreBodyParserRoutes(): void {
    this.options.preBodyParserRoutes?.forEach(handler => handler.setupRoutes(this.app));
  }

  /**
   * GET /api/ready — SSE boot progress. Sends the current phase at once, then
   * every transition, with a `: ping` comment between them, and ENDS the
   * response after `ready` or `failed`. A client that reads silence or a close
   * without a terminal phase must treat the worker as wedged, never as ready.
   */
  private currentInitPhase(): InitPhaseState {
    const source = this.options.initPhaseSource;
    return source
      ? source.getInitPhase()
      : { phase: this.options.getInitializationComplete() ? 'ready' : 'starting' };
  }

  private handleReadyStream(req: Request, res: Response): void {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    const source = this.options.initPhaseSource;
    const readPhase = (): InitPhaseState => this.currentInitPhase();

    let finished = false;
    let lastSentPhase: string | null = null;
    let unsubscribe: (() => void) | null = null;
    let pingTimer: ReturnType<typeof setInterval> | null = null;

    const socket = req.socket;
    const stopUpdates = () => {
      finished = true;
      if (pingTimer !== null) { clearInterval(pingTimer); pingTimer = null; }
      if (unsubscribe !== null) { unsubscribe(); unsubscribe = null; }
    };
    const cleanup = () => {
      stopUpdates();
      res.off('close', cleanup);
      res.off('error', onError);
      socket.off('close', cleanup);
    };
    const onError = () => {
      stopUpdates();
      // Retain the error listener until close: already queued failed writes
      // must not become unhandled errors while the transport is closing.
      if (!res.destroyed) res.destroy();
    };
    const write = (frame: string): boolean => {
      if (finished) return false;
      if (res.destroyed || res.writableEnded) { stopUpdates(); return false; }
      try { res.write(frame); return true; }
      catch { onError(); return false; }
    };

    const send = (state: InitPhaseState) => {
      if (finished || state.phase === lastSentPhase) return;
      lastSentPhase = state.phase;
      const payload = {
        phase: state.phase,
        ...(state.message !== undefined ? { message: state.message } : {}),
        version: BUILT_IN_VERSION,
        pid: process.pid,
      };
      // A subscriber's failed transport cannot throw through the phase
      // tracker and turn an otherwise healthy worker boot into a failure.
      if (!write(`event: phase\ndata: ${JSON.stringify(payload)}\n\n`)) return;
      if (TERMINAL_INIT_PHASES.includes(state.phase)) {
        stopUpdates();
        try { res.end(); } catch { onError(); }
      }
    };

    // Client disconnect: Node emits res 'close'; Bun's node:http does not
    // (only the socket closes), so listen to both. req 'close' is avoided: on
    // Node it can fire as soon as a GET body is consumed.
    res.on('close', cleanup);
    res.on('error', onError);
    socket.on('close', cleanup);
    if (source) unsubscribe = source.subscribeInitPhase(send);
    send(readPhase());
    if (finished) return;

    pingTimer = setInterval(() => {
      if (finished) return;
      if (!write(': ping\n\n')) return;
      // Without a transition source, the ping tick is the only time the
      // derived phase can be re-read.
      if (!source) send(readPhase());
    }, this.options.readyStreamPingIntervalMs ?? READY_STREAM_PING_INTERVAL_MS);
  }

  private setupCoreRoutes(): void {
    this.app.get('/api/health', async (_req: Request, res: Response) => {
      const queueHealth = this.options.getQueueHealth
        ? await this.options.getQueueHealth()
        : null;
      const queueDegraded = queueHealth?.engine === 'bullmq' && queueHealth.redis.status === 'error';
      const dependencyHealth = this.options.getDependencyHealth
        ? this.options.getDependencyHealth()
        : snapshotDependencyHealth();
      const probeQueue = probeQueueHealth(queueHealth);
      res.status(queueDegraded ? 503 : 200).json({
        status: queueDegraded ? 'degraded' : 'ok',
        ...(this.options.runtime ? { runtime: this.options.runtime } : {}),
        ...(this.options.memorySearch ? { capabilities: MEMORY_SEARCH_CAPABILITY } : {}),
        version: BUILT_IN_VERSION,
        uptime: getUptimeSeconds(this.startTime),
        managed: process.env.CLAUDE_MEM_MANAGED === 'true',
        hasIpc: typeof process.send === 'function',
        platform: process.platform,
        pid: process.pid,
        initialized: this.options.getInitializationComplete(),
        initPhase: this.currentInitPhase(),
        mcpReady: this.options.getMcpReady(),
        // The provider's name is probe state; the auth method says whether
        // authentication is configured at all, so it stays off this route.
        ai: { provider: this.options.getAiStatus().provider },
        dependencies: probeDependencies(dependencyHealth),
        rateLimits: globalRateLimitStore.getMostRecentByWindow(),
        ...(probeQueue ? { queue: probeQueue } : {}),
      });
    });

    this.app.get('/api/readiness', (_req: Request, res: Response) => {
      if (this.options.getInitializationComplete()) {
        res.status(200).json({
          status: 'ready',
          mcpReady: this.options.getMcpReady(),
        });
      } else {
        res.status(503).json({
          status: 'initializing',
          message: 'Worker is still initializing, please retry',
        });
      }
    });

    this.app.get('/api/ready', (req: Request, res: Response) => this.handleReadyStream(req, res));

    this.app.get('/api/version', (_req: Request, res: Response) => {
      res.status(200).json({ version: BUILT_IN_VERSION });
    });

    this.app.get('/api/instructions', (req: Request, res: Response) => {
      const topic = (req.query.topic as string) || 'all';
      const operation = req.query.operation as string | undefined;

      if (topic && !ALLOWED_TOPICS.includes(topic)) {
        return res.status(400).json({ error: 'Invalid topic' });
      }

      if (operation && !ALLOWED_OPERATIONS.includes(operation)) {
        return res.status(400).json({ error: 'Invalid operation' });
      }

      if (operation) {
        const cached = getOperationContent().get(operation);
        if (cached === undefined) {
          logger.debug('HTTP', 'Instruction file not available', { operation });
          return res.status(404).json({ error: 'Instruction not found' });
        }
        return res.json({ content: [{ type: 'text', text: cached }] });
      }

      const cachedSkillMd = getSkillMd();
      if (cachedSkillMd === null) {
        logger.debug('HTTP', 'SKILL.md not available', { topic });
        return res.status(404).json({ error: 'Instruction not found' });
      }
      const sectionText = this.extractInstructionSection(cachedSkillMd, topic);
      res.json({ content: [{ type: 'text', text: sectionText }] });
    });

    // Another localhost page (worker CORS admits every http://localhost:*
    // page) must not restart or stop the worker, and must not read the admin
    // doctor snapshot. Origin-less callers (the CLI, hooks, the viewer's
    // same-origin fetch) and the viewer's own page keep working.
    const refuseForeignBrowserPage = (req: Request, res: Response, next: () => void): void => {
      if (isForeignBrowserRead(req, origin => isOwnViewerOrigin(req, origin, this.options.publicViewerUrl ?? ''))) {
        res.status(403).json({ error: 'This endpoint is only available to the worker\'s own viewer' });
        return;
      }
      next();
    };

    this.app.post('/api/admin/restart', requireLocalhost, refuseForeignBrowserPage, async (_req: Request, res: Response) => {
      const isWindowsManaged = process.platform === 'win32' &&
        process.env.CLAUDE_MEM_MANAGED === 'true' &&
        process.send;

      if (isWindowsManaged) {
        res.json({ status: 'restarting' });
        logger.info('SYSTEM', 'Sending restart request to wrapper');
        process.send!({ type: 'restart' });
      } else {
        flushResponseThen(res, { status: 'restarting' }, () => this.options.onRestart());
      }
    });

    this.app.post('/api/admin/shutdown', requireLocalhost, refuseForeignBrowserPage, async (req: Request, res: Response) => {
      // Closed-enum mapping for worker_stopped telemetry: only the exact
      // 'restart' tag (set by the CLI restart path) upgrades the reason;
      // anything else stays 'stop'.
      const shutdownReason: 'stop' | 'restart' = req.query.reason === 'restart' ? 'restart' : 'stop';
      const isWindowsManaged = process.platform === 'win32' &&
        process.env.CLAUDE_MEM_MANAGED === 'true' &&
        process.send;

      if (isWindowsManaged) {
        res.json({ status: 'shutting_down' });
        logger.info('SYSTEM', 'Sending shutdown request to wrapper');
        // No wrapper in this repo listens for this message (legacy external
        // path), but forward the reason so a wrapper that does can preserve
        // shutdown_reason fidelity instead of defaulting to 'stop'.
        process.send!({ type: 'shutdown', reason: shutdownReason });
      } else {
        flushResponseThen(res, { status: 'shutting_down' }, () => this.options.onShutdown(shutdownReason));
      }
    });

    this.app.get('/api/admin/doctor', requireLocalhost, refuseForeignBrowserPage, async (_req: Request, res: Response) => {
      const supervisor = getSupervisor();
      const registry = supervisor.getRegistry();
      const allRecords = registry.getAll();

      const processes = allRecords.map(record => ({
        id: record.id,
        pid: record.pid,
        type: record.type,
        status: isPidAlive(record.pid) ? 'alive' as const : 'dead' as const,
        startedAt: record.startedAt,
      }));

      const deadProcessPids = processes.filter(p => p.status === 'dead').map(p => p.pid);

      const envClean = !Object.keys(process.env).some(key =>
        ENV_EXACT_MATCHES.has(key) || ENV_PREFIXES.some(prefix => key.startsWith(prefix))
      );

      const uptimeSeconds = getUptimeSeconds(this.startTime);
      const hours = Math.floor(uptimeSeconds / 3600);
      const minutes = Math.floor((uptimeSeconds % 3600) / 60);
      const formattedUptime = hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
      const meaningSearch = await this.options.getMeaningSearchStatus?.();
      const queueHealth = this.options.getQueueHealth
        ? await this.options.getQueueHealth()
        : null;

      res.json({
        supervisor: {
          running: true,
          pid: process.pid,
          uptime: formattedUptime,
        },
        processes,
        health: {
          deadProcessPids,
          envClean,
          dependencies: this.options.getDependencyHealth
            ? this.options.getDependencyHealth()
            : snapshotDependencyHealth(),
          // `claude-mem doctor`: an observer that Claude last answered has a login.
          claudeLastAnswered: this.options.getAiStatus().claudeLastAnswered === true,
          // The detail /api/health deliberately leaves off its unauthenticated
          // answer. This route is loopback-only, so `worker status` can read it
          // here without publishing it to every peer on the network.
          ...(this.options.workerPath ? { workerPath: this.options.workerPath } : {}),
          ...(queueHealth ? { queue: queueHealth } : {}),
          ...(meaningSearch ? { meaningSearch } : {}),
        },
      });
    });
  }

  private extractInstructionSection(content: string, topic: string): string {
    const sections: Record<string, string> = {
      'workflow': this.extractBetween(content, '## The Workflow', '## Search Parameters'),
      'search_params': this.extractBetween(content, '## Search Parameters', '## Examples'),
      'examples': this.extractBetween(content, '## Examples', '## Why This Workflow'),
      'all': content
    };

    return sections[topic] || sections['all'];
  }

  private extractBetween(content: string, startMarker: string, endMarker: string): string {
    const startIdx = content.indexOf(startMarker);
    const endIdx = content.indexOf(endMarker);

    if (startIdx === -1) return content;
    if (endIdx === -1) return content.substring(startIdx);

    return content.substring(startIdx, endIdx).trim();
  }
}
