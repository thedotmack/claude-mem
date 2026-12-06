import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveDataDir } from '../../shared/paths.js';
import { sanitizeEnv } from '../../supervisor/env-sanitizer.js';
import { getSupervisor } from '../../supervisor/index.js';
import type { MeaningSearchState } from '../../ui/meaning-search-state.js';
import type { EmbeddingHostInput, EmbeddingHostReply, EmbeddingHostRequest } from './embedding-host.js';
import type { EmbeddingModelName } from './models.js';
import { ensureVectorRuntime, isStandaloneVectorRuntime } from './runtime.js';

type HostProcess = Pick<Bun.Subprocess, 'pid' | 'send' | 'kill' | 'exited'>;
type ReceiveReply = (reply: EmbeddingHostReply, host: HostProcess) => void;
type Vectors = Extract<EmbeddingHostReply, { type: 'result' }>['vectors'];

interface PendingEmbedding {
  resolve(vectors: Vectors): void;
  reject(error: Error): void;
}

export class EmbeddingService {
  private currentState: MeaningSearchState = 'loading';
  private readonly listeners = new Set<(state: MeaningSearchState) => void>();
  private readonly pending = new Map<number, PendingEmbedding>();
  private nextId = 0;
  private host: HostProcess | null = null;
  private starting: Promise<HostProcess> | null = null;
  private retiring: Promise<void> | undefined;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private runtimeDir: string | undefined;
  private hostEntry: string | undefined;
  private failure: Error | undefined;
  private disposed = false;

  constructor(private readonly options: {
    model: EmbeddingModelName;
    idleMs?: number;
    spawnHost?: (receive: ReceiveReply) => HostProcess;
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

  private async request(input: EmbeddingHostInput): Promise<Vectors> {
    clearTimeout(this.idleTimer);
    const host = await this.getHost();
    if (this.host !== host) throw this.failure ?? new Error('Embedding service was disposed');
    const request: EmbeddingHostRequest = { ...input, id: ++this.nextId };
    return new Promise((resolve, reject) => {
      this.pending.set(request.id, { resolve, reject });
      try {
        host.send(request);
      } catch (error) {
        this.fail(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private async getHost(): Promise<HostProcess> {
    if (this.disposed) throw new Error('Embedding service was disposed');
    if (this.failure) throw this.failure;
    if (this.host) return this.host;
    this.starting ??= this.startHost().catch(error => {
      this.fail(error instanceof Error ? error : new Error(String(error)));
      throw error;
    }).finally(() => { this.starting = null; });
    return this.starting;
  }

  private async startHost(): Promise<HostProcess> {
    await this.retiring;
    if (this.disposed) throw new Error('Embedding service was disposed');
    const supervisor = getSupervisor();
    const receive: ReceiveReply = (reply, host) => this.receiveReply(reply, host);
    let host: HostProcess;
    if (this.options.spawnHost) {
      supervisor.assertCanSpawn('embedding host');
      host = this.options.spawnHost(receive);
    } else {
      if (!this.runtimeDir) {
        this.setState('installing');
        const runtime = await ensureVectorRuntime();
        if (!runtime.ok) throw new Error(runtime.reason);
        this.runtimeDir = runtime.dir;
      }
      this.hostEntry ??= await this.resolveHostEntry(this.runtimeDir);
      if (this.disposed) throw new Error('Embedding service was disposed');
      this.setState('loading');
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
    const pending = this.pending.get(reply.id);
    if (!pending) return;
    if (reply.type === 'error') {
      this.fail(new Error(reply.message));
      return;
    }
    this.pending.delete(reply.id);
    if (this.pending.size === 0) this.scheduleIdle();
    this.setState('ready');
    pending.resolve(reply.vectors);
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
      this.setState('loading');
      void retired.catch(error => this.fail(error));
    }, this.options.idleMs ?? 300_000);
    this.idleTimer.unref();
  }

  private retireHost(): Promise<void> {
    clearTimeout(this.idleTimer);
    const host = this.host;
    this.host = null;
    if (host) {
      this.retiring = (async () => {
        host.kill();
        await host.exited;
      })();
    }
    return this.retiring ?? Promise.resolve();
  }

  private rejectPending(error: Error): void {
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
  }

  private fail(error: Error): void {
    if (this.failure || this.disposed) return;
    this.failure = error;
    this.rejectPending(error);
    void this.retireHost().catch(() => {
      // The supervisor still tracks a child if termination failed.
    });
    this.setState('unavailable');
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.rejectPending(new Error('Embedding service was disposed'));
    if (this.currentState === 'ready') this.setState('loading');
    await this.retireHost();
  }
}
