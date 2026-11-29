import { describe, it, expect, mock } from 'bun:test';
import { SearchManager } from '../../src/services/worker/SearchManager.js';

function makeSearchManager({
  search = {}, chroma = null,
}: {
  search?: object; chroma?: object | null;
} = {}): SearchManager {
  return new SearchManager(
    { searchObservations: mock(() => []), searchSessions: mock(() => []), searchUserPrompts: mock(() => []), ...search } as any,
    { getProjectReadKeys: (projects: string[]) => projects } as any,
    chroma as any, {} as any, {} as any,
  );
}

describe('SearchManager JSON keywordReadFailed marker', () => {
  it('names a failed keyword read in the JSON body on the FTS5-only path', async () => {
    const searchObservations = mock(() => { throw new Error('fts5 exploded'); });
    const manager = makeSearchManager({ search: { searchObservations } });

    const result = await manager.search({ query: 'needle', project: 'search-project', format: 'json' });

    expect(result.keywordReadFailed).toBe(true);
    expect(result.totalResults).toBe(0);
    expect(result.observations).toEqual([]);
  });

  it('keeps rows read before the throwing reader and still names the failure', async () => {
    const observations = [{ id: 1, title: 'read fine' }];
    const searchObservations = mock(() => observations);
    const searchSessions = mock(() => { throw new Error('fts5 exploded mid-read'); });
    const manager = makeSearchManager({ search: { searchObservations, searchSessions } });

    const result = await manager.search({ query: 'needle', project: 'search-project', format: 'json' });

    expect(result.keywordReadFailed).toBe(true);
    expect(result.observations).toEqual(observations);
    expect(result.sessions).toEqual([]);
    expect(result.prompts).toEqual([]);
  });

  it('names the failure when the FTS5 fallback throws after a Chroma error', async () => {
    const searchObservations = mock(() => { throw new Error('fts5 exploded too'); });
    const queryChroma = mock(() => Promise.reject(new Error('chroma down')));
    const manager = makeSearchManager({ search: { searchObservations }, chroma: { queryChroma } });

    const result = await manager.search({ query: 'needle', project: 'search-project', format: 'json' });

    expect(result.keywordReadFailed).toBe(true);
  });

  it('keeps the failure out of a successful JSON response', async () => {
    const manager = makeSearchManager({});

    const result = await manager.search({ query: 'needle', project: 'search-project', format: 'json' });

    expect(result).not.toHaveProperty('keywordReadFailed');
    expect(result.totalResults).toBe(0);
  });

  it('keeps a Chroma error with a working FTS5 fallback out of the failure marker', async () => {
    // The keyword rows are complete here; a degraded strategy is not a failed read.
    const searchObservations = mock(() => [{ id: 2, title: 'keyword row' }]);
    const queryChroma = mock(() => Promise.reject(new Error('chroma down')));
    const manager = makeSearchManager({ search: { searchObservations }, chroma: { queryChroma } });

    const result = await manager.search({ query: 'needle', project: 'search-project', format: 'json' });

    expect(result).not.toHaveProperty('keywordReadFailed');
    expect(result.observations).toEqual([{ id: 2, title: 'keyword row' }]);
  });

  it('does not leak the marker into the interactive text answer', async () => {
    const searchObservations = mock(() => { throw new Error('fts5 exploded'); });
    const manager = makeSearchManager({ search: { searchObservations } });

    const result = await manager.search({ query: 'needle', project: 'search-project' });

    expect(result).not.toHaveProperty('keywordReadFailed');
    expect(Array.isArray(result.content)).toBe(true);
  });
});
