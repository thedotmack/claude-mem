import { describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const fixture = String.raw`
  import { SessionStore } from './src/services/sqlite/SessionStore.ts';
  import { SessionSearch } from './src/services/sqlite/SessionSearch.ts';
  import { SearchOrchestrator } from './src/services/worker/search/SearchOrchestrator.ts';
  import { CorpusBuilder } from './src/services/worker/knowledge/CorpusBuilder.ts';
  import { fixedVectorSearch, rankedHits } from './tests/helpers/vector-search.ts';
  const store = new SessionStore(':memory:');
  const sid = store.createSDKSession('host', 'scope-project', 'ask');
  store.ensureMemorySessionIdRegistered(sid, 'memory');
  const epoch = Date.now();
  const make = title => store.storeObservation('memory', 'scope-project', {
    type: 'discovery', title, subtitle: null, narrative: title, facts: [], concepts: [], files_read: [], files_modified: []
  }, 1, 0, epoch).id;
  const first = make('One meaning-related finding'); const second = make('Another meaning-related finding');
  const prompts = [];
  for (let i = 0; i < 150; i++) prompts.push(store.saveUserPrompt('host', i + 1, 'A related opening task ' + i, sid));
  const vector = fixedVectorSearch([
    ...rankedHits('prompt', prompts), ...rankedHits('observation', [first, second]),
  ]);
  const calls = [];
  const rank = vector.searchByMeaning;
  vector.searchByMeaning = (query, scope, k) => {
    calls.push(scope.kinds);
    return rank(query, scope, k);
  };
  try {
    const builder = new CorpusBuilder(store, new SearchOrchestrator(new SessionSearch(store.db), store, vector), {});
    const corpus = await builder.build('semantic', '', { project: 'scope-project', query: 'unindexed semantic request', limit: 10 }, { writeFile: false });
    console.log(JSON.stringify({ titles: corpus.observations.map(o => o.title), calls }));
  } finally { store.close(); }
`;

describe('corpus observation-only semantic selection', () => {
  it('keeps prompts from consuming the observation candidate budget', () => {
    const dir = mkdtempSync(join(tmpdir(), 'corpus-scope-'));
    try {
      const run = Bun.spawnSync([process.execPath, '-e', fixture], {
        cwd: join(import.meta.dir, '../../..'), env: { ...process.env, CLAUDE_MEM_DATA_DIR: join(dir, 'data'), CLAUDE_CONFIG_DIR: join(dir, 'config') }, stdout: 'pipe', stderr: 'pipe',
      });
      if (run.exitCode !== 0) throw new Error(new TextDecoder().decode(run.stderr));
      const result = JSON.parse(new TextDecoder().decode(run.stdout).trim().split('\n').at(-1)!);
      expect(result.titles.sort()).toEqual(['Another meaning-related finding', 'One meaning-related finding']);
      expect(result.calls).toEqual([['observation']]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
