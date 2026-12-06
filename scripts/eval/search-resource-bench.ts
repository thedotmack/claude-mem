import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { MeaningSearchStatus } from '../../src/ui/meaning-search-state.js';
import { requireWarmSemanticSample } from './lib/resource-sample.js';

const baseDir = process.env.CLAUDE_MEM_DATA_DIR;
if (!baseDir) throw new Error('Set CLAUDE_MEM_DATA_DIR=$(mktemp -d) before running the benchmark');
const port = Number(process.env.CLAUDE_MEM_WORKER_PORT ?? 38998);
if (!Number.isInteger(port) || port < 1 || port > 65535 || port === 37701) {
  throw new Error('Choose a benchmark port other than the default worker port 37701');
}
const sizes = process.argv.length > 2 ? process.argv.slice(2).map(Number) : [10_000, 100_000];
if (!sizes.every(size => Number.isSafeInteger(size) && size > 0)) throw new Error('Pass positive document counts');

const bundle = resolve(import.meta.dir, '../../plugin/scripts/worker-service.cjs');
if (!existsSync(bundle)) throw new Error('Build the plugin bundles first');
const dataDir = mkdtempSync(join(baseDir, 'search-resource-'));
process.env.CLAUDE_MEM_DATA_DIR = dataDir;
const dbPath = join(dataDir, 'claude-mem.db');
const origin = `http://127.0.0.1:${port}`;
const project = 'search-resource-bench';
const topics = [
  'connection pool', 'token expiry', 'backup restore', 'request routing',
  'disk quota', 'slow queries', 'cache keys', 'session expiry',
  'upload timeout', 'replication lag', 'index rebuild', 'log rotation',
];

function deleteDatabase(): void {
  for (const suffix of ['', '-wal', '-shm']) rmSync(dbPath + suffix, { force: true });
}

async function seed(documents: number): Promise<void> {
  const { SessionStore } = await import('../../src/services/sqlite/SessionStore.js');
  const { SessionSearch } = await import('../../src/services/sqlite/SessionSearch.js');
  const store = new SessionStore(dbPath, { syncOpsEnabled: false });
  try {
    new SessionSearch(store.db);
    const session = 'resource-bench-session';
    const sid = store.createSDKSession(session, project, 'Resource benchmark');
    store.ensureMemorySessionIdRegistered(sid, session);
    const now = Date.now();
    const insert = store.db.query(`
      INSERT INTO observations (memory_session_id, project, type, title, narrative, created_at, created_at_epoch)
      VALUES (?, ?, 'discovery', ?, ?, ?, ?)
    `);
    store.db.transaction(() => {
      for (let i = 0; i < documents; i++) {
        const topic = topics[i % topics.length];
        const created = now - documents + i;
        insert.run(session, project, `Runbook ${i + 1}`, `Fixed ${topic} on shard ${i + 1}.`, new Date(created).toISOString(), created);
      }
    })();
    store.db.run('PRAGMA wal_checkpoint(TRUNCATE)');
  } finally {
    store.close();
  }
}

async function json<T>(route: string): Promise<T> {
  const response = await fetch(origin + route, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`${route} returned HTTP ${response.status}`);
  return response.json() as Promise<T>;
}

function hostPid(): number | undefined {
  let contents: string;
  try {
    contents = readFileSync(join(dataDir, 'supervisor.json'), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  const registry = JSON.parse(contents) as {
    processes: Record<string, { pid: number; type: string }>;
  };
  return Object.values(registry.processes).find(entry => entry.type === 'embedding-host')?.pid;
}

async function withCleanup<T>(run: () => Promise<T>, clean: () => Promise<void>): Promise<T> {
  let failed = false;
  try {
    return await run();
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    try {
      await clean();
    } catch (error) {
      if (!failed) throw error;
      console.error('Additional benchmark cleanup error:', error);
    }
  }
}

function rssMiB(pid: number): number {
  const sample = Bun.spawnSync(['ps', '-o', 'rss=', '-p', String(pid)]);
  const kib = Number(sample.stdout.toString().trim());
  if (sample.exitCode || !Number.isFinite(kib) || kib <= 0) throw new Error(`Cannot read RSS for PID ${pid}`);
  return kib / 1024;
}

async function withWorker<T>(run: (pid: number) => Promise<T>): Promise<T> {
  const inherit = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CLAUDE_MEM_')));
  // Use the shipped WorkerService lifecycle with an isolated config. The CLI
  // entry point also migrates IDE hooks in the user's home directory.
  const command = `new (require(${JSON.stringify(bundle)}).WorkerService)().start().catch(error => {
    console.error(error instanceof Error ? error.message : 'Worker boot failed');
    process.exit(1);
  });`;
  const worker = Bun.spawn([process.execPath, '-e', command], {
    cwd: dataDir,
    env: {
      ...inherit,
      CLAUDE_CONFIG_DIR: join(dataDir, 'claude'),
      CLAUDE_MEM_DATA_DIR: dataDir,
      CLAUDE_MEM_WORKER_HOST: '127.0.0.1',
      CLAUDE_MEM_WORKER_PORT: String(port),
      CLAUDE_MEM_RUNTIME: 'worker',
      CLAUDE_MEM_SEARCH_BY_MEANING: 'true',
      CLAUDE_MEM_TELEMETRY: '0',
      CLAUDE_MEM_AUTO_UPDATE: 'false',
      CLAUDE_MEM_LOG_LEVEL: 'WARN',
    },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  return withCleanup(async () => {
    const deadline = performance.now() + 30_000;
    while (performance.now() < deadline && worker.exitCode === null) {
      const health = await json<{ pid: number; initialized: boolean }>('/api/health').catch(() => undefined);
      if (health && health.pid !== worker.pid) throw new Error(`Another worker is using port ${port}`);
      if (health?.initialized) return await run(worker.pid);
      await Bun.sleep(50);
    }
    throw new Error(`Benchmark worker did not become ready on port ${port}`);
  }, async () => {
    worker.kill();
    const code = await worker.exited;
    if (code !== 0) throw new Error(`Benchmark worker exited with code ${code}`);
    if (hostPid()) throw new Error('Embedding host still registered after worker shutdown');
  });
}

async function waitForIndex(documents: number, sample?: () => void): Promise<void> {
  const deadline = performance.now() + 60 * 60_000;
  let nextLog = performance.now() + 15_000;
  while (performance.now() < deadline) {
    const status = await json<MeaningSearchStatus>('/api/search/status');
    if (status.state === 'unavailable') throw new Error(status.reason ?? 'Search unavailable');
    if (status.state === 'ready' && status.indexed === documents && status.total === documents) {
      sample?.();
      return;
    }
    if (performance.now() >= nextLog) {
      sample?.();
      console.error(`Indexed ${status.indexed}/${documents}`);
      nextLog = performance.now() + 15_000;
    }
    await Bun.sleep(500);
  }
  throw new Error(`Timed out waiting for the index of ${documents} documents`);
}

async function search(query: string, { warm = false } = {}): Promise<{ ms: number; status: MeaningSearchStatus['state']; keywordFallback?: boolean }> {
  const params = new URLSearchParams({ query, project, type: 'observations', format: 'json', limit: '10' });
  const started = performance.now();
  const reply = await json<{ meaningSearch: MeaningSearchStatus; keywordFallback?: boolean }>(`/api/search?${params}`);
  if (warm) requireWarmSemanticSample(reply);
  return { ms: performance.now() - started, status: reply.meaningSearch.state, keywordFallback: reply.keywordFallback };
}

async function benchmark(documents: number): Promise<void> {
  deleteDatabase();
  await seed(documents);
  const originalBytes = statSync(dbPath).size;
  let activeRss = 0;
  const sampleHost = () => {
    const pid = hostPid();
    if (pid !== undefined) activeRss = Math.max(activeRss, rssMiB(pid));
  };
  const started = performance.now();
  const backfillSeconds = await withWorker(async () => {
    await waitForIndex(documents, sampleHost);
    return (performance.now() - started) / 1000;
  });
  const growthMiB = (statSync(dbPath).size - originalBytes) / 2 ** 20;

  await withWorker(async workerPid => {
    if (hostPid()) throw new Error('The model loaded before the first search of an indexed database');
    const idleRss = rssMiB(workerPid);
    const cold = await search(topics[0]);
    await waitForIndex(documents, sampleHost);
    const activePid = hostPid();
    if (activePid === undefined) throw new Error('No active embedding host');
    for (const topic of topics) await search(topic);
    const latencies: number[] = [];
    for (let i = 0; i < 100; i++) {
      const result = await search(topics[i % topics.length], { warm: true });
      latencies.push(result.ms);
      if (i % 10 === 9) sampleHost();
    }
    latencies.sort((a, b) => a - b);
    console.log(`| ${documents} | ${idleRss.toFixed(1)} | ${activeRss.toFixed(1)} | ${latencies[49].toFixed(1)} | ${latencies[94].toFixed(1)} | ${cold.ms.toFixed(1)} (${cold.status}${cold.keywordFallback ? ', keyword matching' : ''}) | ${(documents / backfillSeconds).toFixed(1)} | ${growthMiB.toFixed(2)} |`);
  });
}

await withCleanup(async () => {
  // Warm only the disk cache before timing. Each measurement uses a new worker
  // and a new host with an already installed runtime and downloaded weights.
  await withWorker(async () => {
    await search('Prepare the local search model');
    await waitForIndex(0);
  });
  console.log('| Documents | Idle worker RSS (MiB) | Active host RSS (MiB) | Warm p50 (ms) | Warm p95 (ms) | Cold first search (ms) | Backfill (docs/s) | DB growth (MiB) |');
  console.log('| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const size of sizes) await benchmark(size);
}, async () => {
  rmSync(dataDir, { recursive: true, force: true });
});
