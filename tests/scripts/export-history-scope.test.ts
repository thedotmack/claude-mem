import { expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const fixture = String.raw`
  import express from 'express';
  import { readFileSync, writeFileSync } from 'node:fs';
  import { join } from 'node:path';
  import { SessionStore } from './src/services/sqlite/SessionStore.ts';
  import { SessionSearch } from './src/services/sqlite/SessionSearch.ts';
  import { SearchManager } from './src/services/worker/SearchManager.ts';
  import { FormattingService } from './src/services/worker/FormattingService.ts';
  import { TimelineService } from './src/services/worker/TimelineService.ts';
  import { SearchRoutes } from './src/services/worker/http/routes/SearchRoutes.ts';
  import { DataRoutes } from './src/services/worker/http/routes/DataRoutes.ts';
  import { exportMemories } from './scripts/export-memories.ts';

  const dir = process.env.CLAUDE_MEM_DATA_DIR;
  const source = new SessionStore(join(dir, 'source.db'));
  const now = Date.now();
  const old = now - 180 * 86_400_000;
  const cliProject = process.env.EXPORT_CASE === 'cli-project';
  const typeExport = process.env.EXPORT_CASE === 'type';
  const selected = cliProject || typeExport ? 'selected=project' : 'selected';
  for (const project of [selected, 'other', ...(cliProject ? ['selected'] : [])]) {
    const session = source.createSDKSession(project, project, 'opening');
    source.ensureMemorySessionIdRegistered(session, project + '-memory');
    source.saveUserPrompt(project, 1, project + ' prompt', session);
    source.storeSummary(project + '-memory', project, {
      request: project + ' request', investigated: '', learned: '',
      completed: '', next_steps: '', notes: null,
    }, 1, 0, old);
  }
  const ids = [];
  for (const [project, title, epoch, type = 'discovery'] of [
    [selected, 'Archived architecture', old],
    [selected, 'Current design', now],
    [selected, 'Epoch boundary', 0],
    ['other', 'Other project', now],
    ...(cliProject ? [['selected', 'Wrong truncated project', now]] : []),
    ...(typeExport ? [
      [selected, 'Repair expired cache entries', old, 'bugfix'],
      [selected, 'Document the type bugfix label', now],
      ['other', 'Correct login redirect', now, 'bugfix'],
    ] : []),
  ]) {
    ids.push(source.storeObservation(project + '-memory', project, {
      type, title, subtitle: null, narrative: title,
      facts: [], concepts: [], files_read: [], files_modified: [],
    }, 1, 0, epoch).id);
  }
  const rows = source.getObservationsByIds(ids, { orderBy: 'relevance' });
  // Only the external semantic transport is faked. Its candidates still pass
  // through production recency filtering, SQLite hydration and project scope.
  const chroma = typeExport ? {
    queryChroma: async () => ({ ids: [], distances: [], metadatas: [] }),
  } : process.env.EXPORT_CASE === 'semantic' ? {
    queryChroma: async () => ({
      ids, distances: ids.map(() => 0.1),
      metadatas: rows.map(row => ({ sqlite_id: row.id, doc_type: 'observation',
        project: row.project, created_at_epoch: row.created_at_epoch })),
    }),
  } : null;
  const manager = new SearchManager(new SessionSearch(source.db), source, chroma,
    new FormattingService(), new TimelineService());
  const app = express(); app.use(express.json());
  new SearchRoutes(manager).setupRoutes(app);
  new DataRoutes({}, { getSessionStore: () => source, getChromaSync: () => null },
    {}, {}, {}, Date.now()).setupRoutes(app);
  const listener = app.listen(0, '127.0.0.1');
  await new Promise(resolve => listener.once('listening', resolve));
  const base = 'http://127.0.0.1:' + listener.address().port;
  writeFileSync(join(process.env.CLAUDE_MEM_DATA_DIR, 'settings.json'),
    JSON.stringify({ CLAUDE_MEM_WORKER_PORT: String(listener.address().port) }));
  try {
    let normalTitles;
    let dateOrderedTitles;
    const semantic = process.env.EXPORT_CASE === 'semantic';
    if (semantic) {
      // A typed relevance search has no recency window (#6758), so it already
      // returns every row. A date-ordered search still applies the default
      // window; the export below must return the complete history either way.
      const response = await fetch(base + '/api/search?query=meaning&project=selected&format=json');
      normalTitles = (await response.json()).observations.map(row => row.title).sort();
      const dated = await fetch(base + '/api/search?query=meaning&project=selected&format=json&orderBy=date_desc');
      dateOrderedTitles = (await dated.json()).observations.map(row => row.title).sort();
    }
    const output = join(process.env.CLAUDE_MEM_DATA_DIR, 'export.json');
    if (cliProject || typeExport) {
      const child = Bun.spawn([process.execPath, 'scripts/export-memories.ts', typeExport ? 'type:bugfix' : '', output, '--project=' + selected], {
        env: { ...process.env, CLAUDE_MEM_EXPORT_MEMORIES_NO_MAIN: '0' }, stdout: 'ignore', stderr: 'pipe',
      });
      const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
      if (code !== 0) throw new Error(stderr);
    } else {
      await exportMemories(semantic ? 'meaning' : '', output,
        process.env.EXPORT_CASE === 'all' ? undefined : selected);
    }
    const data = JSON.parse(readFileSync(output, 'utf8'));
    if (typeExport) {
      const destination = new SessionStore(join(dir, 'destination.db'));
      const importer = express();
      importer.use(express.json());
      importer.get('/api/stats', (_req, res) => res.json({}));
      new DataRoutes({}, { getSessionStore: () => destination, getChromaSync: () => null },
        {}, {}, {}, Date.now()).setupRoutes(importer);
      const receiver = importer.listen(0, '127.0.0.1');
      await new Promise(resolve => receiver.once('listening', resolve));
      try {
        destination.createSDKSession('unrelated', 'elsewhere', 'ignore');
        for (let attempt = 0; attempt < 2; attempt++) {
          const child = Bun.spawn([process.execPath, 'scripts/import-memories.ts', output], {
            env: { ...process.env, CLAUDE_MEM_WORKER_URL: 'http://127.0.0.1:' + receiver.address().port },
            stdout: 'pipe', stderr: 'pipe',
          });
          const [code, stdout, stderr] = await Promise.all([
            child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
          ]);
          if (code !== 0) throw new Error(stdout + stderr);
        }
        const imported = destination.db.query(
          'SELECT o.title, o.type, s.project FROM observations o JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id'
        ).all();
        console.log(JSON.stringify({ query: data.query, summaries: data.totalSummaries, prompts: data.totalPrompts, imported }));
      } finally {
        await new Promise(resolve => receiver.close(resolve));
        destination.close();
      }
    } else {
      console.log(JSON.stringify({
        titles: data.observations.map(row => row.title).sort(),
        parents: data.sessions.map(row => row.project).sort(),
        summaries: data.totalSummaries, prompts: data.totalPrompts, normalTitles, dateOrderedTitles,
      }));
    }
  } finally {
    await new Promise(resolve => listener.close(resolve));
    source.close();
  }
`;

for (const scenario of ['all', 'project', 'semantic', 'cli-project', 'type']) {
  it(scenario === 'type' ? 'round-trips only saved bug fixes in the selected project'
    : `exports the complete ${scenario} history through the worker search route`, () => {
    const dir = mkdtempSync(join(tmpdir(), 'claude-mem-export-history-'));
    try {
      const child = Bun.spawnSync([process.execPath, '-e', fixture], {
        cwd: join(import.meta.dir, '../..'),
        env: { ...process.env, CLAUDE_MEM_DATA_DIR: dir, CLAUDE_CONFIG_DIR: join(dir, 'config'),
          CLAUDE_MEM_WORKER_URL: '', CLAUDE_MEM_EXPORT_MEMORIES_NO_MAIN: '1', EXPORT_CASE: scenario },
        stdout: 'pipe', stderr: 'pipe',
      });
      if (child.exitCode !== 0) throw new Error(new TextDecoder().decode(child.stderr));
      const actual = JSON.parse(new TextDecoder().decode(child.stdout).trim().split('\n').at(-1)!);
      if (scenario === 'type') {
        expect(actual).toEqual({
          query: 'type:bugfix', summaries: 0, prompts: 0,
          imported: [{ title: 'Repair expired cache entries', type: 'bugfix', project: 'selected=project' }],
        });
        return;
      }
      expect(actual.titles).toEqual(scenario === 'all'
        ? ['Archived architecture', 'Current design', 'Epoch boundary', 'Other project']
        : ['Archived architecture', 'Current design', 'Epoch boundary']);
      expect(actual.parents).toEqual(scenario === 'all' ? ['other', 'selected'] : [scenario === 'cli-project' ? 'selected=project' : 'selected']);
      expect(actual.summaries).toBe(scenario === 'all' ? 2 : scenario === 'semantic' ? 0 : 1);
      expect(actual.prompts).toBe(scenario === 'all' ? 2 : scenario === 'semantic' ? 0 : 1);
      if (scenario === 'semantic') {
        expect(actual.normalTitles).toEqual(['Archived architecture', 'Current design', 'Epoch boundary']);
        expect(actual.dateOrderedTitles).toEqual(['Current design']);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
