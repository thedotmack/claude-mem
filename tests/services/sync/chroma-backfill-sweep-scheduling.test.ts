import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { ChromaSync } from '../../../src/services/sync/ChromaSync.js';
import { ChromaSyncState } from '../../../src/services/sync/ChromaSyncState.js';
import { ChromaMcpManager } from '../../../src/services/sync/ChromaMcpManager.js';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';
import { logger } from '../../../src/utils/logger.js';

const RATIO_KEY = 'CLAUDE_MEM_CHROMA_BACKFILL_PAUSE_RATIO';
const BIG_PROJECTS = ['big1', 'big2', 'big3'];
const ALL_PROJECTS = ['big1', 'big2', 'big3', 'small'];

const statics = ChromaSync as unknown as {
  collectionGeneration: number;
  sweepAllProjects(store: unknown, generation: number): Promise<boolean>;
};

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

let store: SessionStore;
let dataDir: string;
let priorDataDir: string | undefined;
let accepting = true;
let clock = 0;
let pauses: number[] = [];
let gatedProjects = new Set<string>();
let gatedEntries = 0;
let releaseGate = deferred<void>();
let currentSweep: Promise<boolean> | null = null;
let documentBearingWrites = 0;
const storedDocs = new Map<string, { document: string; metadatas: Record<string, unknown> }>();
const callsByProject = new Map<string, number>();
let managerSpy: ReturnType<typeof spyOn>;
let settingsSpy: ReturnType<typeof spyOn>;
let prepareSpy: ReturnType<typeof spyOn> | undefined;
let infoSpy: ReturnType<typeof spyOn>;
let warnSpy: ReturnType<typeof spyOn>;

function seedAll(): void {
  const insertSession = store.db.prepare(`INSERT INTO sdk_sessions
    (id, content_session_id, memory_session_id, project, platform_source, started_at, started_at_epoch)
    VALUES (?, ?, ?, ?, 'claude', '2026-11-01T00:00:00.000Z', 1)`);
  const insertObs = store.db.prepare(`INSERT INTO observations
    (id, memory_session_id, project, type, title, narrative, facts, concepts, files_read, files_modified,
     prompt_number, created_at, created_at_epoch)
    VALUES (?, ?, ?, 'discovery', ?, ?, '[]', '[]', '[]', '[]', ?, '2026-11-01T00:00:00.000Z', ?)`);
  const seedOf = (project: string, ids: number[]) => {
    for (const id of ids) {
      insertSession.run(id, `sess-${id}`, `mem-${id}`, project);
      insertObs.run(id, `mem-${id}`, project, `Observation ${id}`, `Narrative ${id}`, 1, 1_700_000_000 + id);
    }
    ChromaSyncState.replace(project, { observations: 0, summaries: 0, prompts: 0, titleOnlyRequeued: true, pending: {} });
  };
  BIG_PROJECTS.forEach((project, index) => {
    const start = index * 50 + 1;
    seedOf(project, Array.from({ length: 50 }, (_, i) => start + i));
  });
  seedOf('small', [151]);
  insertSession.finalize();
  insertObs.finalize();
}

async function waitUntil(condition: () => boolean): Promise<void> {
  for (let tick = 0; tick < 500; tick++) {
    if (condition()) return;
    await new Promise((r) => setTimeout(r, 0));
  }
  throw new Error('waitUntil timed out after 500 ticks');
}

function watermarkOf(project: string) {
  return ChromaSyncState.get(project);
}

function logCalls(spy: ReturnType<typeof spyOn>, messagePart: string) {
  return spy.mock.calls.filter((call: unknown[]) => String(call[1] ?? '').includes(messagePart));
}

function orderLogProjects(): Array<{ project: string; remaining: number }> {
  const calls = logCalls(infoSpy, 'Backfill order');
  expect(calls.length).toBeGreaterThan(0);
  return (calls[calls.length - 1][2] as { projects: Array<{ project: string; remaining: number }> }).projects;
}

beforeEach(() => {
  priorDataDir = process.env.CLAUDE_MEM_DATA_DIR;
  dataDir = mkdtempSync(join(tmpdir(), 'chroma-backfill-sweep-scheduling-'));
  process.env.CLAUDE_MEM_DATA_DIR = dataDir;
  ChromaSyncState.resetCacheForTests();
  store = new SessionStore(':memory:');
  accepting = true;
  clock = 0;
  pauses = [];
  gatedProjects = new Set();
  gatedEntries = 0;
  releaseGate = deferred<void>();
  currentSweep = null;
  documentBearingWrites = 0;
  storedDocs.clear();
  callsByProject.clear();
  prepareSpy = undefined;

  managerSpy = spyOn(ChromaMcpManager, 'getInstance').mockReturnValue({
    acceptsMutations: () => accepting,
    callTool: async (tool: string, args: any) => {
      if (tool === 'chroma_get_documents') {
        const ids = (args?.ids ?? []) as string[];
        const found = ids.filter((id) => storedDocs.has(id));
        return {
          ids: found,
          documents: found.map((id) => storedDocs.get(id)!.document),
          metadatas: found.map((id) => storedDocs.get(id)!.metadatas),
        };
      }
      if (tool === 'chroma_add_documents' || tool === 'chroma_update_documents') {
        const metadatas = (args?.metadatas ?? []) as Array<Record<string, unknown>>;
        const project = metadatas[0]?.project as string | undefined;
        if (project && gatedProjects.has(project)) {
          gatedEntries += 1;
          await releaseGate.promise;
        }
        if (Array.isArray(args?.documents) && args.documents.length > 0) {
          documentBearingWrites += 1;
        }
        if (project) {
          callsByProject.set(project, (callsByProject.get(project) ?? 0) + 1);
        }
        const ids = (args?.ids ?? []) as string[];
        ids.forEach((id, i) => {
          const previous = storedDocs.get(id);
          storedDocs.set(id, {
            document: args?.documents?.[i] ?? previous?.document ?? '',
            metadatas: metadatas[i] ?? previous?.metadatas ?? {},
          });
        });
        return {};
      }
      return {};
    },
  } as unknown as ChromaMcpManager);

  const defaults = SettingsDefaultsManager.getAllDefaults();
  settingsSpy = spyOn(SettingsDefaultsManager, 'loadFromFile').mockImplementation(() => ({
    ...defaults,
    [RATIO_KEY]: '0',
  }));
  ChromaSync.setBackfillPacingForTesting({
    now: () => clock,
    sleep: async (ms: number) => { pauses.push(ms); clock += ms; },
  });
  infoSpy = spyOn(logger, 'info').mockImplementation(() => {});
  warnSpy = spyOn(logger, 'warn').mockImplementation(() => {});

  seedAll();
});

afterEach(async () => {
  accepting = true;
  releaseGate.resolve();
  if (currentSweep) {
    try { await currentSweep; } catch { /* dangling sweep from a failed check */ }
    currentSweep = null;
  }
  ChromaSync.setBackfillPacingForTesting(null);
  settingsSpy?.mockRestore();
  managerSpy?.mockRestore();
  prepareSpy?.mockRestore();
  infoSpy?.mockRestore();
  warnSpy?.mockRestore();
  ChromaSyncState.resetCacheForTests();
  store.close();
  if (priorDataDir === undefined) delete process.env.CLAUDE_MEM_DATA_DIR;
  else process.env.CLAUDE_MEM_DATA_DIR = priorDataDir;
  rmSync(dataDir, { recursive: true, force: true });
});

describe('chroma backfill sweep scheduling', () => {
  it('small project is backfilled while the three big projects are still gated', async () => {
    gatedProjects = new Set(BIG_PROJECTS);
    const generation = statics.collectionGeneration;
    const sweep = statics.sweepAllProjects(store, generation);
    currentSweep = sweep;
    await waitUntil(() => watermarkOf('small').observations > 0);
    expect(watermarkOf('big1').observations).toBe(0);
    expect(pauses).toEqual([]);
    releaseGate.resolve();
    await expect(sweep).resolves.toBe(true);
    expect(watermarkOf('big1').observations).toBeGreaterThan(0);
  });

  it('logs the backlog order with exact remaining counts', async () => {
    const sweep = statics.sweepAllProjects(store, statics.collectionGeneration);
    currentSweep = sweep;
    await expect(sweep).resolves.toBe(true);
    const projects = orderLogProjects();
    expect(projects.map(p => p.project)).toEqual(['small', 'big1', 'big2', 'big3']);
    expect(projects.map(p => p.remaining)).toEqual([1, 50, 50, 50]);
    expect(pauses).toEqual([]);
  });

  it('names unstarted projects when shutdown flips mid-sweep', async () => {
    gatedProjects = new Set(ALL_PROJECTS);
    const sweep = statics.sweepAllProjects(store, statics.collectionGeneration);
    currentSweep = sweep;
    await waitUntil(() => gatedEntries >= 3);
    accepting = false;
    releaseGate.resolve();
    await expect(sweep).resolves.toBe(false);
    const stopLogs = logCalls(infoSpy, 'Backfill sweep stopped: worker shutdown began');
    expect(stopLogs.length).toBe(1);
    const remaining = (stopLogs[0][2] as { remainingProjects: string[] }).remainingProjects;
    expect(remaining).toEqual(['big3']);
    expect(callsByProject.get('big3') ?? 0).toBe(0);
  });

  it('orders a project last when its backlog estimate fails, and still backfills it', async () => {
    const realPrepare = store.db.prepare.bind(store.db);
    prepareSpy = spyOn(store.db, 'prepare').mockImplementation(((sql: string, ...rest: unknown[]) => {
      const stmt = (realPrepare as (...a: unknown[]) => any)(sql, ...rest);
      if (typeof sql === 'string' && sql.includes('COUNT(*) as count') && sql.includes('id >')) {
        return {
          get: (...a: unknown[]) => {
            if (a[0] === 'big2') throw new Error('injected estimation failure');
            return stmt.get(...a);
          },
          all: (...a: unknown[]) => stmt.all(...a),
          run: (...a: unknown[]) => stmt.run(...a),
          finalize: () => stmt.finalize(),
        };
      }
      return stmt;
    }) as typeof store.db.prepare);

    const sweep = statics.sweepAllProjects(store, statics.collectionGeneration);
    currentSweep = sweep;
    await expect(sweep).resolves.toBe(true);

    const estimateWarns = warnSpy.mock.calls.filter((call: unknown[]) =>
      String(call[1] ?? '').includes('estimate') && JSON.stringify(call).includes('big2'));
    expect(estimateWarns.length).toBeGreaterThan(0);
    const projects = orderLogProjects();
    expect(projects.map(p => p.project)).toEqual(['small', 'big1', 'big3', 'big2']);
    expect(projects[projects.length - 1].remaining).toBe(Number.MAX_SAFE_INTEGER);
    expect(watermarkOf('big2').observations).toBeGreaterThan(0);
  });

  it('second sweep rewrites nothing and orders finished projects first at zero remaining', async () => {
    const first = statics.sweepAllProjects(store, statics.collectionGeneration);
    currentSweep = first;
    await expect(first).resolves.toBe(true);

    documentBearingWrites = 0;
    callsByProject.clear();
    const second = statics.sweepAllProjects(store, statics.collectionGeneration);
    currentSweep = second;
    await expect(second).resolves.toBe(true);

    expect(documentBearingWrites).toBe(0);
    const projects = orderLogProjects();
    expect(projects.map(p => p.remaining)).toEqual([0, 0, 0, 0]);
    expect(projects.map(p => p.project)).toEqual(['big1', 'big2', 'big3', 'small']);
  });

  it('does not count pending ids whose rows no longer exist', async () => {
    ChromaSyncState.replace('small', {
      observations: 200, summaries: 0, prompts: 0, titleOnlyRequeued: true,
      pending: { observations: [151, 150] },
    });
    const sweep = statics.sweepAllProjects(store, statics.collectionGeneration);
    currentSweep = sweep;
    await expect(sweep).resolves.toBe(true);
    const projects = orderLogProjects();
    expect(projects.find(p => p.project === 'small')?.remaining).toBe(1);
  });
});
