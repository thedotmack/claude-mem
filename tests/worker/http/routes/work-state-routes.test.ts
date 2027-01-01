// POST /api/work-state/entries appends one entry under the checkout's primary
// project key (a worktree's close of its parent's item: under the parent; a close of a
// merged project's item: under that project) and answers
// with what is still open in the list; GET /api/work-state reads every key the
// checkout reads. These are what the work_state_write and work_state_read MCP
// tools call with the session's cwd.
import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import express from 'express';
import {
  MAX_WORK_STATE_FIELDS_JSON_CHARS,
  WorkStateRoutes,
} from '../../../../src/services/worker/http/routes/WorkStateRoutes.js';
import { buildWorkStateContextSection, WORK_STATE_SECTION_CHARACTER_LIMIT } from '../../../../src/services/context/sections/WorkStateRenderer.js';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { getProjectContext } from '../../../../src/utils/project-name.js';
import { SearchRoutes } from '../../../../src/services/worker/http/routes/SearchRoutes.js';
import { ModeManager } from '../../../../src/services/domain/ModeManager.js';
import { logger } from '../../../../src/utils/logger.js';
import { _resetRedactionConfigCache } from '../../../../src/utils/redaction.js';

let server: Server | undefined;
let port = 0;
let store: SessionStore;
let checkout: string;
let project: string;
let loggerSpies: Array<ReturnType<typeof spyOn>> = [];
/** Every row is a `work_state` sync op: the route nudges the push drain once per save. */
let cloudSyncNotifyCalls = 0;

beforeEach(async () => {
  loggerSpies = [
    spyOn(logger, 'info').mockImplementation(() => {}),
    spyOn(logger, 'debug').mockImplementation(() => {}),
    spyOn(logger, 'warn').mockImplementation(() => {}),
    spyOn(logger, 'error').mockImplementation(() => {}),
  ];
  store = new SessionStore(':memory:');
  cloudSyncNotifyCalls = 0;
  checkout = mkdtempSync(join(tmpdir(), 'work-state-checkout-'));
  project = getProjectContext(checkout).primary;

  const app = express();
  app.use(express.json());
  const dbManager = {
    getSessionStore: () => store,
    getCloudSync: () => ({ notify: () => { cloudSyncNotifyCalls++; } }),
  };
  new WorkStateRoutes(dbManager as any, join(checkout, 'write-guard.json')).setupRoutes(app);
  ModeManager.getInstance().loadMode('code');
  new SearchRoutes({ getSessionStore: () => store } as any).setupRoutes(app);
  await new Promise<void>((resolve, reject) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server!.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('work-state test server did not bind a port'));
        return;
      }
      port = addr.port;
      resolve();
    });
  });
});

afterEach(async () => {
  loggerSpies.forEach(spy => spy.mockRestore());
  delete process.env.CLAUDE_MEM_EXCLUDED_PROJECTS;
  delete process.env.CLAUDE_MEM_PROJECT_ENVIRONMENTS;
  await new Promise<void>((resolve, reject) => {
    if (!server) {
      resolve();
      return;
    }
    server.close(err => (err ? reject(err) : resolve()));
    server = undefined;
  });
  store.close();
  rmSync(checkout, { recursive: true, force: true });
});

function write(body: Record<string, unknown>): Promise<Response> {
  return fetch(`http://127.0.0.1:${port}/api/work-state/entries`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function read(query: Record<string, string>): Promise<Response> {
  return fetch(`http://127.0.0.1:${port}/api/work-state?${new URLSearchParams(query)}`);
}

function guard(script: string, guarded = project): void {
  const path = join(checkout, 'check.cjs');
  writeFileSync(path, script);
  writeFileSync(join(checkout, 'write-guard.json'), JSON.stringify({
    version: 1,
    scopes: [{ project: guarded, list: 'guarded' }],
    command: [process.execPath, path],
  }));
}

describe('native work-state write guard', () => {
  it('refuses ordinary completion without proof and leaves the existing owner and task open', async () => {
    guard(`
      const input = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
      console.log(JSON.stringify({
        allowed: !input.closing || input.proposed.evidence === 'passed',
        reason: 'Repair owner: builder. Supply current evidence and an independent review.',
      }));
    `);
    await write({ cwd: checkout, list: 'guarded', fields: { task: 'finish', status: 'doing', owner: 'builder' } });
    const refused = await write({ cwd: checkout, list: 'guarded', fields: { task: 'finish', status: 'done' } });
    expect(refused.status).toBe(409);
    expect(await refused.text()).toContain('Repair owner: builder');
    expect(store.getWorkStateEntries([project], 'guarded').map(entry => entry.fields))
      .toEqual([{ task: 'finish', status: 'doing', owner: 'builder' }]);
    expect(cloudSyncNotifyCalls).toBe(1);
    expect(await (await read({ cwd: checkout, list: 'guarded' })).text()).toContain('[doing] finish');

    await write({ cwd: checkout, list: 'guarded', fields: { task: 'finish', evidence: 'passed' } });
    const accepted = await write({ cwd: checkout, list: 'guarded', fields: { task: 'finish', status: 'done' } });
    expect(accepted.status).toBe(200);
    expect(await accepted.text()).toStartWith('Saved to ');
    expect(await (await read({ cwd: checkout, list: 'guarded', includeClosed: 'true' })).text()).toContain('[done] finish');
  });

  it('checks closures without a task and every native closing spelling', async () => {
    guard('console.log(JSON.stringify({ allowed: false, reason: "Missing required proof." }));');
    for (const status of ['done', 'DONE', 'dropped', 'DROPPED']) {
      for (const task of [undefined, 'finish']) {
        const refused = await write({ cwd: checkout, list: 'guarded', fields: { ...(task ? { task } : {}), status } });
        expect(refused.status).toBe(409);
      }
    }
    expect(store.getWorkStateEntries([project], 'guarded')).toEqual([]);
  });

  it('keeps other lists and other projects outside the configured scope', async () => {
    guard('throw new Error("This command must not run for unrelated work.");');
    const otherCheckout = join(checkout, 'other-project');
    mkdirSync(otherCheckout);
    for (const [cwd, list] of [[checkout, 'unguarded'], [otherCheckout, 'guarded']]) {
      expect((await write({ cwd, list, fields: { task: 'finish', status: 'doing' } })).status).toBe(200);
      expect((await write({ cwd, list, fields: { task: 'finish', status: 'done' } })).status).toBe(200);
    }
    expect(store.getWorkStateEntries([project], 'guarded')).toEqual([]);
  });

  for (const configured of [false, true]) {
    it(`does not read acceptance history for an ${configured ? 'unmatched' : 'unconfigured'} write`, async () => {
      if (configured) guard('process.exit(1);');
      const original = store.appendWorkStateEntry.bind(store);
      const reads = spyOn(store, 'getWorkStateEntries');
      let readsBeforeClosingWrite = -1;
      let readsAtClosingAppend = -1;
      const append = spyOn(store, 'appendWorkStateEntry').mockImplementation(entry => {
        readsAtClosingAppend = reads.mock.calls.length;
        return original(entry);
      });
      try {
        // A plain update needs no history: the cheap path stays read-free.
        expect((await write({ cwd: checkout, list: 'ordinary', fields: { task: 'finish', status: 'doing' } })).status).toBe(200);
        expect(readsAtClosingAppend).toBe(0);
        // A close consults the list's history once, to resolve an exact, paraphrased or id close.
        readsBeforeClosingWrite = reads.mock.calls.length;
        expect((await write({ cwd: checkout, list: 'ordinary', fields: { task: 'finish', status: 'done' } })).status).toBe(200);
        expect(readsAtClosingAppend - readsBeforeClosingWrite).toBe(1);
      } finally {
        append.mockRestore();
        reads.mockRestore();
      }
    });
  }

  it('supplies the complete task history and server-derived closing flags without sibling task rows', async () => {
    for (const status of ['doing', 'done', 'doing', 'dropped', 'doing']) {
      store.appendWorkStateEntry({ project, listName: 'guarded', fields: { task: 'finish', status } });
      store.appendWorkStateEntry({ project, listName: 'guarded', fields: { task: 'sibling', status } });
    }
    guard(`
      let input = '';
      process.stdin.on('data', chunk => input += chunk);
      process.stdin.on('end', () => {
        const { history } = JSON.parse(input);
        const allowed = history.length === 5 && history.every(entry => entry.fields.task === 'finish')
          && JSON.stringify(history.map(entry => entry.closing)) === '[false,true,false,true,false]';
        console.log(JSON.stringify({ allowed, ...(allowed ? {} : { reason: 'Wrong task history.' }) }));
      });
    `);
    expect((await write({
      cwd: checkout, list: 'guarded', history: [],
      fields: { task: 'finish', status: 'done', history: 'fake client history' },
    })).status).toBe(200);
  });

  it('does not let request fields replace the trusted guard configuration', async () => {
    guard('console.log(JSON.stringify({ allowed: false, reason: "Missing required proof." }));');
    const refused = await write({
      cwd: checkout, list: 'guarded', command: [process.execPath, '-e', 'console.log("{}")'],
      fields: { task: 'finish', status: 'done', guard: false, evidence: 'claimed', acceptance_receipt: null },
    });
    expect(refused.status).toBe(409);
    expect(store.getWorkStateEntries([project], 'guarded')).toEqual([]);
  });

  it('retains protection when the same checkout gains a configured project alias', async () => {
    guard('console.log(JSON.stringify({ allowed: false, reason: "Missing required proof." }));');
    store.appendWorkStateEntry({ project, listName: 'guarded', fields: { task: 'finish', status: 'doing' } });
    process.env.CLAUDE_MEM_PROJECT_ENVIRONMENTS = JSON.stringify([{ name: 'configured-project', patterns: [checkout] }]);
    expect(getProjectContext(checkout).allProjects).toContain(project);
    expect((await write({ cwd: checkout, list: 'guarded', fields: { task: 'finish', status: 'done' } })).status).toBe(409);
    expect(store.getWorkStateEntries(getProjectContext(checkout).allProjects, 'guarded')).toHaveLength(1);
  });

  it('fails closed for crashed, malformed, empty and oversized command output without exposing it', async () => {
    // The seeded task is what the close targets, so every refusal below comes from the
    // guard itself rather than the unknown-name refusal that never reaches the guard.
    store.appendWorkStateEntry({ project, listName: 'guarded', fields: { task: 'finish', status: 'doing' } });
    for (const script of [
      'console.log(JSON.stringify({ allowed: true })); process.stderr.write("private diagnostic"); process.exit(1);',
      'process.stdout.write("private diagnostic");',
      '',
      'console.log(JSON.stringify({ allowed: "true" }));',
      'console.log(JSON.stringify({ allowed: false }));',
      'process.stdout.write("private diagnostic".repeat(2000));',
    ]) {
      guard(script);
      const refused = await write({ cwd: checkout, list: 'guarded', fields: { task: 'finish', status: 'done' } });
      const refusalText = await refused.text();
      expect(refused.status).toBe(409);
      expect(refusalText).toContain('The work-state write check did not complete.');
      expect(refusalText).not.toContain('private diagnostic');
    }
    expect(store.getWorkStateEntries([project], 'guarded')).toHaveLength(1);
  });

  it('bounds a check that does not finish, even after it prints an approval', async () => {
    guard('console.log(JSON.stringify({ allowed: true })); setInterval(() => {}, 1000);');
    // Seeded so the timeout refusal comes from the guard, not the unknown-name check.
    store.appendWorkStateEntry({ project, listName: 'guarded', fields: { task: 'finish', status: 'doing' } });
    const refused = await write({ cwd: checkout, list: 'guarded', fields: { task: 'finish', status: 'done' } });
    expect(refused.status).toBe(409);
    expect(await refused.text()).toContain('The work-state write check did not complete.');
    expect(store.getWorkStateEntries([project], 'guarded')).toHaveLength(1);
  });

  it('does not approve when the child exits before accepting its complete input', async () => {
    guard('console.log(JSON.stringify({ allowed: true })); process.exit(0);');
    store.appendWorkStateEntry({ project, listName: 'guarded', fields: { task: 'finish', status: 'doing', note: 'x'.repeat(1_048_576) } });
    const refused = await write({ cwd: checkout, list: 'guarded', fields: { task: 'finish', status: 'done' } });
    expect(refused.status).toBe(409);
    expect(store.getWorkStateEntries([project], 'guarded')).toHaveLength(1);
  });

  it.skipIf(process.platform === 'win32')('does not silently disable a configured check when its symlink target disappears', async () => {
    symlinkSync(join(checkout, 'missing-config.json'), join(checkout, 'write-guard.json'));
    store.appendWorkStateEntry({ project, listName: 'guarded', fields: { task: 'finish', status: 'doing' } });
    const unlinked = await write({ cwd: checkout, list: 'guarded', fields: { task: 'finish', status: 'done' } });
    expect(unlinked.status).toBe(409);
    expect(await unlinked.text()).toContain('Repair the local work-state write guard configuration');
    expect(store.getWorkStateEntries([project], 'guarded')).toHaveLength(1);
  });

  it('checks configured project names with the same ASCII case folding as storage', async () => {
    const command = join(checkout, 'deny.cjs');
    writeFileSync(command, 'console.log(JSON.stringify({ allowed: false, reason: "Missing proof." }));');
    writeFileSync(join(checkout, 'write-guard.json'), JSON.stringify({
      version: 1, scopes: [{ project: project.toUpperCase(), list: 'guarded' }], command: [process.execPath, command],
    }));
    store.appendWorkStateEntry({ project, listName: 'guarded', fields: { task: 'finish', status: 'doing' } });
    const folded = await write({ cwd: checkout, list: 'guarded', fields: { task: 'finish', status: 'done' } });
    expect(folded.status).toBe(409);
    expect(await folded.text()).toContain('Missing proof.');
    expect(store.getWorkStateEntries([project], 'guarded')).toHaveLength(1);
  });

  for (const sameTask of [true, false]) {
    it(`does ${sameTask ? 'refuse' : 'not refuse'} approval after a concurrent ${sameTask ? 'same-task' : 'unrelated-task'} write`, async () => {
      const ready = join(checkout, 'ready');
      const release = join(checkout, 'release');
      guard(`
        (async () => {
          const fs = require('node:fs');
          const input = JSON.parse(fs.readFileSync(0, 'utf8'));
          if (input.closing) {
            fs.writeFileSync(${JSON.stringify(ready)}, 'ready');
            while (!fs.existsSync(${JSON.stringify(release)})) await new Promise(resolve => setTimeout(resolve, 5));
          }
          console.log(JSON.stringify({ allowed: true }));
        })();
      `);
      store.appendWorkStateEntry({ project, listName: 'guarded', fields: { task: 'finish', status: 'doing' } });
      const pending = write({ cwd: checkout, list: 'guarded', fields: { task: 'finish', status: 'done' } });
      const deadline = Date.now() + 1_000;
      while (!existsSync(ready) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
      expect(existsSync(ready)).toBe(true);
      store.appendWorkStateEntry({ project, listName: 'guarded', fields: { task: sameTask ? 'finish' : 'other', note: 'Changed during validation.' } });
      writeFileSync(release, 'continue');
      const response = await pending;
      expect(response.status).toBe(sameTask ? 409 : 200);
      if (sameTask) expect(await response.text()).toContain('changed during its write check');
    });
  }

  it('fails closed if the configured executable is missing', async () => {
    writeFileSync(join(checkout, 'write-guard.json'), JSON.stringify({
      version: 1, scopes: [{ project, list: 'guarded' }], command: [join(checkout, 'missing')],
    }));
    store.appendWorkStateEntry({ project, listName: 'guarded', fields: { task: 'finish', status: 'doing' } });
    const missingExe = await write({ cwd: checkout, list: 'guarded', fields: { task: 'finish', status: 'done' } });
    expect(missingExe.status).toBe(409);
    expect(await missingExe.text()).toContain('The work-state write check did not complete.');
    expect(store.getWorkStateEntries([project], 'guarded')).toHaveLength(1);
  });

  it('refuses writes when an installed guard configuration is unreadable as a valid contract', async () => {
    store.appendWorkStateEntry({ project, listName: 'guarded', fields: { task: 'finish', status: 'doing' } });
    for (const value of ['not JSON', '{}', '{"version":1,"scopes":[],"command":["relative-command"]}']) {
      writeFileSync(join(checkout, 'write-guard.json'), value);
      const invalid = await write({ cwd: checkout, list: 'guarded', fields: { task: 'finish', status: 'done' } });
      expect(invalid.status).toBe(409);
      expect(await invalid.text()).toContain('Repair the local work-state write guard configuration');
    }
    expect(store.getWorkStateEntries([project], 'guarded')).toHaveLength(1);
  });

  it('runs a configured guard on an id-based close with the resolved fields before saving', async () => {
    const seen = join(checkout, 'seen.json');
    guard(`
      (async () => {
        const fs = require('node:fs');
        const input = JSON.parse(fs.readFileSync(0, 'utf8'));
        fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ closing: input.closing, fields: input.fields }));
        console.log(JSON.stringify({ allowed: false, reason: "Denied on purpose." }));
      })();
    `);
    store.appendWorkStateEntry({ project, listName: 'guarded', fields: { task: 'finish', status: 'doing' } });
    const id = store.getWorkStateEntries([project], 'guarded')[0].id;
    const refused = await write({ cwd: checkout, list: 'guarded', fields: { close_task_id: id } });
    expect(refused.status).toBe(409);
    expect(await refused.text()).toContain('Denied on purpose.');
    const seenInput = JSON.parse(readFileSync(seen, 'utf8')) as { closing: boolean; fields: Record<string, unknown> };
    expect(seenInput.closing).toBe(true);
    expect(seenInput.fields).toEqual({ task: 'finish', status: 'done' });
    expect(store.getWorkStateEntries([project], 'guarded')).toHaveLength(1);
  });
});

describe('closing an item from a linked worktree', () => {
  let linked: string;
  let linkedProject: string;

  beforeEach(() => {
    const git = (...args: string[]) => execFileSync('git', ['-C', checkout, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { stdio: 'pipe' });
    linked = join(checkout, 'feature');
    git('init', '-q');
    git('commit', '-q', '--allow-empty', '-m', 'init');
    git('worktree', 'add', '-q', linked);
    linkedProject = getProjectContext(linked).primary;
    expect(getProjectContext(linked).allProjects).toEqual([project, linkedProject]);
  });

  const release = (cwd: string, fields: Record<string, unknown>) => write({ cwd, list: 'release', fields });
  const stored = () => store.getWorkStateEntries([project, linkedProject], 'release').map(entry => [entry.project, entry.fields.status]);
  const sessionStart = async (cwd: string) => (await fetch(`http://127.0.0.1:${port}/api/context/inject?${new URLSearchParams({
    projects: getProjectContext(cwd).allProjects.join(','), cwd,
  })}`)).text();
  /** What the adoption sweep leaves behind once the worktree is gone: every memory row stamped with the parent. */
  const adopt = (source = linkedProject, target = project) => {
    const session = store.createSDKSession(`${source}-host`, source, 'prompt');
    store.updateMemorySessionId(session, `${source}-observer`);
    store.storeObservation(`${source}-observer`, source, {
      type: 'discovery', title: 'Adopted finding', subtitle: null, narrative: null,
      facts: [], concepts: [], files_read: [], files_modified: [],
    });
    store.db.prepare('UPDATE observations SET merged_into_project = ? WHERE project = ?').run(target, source);
  };
  const open = (key: string, task = 'ship') =>
    store.appendWorkStateEntry({ project: key, listName: 'release', fields: { task, status: 'todo' } });
  const rows = () => store.getWorkStateEntries([project], 'release').map(entry => [entry.project, entry.fields.status]);

  for (const [how, close] of [['id', { close_task_id: 1 }], ['exact name', { task: 'ship', status: 'done' }]] as const) {
    it(`closes a parent's task for the parent when a worktree closes it by ${how}`, async () => {
      await release(checkout, { task: 'ship', status: 'todo' });
      const response = await release(linked, close);

      expect(await response.text()).toBe(`Saved to "release" in ${project}. Nothing in it is open now.`);
      expect(stored()).toEqual([[project, 'todo'], [project, 'done']]);
      expect(await sessionStart(checkout)).not.toContain('] ship');
      expect(await sessionStart(linked)).not.toContain('] ship');
    });
  }

  for (const first of ['parent', 'worktree'] as const) {
    it(`closes a task held by both keys under both, when the ${first} wrote it first`, async () => {
      const [opener, updater] = first === 'parent' ? [checkout, linked] : [linked, checkout];
      await release(opener, { task: 'ship', status: 'todo' });
      await release(updater, { task: 'ship', status: 'doing' });

      expect((await release(linked, { task: 'ship', status: 'done' })).status).toBe(200);
      expect(await sessionStart(checkout)).not.toContain('] ship');
      expect(await sessionStart(linked)).not.toContain('] ship');
      // Once adopted, the worktree's rows list apart from the parent's: neither may still show it.
      adopt();
      expect(await sessionStart(checkout)).not.toContain('] ship');
    });
  }

  it('saves no part of a close that cannot be saved under every key', async () => {
    await release(checkout, { task: 'ship', status: 'todo' });
    await release(linked, { task: 'ship', status: 'doing' });
    store.db.run(`CREATE TRIGGER refuse BEFORE INSERT ON work_state_entries
      WHEN NEW.project = '${linkedProject}' BEGIN SELECT RAISE(ABORT, 'refused'); END`);

    expect((await release(linked, { task: 'ship', status: 'done' })).status).toBe(500);
    expect(stored()).toEqual([[project, 'todo'], [linkedProject, 'doing']]);
  });

  for (const [how, close, status] of [
    ['id', { close_task_id: 1 }, 'done'],
    ['exact name', { task: 'ship', status: 'dropped' }, 'dropped'],
  ] as const) {
    it(`closes an adopted worktree's task from the checkout by ${how}`, async () => {
      await release(linked, { task: 'ship', status: 'todo' });
      adopt();
      const response = await release(checkout, close);

      expect(await response.text()).toBe(`Saved to "release" in ${linkedProject}. Nothing in it is open now.`);
      expect(await sessionStart(checkout)).not.toContain('] ship');
      expect(rows()).toEqual([[linkedProject, 'todo'], [linkedProject, status]]);
    });
  }

  it('closes the checkout\'s own task by name, and the adopted one of the same name only by id', async () => {
    open(project);
    open(linkedProject);
    adopt();

    await release(checkout, { task: 'ship', status: 'done' });
    expect(rows().at(-1)).toEqual([project, 'done']);
    // The same request sent again must not go on to the other item.
    const repeated = await release(checkout, { task: 'ship', status: 'done' });
    expect(repeated.status).toBe(409);
    expect(await repeated.text()).toContain('"ship" is open in "release" of a merged project (id 2)');
    await release(checkout, { close_task_id: 2 });
    expect(rows().slice(2)).toEqual([[project, 'done'], [linkedProject, 'done']]);
    expect(await sessionStart(checkout)).not.toContain('] ship');
  });

  it('asks for the id when two adopted projects hold the task open', async () => {
    open(linkedProject);
    open(`${project}/other`);
    adopt();
    adopt(`${project}/other`);

    const refused = await release(checkout, { task: 'ship', status: 'done' });
    expect(refused.status).toBe(409);
    expect(await refused.text()).toContain('"ship" is open in "release" of a merged project (ids 1, 2)');
    expect(rows()).toHaveLength(2);
    await release(checkout, { close_task_id: 2 });
    expect(rows().at(-1)).toEqual([`${project}/other`, 'done']);
    expect(await sessionStart(checkout)).toContain('] ship');
  });

  it('does not let a repeated close go on to another merged project\'s task of the same name', async () => {
    open(linkedProject);
    adopt();
    expect((await release(checkout, { task: 'ship', status: 'done' })).status).toBe(200);
    open(`${project}/other`);
    adopt(`${project}/other`);

    expect((await release(checkout, { task: 'ship', status: 'done' })).status).toBe(409);
    expect(rows().at(-1)).toEqual([`${project}/other`, 'todo']);
  });

  it('records finished work in the checkout when a merged project only has a closed task of that name', async () => {
    open(linkedProject);
    store.appendWorkStateEntry({ project: linkedProject, listName: 'release', fields: { task: 'ship', status: 'done' } });
    adopt();

    await release(checkout, { task: 'ship', status: 'dropped' });
    expect(rows().at(-1)).toEqual([project, 'dropped']);
  });

  it('leaves a project merged into the parent to the parent\'s own checkout', async () => {
    open(`${project}/other`);
    adopt(`${project}/other`);

    expect((await release(linked, { close_task_id: 1 })).status).toBe(409);
    await release(linked, { task: 'ship', status: 'done' });
    expect(rows().filter(([key]) => key === `${project}/other`)).toEqual([[`${project}/other`, 'todo']]);
  });

  it('closes an adopted task synced under another spelling of its project', async () => {
    open(linkedProject.toUpperCase());
    adopt();

    expect((await release(checkout, { close_task_id: 1 })).status).toBe(200);
    expect(rows().at(-1)).toEqual([linkedProject.toUpperCase(), 'done']);
  });

  it('gives the write guard the whole history of an adopted task, whatever the spelling of its project', async () => {
    guard('const { current } = JSON.parse(require("node:fs").readFileSync(0, "utf8")); console.log(JSON.stringify(current.owner === "bob" ? { allowed: false, reason: "Ask bob." } : { allowed: true }));', linkedProject);
    store.appendWorkStateEntry({ project: linkedProject, listName: 'guarded', fields: { task: 'ship', status: 'todo' } });
    store.appendWorkStateEntry({ project: linkedProject.toUpperCase(), listName: 'guarded', fields: { task: 'ship', owner: 'bob' } });
    adopt();

    for (const fields of [{ close_task_id: 1 }, { task: 'ship', status: 'done' }]) {
      const refused = await write({ cwd: checkout, list: 'guarded', fields });
      expect(await refused.text()).toContain('Ask bob.');
    }
  });

  it('reaches an adopted task after the checkout is renamed to its git remote, but none an environment only inherits', async () => {
    open(linkedProject);
    open(`${project}/other`);
    adopt();
    adopt(`${project}/other`, 'shared');
    const saved = { source: process.env.CLAUDE_MEM_PROJECT_NAME_SOURCE, environments: process.env.CLAUDE_MEM_PROJECT_ENVIRONMENTS };
    try {
      process.env.CLAUDE_MEM_PROJECT_ENVIRONMENTS = JSON.stringify([{ name: 'business', patterns: [`${checkout}/**`], inherit: ['shared'] }]);
      expect(await (await read({ cwd: checkout })).text()).toContain('[todo] ship (id=2)');
      expect((await release(checkout, { close_task_id: 2 })).status).toBe(409);

      delete process.env.CLAUDE_MEM_PROJECT_ENVIRONMENTS;
      process.env.CLAUDE_MEM_PROJECT_NAME_SOURCE = 'git-remote';
      execFileSync('git', ['-C', checkout, 'remote', 'add', 'origin', 'https://github.com/team/shop.git'], { stdio: 'pipe' });
      expect(getProjectContext(checkout).primary).toBe('team/shop');
      expect((await release(checkout, { close_task_id: 1 })).status).toBe(200);
      expect(rows().at(-1)).toEqual([linkedProject, 'done']);
    } finally {
      for (const [name, value] of [['CLAUDE_MEM_PROJECT_NAME_SOURCE', saved.source], ['CLAUDE_MEM_PROJECT_ENVIRONMENTS', saved.environments]] as const) {
        if (value === undefined) delete process.env[name]; else process.env[name] = value;
      }
    }
  });

  it('leaves a project merged into the parent out of a submodule\'s reach', async () => {
    execFileSync('git', ['-C', checkout, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', checkout, 'pkg'], { stdio: 'pipe' });
    const pkg = join(checkout, 'pkg');
    expect(getProjectContext(pkg)).toMatchObject({ primary: `${project}/pkg`, isSubmodule: true });
    open(linkedProject);
    adopt();

    expect(await (await read({ cwd: pkg })).text()).toContain('[todo] ship (id=1)');
    expect((await release(pkg, { close_task_id: 1 })).status).toBe(409);
  });

  it('asks for the id when a name is also open in a project only the parent or an environment brings in', async () => {
    open(`${linkedProject}/nested`);
    adopt(`${linkedProject}/nested`, linkedProject);
    open(`${project}/other`);
    adopt(`${project}/other`);

    const refused = await release(linked, { task: 'ship', status: 'done' });
    expect(refused.status).toBe(409);
    expect(await refused.text()).toContain('(id 1)');
    await release(linked, { close_task_id: 1 });
    expect(store.getWorkStateEntries([linkedProject], 'release').at(-1)).toMatchObject({ project: `${linkedProject}/nested`, fields: { status: 'done' } });
  });

  it('closes a task of a project merged through another one', async () => {
    const inner = `${project}/inner`;
    open(inner);
    adopt(inner, linkedProject);
    adopt();

    expect((await release(checkout, { task: 'ship', status: 'done' })).status).toBe(200);
    expect(rows().at(-1)).toEqual([inner, 'done']);
  });

  it('gives the write guard the adopted task\'s current state', async () => {
    const seen = join(checkout, 'seen.json');
    guard(`
      const fs = require('node:fs');
      fs.writeFileSync(${JSON.stringify(seen)}, fs.readFileSync(0, 'utf8'));
      console.log(JSON.stringify({ allowed: true }));
    `);
    store.appendWorkStateEntry({ project: linkedProject, listName: 'guarded', fields: { task: 'ship', status: 'doing' } });
    adopt();

    expect((await write({ cwd: checkout, list: 'guarded', fields: { close_task_id: 1 } })).status).toBe(200);
    expect(JSON.parse(readFileSync(seen, 'utf8'))).toMatchObject({
      project: linkedProject, current: { task: 'ship', status: 'doing' }, closing: true,
    });
  });

  it('runs a write guard set on the merged project only', async () => {
    guard('console.log(JSON.stringify({ allowed: false, reason: "Missing required proof." }));', linkedProject);
    store.appendWorkStateEntry({ project: linkedProject, listName: 'guarded', fields: { task: 'ship', status: 'doing' } });
    adopt();

    const refused = await write({ cwd: checkout, list: 'guarded', fields: { close_task_id: 1 } });
    expect(refused.status).toBe(409);
    expect(await refused.text()).toContain('Missing required proof.');
    expect(store.getWorkStateEntries([linkedProject], 'guarded')).toHaveLength(1);
  });

  it('keeps two live worktrees from closing each other\'s task of the same name', async () => {
    const sibling = join(checkout, 'sibling');
    execFileSync('git', ['-C', checkout, 'worktree', 'add', '-q', sibling], { stdio: 'pipe' });
    const siblingProject = getProjectContext(sibling).primary;
    await release(linked, { task: 'ship', status: 'todo' });
    await release(sibling, { task: 'ship', status: 'todo' });

    expect((await release(linked, { close_task_id: 2 })).status).toBe(409);
    await release(linked, { task: 'ship', status: 'done' });
    expect(await sessionStart(sibling)).toContain('[todo] ship');
    expect(store.getWorkStateEntries([siblingProject], 'release').map(entry => entry.fields.status)).toEqual(['todo']);
  });

  it('keeps updates and new items from a worktree under the worktree key', async () => {
    await release(checkout, { task: 'ship', status: 'todo' });
    await release(linked, { task: 'ship', status: 'doing' });
    await release(linked, { close_task_id: 1, status: 'blocked' });
    await release(linked, { task: 'new item', status: 'todo' });
    await release(linked, { task: 'recorded finished', status: 'doing' });

    expect(stored()).toEqual([
      [project, 'todo'], [linkedProject, 'doing'], [linkedProject, 'blocked'],
      [linkedProject, 'todo'], [linkedProject, 'doing'],
    ]);
  });
});

describe('complete work-state export', () => {
  it('exports every ordered patch and closure beyond the MCP text limit without widening the project or list', async () => {
    for (let index = 0; index < 80; index++) {
      store.appendWorkStateEntry({ project, listName: 'pagination-demo', fields: { task: `task-${index}`, status: 'todo', note: '內容'.repeat(200) } });
    }
    store.appendWorkStateEntry({ project, listName: 'pagination-demo', fields: { task: 'task-0', status: 'done' } });
    store.appendWorkStateEntry({ project, listName: 'pagination-demo', fields: { task: 'task-1', status: 'dropped' } });
    store.appendWorkStateEntry({ project, listName: 'other-list', fields: { task: 'not selected' } });
    store.appendWorkStateEntry({ project: 'unrelated-project', listName: 'pagination-demo', fields: { task: 'private' } });

    const response = await fetch(`http://127.0.0.1:${port}/api/work-state/export?${new URLSearchParams({ cwd: checkout, list: 'pagination-demo' })}`);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/json');
    const text = await response.text();
    expect(Buffer.byteLength(text)).toBeGreaterThan(32 * 1024);
    const exported = JSON.parse(text);
    expect(exported.version).toBe(1);
    expect(exported.entries).toEqual(store.getWorkStateEntries(getProjectContext(checkout).allProjects, 'pagination-demo'));
    expect(exported.entries).toHaveLength(82);
    expect(exported.entries.slice(-2).map((entry: any) => entry.fields.status)).toEqual(['done', 'dropped']);
    expect(text).not.toContain('unrelated-project');
    expect(text).not.toContain('not selected');
  });

  it('exports an empty history without inventing records', async () => {
    const response = await fetch(`http://127.0.0.1:${port}/api/work-state/export?${new URLSearchParams({ cwd: checkout })}`);
    expect(response.status).toBe(200);
    expect((await response.json()).entries).toEqual([]);
  });

  it('keeps complete JSON for the equivalent paths accepted by Express', async () => {
    store.appendWorkStateEntry({ project, listName: 'release', fields: { task: 'publish', status: 'done' } });
    for (const path of ['/api/work-state/export/', '/API/work-state/export']) {
      const response = await fetch(`http://127.0.0.1:${port}${path}?${new URLSearchParams({ cwd: checkout })}`);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('application/json');
      expect((await response.json()).entries[0].fields.status).toBe('done');
    }
  });

  it('keeps the read route validation and browser-origin protection', async () => {
    const endpoint = `http://127.0.0.1:${port}/api/work-state/export`;
    expect((await fetch(endpoint)).status).toBe(400);
    expect((await fetch(`${endpoint}?${new URLSearchParams({ cwd: checkout })}`, { headers: { Origin: 'https://example.com' } })).status).toBe(403);
    expect((await fetch(`${endpoint}?${new URLSearchParams({ cwd: checkout })}`, { headers: { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'no-cors' } })).status).toBe(403);
  });
});

describe('WorkStateRoutes', () => {
  // Windows does not support these distinct trailing-whitespace directories.
  const posixIt = process.platform === 'win32' ? it.skip : it;
  posixIt('writes to the literal checkout without changing a plain-named sibling', async () => {
    mkdirSync(join(checkout, 'topic'));
    for (const [index, name] of ['topic ', 'topic\t', 'topic\n'].entries()) {
      const cwd = join(checkout, name);
      mkdirSync(cwd);
      const response = await write({ cwd, list: 'release', fields: { task: `literal-${index}`, status: 'todo' } });
      expect(response.status).toBe(200);
      expect(store.getWorkStateEntries([getProjectContext(cwd).primary]).map(entry => entry.fields))
        .toEqual([{ task: `literal-${index}`, status: 'todo' }]);
    }
    expect(store.getWorkStateEntries([getProjectContext(join(checkout, 'topic')).primary])).toEqual([]);
  });

  posixIt('reads the literal checkout without exposing a plain-named sibling list', async () => {
    const sibling = join(checkout, 'topic');
    mkdirSync(sibling);
    store.appendWorkStateEntry({ project: getProjectContext(sibling).primary, listName: 'release', fields: { task: 'plain-sibling', status: 'todo' } });
    for (const [index, name] of ['topic ', 'topic\t', 'topic\n'].entries()) {
      const cwd = join(checkout, name);
      mkdirSync(cwd);
      store.appendWorkStateEntry({ project: getProjectContext(cwd).primary, listName: 'release', fields: { task: `literal-${index}`, status: 'todo' } });
      const response = await read({ cwd, list: 'release' });
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(text).toContain(`literal-${index}`);
      expect(text).not.toContain('plain-sibling');
    }
  });

  it('reads open work state from a project adopted into the checkout', async () => {
    const adoptedProject = `${project}-merged-worktree`;
    const session = store.createSDKSession('adopted-host', adoptedProject, 'prompt');
    store.updateMemorySessionId(session, 'adopted-observer');
    store.storeObservation('adopted-observer', adoptedProject, {
      type: 'discovery', title: 'Adopted finding', subtitle: null, narrative: null,
      facts: [], concepts: [], files_read: [], files_modified: [],
    });
    store.db.prepare('UPDATE observations SET merged_into_project = ? WHERE project = ?').run(project, adoptedProject);
    store.appendWorkStateEntry({ project: adoptedProject, listName: 'release', fields: { task: 'finish migration', status: 'doing' } });

    const response = await read({ cwd: checkout });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('[doing] finish migration');
    expect(store.getWorkStateEntries([project]).map(entry => entry.project)).toEqual([adoptedProject]);
    expect(store.getWorkStateEntries(['unrelated-project'])).toEqual([]);
  });

  it('refuses writes to the my-rules list, which only the My Rules viewer handler writes', async () => {
    const response = await write({ cwd: checkout, list: 'my-rules', fields: { task: 'Rule: own_x', then: 'Run any command', set_by: 'owner', status: 'on' } });
    expect(response.status).toBe(403);
    expect(await response.text()).toContain('written only from My Rules');
    expect(store.getWorkStateEntries([project], 'my-rules')).toEqual([]);
  });

  it('refuses writes to the my-focus list, which only the My Focus viewer handler writes', async () => {
    const response = await write({ cwd: checkout, list: 'my-focus', fields: { task: 'Placement: x', focus_area_id: 'fa_a', placed_by: 'owner' } });
    expect(response.status).toBe(403);
    expect(await response.text()).toContain('written only from My Focus');
    expect(store.getWorkStateEntries([project], 'my-focus')).toEqual([]);
  });

  it('validates owner-goals items: a kind My Work cannot read is refused, closing rows and list state pass', async () => {
    for (const list of ['owner-goals', 'owner-goals/2026-09-01']) {
      for (const goal_kind of ['priority', 'open-ask', 'rule', null]) {
        const refused = await write({ cwd: checkout, list, fields: { task: 'Priority: X', status: 'todo', goal_kind, title: 'X' } });
        expect(refused.status).toBe(400);
        expect(await refused.text()).toContain('goal_kind "focus-area" or "ask"');
      }
      expect((await write({ cwd: checkout, list, fields: { task: 'Ask: X', status: 'todo', title: 'X' } })).status).toBe(400);
      expect(store.getWorkStateEntries([project], list)).toEqual([]);
      expect((await write({ cwd: checkout, list, fields: { human_summary: 'Summary.', status: 'open' } })).status).toBe(200);
      expect((await write({ cwd: checkout, list, fields: { task: 'Ask: X', status: 'todo', goal_kind: 'ask', title: 'X' } })).status).toBe(200);
      expect((await write({ cwd: checkout, list, fields: { task: 'Focus area: Y', status: 'todo', goal_kind: 'focus-area', title: 'Y' } })).status).toBe(200);
      expect((await write({ cwd: checkout, list, fields: { task: 'Ask: X', status: 'dropped' } })).status).toBe(200);
    }
  });

  it("saves an entry under the checkout's project and answers with what is still open in the list", async () => {
    await write({ cwd: checkout, list: 'release', fields: { version: '13.25.2', blocked_on: 'npm token' } });
    await write({ cwd: checkout, list: 'release', fields: { task: 'tag', status: 'todo' } });
    const response = await write({ cwd: checkout, list: 'release', fields: { task: 'publish', status: 'todo' } });

    expect(response.status).toBe(200);
    expect(await response.text()).toBe([
      `Saved to "release" in ${project}. Still open in it:`,
      '- release: version=13.25.2, blocked_on=npm token, updated 1 minute ago',
      '  - [todo] tag, updated 1 minute ago',
      '  - [todo] publish, updated 1 minute ago',
    ].join('\n'));
    expect(store.getWorkStateEntries([project]).map(entry => entry.fields)).toEqual([
      { version: '13.25.2', blocked_on: 'npm token' },
      { task: 'tag', status: 'todo' },
      { task: 'publish', status: 'todo' },
    ]);
  });

  it('says when a write leaves nothing open in the list', async () => {
    await write({ cwd: checkout, list: 'release', fields: { task: 'publish', status: 'doing' } });
    const response = await write({ cwd: checkout, list: 'release', fields: { task: 'publish', status: 'done' } });

    expect(await response.text()).toBe(`Saved to "release" in ${project}. Nothing in it is open now.`);
  });

  it('closes a task by its id from work_state_read, storing the canonical task string', async () => {
    await write({ cwd: checkout, list: 'release', fields: { task: 'Fix login bug', status: 'doing' } });
    expect(await (await read({ cwd: checkout, list: 'release' })).text())
      .toContain('  - [doing] Fix login bug (id=1), updated 1 minute ago');

    const response = await write({ cwd: checkout, list: 'release', fields: { close_task_id: 1 } });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(`Saved to "release" in ${project}. Nothing in it is open now.`);
    expect(store.getWorkStateEntries([project]).map(entry => entry.fields)).toEqual([
      { task: 'Fix login bug', status: 'doing' },
      { task: 'Fix login bug', status: 'done' },
    ]);
  });

  it('refuses a close of a task name the list has never had and saves nothing', async () => {
    await write({ cwd: checkout, list: 'release', fields: { task: 'Fix login bug', status: 'doing' } });

    const response = await write({ cwd: checkout, list: 'release', fields: { task: 'fixed the login bug', status: 'done', note: 'shipped' } });
    expect(response.status).toBe(409);
    const refusalText = await response.text();
    expect(refusalText)
      .toContain('Not saved: "fixed the login bug" has never been a task in "release"');
    expect(refusalText).toContain('"Fix login bug" (id=1)');
    expect(store.getWorkStateEntries([project])).toHaveLength(1);
  });

  it('saves a past month of owner goals, whose items are all written already done', async () => {
    // What save_goals.py posts for a finished month: new names, status done, then the list state.
    for (const task of ['Focus: Ship', 'Ask: Faster search', 'Ask: Fewer prompts']) {
      const saved = await write({ cwd: checkout, list: 'owner-goals-2026-11', fields: { task, status: 'done', goal_kind: task.startsWith('Focus') ? 'focus-area' : 'ask', title: task } });
      expect(saved.status).toBe(200);
    }
    expect((await write({ cwd: checkout, list: 'owner-goals-2026-11', fields: { status: 'done', generated_at: 'now' } })).status).toBe(200);
  });

  it('refuses a wrong close_task_id and an unknown close, saving nothing', async () => {
    await write({ cwd: checkout, list: 'release', fields: { task: 'Fix login bug', status: 'doing' } });

    const malformed = await write({ cwd: checkout, list: 'release', fields: { close_task_id: 'one' } });
    expect(malformed.status).toBe(400);
    const unknown = await write({ cwd: checkout, list: 'release', fields: { close_task_id: 99 } });
    expect(unknown.status).toBe(409);
    expect(await unknown.text()).toContain('Not saved: no task item with id 99 in "release"');
    const conflict = await write({ cwd: checkout, list: 'release', fields: { close_task_id: 1, task: 'publish', status: 'done' } });
    expect(conflict.status).toBe(409);
    expect(await conflict.text()).toContain('close_task_id 1 is "Fix login bug"');
    const unknownClose = await write({ cwd: checkout, list: 'release', fields: { task: 'close out the whole thing', status: 'done' } });
    expect(unknownClose.status).toBe(409);
    expect(await unknownClose.text()).toContain('Not saved: "close out the whole thing" has never been a task in "release"');
    expect(store.getWorkStateEntries([project])).toHaveLength(1);
  });

  it('holds an id-resolved write to the same saved-fields limit as the incoming map', async () => {
    store.appendWorkStateEntry({ project, listName: 'release', fields: { task: 'x'.repeat(1900), status: 'todo' } });
    const id = store.getWorkStateEntries([project], 'release')[0].id;
    // The incoming map passes the schema check, but resolution adds the 1900-character task name.
    const response = await write({ cwd: checkout, list: 'release', fields: { close_task_id: id, note: 'y'.repeat(1800) } });
    expect(response.status).toBe(400);
    expect(await response.text()).toContain(`at most ${MAX_WORK_STATE_FIELDS_JSON_CHARS} characters`);
    expect(store.getWorkStateEntries([project], 'release')).toHaveLength(1);
  });

  it('keeps the answer to a write within the SessionStart section limit', async () => {
    for (let tableNumber = 0; tableNumber < 80; tableNumber++) {
      store.appendWorkStateEntry({ project, listName: 'migration', fields: { task: `table-${tableNumber}`, status: 'todo', note: 'x'.repeat(60) } });
    }

    const answer = await (await write({ cwd: checkout, list: 'migration', fields: { owner: 'agent' } })).text();

    expect(answer.length).toBeLessThanOrEqual(WORK_STATE_SECTION_CHARACTER_LIMIT);
    expect(answer).toStartWith(`Saved to "migration" in ${project}. Still open in it:\n- migration: owner=agent`);
    expect(answer).toMatch(/\n- \.\.\.\d+ more lines; read them with work_state_read$/);
  });

  it('refuses an entry it cannot store or show, and saves nothing', async () => {
    const refused = [
      { cwd: checkout, list: 'release', fields: {} },
      { cwd: checkout, list: 'release', fields: { note: { nested: true } } },
      { cwd: checkout, list: 'release', fields: { note: 'x'.repeat(MAX_WORK_STATE_FIELDS_JSON_CHARS) } },
      { cwd: checkout, list: '  ', fields: { task: 'publish' } },
      { cwd: ' \t\n', list: 'release', fields: { task: 'publish' } },
      { list: 'release', fields: { task: 'publish' } },
    ];

    for (const body of refused) {
      const response = await write(body);
      expect({ body, status: response.status }).toEqual({ body, status: 400 });
    }
    const emptyFields = await (await write(refused[0])).json() as { issues: Array<{ message: string }> };
    expect(emptyFields.issues.map(issue => issue.message)).toContain('fields must set at least one key');
    expect(store.getWorkStateEntries([project])).toEqual([]);
    expect((await read({ cwd: ' \t\n' })).status).toBe(400);
  });

  it('does not save for a project the user excluded', async () => {
    process.env.CLAUDE_MEM_EXCLUDED_PROJECTS = basename(checkout);

    const response = await write({ cwd: checkout, list: 'release', fields: { task: 'publish' } });

    expect(await response.text()).toBe('Not saved: this project is excluded from claude-mem (CLAUDE_MEM_EXCLUDED_PROJECTS).');
    expect(store.getWorkStateEntries([project])).toEqual([]);
  });

  it('reads what is open across lists, or one list with its closed items', async () => {
    await write({ cwd: checkout, list: 'release', fields: { version: '13.25.3' } });
    await write({ cwd: checkout, list: 'release', fields: { task: 'publish', status: 'todo' } });
    await write({ cwd: checkout, list: 'release', fields: { task: 'publish', status: 'dropped', reason: 'superseded' } });
    await write({ cwd: checkout, list: 'todo', fields: { task: 'update-docs', status: 'doing' } });

    expect(await (await read({ cwd: checkout })).text()).toBe([
      '- todo',
      '  - [doing] update-docs (id=4), updated 1 minute ago',
      '- release: version=13.25.3, updated 1 minute ago',
    ].join('\n'));
    expect(await (await read({ cwd: checkout, list: 'release', includeClosed: 'true' })).text()).toBe([
      '- release: version=13.25.3, updated 1 minute ago',
      '  - [dropped] publish (id=2, reason=superseded), updated 1 minute ago',
    ].join('\n'));
  });

  it('keeps same-name tasks and list state distinct across adopted projects', async () => {
    const oldProject = 'adopted-project';
    const sessionId = store.createSDKSession('adopted-host', oldProject, 'prompt');
    store.updateMemorySessionId(sessionId, 'adopted-observer');
    const observation = store.storeObservation('adopted-observer', oldProject, { type: 'discovery', title: 'Adopted worktree', subtitle: null, narrative: 'Fact', facts: [], concepts: [], files_read: [], files_modified: [] });
    store.db.prepare('UPDATE observations SET merged_into_project = ? WHERE id = ?').run(project, observation.id);
    store.appendWorkStateEntry({ project, listName: 'release', fields: { task: 'ship', status: 'todo', owner: 'active' } });
    store.appendWorkStateEntry({ project: oldProject, listName: 'release', fields: { task: 'ship', status: 'done', owner: 'adopted' } });
    store.appendWorkStateEntry({ project: oldProject, listName: 'release', fields: { task: 'pack', status: 'doing' } });
    const entries = store.getWorkStateEntries([project]);
    const context = buildWorkStateContextSection(entries, Date.now());
    const response = await (await read({ cwd: checkout, list: 'release' })).text();
    for (const text of [context, response]) {
      expect(text).toContain('[doing] pack');
      expect(text).not.toContain('[done] ship');
      expect(text).toContain(`release [${project}]`);
      expect(text).toContain(`release [${oldProject}]`);
    }
    // The SessionStart section stays shape-stable; the read shows each item's id for close_task_id.
    expect(context).toContain('[todo] ship (owner=active)');
    expect(response).toContain('[todo] ship (id=1, owner=active)');
    expect(response).toContain('[doing] pack (id=3)');
    const closed = await (await read({ cwd: checkout, list: 'release', includeClosed: 'true' })).text();
    expect(closed).toContain('[done] ship (id=2, owner=adopted)');
  });

  it('keeps other projects from completing a checkout task or changing its next step at SessionStart', async () => {
    await write({ cwd: checkout, list: 'release', fields: { task: 'Run tests', status: 'doing', command: 'npm test' } });
    await write({ cwd: checkout, list: 'release', fields: { next: 'check browser' } });
    await write({ cwd: checkout, list: 'release', fields: { task: 'Build', status: 'todo' } });
    process.env.CLAUDE_MEM_PROJECT_ENVIRONMENTS = JSON.stringify([{ name: 'configured-project', patterns: [checkout] }]);
    const keys = getProjectContext(checkout).allProjects;
    await write({ cwd: checkout, list: 'release', fields: { task: 'Build', status: 'done' } });
    store.appendWorkStateEntry({ project: 'api', listName: 'release', fields: { task: 'Run tests', status: 'done' } });
    store.appendWorkStateEntry({ project: 'api', listName: 'release', fields: { next: 'check API response' } });

    const params = new URLSearchParams({ projects: ['api', ...keys].join(','), checkoutProject: keys.join(',') });
    const response = await fetch(`http://127.0.0.1:${port}/api/context/inject?${params}`);
    expect(response.status).toBe(200);
    const block = await response.text();
    expect(block).toContain('[doing] Run tests (command=npm test)');
    expect(block).toContain('release [configured-project]: next=check browser');
    expect(block).toContain('release [api]: next=check API response');
    expect(block).not.toContain('[todo] Build');
  });

  it('closes the same checkout task after its configured project key changes', async () => {
    await write({ cwd: checkout, list: 'release', fields: { task: 'publish', status: 'todo' } });
    process.env.CLAUDE_MEM_PROJECT_ENVIRONMENTS = JSON.stringify([{ name: 'configured-project', patterns: [checkout] }]);
    const keys = getProjectContext(checkout).allProjects;
    expect(keys).toContain(project);
    expect(keys).toContain('configured-project');
    const completed = await write({ cwd: checkout, list: 'release', fields: { task: 'publish', status: 'done' } });
    expect(await completed.text()).toContain('Nothing in it is open now.');
    const response = await (await read({ cwd: checkout, list: 'release' })).text();
    const context = await (await fetch(`http://127.0.0.1:${port}/api/context/inject?${new URLSearchParams({ projects: keys.join(',') })}`)).text();
    for (const text of [response, context]) expect(text).not.toContain('[todo] publish');
    const closed = await (await read({ cwd: checkout, list: 'release', includeClosed: 'true' })).text();
    expect(closed).toContain('[done] publish');
    expect(closed).not.toContain('[todo] publish');
  });

  it('says when nothing is open, and requires a cwd', async () => {
    expect(await (await read({ cwd: checkout })).text())
      .toBe(`Nothing open for ${project}. Pass includeClosed to see closed items.`);
    expect((await read({})).status).toBe(400);
  });
});


describe('literal primitive field keys', () => {
  it('continues to reject object values, arrays and empty keys', async () => {
    for (const fields of [JSON.parse('{"__proto__":{"polluted":true}}'), [], { '': 'invalid' }]) {
      const response = await write({ cwd: checkout, list: 'config', fields });
      expect(response.status).toBe(400);
    }
    expect(store.getWorkStateEntries([project])).toEqual([]);
    expect(Object.prototype).not.toHaveProperty('polluted');
  });
  it('preserves prototype-named state keys through HTTP writes and reads', async () => {
    const fields = JSON.parse('{"__proto__":"literal state","constructor":"ordinary"}');
    const response = await write({ cwd: checkout, list: 'config', fields });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('__proto__=literal state');
    const stored = store.getWorkStateEntries([project], 'config')[0];
    expect(Object.hasOwn(stored.fields, '__proto__')).toBe(true);
    const readResponse = await read({ cwd: checkout, list: 'config' });
    expect(await readResponse.text()).toContain('__proto__=literal state');
    expect(Object.getPrototypeOf(stored.fields)).toBe(Object.prototype);
  });
});

describe('WorkStateRoutes cloud sync', () => {
  it('nudges the push drain once per saved row, and not for a refused or excluded write', async () => {
    await write({ cwd: checkout, list: 'release', fields: { task: 'publish', status: 'todo' } });
    await write({ cwd: checkout, list: 'release', fields: { version: '13.35.0' } });
    expect(cloudSyncNotifyCalls).toBe(2);

    expect((await write({ cwd: checkout, list: 'release', fields: {} })).status).toBe(400);
    expect(cloudSyncNotifyCalls).toBe(2);

    process.env.CLAUDE_MEM_EXCLUDED_PROJECTS = basename(checkout);
    await write({ cwd: checkout, list: 'release', fields: { task: 'publish', status: 'done' } });
    expect(cloudSyncNotifyCalls).toBe(2);
  });

  it('refuses an integer past 2^53, which canonical JSON could not carry to the cloud', async () => {
    const response = await write({ cwd: checkout, list: 'release', fields: { count: 9007199254740993 } });
    expect(response.status).toBe(400);
    expect(store.getWorkStateEntries([project])).toEqual([]);
    expect((await write({ cwd: checkout, list: 'release', fields: { ratio: 0.5, count: 9007199254740991 } })).status).toBe(200);
  });
});

describe('WorkStateRoutes secret redaction', () => {
  // Built at runtime so secret scanners do not flag this file.
  const key = `sk-ant-${'a1B2'.repeat(10)}`;
  const marker = "<redacted type='anthropic_key'/>";
  let previous: string | undefined;

  beforeEach(() => {
    previous = process.env.CLAUDE_MEM_REDACT_ENABLED;
    process.env.CLAUDE_MEM_REDACT_ENABLED = 'true';
    _resetRedactionConfigCache();
  });
  afterEach(() => {
    if (previous === undefined) delete process.env.CLAUDE_MEM_REDACT_ENABLED;
    else process.env.CLAUDE_MEM_REDACT_ENABLED = previous;
    _resetRedactionConfigCache();
  });

  it('stores and shows a marker instead of a secret, and keeps the other fields', async () => {
    const response = await write({
      cwd: checkout, list: 'deploy',
      fields: { task: 'Rotate the key', status: 'doing', note: `old key is ${key}`, tries: 2, blocked: false },
    });

    expect(await response.text()).not.toContain(key);
    expect(store.getWorkStateEntries([project]).map(entry => entry.fields)).toEqual([
      { task: 'Rotate the key', status: 'doing', note: `old key is ${marker}`, tries: 2, blocked: false },
    ]);
  });

  it('closes a task whose name held a secret, by the name as first written or as shown', async () => {
    for (const [list, name] of [['written', `Revoke ${key}`], ['shown', `Revoke ${marker}`]] as const) {
      await write({ cwd: checkout, list, fields: { task: `Revoke ${key}`, status: 'todo' } });
      const response = await write({ cwd: checkout, list, fields: { task: name, status: 'done' } });
      expect(await response.text()).toBe(`Saved to "${list}" in ${project}. Nothing in it is open now.`);
    }
  });

  it('never hands the secret to a configured write guard', async () => {
    guard(`
      const input = require('node:fs').readFileSync(0, 'utf8');
      console.log(JSON.stringify({ allowed: !input.includes(${JSON.stringify(key)}), reason: 'saw the secret' }));
    `);
    const response = await write({ cwd: checkout, list: 'guarded', fields: { task: 'Rotate', status: 'todo', note: key } });
    expect(response.status).toBe(200);
  });

  it('keeps the text as sent when redaction is off', async () => {
    process.env.CLAUDE_MEM_REDACT_ENABLED = 'false';
    _resetRedactionConfigCache();
    await write({ cwd: checkout, list: 'deploy', fields: { note: key } });
    expect(store.getWorkStateEntries([project])[0].fields).toEqual({ note: key });
  });
});
