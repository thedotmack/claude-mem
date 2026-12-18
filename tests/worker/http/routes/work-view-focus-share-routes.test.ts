import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import express from 'express';
import { mkdtempSync, mkdirSync, readFileSync, renameSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'node:http';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { removeTempDir } from '../../../helpers/temp-dir.js';
import { WorkViewRoutes } from '../../../../src/services/worker/http/routes/WorkViewRoutes.js';
import { LocalReviewStore, contentFingerprint } from '../../../../src/services/work-view/review-store.js';
import { focusAreaRowFields } from '../../../../src/services/work-view/my-focus.mjs';
import { HumanCopyWorker } from '../../../../src/services/work-view/human-copy-worker.mjs';
import { emitContextInvalidation } from '../../../../src/shared/context-invalidation.js';

// The share list and comments hold secret links: only the viewer's own page may read them.
let directory: string;
let routes: WorkViewRoutes;
let server: Server;
let origin: string;

const entry = { token: 'a'.repeat(32), url: `https://cmem.ai/focus/${'a'.repeat(32)}`, sharedAt: '2026-10-29T20:00:00.000Z', publishedAt: null, pageHash: null };
const fakeShares = {
  connected: () => true,
  list: () => ({ 'area-1': entry }),
  publish: async () => ({ entry, sent: true }),
  stop: async () => {},
  comments: async () => ({ comments: [], publishedAt: null }),
  comment: async () => { throw new Error('not used'); },
};

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'work-view-focus-share-'));
  const databasePath = join(directory, 'source.db');
  const source = new Database(databasePath);
  source.exec('CREATE TABLE work_state_entries (id INTEGER PRIMARY KEY, project TEXT, list_name TEXT, fields TEXT, created_at_epoch INTEGER)');
  source.close();
  routes = new WorkViewRoutes({
    databasePath, reviewPath: join(directory, 'review.db'), humanCopy: null, ledgerDir: null,
    setupStatePath: join(directory, 'setup-state.json'), focusShares: fakeShares, backgroundFocusShares: false,
  });
  const app = express();
  app.use(express.json());
  routes.setupRoutes(app);
  await new Promise<void>(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No test port');
  origin = `http://127.0.0.1:${address.port}`;
});

afterEach(async () => {
  routes.close();
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  await removeTempDir(directory);
});

describe('focus share routes', () => {
  for (const path of ['/api/work-view/focus/shares', '/api/work-view/focus/share/comments?focusAreaId=area-1']) {
    it(`refuses another local page reading ${path.split('?')[0]}`, async () => {
      for (const headers of [{ Origin: 'http://localhost:1' }, { Origin: 'http://127.0.0.1:3' }, { 'Sec-Fetch-Site': 'cross-site' }]) {
        expect((await fetch(`${origin}${path}`, { headers })).status).toBe(403);
      }
      expect((await fetch(`${origin}${path}`, { headers: { Origin: origin } })).status).toBe(200);
      expect((await fetch(`${origin}${path}`)).status).toBe(200);
    });
  }

  it('lists links for the viewer with the worker\'s last update error', async () => {
    const body = await (await fetch(`${origin}/api/work-view/focus/shares`)).json();
    expect(body).toEqual({ connected: true, shares: { 'area-1': { url: entry.url, sharedAt: entry.sharedAt, publishedAt: null, publishError: null } } });
  });
});

it('publishes newly generated copy without a viewer or another work-state change', async () => {
  const fixture = JSON.parse(readFileSync(join(import.meta.dir, '../../../../src/ui/my-work/test-fixtures/work-view-snapshot.trimmed.json'), 'utf8'));
  const first = { ...fixture.humanRequests[0], focusAreaId: 'area-1' };
  const view = { ...fixture, humanRequests: [first], focusAreas: [{
    focusAreaId: 'area-1', name: 'Launch', goal: null, status: 'kept', priorityRank: null, ownerRank: null,
    source: 'owner-goals', mergedInto: null, evidence: null, decidedBy: 'owner', savedAt: null,
  }] };
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const humanCopy = new HumanCopyWorker({ quietMs: 0, minIntervalMs: 0, provider: async (input: any) => {
    await gate;
    return { output: { title: 'A fresh public title', summary: 'A useful new summary.', next: '',
      workstreams: input.workstreams.map((stream: { id: string }) => ({ id: stream.id, title: 'Work', summary: 'Recorded work.' })) } };
  } });
  const pages: any[] = [];
  let resolveFirst!: () => void;
  let resolveSecond!: () => void;
  const firstPage = new Promise<void>(resolve => { resolveFirst = resolve; });
  const secondPage = new Promise<void>(resolve => { resolveSecond = resolve; });
  const background = new WorkViewRoutes({
    databasePath: join(directory, 'source.db'), reviewPath: join(directory, 'background-review.db'),
    humanCopy, ledgerDir: null, setupStatePath: join(directory, 'setup-state.json'),
    focusShares: { ...fakeShares, publish: async (_id: string, page: unknown) => {
      pages.push(page);
      if (pages.length === 1) resolveFirst();
      else resolveSecond();
      return { entry, sent: true };
    } },
  });
  // Supply an authoritative fixture at the snapshot boundary while keeping the actual route-owned
  // worker, subscription, publisher, privacy mapper and scheduled change delivery.
  (background as any).snapshot = async () => humanCopy.observe(view);
  let timeout: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(new Error('Missing push publication')), 2000); });
  try {
    await Promise.race([firstPage, deadline]);
    expect(pages[0].requests[0].title).not.toBe('A fresh public title');
    release();
    await Promise.race([secondPage, deadline]);
    expect(pages[1].requests[0].title).toBe('A fresh public title');
    expect(pages[1].requests[0].summary).toBe('A useful new summary.');
  } finally {
    clearTimeout(timeout!);
    release();
    background.close();
  }
}, 5000);

it('wakes a disconnected share when an external process atomically updates settings', async () => {
  const settingsPath = join(directory, 'external-settings.json');
  const fixture = JSON.parse(readFileSync(join(import.meta.dir, '../../../../src/ui/my-work/test-fixtures/work-view-snapshot.trimmed.json'), 'utf8'));
  const view = { ...fixture, focusAreas: [{
    focusAreaId: 'area-1', name: 'Launch', goal: null, status: 'kept', priorityRank: null, ownerRank: null,
    source: 'owner-goals', mergedInto: null, evidence: null, decidedBy: 'owner', savedAt: null,
  }] };
  let checked!: () => void;
  let published!: () => void;
  const firstCheck = new Promise<void>(resolve => { checked = resolve; });
  const publication = new Promise<void>(resolve => { published = resolve; });
  const background = new WorkViewRoutes({
    databasePath: join(directory, 'source.db'), reviewPath: join(directory, 'external-review.db'),
    settingsPath, humanCopy: null, ledgerDir: null, setupStatePath: join(directory, 'setup-state.json'),
    focusShares: { ...fakeShares, connected: () => { checked(); return existsSync(settingsPath); },
      publish: async () => { published(); return { entry, sent: true }; } },
  });
  (background as any).snapshot = async () => view;
  let timeout: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(new Error('Missing settings wake')), 2500); });
  try {
    await Promise.race([firstCheck, deadline]);
    writeFileSync(settingsPath + '.tmp', '{}');
    renameSync(settingsPath + '.tmp', settingsPath);
    await Promise.race([publication, deadline]);
  } finally { clearTimeout(timeout!); background.close(); }
}, 5000);

it('publishes a WAL commit when its only native wake precedes commit visibility', async () => {
  const databasePath = join(directory, 'early-wake.db');
  const writer = new Database(databasePath);
  writer.exec("PRAGMA journal_mode=WAL; CREATE TABLE title (value TEXT); INSERT INTO title VALUES ('Before')");
  const reader = new Database(databasePath, { readonly: true });
  const fixture = JSON.parse(readFileSync(join(import.meta.dir, '../../../../src/ui/my-work/test-fixtures/work-view-snapshot.trimmed.json'), 'utf8'));
  const pages: string[] = [];
  let initial!: () => void;
  let changed!: () => void;
  const first = new Promise<void>(resolve => { initial = resolve; });
  const second = new Promise<void>(resolve => { changed = resolve; });
  const background = new WorkViewRoutes({
    databasePath, reviewPath: join(directory, 'early-review.db'), humanCopy: null, ledgerDir: null,
    settingsPath: join(directory, 'settings.json'), setupStatePath: join(directory, 'setup-state.json'),
    focusShares: { ...fakeShares, publish: async (_id: string, page: any) => {
      pages.push(page.area.name);
      if (page.area.name === 'Before') initial();
      if (page.area.name === 'After') changed();
      return { entry, sent: true };
    } },
  });
  (background as any).snapshot = async () => ({ ...fixture, focusAreas: [{
    focusAreaId: 'area-1', name: (reader.query('SELECT value FROM title').get() as { value: string }).value,
    goal: null, status: 'kept', priorityRank: null, ownerRank: null,
    source: 'owner-goals', mergedInto: null, evidence: null, decidedBy: 'owner', savedAt: null,
  }] });
  const watches = (background as any).focusShareInputWatches;
  const raw = watches.find((watch: any) => watch.directFiles.includes('early-wake.db-wal'));
  // The kernel may report a write before SQLite exposes the commit to readers.
  // Supply exactly that notification; no later native notification may rescue it.
  for (const watch of watches) watch.close();
  let timeout: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => reject(new Error('Missing committed page: ' + pages.join(', '))), 3500);
  });
  try {
    await Promise.race([first, deadline]);
    await Bun.sleep(1100);
    raw.wake();
    await Bun.sleep(20);
    writer.exec("UPDATE title SET value = 'After'");
    await Promise.race([second, deadline]);
    await Bun.sleep(1100);
    expect(pages).toEqual(['Before', 'After']);
  } finally { clearTimeout(timeout!); background.close(); reader.close(); writer.close(); }
}, 6000);

// A truly external Bun process holds its WAL connection open across writes.
// The child acknowledges SQL over stdout, never notifies the product itself.
async function externalWriter(databasePath: string, initialSql: string) {
  const child = spawn(process.execPath, ['-e', `
    import { Database } from 'bun:sqlite';
    import { createInterface } from 'node:readline';
    const database = new Database(process.argv[1]);
    for await (const line of createInterface({ input: process.stdin })) {
      try { database.exec(JSON.parse(line)); console.log('committed'); }
      catch (error) { console.log('error: ' + String(error)); }
    }
    database.close();
  `, databasePath], { stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const exit = new Promise<void>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', code => code === 0 ? resolve() : reject(new Error('External writer exited: ' + code)));
  });
  // Keep early child termination handled; callers still await exit on cleanup.
  void exit.catch(() => {});
  async function exec(sql: string) {
    child.stdin.write(JSON.stringify(sql) + '\n');
    const response = await lines.next();
    if (response.done || response.value !== 'committed') throw new Error('External writer: ' + response.value);
  }
  async function close() { child.stdin.end(); await exit; }
  try { await exec(initialSql); } catch (error) { await close(); throw error; }
  return { exec, close };
}

it('wakes for external SQLite WAL commits without idle or registry-write feedback', async () => {
  const databasePath = join(directory, 'external.db');
  const writer = await externalWriter(databasePath, "PRAGMA journal_mode=WAL; CREATE TABLE title (value TEXT); INSERT INTO title VALUES ('Before')");
  const reader = new Database(databasePath, { readonly: true });
  const fixture = JSON.parse(readFileSync(join(import.meta.dir, '../../../../src/ui/my-work/test-fixtures/work-view-snapshot.trimmed.json'), 'utf8'));
  const pages: string[] = [];
  const trace: string[] = [];
  const started = performance.now();
  const note = (event: string) => trace.push(Math.round(performance.now() - started) + 'ms:' + event);
  let first!: () => void;
  let second!: () => void;
  let third!: () => void;
  const firstPage = new Promise<void>(resolve => { first = resolve; });
  const secondPage = new Promise<void>(resolve => { second = resolve; });
  const thirdPage = new Promise<void>(resolve => { third = resolve; });
  const background = new WorkViewRoutes({
    databasePath, reviewPath: join(directory, 'wal-review.db'), humanCopy: null, ledgerDir: null,
    settingsPath: join(directory, 'settings.json'), setupStatePath: join(directory, 'setup-state.json'),
    focusShares: { ...fakeShares, publish: async (_id: string, page: any) => {
      pages.push(page.area.name);
      writeFileSync(join(directory, 'focus-shares.json'), JSON.stringify({ publication: pages.length }));
      if (page.area.name === 'Before') first();
      if (page.area.name === 'After') second();
      if (page.area.name === 'Again') third();
      return { entry, sent: true };
    } },
  });
  const raw = (background as any).focusShareInputWatches.find((watch: any) => watch.directFiles.includes('external.db-wal'));
  const wake = raw.wake;
  raw.wake = () => { note('raw wake'); wake(); };
  (background as any).snapshot = async () => {
    const value = (reader.query('SELECT value FROM title').get() as { value: string }).value;
    note('read ' + value);
    return { ...fixture, focusAreas: [{
      focusAreaId: 'area-1', name: value,
      goal: null, status: 'kept', priorityRank: null, ownerRank: null, source: 'owner-goals', mergedInto: null, evidence: null, decidedBy: 'owner', savedAt: null,
    }] };
  };
  async function expectPage(page: Promise<void>, label: string) {
    let timeout: ReturnType<typeof setTimeout>;
    const deadline = new Promise<never>((_, reject) => {
      timeout = setTimeout(() => reject(new Error('Missing WAL wake for ' + label + '; pages: ' + pages.join(', ') + '; trace: ' + trace.join(', '))), 6500);
    });
    try { await Promise.race([page, deadline]); }
    finally { clearTimeout(timeout!); }
  }
  try {
    await expectPage(firstPage, 'initial snapshot');
    await Bun.sleep(100);
    expect(pages).toEqual(['Before']);
    note('begin first write');
    await writer.exec("UPDATE title SET value = 'After'");
    note('ack first write');
    await expectPage(secondPage, 'first external commit');
    await Bun.sleep(1_100);
    expect(pages).toEqual(['Before', 'After']);
    // The same writer remains open: no file close or unrelated change can wake this.
    note('begin second write');
    await writer.exec("UPDATE title SET value = 'Again'");
    note('ack second write');
    await expectPage(thirdPage, 'second external commit');
    await Bun.sleep(1_100);
    expect(pages).toEqual(['Before', 'After', 'Again']);
  } finally { background.close(); reader.close(); await writer.close(); }
}, 25000);

// The native watcher test above isolates file events; this one also exercises
// the real read worker, SQLite data_version, focus reducer, and share mapper.
it('publishes an external focus row through the real reader with no viewer connected', async () => {
  const databasePath = join(directory, 'real-source.db');
  const writer = await externalWriter(databasePath, `PRAGMA journal_mode=WAL;
    CREATE TABLE work_state_entries (id INTEGER PRIMARY KEY, project TEXT, list_name TEXT, fields TEXT, created_at_epoch INTEGER,
      origin_device_id TEXT, origin_local_id TEXT);
    CREATE TABLE sdk_sessions (id INTEGER PRIMARY KEY, project TEXT, platform_source TEXT,
      content_session_id TEXT, memory_session_id TEXT, user_prompt TEXT, custom_title TEXT,
      status TEXT, started_at_epoch INTEGER, completed_at_epoch INTEGER);
    CREATE TABLE user_prompts (id INTEGER PRIMARY KEY, session_db_id INTEGER, prompt_number INTEGER,
      prompt_text TEXT, created_at_epoch INTEGER);`);
  const now = Date.now();
  function saveArea(id: number, name: string) {
    const fields = focusAreaRowFields({ focusAreaId: 'area-1', name, goal: null,
      status: 'kept', priorityRank: null, ownerRank: null, source: 'owner', mergedInto: null,
      evidence: null, decidedBy: 'owner' });
    const escaped = JSON.stringify(fields).replaceAll("'", "''");
    return writer.exec(`INSERT INTO work_state_entries (id, project, list_name, fields, created_at_epoch)
      VALUES (${id}, 'home', 'my-focus', '${escaped}', ${now + id})`);
  }
  await saveArea(1, 'Before');
  const pages: string[] = [];
  let first!: () => void, second!: () => void;
  const firstPage = new Promise<void>(resolve => { first = resolve; });
  const secondPage = new Promise<void>(resolve => { second = resolve; });
  const background = new WorkViewRoutes({
    databasePath, reviewPath: join(directory, 'real-review.db'), humanCopy: null, ledgerDir: null,
    settingsPath: join(directory, 'settings.json'), setupStatePath: join(directory, 'setup-state.json'),
    rulesFilePath: join(directory, 'MY-RULES.md'), claudeInstructionsPath: join(directory, 'CLAUDE.md'),
    focusShares: { ...fakeShares, publish: async (_id: string, page: any) => {
      pages.push(page.area.name);
      if (page.area.name === 'Before') first();
      if (page.area.name === 'After') second();
      return { entry, sent: true };
    } },
  });
  let timeout: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(new Error('Real focus row was not published')), 3500); });
  try {
    await Promise.race([firstPage, deadline]);
    expect(background.getClientCount()).toBe(0);
    await saveArea(2, 'After');
    await Promise.race([secondPage, deadline]);
    await Bun.sleep(100);
    const settled = pages.length;
    await Bun.sleep(1_100);
    expect(pages.length).toBe(settled);
    expect(pages.at(-1)).toBe('After');
  } finally { clearTimeout(timeout!); background.close(); await writer.close(); }
}, 6000);

it('publishes external local review changes without requiring another memory write', async () => {
  const reviewPath = join(directory, 'external-review-sidecar.db');
  const fixture = JSON.parse(readFileSync(join(import.meta.dir, '../../../../src/ui/my-work/test-fixtures/work-view-snapshot.trimmed.json'), 'utf8'));
  const request = { ...fixture.humanRequests[0], focusAreaId: 'area-1',
    lifecycle: { explicit: true, status: 'done', complete: true, atEpoch: Date.now() }, progress: null };
  const view = { ...fixture, humanRequests: [request], focusAreas: [{
    focusAreaId: 'area-1', name: 'Launch', goal: null, status: 'kept', priorityRank: null, ownerRank: null,
    source: 'owner-goals', mergedInto: null, evidence: null, decidedBy: 'owner', savedAt: null,
  }] };
  const states: string[] = [];
  let first!: () => void, checked!: () => void;
  const firstPage = new Promise<void>(resolve => { first = resolve; });
  const checkedPage = new Promise<void>(resolve => { checked = resolve; });
  const background = new WorkViewRoutes({
    databasePath: join(directory, 'source.db'), reviewPath, humanCopy: null, ledgerDir: null,
    settingsPath: join(directory, 'settings.json'), setupStatePath: join(directory, 'setup-state.json'),
    rulesFilePath: join(directory, 'MY-RULES.md'), claudeInstructionsPath: join(directory, 'CLAUDE.md'),
    focusShares: { ...fakeShares, publish: async (_id: string, page: any) => {
      const state = page.requests[0]?.state;
      states.push(state);
      if (state === 'needs-check') first();
      if (state === 'your-move') checked();
      return { entry, sent: true };
    } },
  });
  // Keep the real route snapshot enrichment and review sidecar, substituting only
  // the raw memory projection. A second connection writes the review.
  (background as any).sourceReader.read = async () => ({ agentView: view, agentRevision: 1 });
  let sourceInvalidations = 0;
  (background as any).sourceReader.invalidateActivity = () => { sourceInvalidations++; };
  const external = new LocalReviewStore(reviewPath);
  let timeout: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(new Error('Missing sidecar publication: ' + states.join(','))), 2500); });
  try {
    await Promise.race([firstPage, deadline]);
    external.set(request.id, contentFingerprint(request), true);
    await Promise.race([checkedPage, deadline]);
    expect(states.at(-1)).toBe('your-move');
    await Bun.sleep(100);
    const settled = states.length;
    await Bun.sleep(1_100);
    expect(states.length).toBe(settled);
    expect(sourceInvalidations).toBe(0);
  } finally { clearTimeout(timeout!); background.close(); external.close(); }
}, 5000);

it('refreshes the real read worker on a watched in-place progress edit with no database commit', async () => {
  const ledgerDir = join(directory, 'ledger');
  const progressDir = join(ledgerDir, 'progress');
  mkdirSync(progressDir, { recursive: true });
  const groupId = 'g_123456789abc';
  writeFileSync(join(ledgerDir, 'request-groups.json'), JSON.stringify({
    version: 1, groups: { [groupId]: { title: 'Test work' } }, conversations: {}, ignored: {},
  }));
  const progressPath = join(progressDir, groupId + '.json');
  writeFileSync(progressPath, JSON.stringify({ groupId, state: 'in-progress', percent: 10 }));
  const fixture = JSON.parse(readFileSync(join(import.meta.dir, '../../../../src/ui/my-work/test-fixtures/work-view-snapshot.trimmed.json'), 'utf8'));
  const revisions: number[] = [];
  let baseline: number | undefined;
  let first!: () => void, second!: () => void;
  const initial = new Promise<void>(resolve => { first = resolve; });
  const changed = new Promise<void>(resolve => { second = resolve; });
  const background = new WorkViewRoutes({
    databasePath: join(directory, 'source.db'), reviewPath: join(directory, 'ledger-review.db'),
    settingsPath: join(directory, 'settings.json'), setupStatePath: join(directory, 'setup-state.json'),
    rulesFilePath: join(directory, 'MY-RULES.md'), claudeInstructionsPath: join(directory, 'CLAUDE.md'),
    ledgerDir, humanCopy: null,
    focusShares: { ...fakeShares, publish: async (_id: string, page: any) => {
      const revision = Number(page.area.name);
      revisions.push(revision);
      if (revisions.length === 1) first();
      if (baseline !== undefined && revision > baseline) second();
      return { entry, sent: true };
    } },
  });
  // The real worker reads the ledger; map its derived revision into a page to
  // isolate the notification/IPC/cache path from unrelated request grouping.
  (background as any).snapshot = async () => {
    const read = await (background as any).sourceReader.read(0, '', 'shared-focus');
    return { ...fixture, source: read.agentView.source, focusAreas: [{
      focusAreaId: 'area-1', name: String(read.agentRevision), goal: null, status: 'kept',
      priorityRank: null, ownerRank: null, source: 'owner-goals', mergedInto: null, evidence: null,
      decidedBy: 'owner', savedAt: null,
    }] };
  };
  let timeout: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => reject(new Error('Progress edit did not refresh reader: ' + revisions.join(','))), 6500);
  });
  try {
    await Promise.race([initial, deadline]);
    await Bun.sleep(1_200);
    baseline = revisions.at(-1)!;
    const dirBefore = statSync(progressDir, { bigint: true });
    writeFileSync(progressPath, JSON.stringify({ groupId, state: 'in-progress', percent: 20 }));
    const dirAfter = statSync(progressDir, { bigint: true });
    expect(dirAfter.mtimeNs).toBe(dirBefore.mtimeNs);
    expect(dirAfter.ctimeNs).toBe(dirBefore.ctimeNs);
    await Promise.race([changed, deadline]);
    expect(background.getClientCount()).toBe(0);
    await Bun.sleep(1200);
    const settled = revisions.length;
    await Bun.sleep(1200);
    expect(revisions.length).toBe(settled);
  } finally { clearTimeout(timeout!); background.close(); }
}, 10000);

// A merged worktree adoption commits through its own connection, then emits
// the existing process-local event. No filesystem notification is required.
it('publishes adopted worktree changes on the committed event without a viewer', async () => {
  const fixture = JSON.parse(readFileSync(join(import.meta.dir, '../../../../src/ui/my-work/test-fixtures/work-view-snapshot.trimmed.json'), 'utf8'));
  let name = 'Before adoption';
  let resolveFirst!: () => void, resolveChanged!: () => void;
  const first = new Promise<void>(resolve => { resolveFirst = resolve; });
  const changed = new Promise<void>(resolve => { resolveChanged = resolve; });
  const background = new WorkViewRoutes({
    databasePath: join(directory, 'source.db'), reviewPath: join(directory, 'adoption-review.db'),
    settingsPath: join(directory, 'settings.json'), humanCopy: null, ledgerDir: null,
    setupStatePath: join(directory, 'setup-state.json'),
    focusShares: { ...fakeShares, publish: async (_id: string, page: any) => {
      if (page.area.name === 'Before adoption') resolveFirst();
      if (page.area.name === 'After adoption') resolveChanged();
      return { entry, sent: true };
    } },
  });
  (background as any).snapshot = async () => ({ ...fixture, focusAreas: [{
    focusAreaId: 'area-1', name, goal: null, status: 'kept', priorityRank: null, ownerRank: null,
    source: 'owner-goals', mergedInto: null, evidence: null, decidedBy: 'owner', savedAt: null,
  }] });
  let timeout: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => reject(new Error('Missing worktree adoption publication')), 4000);
  });
  try {
    await Promise.race([first, deadline]);
    // Isolate the event: no DB or file change can independently wake the publisher.
    await Bun.sleep(1200);
    name = 'After adoption';
    emitContextInvalidation('all', 'worktree-adoption');
    await Promise.race([changed, deadline]);
    expect(background.getClientCount()).toBe(0);
  } finally { clearTimeout(timeout!); background.close(); }
}, 6000);
