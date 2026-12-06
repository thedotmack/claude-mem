import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveDataDir } from '../../shared/paths.js';
import { sanitizeEnv } from '../../supervisor/env-sanitizer.js';
import { getSupervisor } from '../../supervisor/index.js';
import type { MeaningSearchState } from '../../ui/meaning-search-state.js';
import type { EmbeddingHostInput, EmbeddingHostReply, EmbeddingHostRequest } from './embedding-host.js';
import { LOAD_RETRY_MS, type EmbeddingModelName } from './models.js';
import { ensureVectorRuntime, isStandaloneVectorRuntime } from './runtime.js';

type HostProcess = Pick<Bun.Subprocess, 'pid' | 'send' | 'kill' | 'exited'>;
type ReceiveReply = (reply: EmbeddingHostReply, host: HostProcess) => void;
type Vectors = Extract<EmbeddingHostReply, { type: 'result' }>['vectors'];

const HOST_REQUEST_TIMEOUT_MS = 180_000;
// Leave room for the indexer's batch even while query callers are saturated.
const REQUEST_LIMITS = { embedQuery: 8, embedDocuments: 1 } satisfies Record<EmbeddingHostInput['type'], number>;

export class EmbeddingHostError extends Error {
  override name = 'EmbeddingHostError';
}

interface PendingEmbedding {
  timer?: ReturnType<typeof setTimeout>;
  resolve(vectors: Vectors): void;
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
  private disposed = false;

  constructor(private readonly options: {
    model: EmbeddingModelName;
    idleMs?: number;
    requestTimeoutMs?: number;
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

  private expireFailure(): EmbeddingHostError | undefined {
    if (!this.disposed && this.failure && Date.now() - this.failure.at >= LOAD_RETRY_MS) {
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

  async embedQuery(text: string): Promise<Float32Array> {
    const [vector] = await this.request({ type: 'embedQuery', text });
    if (!(vector instanceof Float32Array)) throw new Error('Invalid query embedding returned by the search model');
    return vector;
  }

  async embedDocuments(texts: string[]): Promise<Float32Array[][]> {
    if (texts.length === 0) return [];
    const result = await this.request({ type: 'embedDocuments', texts });
    if (!result.every(Array.isArray)) throw new Error('Invalid document embeddings returned by the search model');
    return result;
  }

  private async request(input: EmbeddingHostInput): Promise<Vectors> {
    if (this.disposed) throw new Error('Embedding service was disposed');
    const failure = this.expireFailure();
    if (failure) throw failure;
    if (this.activeRequests[input.type] >= REQUEST_LIMITS[input.type]) throw new Error('Search model is busy');
    this.activeRequests[input.type]++;
    clearTimeout(this.idleTimer);
    try {
      const host = await this.getHost();
      if (this.host !== host) throw this.failure?.error ?? new Error('Embedding service was disposed');
      const request: EmbeddingHostRequest = { ...input, id: ++this.nextId };
      return await new Promise((resolve, reject) => {
        const pending = { resolve, reject };
        this.pending.set(request.id, pending);
        this.armProcessingDeadline(pending);
        try {
          host.send(request);
        } catch (error) {
          this.fail(error instanceof Error ? error : new Error(String(error)));
        }
      });
    } finally {
      this.activeRequests[input.type]--;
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
      host = Bun.spawn([
        process.execPath, this.hostEntry, this.options.model, this.runtimeDir, join(resolveDataDir(), 'models'),
      ], {
        cwd: this.runtimeDir,
        env: sanitizeEnv(isStandaloneVectorRuntime() ? { ...process.env, BUN_BE_BUN: '1' } : process.env),
        stdio: ['ignore', 'ignore', 'ignore'],
        ipc: receive,
      });
    }
    this.host = host;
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
      return;
    }
    const pending = this.pending.get(reply.id);
    if (!pending) return;
    if (reply.type === 'processing') {
      this.armProcessingDeadline(pending);
      return;
    }
    if (reply.type === 'error') {
      this.fail(new Error(reply.message));
      return;
    }
    clearTimeout(pending.timer);
    this.pending.delete(reply.id);
    if (this.pending.size === 0) this.scheduleIdle();
    this.setState('ready');
    pending.resolve(reply.vectors);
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
    const error = new EmbeddingHostError(cause instanceof Error ? cause.message : String(cause), { cause });
    if (this.failure || this.disposed) return this.failure?.error ?? error;
    this.failure = { error, at: Date.now() };
    this.rejectPending(error);
    void this.retireHost('SIGKILL').catch(() => {
      // The supervisor still tracks a child if termination failed.
    });
    this.setState('unavailable');
    return error;
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    const error = new Error('Embedding service was disposed');
    this.cancelStart?.(error);
    this.rejectPending(error);
    if (this.currentState === 'ready') this.setState('standby');
    await this.retireHost();
  }
}
