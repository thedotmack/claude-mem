import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { resolveDataDir } from '../../shared/paths.js';
import type { EmbeddingThreadData, EmbeddingThreadInput, EmbeddingThreadReply, EmbeddingThreadRequest } from './embedding-thread.js';
import type { MeaningSearchState } from '../../ui/meaning-search-state.js';
import type { EmbeddingModelName } from './models.js';
import { ensureVectorRuntime } from './runtime.js';

interface EmbeddingThread {
  on(event: 'message', listener: (reply: EmbeddingThreadReply) => void): void;
  on(event: 'error', listener: (error: Error) => void): void;
  on(event: 'exit', listener: (code: number) => void): void;
  postMessage(request: EmbeddingThreadRequest): void;
  terminate(): Promise<number>;
}

type Vectors = Extract<EmbeddingThreadReply, { type: 'result' }>['vectors'];

interface PendingEmbedding {
  resolve(vectors: Vectors): void;
  reject(error: Error): void;
}

export class EmbeddingService {
  private currentState: MeaningSearchState = 'loading';
  private readonly listeners = new Set<(state: MeaningSearchState) => void>();
  private readonly pending = new Map<number, PendingEmbedding>();
  private nextId = 0;
  private thread: EmbeddingThread | null = null;
  private starting: Promise<EmbeddingThread> | null = null;
  private retiring: Promise<void> | undefined;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private runtimeDir: string | undefined;
  private failure: Error | undefined;
  private disposed = false;

  constructor(private readonly options: {
    model: EmbeddingModelName;
    idleMs?: number;
    spawnThread?: () => EmbeddingThread;
  }) {}

  state(): MeaningSearchState {
    return this.currentState;
  }

  unavailableReason(): string | undefined {
    return this.failure?.message;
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

  private async request(input: EmbeddingThreadInput): Promise<Vectors> {
    clearTimeout(this.idleTimer);
    const thread = await this.getThread();
    if (this.thread !== thread) throw this.failure ?? new Error('Embedding service was disposed');
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        thread.postMessage({ ...input, id });
      } catch (error) {
        this.fail(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private async getThread(): Promise<EmbeddingThread> {
    if (this.disposed) throw new Error('Embedding service was disposed');
    if (this.failure) throw this.failure;
    if (this.thread) return this.thread;
    this.starting ??= this.startThread().catch(error => {
      if (!this.disposed) this.fail(error instanceof Error ? error : new Error(String(error)));
      throw error;
    }).finally(() => { this.starting = null; });
    return this.starting;
  }

  private async startThread(): Promise<EmbeddingThread> {
    await this.retiring;
    if (!this.options.spawnThread && !this.runtimeDir) {
      this.setState('installing');
      const runtime = await ensureVectorRuntime();
      if (!runtime.ok) throw new Error(runtime.reason);
      this.runtimeDir = runtime.dir;
    }
    if (this.disposed) throw new Error('Embedding service was disposed');
    this.setState('loading');
    const thread: EmbeddingThread = this.options.spawnThread?.() ?? this.spawnThread(this.runtimeDir!);
    this.thread = thread;
    thread.on('message', reply => {
      if (this.thread !== thread) return;
      const pending = this.pending.get(reply.id);
      if (!pending) return;
      if (reply.type === 'error') {
        this.fail(new Error(reply.message));
        return;
      }
      this.pending.delete(reply.id);
      this.setState('ready');
      pending.resolve(reply.vectors);
      if (this.pending.size === 0) this.scheduleIdle();
    });
    thread.on('error', error => {
      if (this.thread === thread) this.fail(error);
    });
    thread.on('exit', code => {
      if (this.thread === thread) this.fail(new Error(`Embedding thread exited with code ${code}`));
    });
    return thread;
  }

  private spawnThread(runtimeDir: string): Worker {
    const candidates = ['embedding-thread.ts', 'embedding-thread.cjs'].map(name => new URL(name, import.meta.url));
    const entry = candidates.find(candidate => existsSync(candidate)) ?? new URL('./embedding-thread.js', import.meta.url);
    const workerData: EmbeddingThreadData = {
      model: this.options.model, runtimeDir, modelsDir: join(resolveDataDir(), 'models'),
    };
    return new Worker(entry, { workerData });
  }

  private scheduleIdle(): void {
    this.idleTimer = setTimeout(() => {
      if (this.pending.size > 0) return;
      this.setState('loading');
      void this.retireThread().catch(error => this.fail(error));
    }, this.options.idleMs ?? 600_000);
    this.idleTimer.unref();
  }

  private retireThread(): Promise<void> {
    clearTimeout(this.idleTimer);
    const thread = this.thread;
    this.thread = null;
    if (thread) this.retiring = thread.terminate().then(() => {});
    return this.retiring ?? Promise.resolve();
  }

  private rejectPending(error: Error): void {
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
  }

  private fail(error: Error): void {
    this.failure = error;
    this.rejectPending(error);
    this.setState('unavailable');
    void this.retireThread().catch(() => {
      // The original failure is already visible. dispose() still observes
      // the termination failure through the same promise.
    });
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.rejectPending(new Error('Embedding service was disposed'));
    if (this.currentState === 'ready') this.setState('loading');
    await this.retireThread();
  }
}
