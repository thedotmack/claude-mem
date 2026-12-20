import { accessSync, constants as fsConstants, existsSync } from 'node:fs';
import { cpus } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseBoundedNumber } from '../../shared/bounded-setting.js';
import { resolveDataDir } from '../../shared/paths.js';
import { sanitizeEnv } from '../../supervisor/env-sanitizer.js';
import { getSupervisor } from '../../supervisor/index.js';
import type { MeaningSearchState } from '../../ui/meaning-search-state.js';
import { logger } from '../../utils/logger.js';
import { defaultEmbeddingThreads } from './LocalEmbedder.js';
import type { RemoteEmbedder } from './RemoteEmbedder.js';
import type { EmbeddingHostDocumentOutcome, EmbeddingHostInput, EmbeddingHostReply, EmbeddingHostRequest } from './embedding-host.js';
import { LOAD_RETRY_MS, type EmbeddingModelName, type WorkerModelDtype } from './models.js';
import { ensureVectorRuntime, isStandaloneVectorRuntime } from './runtime.js';

type HostProcess = Pick<Bun.Subprocess, 'pid' | 'send' | 'kill' | 'exited'>;
type ReceiveReply = (reply: EmbeddingHostReply, host: HostProcess) => void;
type HostResult = Extract<EmbeddingHostReply, { type: 'result' }>;
export type ReplayEmbeddings = Pick<EmbeddingService, 'embedQuery' | 'embedDocuments'>;

export const DEFAULT_EMBEDDING_PROCESS_NICE = 10;
export const EMBEDDING_PROCESS_NICE_BOUNDS = { min: 0, max: 19, integer: true } as const;
export const DEFAULT_EMBEDDING_BACKFILL_PAUSE_RATIO = 1;
export const EMBEDDING_BACKFILL_PAUSE_RATIO_BOUNDS = { min: 0, max: 10, integer: false } as const;

let niceAvailabilityProbe: ((env: Record<string, string | undefined>, platform: NodeJS.Platform) => boolean) | null = null;

export function setNiceAvailabilityProbeForTest(
  probe: ((env: Record<string, string | undefined>, platform: NodeJS.Platform) => boolean) | null,
): void {
  niceAvailabilityProbe = probe;
}

function isExecutableOnPath(command: string, env: Record<string, string | undefined>): boolean {
  const pathValue = env.PATH ?? '';
  for (const dir of pathValue.split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, command);
    try {
      accessSync(candidate, fsConstants.X_OK);
      return true;
    } catch {
      // keep probing PATH entries
    }
  }
  return false;
}

export function resolveEmbeddingNiceness(raw: string | undefined): number {
  return parseBoundedNumber(raw, EMBEDDING_PROCESS_NICE_BOUNDS) ?? DEFAULT_EMBEDDING_PROCESS_NICE;
}

export function resolveEmbeddingMaxThreads(raw: string | undefined, coreCount: number = cpus().length): number {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return defaultEmbeddingThreads(coreCount);
  if (/^\d+$/.test(trimmed)) {
    const parsed = Number(trimmed);
    if (parsed === 0) return 0;
    return Math.min(Math.max(1, coreCount), parsed);
  }
  return defaultEmbeddingThreads(coreCount);
}

export function resolveEmbeddingBackfillPauseRatio(raw: string | undefined): number {
  return parseBoundedNumber(raw, EMBEDDING_BACKFILL_PAUSE_RATIO_BOUNDS) ?? DEFAULT_EMBEDDING_BACKFILL_PAUSE_RATIO;
}

export function buildEmbeddingHostCommand(
  cmd: string[],
  options: {
    niceness?: number;
    env?: Record<string, string | undefined>;
    platform?: NodeJS.Platform;
  } = {},
): string[] {
  const platform = options.platform ?? process.platform;
  const niceness = options.niceness ?? DEFAULT_EMBEDDING_PROCESS_NICE;
  if (platform === 'win32' || niceness <= 0) return cmd;
  const env = options.env ?? process.env;
  const hasNice = niceAvailabilityProbe ? niceAvailabilityProbe(env, platform) : isExecutableOnPath('nice', env);
  if (!hasNice) return cmd;
  return ['nice', '-n', String(niceness), ...cmd];
}

// Time without any progress, not the time a request may take: the host reports
// each downloaded chunk and every four text chunks. The longest silent step
// measured is loading the model, under 1.5 s, so only a stuck host gets here.
const HOST_REQUEST_TIMEOUT_MS = 180_000;
// Eight queries sent together during an indexing batch were all answered within
// 32 ms, far inside the 2.5 s a search waits. A ninth gets keyword results
// instead of joining a queue. Documents have their own slot, because there is
// one indexer and full query slots must not stop it.
const REQUEST_LIMITS = { embedQuery: 8, embedDocuments: 1 } satisfies Record<EmbeddingHostInput['type'], number>;

export class EmbeddingHostError extends Error {
  override name = 'EmbeddingHostError';

  /** `duringInference`: the model had loaded, so the text it was given may be what stopped the host. */
  constructor(message: string, options: ErrorOptions & { duringInference?: boolean } = {}) {
    super(message, options);
    this.duringInference = options.duringInference === true;
  }

  readonly duringInference: boolean;
}

interface PendingEmbedding {
  /** The host has loaded the model and begun this request. */
  inferring?: boolean;
  timer?: ReturnType<typeof setTimeout>;
  resolve(result: HostResult): void;
  reject(error: Error): void;
}

export class EmbeddingService {
  private currentState: MeaningSearchState = 'standby';
  private readonly listeners = new Set<(state: MeaningSearchState) => void>();
  private readonly pending = new Map<number, PendingEmbedding>();
  private readonly activeRequests = { embedQuery: 0, embedDocuments: 0 };
  private nextId = 0;
  private host: HostProcess | null = null;
  private starting: Promise<HostProcess> | null = null;
  private cancelStart?: (error: Error) => void;
  private retiring: Promise<void> | undefined;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private runtimeDir: string | undefined;
  private hostEntry: string | undefined;
  private failure: { error: EmbeddingHostError; at: number } | undefined;
  private modelLoaded = false;
  private probeNoticeLogged = false;
  private lastDownloadAnnounced: string | undefined;
  private lastRestartAt = -Infinity;
  private disposed = false;

  constructor(private readonly options: {
    model: EmbeddingModelName;
    /** Weight precision for the host to load; must be a dtype pinned for the model. */
    dtype?: WorkerModelDtype;
    remote?: RemoteEmbedder;
    idleMs?: number;
    requestTimeoutMs?: number;
    niceness?: number;
    threads?: number;
    spawnHost?: (receive: ReceiveReply) => HostProcess;
    ensureRuntime?: typeof ensureVectorRuntime;
  }) {}

  state(): MeaningSearchState {
    this.expireFailure();
    return this.currentState;
  }

  unavailableReason(): string | undefined {
    this.expireFailure();
    return this.failure?.error.message;
  }

  /**
   * Start a new host at once after one stopped during inference, so the indexer
   * can find the document that stopped it. A failed install or model load keeps
   * its LOAD_RETRY_MS wait: trying again at once would fail the same way.
   */
  retryAfterInferenceFailure(error: EmbeddingHostError): boolean {
    if (this.disposed || !error.duringInference) return false;
    if (this.failure) {
      this.failure = undefined;
      this.setState('standby');
    }
    return true;
  }

  private expireFailure(): EmbeddingHostError | undefined {
    if (!this.options.remote && !this.disposed && this.failure && Date.now() - this.failure.at >= LOAD_RETRY_MS) {
      this.failure = undefined;
      this.setState('standby');
    }
    return this.failure?.error;
  }

  onStateChange(listener: (state: MeaningSearchState) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private setState(state: MeaningSearchState): void {
    if (state === this.currentState) return;
    this.currentState = state;
    for (const listener of this.listeners) listener(state);
  }

  private idleHost(): HostProcess | null {
    return this.currentState === 'ready' && !this.activeRequests.embedQuery && !this.activeRequests.embedDocuments
      ? this.host : null;
  }

  /** Borrow an idle host for a query followed by its candidates. Never wake it for replay. */
  getReplayEmbeddings(): ReplayEmbeddings | undefined {
    const host = this.idleHost();
    if (!host) return undefined;
    const check = () => {
      if (this.idleHost() !== host) throw new Error('Search model is no longer idle');
    };
    return {
      embedQuery: async text => {
        check();
        return this.embedQuery(text);
      },
      embedDocuments: async texts => {
        check();
        // Reranking is query work. Leave the indexer's single document slot
        // available if backfill begins while this request is in flight.
        return this.documentVectors(texts, 'embedQuery');
      },
    };
  }

  async embedQuery(text: string): Promise<Float32Array> {
    const reply = await this.request({ type: 'embedQuery', text });
    const [vector] = reply.vectors ?? [];
    if (!(vector instanceof Float32Array)) throw new Error('Invalid query embedding returned by the search model');
    return vector;
  }

  async embedDocumentBatch(texts: string[]): Promise<EmbeddingHostDocumentOutcome[]> {
    return this.documentBatch(texts, 'embedDocuments');
  }

  private async documentBatch(texts: string[], slot: EmbeddingHostInput['type']): Promise<EmbeddingHostDocumentOutcome[]> {
    if (texts.length === 0) return [];
    const reply = await this.request({ type: 'embedDocuments', texts }, slot);
    if (Array.isArray(reply.outcomes)) {
      if (reply.outcomes.length !== texts.length) {
        throw new Error('The search model returned an incomplete document batch');
      }
      return reply.outcomes;
    }
    const vectors = reply.vectors;
    if (!Array.isArray(vectors) || !vectors.every(Array.isArray)) {
      throw new Error('Invalid document embeddings returned by the search model');
    }
    return (vectors as Float32Array[][]).map(chunks => ({ vectors: chunks }));
  }

  async embedDocuments(texts: string[]): Promise<Float32Array[][]> {
    return this.documentVectors(texts, 'embedDocuments');
  }

  private async documentVectors(texts: string[], slot: EmbeddingHostInput['type']): Promise<Float32Array[][]> {
    const outcomes = await this.documentBatch(texts, slot);
    return outcomes.map(outcome => {
      if ('error' in outcome) throw new Error(outcome.error);
      return outcome.vectors;
    });
  }

  private async request(input: EmbeddingHostInput, slot = input.type): Promise<HostResult> {
    if (this.disposed) throw new Error('Embedding service was disposed');
    const failure = this.expireFailure();
    if (failure) throw failure;
    if (this.activeRequests[slot] >= REQUEST_LIMITS[slot]) throw new Error('Search model is busy');
    this.activeRequests[slot]++;
    clearTimeout(this.idleTimer);
    try {
      const remote = this.options.remote;
      if (remote) {
        try {
          const query = input.type === 'embedQuery';
          const groups = await remote.embed(query ? [input.text] : input.texts, query, this.options.requestTimeoutMs);
          if (this.disposed || this.failure) throw new Error('Remote embedding stopped');
          this.setState('ready');
          return { type: 'result', id: ++this.nextId, vectors: query ? groups[0] : groups };
        } catch {
          // A slow query falls back to keywords for this search only. It must
          // not cancel a paid indexing request that is already in flight.
          if (input.type === 'embedQuery') throw new EmbeddingHostError('Remote embedding failed');
          // Never propagate provider text, retry paid work or quarantine a document.
          remote.dispose();
          throw this.fail(new Error('Remote embedding failed; check provider and restart worker'));
        }
      }
      const host = await this.getHost();
      if (this.host !== host) throw this.failure?.error ?? new Error('Embedding service was disposed');
      const request: EmbeddingHostRequest = { ...input, id: ++this.nextId };
      return await new Promise((resolve, reject) => {
        const pending: PendingEmbedding = { resolve, reject };
        this.pending.set(request.id, pending);
        this.armProcessingDeadline(pending);
        try {
          host.send(request);
        } catch (error) {
          this.fail(error instanceof Error ? error : new Error(String(error)));
        }
      });
    } finally {
      this.activeRequests[slot]--;
    }
  }

  private async getHost(): Promise<HostProcess> {
    if (this.host) return this.host;
    this.starting ??= new Promise<HostProcess>((resolve, reject) => {
      this.cancelStart = reject;
      void this.startHost().then(resolve, error => reject(this.fail(error)));
    }).finally(() => {
      this.cancelStart = undefined;
      this.starting = null;
    });
    return this.starting;
  }

  private async startHost(): Promise<HostProcess> {
    await this.retiring;
    if (this.disposed) throw new Error('Embedding service was disposed');
    const supervisor = getSupervisor();
    const receive: ReceiveReply = (reply, host) => this.receiveReply(reply, host);
    let host: HostProcess;
    if (this.options.spawnHost) {
      this.setState('loading');
      supervisor.assertCanSpawn('embedding host');
      host = this.options.spawnHost(receive);
    } else {
      if (!this.runtimeDir) {
        this.setState('installing');
        const runtime = await (this.options.ensureRuntime ?? ensureVectorRuntime)();
        if (!runtime.ok) throw new Error(runtime.reason);
        this.runtimeDir = runtime.dir;
      }
      if (this.disposed) throw new Error('Embedding service was disposed');
      this.setState('loading');
      this.hostEntry ??= await this.resolveHostEntry(this.runtimeDir);
      if (this.disposed) throw new Error('Embedding service was disposed');
      supervisor.assertCanSpawn('embedding host');
      const spawnEnv = sanitizeEnv(isStandaloneVectorRuntime() ? { ...process.env, BUN_BE_BUN: '1' } : process.env);
      const threads = this.options.threads ?? defaultEmbeddingThreads();
      const command = buildEmbeddingHostCommand([
        process.execPath,
        this.hostEntry,
        this.options.model,
        this.runtimeDir,
        join(resolveDataDir(), 'models'),
        String(threads),
        this.options.dtype ?? '',
      ], {
        niceness: this.options.niceness ?? DEFAULT_EMBEDDING_PROCESS_NICE,
        env: spawnEnv,
      });
      host = Bun.spawn(command, {
        cwd: this.runtimeDir,
        env: spawnEnv,
        // Windows opens a console window for a child of the windowless worker otherwise.
        windowsHide: true,
        stdio: ['ignore', 'ignore', 'ignore'],
        ipc: receive,
      });
    }
    this.host = host;
    this.modelLoaded = false;
    this.lastDownloadAnnounced = undefined;
    const id = `embedding-host:${host.pid}`;
    const exited = (error: Error) => {
      supervisor.unregisterProcess(id, host.pid);
      if (this.host !== host) return;
      this.host = null;
      this.fail(error);
    };
    void host.exited.then(
      code => exited(new Error(`Embedding host exited with code ${code}`)),
      error => exited(error instanceof Error ? error : new Error(String(error))),
    );
    supervisor.registerProcess(id, { pid: host.pid, type: 'embedding-host', startedAt: new Date().toISOString() });
    return host;
  }

  private receiveReply(reply: EmbeddingHostReply, host: HostProcess): void {
    if (this.host !== host) return;
    if (reply.type === 'downloading') {
      for (const pending of this.pending.values()) this.armProcessingDeadline(pending);
      // One line per file, so a download that never finishes is visible in the log.
      if (reply.file !== this.lastDownloadAnnounced) {
        this.lastDownloadAnnounced = reply.file;
        logger.info('SEARCH', 'Downloading search model file', { file: reply.file });
      }
      return;
    }
    // The host answers 'notice' once per process, outside any request, when a
    // probe found something the user should know about.
    if (reply.type === 'notice') {
      if (!this.probeNoticeLogged) {
        this.probeNoticeLogged = true;
        logger.warn('SEARCH', reply.message);
      }
      return;
    }
    // The host answers 'processing' once its model has loaded.
    if (reply.type === 'processing') this.modelLoaded = true;
    const pending = this.pending.get(reply.id);
    if (!pending) return;
    if (reply.type === 'processing') {
      pending.inferring = true;
      this.armProcessingDeadline(pending);
      return;
    }
    if (reply.type === 'error') {
      if (reply.fatal === false) {
        clearTimeout(pending.timer);
        this.pending.delete(reply.id);
        if (this.pending.size === 0) this.scheduleIdle();
        this.setState('ready');
        pending.reject(new Error(reply.message));
        return;
      }
      this.fail(new Error(reply.message));
      return;
    }
    clearTimeout(pending.timer);
    this.pending.delete(reply.id);
    if (this.pending.size === 0) this.scheduleIdle();
    this.setState('ready');
    pending.resolve(reply);
  }

  private armProcessingDeadline(pending: PendingEmbedding): void {
    // Bound time without progress. A large transfer or document batch can
    // legitimately take much longer than any one download or inference step.
    clearTimeout(pending.timer);
    pending.timer = setTimeout(() => this.fail(new Error('Embedding host exceeded its processing deadline')),
      this.options.requestTimeoutMs ?? HOST_REQUEST_TIMEOUT_MS);
    pending.timer.unref();
  }

  private async resolveHostEntry(runtimeDir: string): Promise<string> {
    if (isStandaloneVectorRuntime()) {
      // Bun's CLI subprocess can't see the parent's embedded filesystem.
      const embedded = Bun.file(join(dirname(Bun.main), 'embedding-host.js'));
      const launcher = join(runtimeDir, 'embedding-host.js');
      await Bun.write(launcher, await embedded.arrayBuffer());
      return launcher;
    }
    const entry = ['embedding-host.cjs', 'embedding-host.ts']
      .map(name => fileURLToPath(new URL(name, import.meta.url)))
      .find(existsSync);
    if (!entry) throw new Error('Embedding host bundle is missing');
    return entry;
  }

  private scheduleIdle(): void {
    // A loaded host holds 360 to 700 MB, and loading it again costs a search about
    // 1.4 s. Five minutes spans the searches of one working session.
    this.idleTimer = setTimeout(() => {
      if (this.pending.size > 0) return;
      const retired = this.retireHost();
      this.setState('standby');
      void retired.catch(error => this.fail(error));
    }, this.options.idleMs ?? 300_000);
    this.idleTimer.unref();
  }

  private retireHost(signal?: 'SIGKILL'): Promise<void> {
    clearTimeout(this.idleTimer);
    const host = this.host;
    this.host = null;
    if (host) {
      this.retiring = (async () => {
        host.kill(signal);
        await host.exited;
      })();
    }
    return this.retiring ?? Promise.resolve();
  }

  private rejectPending(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }

  private fail(cause: unknown): EmbeddingHostError {
    const error = new EmbeddingHostError(cause instanceof Error ? cause.message : String(cause), {
      cause, duringInference: [...this.pending.values()].some(pending => pending.inferring),
    });
    if (this.failure || this.disposed) return this.failure?.error ?? error;
    // One stop of a host that had loaded its model says little about the next,
    // so the next request starts another. A second within LOAD_RETRY_MS waits.
    const now = Date.now();
    const restart = this.modelLoaded && now - this.lastRestartAt >= LOAD_RETRY_MS;
    if (restart) this.lastRestartAt = now;
    else this.failure = { error, at: now };
    this.rejectPending(error);
    void this.retireHost('SIGKILL').catch(() => {
      // The supervisor still tracks a child if termination failed.
    });
    this.setState(restart ? 'standby' : 'unavailable');
    return error;
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.options.remote?.dispose();
    const error = new Error('Embedding service was disposed');
    this.cancelStart?.(error);
    this.rejectPending(error);
    if (this.currentState === 'ready') this.setState('standby');
    await this.retireHost();
  }
}
