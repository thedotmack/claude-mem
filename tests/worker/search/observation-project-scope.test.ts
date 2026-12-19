import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ModeManager } from '../../../src/services/domain/ModeManager.js';
import { mergeProjectInto } from '../../../src/services/infrastructure/ProjectMerge.js';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { FormattingService } from '../../../src/services/worker/FormattingService.js';
import { SearchManager } from '../../../src/services/worker/SearchManager.js';
import { TimelineService } from '../../../src/services/worker/TimelineService.js';
import type { VectorSearchSource } from '../../../src/services/worker/search/strategies/VectorSearchStrategy.js';
import { fixedVectorSearch } from '../../helpers/vector-search.js';

describe('GET /api/search/observations project scope', () => {
  let dataDirectory: string;
  let store: SessionStore;

  beforeAll(async () => {
    ModeManager.getInstance().loadMode('code');
    dataDirectory = mkdtempSync(join(tmpdir(), 'cm-observation-scope-'));
    writeFileSync(join(dataDirectory, 'settings.json'), JSON.stringify({ CLAUDE_MEM_SEARCH_BY_MEANING: 'false' }));
    const seed = new SessionStore(join(dataDirectory, 'claude-mem.db'));
    for (const [index, project] of ['repo/feature', 'repo', 'work', 'unrelated'].entries()) {
      const session = seed.createSDKSession(`content-${index}`, project, 'Cicada');
      const memory = seed.ensureMemorySessionIdRegistered(session, `memory-${index}`);
      seed.storeObservation(memory, project, {
        type: 'discovery', title: `Cicada ${project}`, subtitle: null,
        narrative: '', facts: [], concepts: [], files_read: [], files_modified: [],
      }, 1, 0, Date.UTC(2026, 10, 1, 12, index));
    }
    seed.close();
    await mergeProjectInto({ from: 'repo/feature', into: 'repo', dataDirectory });
    await mergeProjectInto({ from: 'repo', into: 'work', dataDirectory });
    store = new SessionStore(join(dataDirectory, 'claude-mem.db'));
  }, 30_000);

  afterAll(() => {
    store.close();
    rmSync(dataDirectory, { recursive: true, force: true });
  });

  async function titles(args: Record<string, unknown>, vectors: VectorSearchSource | null = null): Promise<string[]> {
    const manager = new SearchManager(new SessionSearch(store.db), store, vectors, new FormattingService(), new TimelineService());
    const { content } = await manager.searchObservations(args);
    return [...(content[0].text as string).matchAll(/^\| #\d+ \|[^|]*\|[^|]*\| (Cicada [^|]+) \|/gm)]
      .map(match => match[1]).sort();
  }

  it('reads the whole merge chain in a full-text search', async () => {
    expect(await titles({ project: 'work', query: 'Cicada' })).toEqual([
      'Cicada repo', 'Cicada repo/feature', 'Cicada work',
    ]);
  });

  it('reads the whole merge chain in a filter-only search with search by meaning on', async () => {
    const vectors = fixedVectorSearch();
    vectors.searchByMeaning = async () => { throw new Error('a filter-only search must not search by meaning'); };
    expect(await titles({ project: 'work', type: 'discovery' }, vectors)).toEqual([
      'Cicada repo', 'Cicada repo/feature', 'Cicada work',
    ]);
  });

  it('reads project and projects together, like search by meaning', async () => {
    expect(await titles({ project: 'unrelated', projects: ['work'], query: 'Cicada' })).toEqual([
      'Cicada repo', 'Cicada repo/feature', 'Cicada unrelated', 'Cicada work',
    ]);
  });

  it('keeps an unmerged project scoped to its own observations', async () => {
    expect(await titles({ project: 'unrelated', query: 'Cicada' })).toEqual(['Cicada unrelated']);
  });
});
