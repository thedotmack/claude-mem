import { describe, expect, it } from 'bun:test';
import type { DecisionBinaryItem, DecisionProvider } from '../../src/services/decision/DecisionProvider.js';
import { retrieveWithDecisionProvider } from '../../src/services/worker/decision-memory-retrieval.js';
import type { ObservationSearchResult } from '../../src/services/sqlite/types.js';

const observation = (id: number, session: string, title: string): ObservationSearchResult => ({
  id, memory_session_id: session, project: 'p', text: null, type: 'discovery', title, subtitle: null,
  facts: null, narrative: '', concepts: null, files_read: null, files_modified: null, prompt_number: 1,
  discovery_tokens: 0, created_at: '2026-12-01T00:00:00.000Z', created_at_epoch: Date.UTC(2026, 0, 1) + id * 1000,
});

function fakeProvider(score: (instructions: string) => number, single = false) {
  const calls: DecisionBinaryItem[][] = [];
  const provider: DecisionProvider = {
    name: single ? 'openai-logprobs' : 'gemini', model: 'm',
    limits: { supportsBatch: !single, maxSessionsToScore: single ? 20 : 500, maxObservationsToScore: single ? 30 : 2000,
      maxQuestionsPerRequest: 512, maxBodyBytes: 1 << 18, maxConcurrency: 4 },
    async scoreBinary(_state, items) {
      calls.push([...items]);
      return Object.fromEntries(items.map(item => [item.id, score(item.instructions)]));
    },
  };
  return { provider, calls };
}

describe('retrieveWithDecisionProvider', () => {
  const universe = Array.from({ length: 16 }, (_, i) => observation(i + 1, `s${i % 8}`, i === 9 ? 'the lock fix' : `row ${i}`));
  const input = { prompt: 'q', candidates: [universe[0]], universe, summaries: [] };

  it('chooses sessions, then ranks their observations, asking whether each is actionable', async () => {
    const { provider, calls } = fakeProvider(text => text.includes('the lock fix') ? 0.9 : 0.2);
    const result = await retrieveWithDecisionProvider({ ...input, provider });
    expect(calls).toHaveLength(2);
    expect(calls[0][0].instructions).toContain('design decision');
    expect(calls[1][0].instructions).toContain('actionable');
    expect(result.sessionsScored).toBe(8);
    expect(result.observations[0].title).toBe('the lock fix');
    expect(result.scores[0]).toBe(0.9);
  });

  it('leaves out rows under minScore, down to none', async () => {
    const { provider } = fakeProvider(text => text.includes('the lock fix') ? 0.9 : 0.2);
    const some = await retrieveWithDecisionProvider({ ...input, provider, minScore: 0.5 });
    expect(some.observations.map(row => row.title)).toEqual(['the lock fix']);
    expect(some.filteredOut).toBe(some.observationsScored - 1);
    const none = await retrieveWithDecisionProvider({ ...input, provider, minScore: 7 });
    expect(none.observations).toEqual([]);
  });

  it('caps what a one-request-per-item provider reads, keeping candidates and the newest sessions', async () => {
    const many = Array.from({ length: 2000 }, (_, i) => observation(i + 1, `s${Math.floor(i / 10)}`, `row ${i}`));
    const { provider, calls } = fakeProvider(() => 0.5, true);
    const result = await retrieveWithDecisionProvider({ prompt: 'q', candidates: [many[0]], universe: many, summaries: [], provider });
    expect(calls.map(items => items.length)).toEqual([20, 30]);
    expect(result.sessionsScored).toBe(20);
    expect(calls[1][0].instructions).toContain('row 0');
    expect(calls[0].some(item => item.instructions.includes('row 1999'))).toBe(true);
  });

  it('fails when the provider leaves an item out', async () => {
    const { provider } = fakeProvider(() => 0.5);
    provider.scoreBinary = async () => ({});
    await expect(retrieveWithDecisionProvider({ ...input, provider })).rejects.toThrow('without a probability');
  });
});
